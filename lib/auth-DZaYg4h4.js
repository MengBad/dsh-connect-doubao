import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
// src/auth.ts
/**
* Multi-account Doubao credential vault.
*
* Design constraints (mirrors the WorkBuddy credential-store path):
*  - plaintext cookies NEVER hit `index.json`; the index is metadata only;
*  - each credential is sealed into `<accountId>.dpapi` via CurrentUser DPAPI
*    on Windows, or via an injected `CredentialCipher` in tests / off-Windows;
*  - every write is atomic (temp file + rename);
*  - identity isolation is absolute: source + fingerprint live on each
*    credential — there is NO module-level global fingerprint.
*/
/** Cookies that actually authenticate an upstream request. */
const CORE_AUTH_COOKIES = [
	"sessionid",
	"sessionid_ss",
	"sid_tt",
	"uid_tt"
];
/** Full set expected from a browser sign-in; the first four are the hard core. */
const REQUIRED_COOKIES = [
	...CORE_AUTH_COOKIES,
	"sid_guard",
	"ttwid",
	"odin_tt",
	"passport_csrf_token",
	"s_v_web_id"
];
var DoubaoNotSignedInError = class extends Error {
	code = "DOUBAO_NOT_SIGNED_IN";
	constructor(message = "no Doubao account is signed in") {
		super(message);
		this.name = "DoubaoNotSignedInError";
	}
};
/** Actionable Chinese messages for every credential-vault failure class. */
const VAULT_ERROR_MESSAGES = {
	credentialNotFound: "本地保管库中未找到该账号凭据，请在 设置 → 豆包 重新扫码或粘贴 Cookie 登录",
	credentialDecryptFailed: "凭据解密失败（可能是换机或系统凭据已失效），请移除该账号后重新登录",
	credentialCorrupt: "凭据文件已损坏，请移除该账号后重新登录",
	credentialMissingCookies: "凭据缺少必要登录 Cookie，请重新登录",
	cookieHeaderInvalid: "未识别到有效的登录 Cookie：请粘贴包含 sessionid 或 sid_guard 的 Cookie 请求头"
};
/** Classified vault failure whose `message` is safe, actionable Chinese copy. */
var DoubaoVaultError = class extends Error {
	code;
	accountId;
	constructor(code, message, options = {}) {
		super(message, options.cause === void 0 ? void 0 : { cause: options.cause });
		this.name = "DoubaoVaultError";
		this.code = code;
		if (options.accountId !== void 0) this.accountId = options.accountId;
	}
};
/** Opaque, stable, non-reversible account id derived from a uid or seed. */
function doubaoAccountId(uidOrSeed) {
	return createHash("sha256").update(uidOrSeed).digest("hex").slice(0, 24);
}
/** Whether a cookie map carries at least one critical login cookie (`sessionid` / `sid_guard`). */
function hasLoginCookies(map) {
	return ["sessionid", "sid_guard"].some((name) => typeof map[name] === "string" && map[name].trim() !== "");
}
/** Lenient name→value split of a copied Cookie header (no login-cookie validation). */
function splitCookiePairs(raw) {
	const out = {};
	if (typeof raw !== "string" || raw.trim() === "") return out;
	let text = raw.replace(/^\uFEFF/u, "").replace(/[\r\n]+/gu, " ").trim();
	for (let i = 0; i < 4; i += 1) {
		const stripped = text.replace(/^cookie\s*[:：]\s*/iu, "").trim();
		if (stripped === text) break;
		text = stripped;
	}
	for (let i = 0; i < 4; i += 1) {
		const unquoted = text.replace(/^(['"])([\s\S]*)\1$/u, "$2").trim();
		if (unquoted === text) break;
		text = unquoted;
	}
	for (const part of text.split(";")) {
		const trimmed = part.trim();
		if (trimmed === "") continue;
		const eq = trimmed.indexOf("=");
		if (eq <= 0) continue;
		const name = trimmed.slice(0, eq).trim();
		let value = trimmed.slice(eq + 1).trim();
		const quoted = value.match(/^(['"])([\s\S]*)\1$/u);
		if (quoted !== null) value = quoted[2];
		if (name !== "") out[name] = value;
	}
	return out;
}
/**
* Parse a browser-DevTools `Cookie:` header into a name→value map.
*
* Tolerates a leading `Cookie:` prefix, surrounding quotes and CR/LF. Throws a
* readable DoubaoVaultError unless the header yields a non-empty `sessionid`
* or `sid_guard` — the two critical login cookies.
*/
function parseCookieHeader(raw) {
	const map = splitCookiePairs(raw);
	if (!hasLoginCookies(map)) throw new DoubaoVaultError("COOKIE_HEADER_INVALID", VAULT_ERROR_MESSAGES.cookieHeaderInvalid);
	return map;
}
/**
* Lenient name→value parse without login-cookie validation.
*
* For progressive cookie collection (OAuth polling, CDP cookie reads) where an
* empty or partial jar is expected before the user finishes signing in.
*/
function parseCookiePairs(raw) {
	return splitCookiePairs(raw);
}
/** Serialize a name→value map into a `Cookie` request header. */
function formatCookieHeader(map) {
	return Object.entries(map).filter(([name, value]) => name !== "" && value !== "").map(([name, value]) => `${name}=${value}`).join("; ");
}
/**
* Absolute expiry (epoch ms) encoded in a `sid_guard` cookie.
*
* Shape observed on the web gateway: `<session>|<issuedSeconds>|<ttlSeconds>|…`.
* Some variants carry a leading `key=`; both are tolerated. Returns undefined
* for anything that cannot be trusted rather than guessing.
*/
function parseSidGuardExpiry(sidGuard) {
	if (typeof sidGuard !== "string" || sidGuard.trim() === "") return void 0;
	let decoded = sidGuard.trim();
	if (/%[0-9A-Fa-f]{2}/.test(decoded)) try {
		decoded = decodeURIComponent(decoded);
	} catch {}
	const parts = decoded.split("|");
	if (parts.length < 3) return void 0;
	const asNumber = (raw) => {
		const trimmed = raw.trim();
		const eq = trimmed.lastIndexOf("=");
		const body = eq >= 0 ? trimmed.slice(eq + 1) : trimmed;
		return Number(body);
	};
	const issued = asNumber(parts[1]);
	const ttl = asNumber(parts[2]);
	if (!Number.isFinite(issued) || !Number.isFinite(ttl) || issued <= 0 || ttl <= 0) return void 0;
	const expiry = (issued < 1e11 ? issued * 1e3 : issued) + (issued < 1e11 ? ttl * 1e3 : ttl);
	return Number.isFinite(expiry) && expiry > 0 ? expiry : void 0;
}
/** Whether a cookie map carries the four hard auth cookies. */
function hasCoreAuthCookies(map) {
	return CORE_AUTH_COOKIES.every((name) => typeof map[name] === "string" && map[name] !== "");
}
/** The plugin-owned vault root: `<DSH_HOME>/.doubao-vault/`. */
function defaultVaultDir() {
	const home = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : join(homedir(), ".dsh");
	return join(home, ".doubao-vault");
}
/** CurrentUser DPAPI, driven through PowerShell without shell interpolation. */
function createDpapiCipher() {
	const protectScript = [
		"Add-Type -AssemblyName System.Security | Out-Null",
		"$p=[Console]::In.ReadToEnd()",
		"$b=[Convert]::FromBase64String($p)",
		"$o=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
		"[Convert]::ToBase64String($o)"
	].join(";");
	const unprotectScript = [
		"Add-Type -AssemblyName System.Security | Out-Null",
		"$p=[Console]::In.ReadToEnd()",
		"$b=[Convert]::FromBase64String($p)",
		"$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
		"[Convert]::ToBase64String($o)"
	].join(";");
	const run = (script, input) => {
		const output = execFileSync("powershell.exe", [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			script
		], {
			input,
			encoding: "utf8",
			maxBuffer: 67108864
		});
		return String(output).trim();
	};
	return {
		protect: (plaintext) => run(protectScript, Buffer.from(plaintext, "utf8").toString("base64")),
		unprotect: (payload) => Buffer.from(run(unprotectScript, payload), "base64").toString("utf8")
	};
}
/** Reversible base64 cipher for unit tests and non-Windows hosts. */
function createInMemoryCipher() {
	return {
		protect: (plaintext) => Buffer.from(plaintext, "utf8").toString("base64"),
		unprotect: (payload) => Buffer.from(payload, "base64").toString("utf8")
	};
}
const VALID_SOURCES = /* @__PURE__ */ new Set([
	"web",
	"desktop",
	"import"
]);
async function atomicWrite(path, data) {
	const dir = dirname(path);
	await mkdir(dir, { recursive: true });
	const tmp = join(dir, `.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
	await writeFile(tmp, data, { mode: 384 });
	try {
		await rename(tmp, path);
	} catch (error) {
		await unlink(tmp).catch(() => void 0);
		throw error;
	}
}
var DoubaoCredentialStore = class {
	vaultDir;
	explicitVaultDir;
	cipher;
	now;
	selected;
	override;
	renewals = /* @__PURE__ */ new Map();
	cache;
	constructor(options = {}) {
		this.explicitVaultDir = typeof options.vaultDir === "string" && options.vaultDir !== "";
		this.vaultDir = options.vaultDir ?? defaultVaultDir();
		this.cipher = options.cipher ?? (process.platform === "win32" ? createDpapiCipher() : createInMemoryCipher());
		this.now = options.now ?? Date.now;
		this.selected = normalizeId(options.activeAccountId);
	}
	get indexFile() {
		return join(this.vaultDir, "index.json");
	}
	fileFor(accountId) {
		return join(this.vaultDir, `${accountId}.dpapi`);
	}
	async readIndex() {
		if (this.cache) return this.cache;
		let raw;
		try {
			raw = await readFile(this.indexFile, "utf8");
		} catch {
			this.cache = {
				version: 1,
				accounts: []
			};
			return this.cache;
		}
		try {
			const parsed = JSON.parse(raw);
			const accounts = Array.isArray(parsed.accounts) ? parsed.accounts.filter(isIndexEntry) : [];
			this.cache = {
				version: 1,
				accounts
			};
		} catch {
			this.cache = {
				version: 1,
				accounts: []
			};
		}
		return this.cache;
	}
	async writeIndex(index) {
		await atomicWrite(this.indexFile, JSON.stringify(index, null, 2));
		this.cache = index;
	}
	effectiveSelected(index) {
		const explicit = this.override ?? this.selected;
		if (explicit !== void 0) return explicit;
		if (index) return index.accounts[0]?.accountId;
	}
	async accounts() {
		const index = await this.readIndex();
		const activeId = this.effectiveSelected(index);
		return index.accounts.map((entry) => ({
			accountId: entry.accountId,
			uid: entry.uid,
			...entry.nickname === void 0 ? {} : { nickname: entry.nickname },
			source: entry.source,
			active: activeId !== void 0 && activeId === entry.accountId,
			issuedAtMs: entry.issuedAtMs,
			...entry.expiresAtMs === void 0 ? {} : { expiresAtMs: entry.expiresAtMs },
			...entry.lastRefreshAtMs === void 0 ? {} : { lastRefreshAtMs: entry.lastRefreshAtMs }
		}));
	}
	selectAccount(accountId) {
		this.selected = normalizeId(accountId);
	}
	selectedAccountId() {
		return this.selected;
	}
	/** Borrow an account for one request without touching the persisted choice. */
	setActiveOverride(accountId) {
		this.override = normalizeId(accountId);
	}
	async resolve() {
		const index = await this.readIndex();
		if (index.accounts.length === 0) throw new DoubaoNotSignedInError();
		const chosen = this.effectiveSelected();
		const vaultFailure = {};
		const attempt = async (accountId) => {
			try {
				return await this.requireCredential(accountId);
			} catch (error) {
				if (!(error instanceof DoubaoVaultError)) throw error;
				vaultFailure.error ??= error;
				return;
			}
		};
		if (chosen !== void 0) {
			const found = await attempt(chosen);
			if (found) return found;
		}
		const ordered = chosen === void 0 ? index.accounts : [index.accounts.find((a) => a.accountId === chosen), ...index.accounts].filter((a) => a !== void 0);
		for (const entry of ordered) {
			const credential = await attempt(entry.accountId);
			if (credential && hasCoreAuthCookies(credential.cookies)) return credential;
		}
		const first = await attempt(index.accounts[0].accountId);
		if (first) return first;
		if (vaultFailure.error !== void 0) throw vaultFailure.error;
		throw new DoubaoNotSignedInError();
	}
	/**
	* Strictly load one stored credential, classifying each failure with an
	* actionable Chinese message: missing file (ENOENT), DPAPI/cipher failure,
	* corrupt JSON, or missing critical login cookies (`sessionid` / `sid_guard`).
	*/
	async requireCredential(accountId) {
		let payload;
		try {
			payload = await readFile(this.fileFor(accountId), "utf8");
		} catch (error) {
			if (error?.code === "ENOENT") throw new DoubaoVaultError("CREDENTIAL_NOT_FOUND", VAULT_ERROR_MESSAGES.credentialNotFound, {
				accountId,
				cause: error
			});
			throw error;
		}
		let plain;
		try {
			plain = await this.cipher.unprotect(payload);
		} catch (error) {
			throw new DoubaoVaultError("CREDENTIAL_DECRYPT_FAILED", VAULT_ERROR_MESSAGES.credentialDecryptFailed, {
				accountId,
				cause: error
			});
		}
		let parsed;
		try {
			parsed = JSON.parse(plain);
		} catch (error) {
			throw new DoubaoVaultError("CREDENTIAL_CORRUPT", VAULT_ERROR_MESSAGES.credentialCorrupt, {
				accountId,
				cause: error
			});
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new DoubaoVaultError("CREDENTIAL_CORRUPT", VAULT_ERROR_MESSAGES.credentialCorrupt, { accountId });
		let credential;
		try {
			credential = normalizeCredential(parsed);
		} catch (error) {
			throw new DoubaoVaultError("CREDENTIAL_CORRUPT", VAULT_ERROR_MESSAGES.credentialCorrupt, {
				accountId,
				cause: error
			});
		}
		if (!hasLoginCookies(credential.cookies)) throw new DoubaoVaultError("CREDENTIAL_MISSING_COOKIES", VAULT_ERROR_MESSAGES.credentialMissingCookies, { accountId });
		return credential;
	}
	/** Lenient variant for best-effort paths; `requireCredential` exposes the readable failure. */
	async credentialFor(accountId) {
		try {
			return await this.requireCredential(accountId);
		} catch {
			return;
		}
	}
	/**
	* Read-through under a per-account serial lock. An optional `renew` hook may
	* return fresh Set-Cookie values for a near-expiry credential; the lock makes
	* concurrent callers share one renewal instead of stampeding the upstream.
	*/
	async credentialForUse(accountId) {
		const slot = this.renewals.get(accountId) ?? { queue: Promise.resolve() };
		this.renewals.set(accountId, slot);
		const run = slot.queue.then(async () => {
			const credential = await this.credentialFor(accountId);
			if (!credential || !slot.renew) return credential;
			if (!(credential.expiresAtMs !== void 0 && credential.expiresAtMs - this.now() < 3e5)) return credential;
			const setCookies = await slot.renew(credential);
			if (setCookies && setCookies.length > 0) await this.applySetCookies(accountId, setCookies);
			return this.credentialFor(accountId);
		});
		slot.queue = run.catch(() => void 0);
		return run;
	}
	/** Register/replace the optional renewal hook for one account. */
	setRenewer(accountId, renew) {
		const slot = this.renewals.get(accountId) ?? { queue: Promise.resolve() };
		slot.renew = renew;
		this.renewals.set(accountId, slot);
	}
	async saveCredential(credential) {
		const normalized = normalizeCredential(credential);
		const index = await this.readIndex();
		const entry = toIndexEntry(normalized);
		const at = index.accounts.findIndex((a) => a.accountId === normalized.accountId);
		if (at >= 0) index.accounts[at] = entry;
		else index.accounts.push(entry);
		const sealed = await this.cipher.protect(JSON.stringify(normalized));
		await atomicWrite(this.fileFor(normalized.accountId), sealed);
		await this.writeIndex(index);
		return {
			accountId: entry.accountId,
			uid: entry.uid,
			...entry.nickname === void 0 ? {} : { nickname: entry.nickname },
			source: entry.source,
			active: this.effectiveSelected(index) === entry.accountId,
			issuedAtMs: entry.issuedAtMs,
			...entry.expiresAtMs === void 0 ? {} : { expiresAtMs: entry.expiresAtMs },
			...entry.lastRefreshAtMs === void 0 ? {} : { lastRefreshAtMs: entry.lastRefreshAtMs }
		};
	}
	/** Persist profile fields (nickname / expiry) fetched from the account endpoint. */
	async updateProfile(accountId, profile) {
		const credential = await this.credentialFor(accountId);
		if (!credential) return void 0;
		const updated = {
			...credential,
			...profile.uid ? { uid: profile.uid } : {},
			...profile.nickname !== void 0 && profile.nickname !== "" ? { nickname: profile.nickname } : {},
			...profile.expiresAtMs !== void 0 ? { expiresAtMs: profile.expiresAtMs } : {}
		};
		const sealed = await this.cipher.protect(JSON.stringify(updated));
		await atomicWrite(this.fileFor(accountId), sealed);
		const index = await this.readIndex();
		const at = index.accounts.findIndex((a) => a.accountId === accountId);
		if (at >= 0) {
			index.accounts[at] = {
				...index.accounts[at],
				...toIndexEntry(updated)
			};
			await this.writeIndex(index);
		}
		return (await this.accounts()).find((a) => a.accountId === accountId);
	}
	/** Merge upstream Set-Cookie values into the sealed credential atomically. */
	async applySetCookies(accountId, setCookies) {
		const credential = await this.credentialFor(accountId);
		if (!credential) return;
		const cookies = { ...credential.cookies };
		for (const line of setCookies) {
			if (typeof line !== "string" || line.trim() === "") continue;
			const first = line.split(";", 1)[0];
			const eq = first.indexOf("=");
			if (eq <= 0) continue;
			const name = first.slice(0, eq).trim();
			const value = first.slice(eq + 1).trim();
			if (name === "") continue;
			if (/max-age\s*=\s*0/iu.test(line) || value === "") delete cookies[name];
			else cookies[name] = value;
		}
		const sidExpiry = parseSidGuardExpiry(cookies.sid_guard);
		const updated = {
			...credential,
			cookies,
			cookieHeader: formatCookieHeader(cookies),
			...sidExpiry === void 0 ? {} : { expiresAtMs: sidExpiry },
			lastRefreshAtMs: this.now()
		};
		const sealed = await this.cipher.protect(JSON.stringify(updated));
		await atomicWrite(this.fileFor(accountId), sealed);
		const index = await this.readIndex();
		const at = index.accounts.findIndex((a) => a.accountId === accountId);
		if (at >= 0) {
			index.accounts[at] = {
				...index.accounts[at],
				...toIndexEntry(updated)
			};
			await this.writeIndex(index);
		}
	}
	async removeAccount(accountId) {
		const index = await this.readIndex();
		const at = index.accounts.findIndex((a) => a.accountId === accountId);
		await unlink(this.fileFor(accountId)).catch(() => void 0);
		if (at < 0) return false;
		index.accounts.splice(at, 1);
		await this.writeIndex(index);
		if (this.selected === accountId) this.selected = void 0;
		if (this.override === accountId) this.override = void 0;
		return true;
	}
	/**
	* Remove ONLY this plugin's vault contents. Never touches any path outside
	* `<vaultDir>`; the guard refuses a directory not named `.doubao-vault`.
	*/
	async logout() {
		const base = this.vaultDir.replace(/[\\/]+$/, "");
		if (!base.endsWith(".doubao-vault") && !this.explicitVaultDir) return { removed: [] };
		const removed = (await this.readIndex()).accounts.map((a) => a.accountId);
		let names = [];
		try {
			names = await readdir(base);
		} catch {
			names = [];
		}
		for (const name of names) {
			if (name !== "index.json" && !/^[0-9a-f]{24}\.dpapi$/iu.test(name)) continue;
			await rm(join(base, name), { force: true });
		}
		this.cache = {
			version: 1,
			accounts: []
		};
		this.selected = void 0;
		this.override = void 0;
		return { removed };
	}
	async status() {
		const index = await this.readIndex();
		const active = this.effectiveSelected() ?? (index.accounts.length > 0 ? index.accounts[0].accountId : void 0);
		return {
			loggedIn: index.accounts.length > 0,
			accountCount: index.accounts.length,
			...active === void 0 ? {} : { activeAccountId: active },
			vaultDir: this.vaultDir
		};
	}
};
function normalizeId(value) {
	if (typeof value !== "string" || value.trim() === "") return void 0;
	return value.trim();
}
function isIndexEntry(value) {
	if (typeof value !== "object" || value === null) return false;
	const entry = value;
	return typeof entry.accountId === "string" && typeof entry.uid === "string" && typeof entry.source === "string" && VALID_SOURCES.has(entry.source) && typeof entry.issuedAtMs === "number";
}
function toIndexEntry(c) {
	return {
		accountId: c.accountId,
		uid: c.uid,
		...c.nickname === void 0 ? {} : { nickname: c.nickname },
		source: c.source,
		issuedAtMs: c.issuedAtMs,
		...c.expiresAtMs === void 0 ? {} : { expiresAtMs: c.expiresAtMs },
		...c.lastRefreshAtMs === void 0 ? {} : { lastRefreshAtMs: c.lastRefreshAtMs },
		provenance: c.provenance
	};
}
function normalizeCredential(value) {
	const cookies = value.cookies && typeof value.cookies === "object" ? { ...value.cookies } : splitCookiePairs(value.cookieHeader ?? "");
	const source = typeof value.source === "string" && VALID_SOURCES.has(value.source) ? value.source : "import";
	const uid = typeof value.uid === "string" ? value.uid : "";
	return {
		accountId: typeof value.accountId === "string" && value.accountId !== "" ? value.accountId : doubaoAccountId(uid),
		uid,
		...typeof value.nickname === "string" ? { nickname: value.nickname } : {},
		source,
		cookies,
		cookieHeader: typeof value.cookieHeader === "string" && value.cookieHeader !== "" ? value.cookieHeader : formatCookieHeader(cookies),
		...isFingerprint(value.fingerprint) ? { fingerprint: value.fingerprint } : {},
		issuedAtMs: typeof value.issuedAtMs === "number" && Number.isFinite(value.issuedAtMs) ? value.issuedAtMs : Date.now(),
		...typeof value.expiresAtMs === "number" ? { expiresAtMs: value.expiresAtMs } : {},
		...typeof value.lastRefreshAtMs === "number" ? { lastRefreshAtMs: value.lastRefreshAtMs } : {},
		provenance: typeof value.provenance === "string" ? value.provenance : "unknown"
	};
}
function isFingerprint(value) {
	if (typeof value !== "object" || value === null) return false;
	const fp = value;
	return typeof fp.userAgent === "string" && typeof fp.referer === "string" && typeof fp.query === "object" && fp.query !== null;
}
export { REQUIRED_COOKIES as a, createInMemoryCipher as c, formatCookieHeader as d, hasCoreAuthCookies as f, parseSidGuardExpiry as g, parseCookiePairs as h, DoubaoVaultError as i, defaultVaultDir as l, parseCookieHeader as m, DoubaoCredentialStore as n, VAULT_ERROR_MESSAGES as o, hasLoginCookies as p, DoubaoNotSignedInError as r, createDpapiCipher as s, CORE_AUTH_COOKIES as t, doubaoAccountId as u };
