#!/usr/bin/env node
import { v as PLUGIN_ID } from "./constants-BDpqRvK1.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { rm, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
// src/bin.ts
/**
* Standalone diagnostics CLI for the Doubao bundle.
*
* Subcommands: doctor | status | logout [--json] [--confirm].
* Mirrors dsh-connect-workbuddy's `lib/bin.js` discipline: `doctor` and
* `status` never issue an inference request and never spend credit, and
* `logout` is a dry-run unless `--confirm` is given and only ever touches this
* plugin's own `.doubao-vault/` directory.
*
* Local modules written by the parallel feature agents are loaded dynamically
* and defensively, so this CLI keeps working before those files land and stays
* free of any pi-ai import.
*/
/** Version of the `doctor --json` / `status --json` document. */
const JSON_SCHEMA_VERSION = 1;
/** Directory this plugin owns. `logout` never deletes anything outside it. */
const DOUBAO_VAULT_DIRNAME = ".doubao-vault";
/** Route paths reported by `doctor` as configured on the Host. */
const DOUBAO_ROUTE_PATHS = [
	"/plugins/dsh-connect-doubao/usage",
	"/plugins/dsh-connect-doubao/account-credits",
	"/plugins/dsh-connect-doubao/accounts/refresh",
	"/plugins/dsh-connect-doubao/models/refresh",
	"/plugins/dsh-connect-doubao/models/multipliers",
	"/plugins/dsh-connect-doubao/probe",
	"/plugins/dsh-connect-doubao/tps",
	"/plugins/dsh-connect-doubao/pool",
	"/plugins/dsh-connect-doubao/__save",
	"/plugins/dsh-connect-doubao/oauth",
	"/plugins/dsh-connect-doubao/transfer"
];
/** Redact token-like strings from an unexpected diagnostic message. */
function safeMessage(error) {
	return (error instanceof Error ? error.message : String(error)).replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[redacted token]").replace(/(\b(?:code|token|refresh_token|access_token|sessionid|cookie)=)[^&\s]+/giu, "$1[redacted]");
}
async function present(path) {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}
/**
* Load this plugin's real credential store. It only ever reads `.doubao-vault/`;
* a missing or broken store degrades to an empty account list, never a crash.
*/
async function loadStore(vaultDir) {
	try {
		const auth = await import("./auth-W7aanz2e.js");
		if (typeof auth.DoubaoCredentialStore !== "function") return void 0;
		return new auth.DoubaoCredentialStore({ vaultDir });
	} catch {
		return;
	}
}
async function safeAccounts(store) {
	if (!store) return [];
	try {
		const accounts = await store.accounts();
		return Array.isArray(accounts) ? accounts : [];
	} catch {
		return [];
	}
}
function defaultDeps(vaultDir) {
	return {
		doctor: async () => {
			const vaultPresent = await present(vaultDir);
			const accountCount = (await safeAccounts(await loadStore(vaultDir))).length;
			return {
				schemaVersion: 1,
				package: PLUGIN_ID,
				version: "1.0.0",
				installed: true,
				vault: {
					path: vaultDir,
					present: vaultPresent
				},
				credentials: {
					complete: vaultPresent && accountCount > 0,
					count: accountCount
				},
				accounts: accountCount,
				routes: [...DOUBAO_ROUTE_PATHS],
				hints: [...vaultPresent ? [] : [`No ${DOUBAO_VAULT_DIRNAME} directory at ${vaultDir}; doctor is read-only and never spends credit.`], ...accountCount > 0 ? [] : ["No signed-in account found; doctor never spends credit, so nothing was inferred."]]
			};
		},
		status: async () => {
			const vaultPresent = await present(vaultDir);
			const accounts = await safeAccounts(await loadStore(vaultDir));
			const accountCount = accounts.length;
			const activeAccountId = accounts.find((a) => a.active === true && typeof a.accountId === "string")?.accountId;
			return {
				schemaVersion: 1,
				package: PLUGIN_ID,
				loggedIn: vaultPresent && accountCount > 0,
				accountCount,
				...activeAccountId === void 0 ? {} : { activeAccountId },
				vaultPresent,
				hints: vaultPresent && accountCount > 0 ? [] : ["Sign in once through the plugin card, then run status again."]
			};
		},
		logout: async (confirm) => {
			const removed = [];
			if (confirm && await present(vaultDir)) {
				await rm(vaultDir, {
					recursive: true,
					force: true
				});
				removed.push(vaultDir);
			}
			return {
				dryRun: !confirm,
				confirmed: confirm,
				target: vaultDir,
				removed
			};
		}
	};
}
function printHelp() {
	process.stdout.write([
		`Usage: ${PLUGIN_ID} <doctor|status|logout> [--json] [--confirm]`,
		"",
		"  doctor    secret-free vault / credential / account / route diagnostics (no inference, no credit)",
		"  status    sign-in state and account summary",
		"  logout    dry-run by default; --confirm removes only this plugin's .doubao-vault/",
		"  --json    emit one secret-free JSON document (doctor/status only)",
		""
	].join("\n"));
}
function printJson(value) {
	process.stdout.write(`${JSON.stringify(value)}\n`);
}
function formatDoctor(report) {
	return [
		`Doubao Connect ${report.version} on ${process.version}`,
		`Vault: ${report.vault.present ? "present" : "missing"} (${report.vault.path})`,
		`Credential complete: ${report.credentials.complete} (${report.credentials.count} local)`,
		`Accounts: ${report.accounts}`,
		`Routes: ${report.routes.length} configured`,
		...report.hints.map((hint) => `Hint: ${hint}`),
		""
	];
}
function formatStatus(report) {
	return [
		`Sign-in: ${report.loggedIn ? "signed in" : "signed out"}`,
		`Local accounts: ${report.accountCount}`,
		...report.activeAccountId === void 0 ? [] : [`Active account: ${report.activeAccountId}`],
		`Vault: ${report.vaultPresent ? "present" : "missing"}`,
		...report.hints.map((hint) => `Hint: ${hint}`),
		""
	];
}
/** Execute one boot-free command. Returns the process exit code. */
async function run(argv, deps = {}) {
	if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
		printHelp();
		return 0;
	}
	const [action, ...flags] = argv;
	if (action !== "doctor" && action !== "status" && action !== "logout") {
		process.stderr.write(`${PLUGIN_ID}: expected doctor, status, or logout; got ${JSON.stringify(action)}\n`);
		return 1;
	}
	const jsonOutput = flags.includes("--json");
	const confirm = flags.includes("--confirm");
	const allowed = action === "logout" ? ["--confirm"] : ["--json"];
	if (flags.filter((flag) => !allowed.includes(flag)).length > 0 || action === "logout" && jsonOutput) {
		process.stderr.write(`${PLUGIN_ID}: invalid options for ${action}: ${flags.join(" ")}\n`);
		return 1;
	}
	const dshHome = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : join(homedir(), ".dsh");
	const resolved = {
		...defaultDeps(deps.vaultDir ?? join(dshHome, ".doubao-vault")),
		...deps
	};
	try {
		switch (action) {
			case "doctor": {
				const report = await resolved.doctor();
				if (jsonOutput) printJson(report);
				else process.stdout.write(formatDoctor(report).join("\n"));
				return 0;
			}
			case "status": {
				const report = await resolved.status();
				if (jsonOutput) printJson(report);
				else process.stdout.write(formatStatus(report).join("\n"));
				return deps.status === void 0 ? 0 : report.loggedIn ? 0 : 1;
			}
			case "logout": {
				const report = await resolved.logout(confirm);
				process.stdout.write(report.dryRun ? `${PLUGIN_ID}: dry-run — would remove ${report.target} (pass --confirm to actually remove it); external files are untouched\n` : `${PLUGIN_ID}: removed ${report.removed.length ? report.removed.join(", ") : "nothing"} at ${report.target}; external files are untouched\n`);
				return 0;
			}
		}
	} catch (error) {
		process.stderr.write(`${PLUGIN_ID}: ${action} failed: ${safeMessage(error)}\n`);
		return 1;
	}
}
/**
* Synchronous compatibility shim retained for early callers. Only the trivial
* informational forms are answered here; real commands go through `run`.
*/
function main(argv = []) {
	if (argv.includes("--version") || argv.includes("-v")) return "1.0.0";
	if (argv.length === 0) return PLUGIN_ID;
	return PLUGIN_ID;
}
if (process.argv[1] !== void 0 && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) process.exitCode = await run(process.argv.slice(2));
export { DOUBAO_ROUTE_PATHS, DOUBAO_VAULT_DIRNAME, JSON_SCHEMA_VERSION, main, run, safeMessage };
