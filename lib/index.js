import { _ as DOUBAO_WRITE_HEADER, a as DOUBAO_MULTIPLIERS_REFRESH_PATH, c as DOUBAO_PROBE_PATH, d as DOUBAO_SAVE_PATH, f as DOUBAO_SETTINGS_NS, g as DOUBAO_USAGE_PATH, h as DOUBAO_TRANSFER_PATH, i as DOUBAO_MODELS_REFRESH_PATH, l as DOUBAO_PROVIDER, m as DOUBAO_TPS_PATH, n as DOUBAO_ACCOUNT_CREDITS_PATH, o as DOUBAO_OAUTH_PATH, p as DOUBAO_STREAM_IDLE_TIMEOUT_MS, r as DOUBAO_CREDIT_HEADER, s as DOUBAO_POOL_PATH, t as DOUBAO_ACCOUNTS_REFRESH_PATH, u as DOUBAO_PROVIDER_DISPLAY_NAME, v as PLUGIN_ID } from "./constants-BDpqRvK1.js";
import { a as REQUIRED_COOKIES, c as createInMemoryCipher, d as formatCookieHeader, f as hasCoreAuthCookies, g as parseSidGuardExpiry, h as parseCookiePairs, i as DoubaoVaultError, l as defaultVaultDir, m as parseCookieHeader, n as DoubaoCredentialStore, o as VAULT_ERROR_MESSAGES, p as hasLoginCookies, r as DoubaoNotSignedInError, s as createDpapiCipher, t as CORE_AUTH_COOKIES, u as doubaoAccountId } from "./auth-DZaYg4h4.js";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import z from "@deepseek-ai/schemastery";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
// src/config.ts
/**
* Mirrors dsh-connect-workbuddy's volatile pattern exactly. A volatile field is
* a live `{ get(): T }` reference on schemastery >= the 0.1.7 line and an
* identity no-op on older lines; `asVolatile` degrades gracefully.
*/
function asVolatile(schema) {
	const volatileSchema = schema;
	if (typeof volatileSchema?.volatile === "function") return volatileSchema.volatile();
	return schema;
}
/** Peel the single volatile layer a caller reads. */
function unwrapVolatile(value) {
	if (value !== null && typeof value === "object" && "get" in value && typeof value.get === "function") return value.get();
	return value;
}
/** The namespace the HOST actually serves this plugin under. */
function settingsNamespaceOf(ctx) {
	const id = ctx?.fiber?.entry?.options?.id;
	return typeof id === "string" && id !== "" ? id : DOUBAO_SETTINGS_NS;
}
const doubaoModelConfig = z.object({
	id: z.string().required(),
	name: z.string().required(),
	modelItemKey: z.string().default(""),
	contextWindow: z.number().step(1).min(1).default(128e3),
	maxTokens: z.number().step(1).min(1).default(32e3),
	creditMultiplier: z.number().min(0)
});
const doubaoPoolConfig = z.object({
	enabled: z.boolean().default(false),
	memberAccountIds: z.array(z.string()).default([]),
	orderAccountIds: z.array(z.string()).default([]),
	targetModelId: z.string().default(""),
	creditFloor: z.number().min(0).default(0),
	probeInputTokens: z.number().step(1).min(0).default(0),
	autoRefreshMultipliers: z.boolean().default(true),
	multiplierRefreshHours: z.number().step(1).min(1).default(6)
});
const Config = z.object({
	enabled: asVolatile(z.boolean().default(true)),
	accountId: asVolatile(z.string().default("")),
	lastCatalog: asVolatile(z.array(doubaoModelConfig).default([])),
	enabledModelIds: asVolatile(z.array(z.string()).default([])),
	imageModelIds: asVolatile(z.array(z.string()).default([])),
	imageSelectionExplicit: asVolatile(z.boolean().default(false)),
	offModelIds: asVolatile(z.array(z.string()).default([])),
	contextBudgets: asVolatile(z.dict(z.number().step(1).min(1)).default({})),
	defaultThinkingEfforts: asVolatile(z.dict(z.string()).default({})),
	pool: asVolatile(doubaoPoolConfig.default({})),
	imageToolEnabled: asVolatile(z.boolean().default(false)),
	webSearch: asVolatile(z.object({
		enabled: z.boolean().default(false),
		agentic: z.boolean().default(false),
		maxContentChars: z.number().step(1).min(0).default(3e4)
	}).default({})),
	sidebarPanel: asVolatile(z.boolean().default(false)),
	creditPosition: asVolatile(z.union([z.const("composer"), z.const("stats")]).default("composer")),
	showCreditsInMainUi: asVolatile(z.boolean().default(true)),
	pollIntervalMs: asVolatile(z.number().step(1).min(1e3).default(3e5)),
	autoRefreshMultipliers: asVolatile(z.boolean().default(true)),
	multiplierRefreshHours: asVolatile(z.number().step(1).min(1).default(6)),
	dropForeignThinking: asVolatile(z.boolean().default(false)),
	dropAllThinking: asVolatile(z.boolean().default(false)),
	sessionConversationId: asVolatile(z.boolean().default(false)),
	localProxy: asVolatile(z.object({
		enabled: z.boolean().default(false),
		host: z.string().default("127.0.0.1"),
		port: z.number().step(1).min(1).max(65535).default(18765),
		allowLan: z.boolean().default(false)
	}).default({})),
	trustedHosts: asVolatile(z.array(z.string()).default([]))
});
// src/tool-recovery.ts
/**
* Text-bridge tool protocol + fenced-span-safe stream recovery.
*
* Doubao's upstream has no native OpenAI function calling on this path, so
* tools are declared in the system prompt and the model emits a marker block:
*
*   <<<DSH_TOOL_CALL>>>{"name":"...","arguments":{...}}<<<END_DSH_TOOL_CALL>>>
*
* `ignoredSpans` marks markdown code fences / inline code so example markers
* in documentation are NEVER mistaken for real calls. The stream class buffers
* partial markers, passes all non-marker text through as `delta.content`, and
* emits structured `tool_calls` only for a fully closed block whose name is
* declared (with a single-edit spelling correction).
*/
const TOOL_CALL_OPEN = "<<<DSH_TOOL_CALL>>>";
const TOOL_CALL_CLOSE = "<<<END_DSH_TOOL_CALL>>>";
const TOOL_OPEN_PATTERN = /<{2,6}\s*DSH_TOOL_CALL\s*>{2,6}/i;
const TOOL_CLOSE_PATTERN = /<{2,6}\s*END_DSH_TOOL_CALL\s*>{2,6}/i;
/** Character budget for rendering tool schemas. */
const TOOL_PROMPT_BUDGET = 8e4;
const NEAR_NAME_MIN_LENGTH = 4;
/** Whether a tool id looks like a bulky MCP tool (its schema needs pruning). */
function isMcpTool(name) {
	return /^mcp__/i.test(name);
}
function toolName(tool) {
	return tool.function?.name ?? tool.name ?? "";
}
function toolDescription(tool) {
	return tool.function?.description ?? tool.description ?? "";
}
function toolParameters(tool) {
	return tool.function?.parameters ?? tool.parameters;
}
/**
* Render OpenAI-style tool definitions into a compact, explicit contract for
* the system prompt. Built-in tools keep their full schema; oversized MCP
* schemas are reduced to name + description + top-level parameter names under
* the shared budget.
*/
function buildToolSystemPrompt(tools, options) {
	if (options?.toolChoice === "none") return "";
	const usable = tools.filter((tool) => tool.type === "function" || toolName(tool));
	if (usable.length === 0) return "";
	const parallelNote = options?.parallelToolCalls === false ? "一次最多调用 1 个工具。" : "需要时可在 tool_calls 数组中一次提出多个调用。";
	const choiceNote = options?.toolChoice === "required" ? "本轮必须调用至少一个工具，不要直接口头回复。" : "无需调用工具时，直接输出正常回复正文，不要包成 JSON。";
	const header = `你在一次本地 Agent API 调用中扮演助手。下方所有工具均由调用方在用户本机真实执行——你可以直接调用工具读写本机文件、查日志、执行命令，绝对不要声称「无法访问用户本机磁盘/文件」。
所有本地文件读写、命令执行与插件检查必须通过调用下方工具完成，禁止尝试云端沙箱、禁止编造执行结果；工具返回的结果就是唯一事实来源。
需要调用工具时，只输出一个完整 JSON 对象（不加 Markdown 围栏、不加前后解释）：
{"content":"","tool_calls":[{"name":"<tool_name>","arguments":{...}}]}
（也兼容 ${TOOL_CALL_OPEN}{"name":"<tool_name>","arguments":{...}}${TOOL_CALL_CLOSE} 块格式。）\n工具名与参数必须严格匹配下方定义。多步续跑：收到【工具执行结果】后，如果任务尚未完成（例如结果含 nextOffset、未找到目标项、或仅完成第一步），请直接继续输出下一个 tool_calls JSON 推进下一步，不要中途停下来反问用户。${parallelNote}${choiceNote}\nAvailable tools:
`;
	const renders = [];
	for (const tool of usable) {
		const name = toolName(tool);
		if (!name) continue;
		const rawDescription = toolDescription(tool) || "(no description)";
		const shortDescription = rawDescription.length > 60 ? `${rawDescription.slice(0, 60)}…` : rawDescription;
		const params = toolParameters(tool);
		const argNames = compactParamNames(params).replace(/^\[|\]$/g, "");
		const full = `- ${name}: ${rawDescription}\n  parameters: ${JSON.stringify(params ?? {})}\n`;
		const compact = `- ${name}: ${shortDescription}\n  arguments: [${argNames}]\n`;
		const minimal = `- ${name}(${argNames}): ${shortDescription}\n`;
		renders.push({
			name,
			full,
			compact,
			minimal,
			isMcp: isMcpTool(name)
		});
	}
	const budget = TOOL_PROMPT_BUDGET - header.length;
	const joined = (entries) => entries.join("");
	const preferred = renders.map((r) => r.isMcp ? r.compact : r.full);
	if (joined(preferred).length <= budget) return header + joined(preferred);
	const compacts = renders.map((r) => r.compact);
	const base = joined(compacts).length <= budget ? compacts.slice() : renders.map((r) => r.minimal);
	if (joined(base).length > budget) {
		const text = joined(renders.map((r) => {
			const args = compactParamNamesArg(r.minimal);
			const parts = args === "" ? [] : args.split(",").map((s) => s.trim()).filter(Boolean);
			const shown = parts.slice(0, 6).join(",");
			const tail = parts.length > 6 ? `,+${parts.length - 6}` : "";
			return `- ${r.name}${shown !== "" ? `(${shown}${tail})` : ""}\n`;
		}));
		if (text.length <= budget) return header + text;
		return header + renders.map((r) => r.name).join(", ");
	}
	let used = joined(base).length;
	const upgraded = base.slice();
	for (let i = 0; i < renders.length && used < budget; i += 1) {
		const r = renders[i];
		if (r.isMcp) continue;
		const delta = r.full.length - upgraded[i].length;
		if (delta <= 0 || used + delta > budget) continue;
		upgraded[i] = r.full;
		used += delta;
	}
	return header + joined(upgraded);
}
/** Extract the `(args)` portion from a minimal line, for the names-only fallback. */
function compactParamNamesArg(minimal) {
	const match = /^\- [^(]+\(([^)]*)\)/.exec(minimal);
	return match ? match[1] : "";
}
function compactParamNames(params) {
	const record = params !== null && typeof params === "object" ? params : {};
	const properties = record.properties !== null && typeof record.properties === "object" ? Object.keys(record.properties) : [];
	return properties.length ? `[${properties.join(", ")}]` : "{}";
}
const FENCE_MARKERS = ["```", "~~~"];
/**
* Single-pass scan of markdown code fences (```` ``` ```` / `~~~`) and inline
* backtick spans. Open spans run to end-of-text (a closer may still be in
* flight). Semantics mirror the reference: fences only count at line start.
*/
function ignoredSpans(text) {
	const spans = [];
	let i = 0;
	let fence;
	let fenceStart = 0;
	while (i < text.length) {
		const atLineStart = i === 0 || text.charAt(i - 1) === "\n";
		if (fence !== void 0) {
			if (atLineStart && text.startsWith(fence, i)) {
				const lineEnd = text.indexOf("\n", i);
				const end = lineEnd === -1 ? text.length : lineEnd + 1;
				spans.push({
					start: fenceStart,
					end,
					open: false
				});
				fence = void 0;
				i = end;
				continue;
			}
			i += 1;
			continue;
		}
		if (atLineStart) {
			const marker = FENCE_MARKERS.find((candidate) => text.startsWith(candidate, i));
			if (marker !== void 0) {
				fence = marker;
				fenceStart = i;
				i += marker.length;
				continue;
			}
		}
		if (text.charAt(i) === "`") {
			const end = codeSpanEnd(text, i);
			if (end === -1) {
				spans.push({
					start: i,
					end: text.length,
					open: true
				});
				break;
			}
			spans.push({
				start: i,
				end,
				open: false
			});
			i = end;
			continue;
		}
		i += 1;
	}
	if (fence !== void 0) spans.push({
		start: fenceStart,
		end: text.length,
		open: true
	});
	return spans;
}
function codeSpanEnd(text, start) {
	let ticks = 0;
	let i = start;
	while (i < text.length && text.charAt(i) === "`") {
		ticks += 1;
		i += 1;
	}
	if (ticks === 0 || ticks >= 3) return -1;
	let end = i;
	while (end < text.length) {
		if (text.charAt(end) !== "`") {
			end += 1;
			continue;
		}
		let run = 0;
		while (end + run < text.length && text.charAt(end + run) === "`") run += 1;
		if (run === ticks) return end + run;
		end += run;
	}
	return -1;
}
function positionIgnored(spans, position) {
	return spans.some((span) => position >= span.start && position < span.end);
}
/** True when `a` and `b` differ by at most one edit (insert/delete/substitute). */
function withinOneEdit(a, b) {
	if (a === b) return true;
	const [short, long] = a.length <= b.length ? [a, b] : [b, a];
	if (long.length - short.length > 1) return false;
	let i = 0;
	while (i < short.length && short[i] === long[i]) i += 1;
	if (short.length === long.length) return short.slice(i + 1) === long.slice(i + 1);
	return long.slice(i + 1) === short.slice(i);
}
function nearMissNameFor(written, declaredNames) {
	if (declaredNames.has(written) || written.length < NEAR_NAME_MIN_LENGTH) return void 0;
	let fit;
	for (const candidate of declaredNames) {
		if (candidate.length < NEAR_NAME_MIN_LENGTH) continue;
		if (!withinOneEdit(written, candidate)) continue;
		if (fit !== void 0) return void 0;
		fit = candidate;
	}
	return fit;
}
/**
* Incremental consumer for tool-marker text. Feed chunks with `push`, drain
* emitted output with `drain`, then `finish`. Only fully closed, declared
* tool blocks become calls; everything else is plain content.
*/
var ToolRecoveryStream = class {
	declaredNames;
	pending = "";
	out = [];
	counter = 0;
	constructor(declaredNames) {
		this.declaredNames = declaredNames;
	}
	declared() {
		return new Set(this.declaredNames);
	}
	/** Feed a new text fragment. */
	push(fragment) {
		if (!fragment) return;
		this.pending += fragment;
		this.consume(false);
	}
	/** Drain accumulated output chunks (idempotent between pushes). */
	drain() {
		const result = this.out;
		this.out = [];
		return result;
	}
	/** Flush any remaining plain text at end of stream. */
	finish() {
		this.consume(true);
		if (this.pending) {
			this.out.push({ content: this.pending });
			this.pending = "";
		}
		return this.drain();
	}
	consume(flush) {
		for (;;) {
			const spans = ignoredSpans(this.pending);
			const open = findFirstOpener(this.pending, spans);
			if (!open) break;
			const shift = open.start;
			if (shift > 0) {
				this.out.push({ content: this.pending.slice(0, shift) });
				this.pending = this.pending.slice(shift);
			}
			const afterOpen = this.pending.slice(open.end - shift);
			const close = findCloseOutsideSpans(afterOpen);
			if (!close) {
				if (flush) {
					this.out.push({ content: this.pending });
					this.pending = "";
				}
				return;
			}
			const body = afterOpen.slice(0, close.index);
			this.pending = afterOpen.slice(close.index + close.length);
			const call = parseToolBody(body, this.declared());
			if (call) {
				this.counter += 1;
				this.out.push({
					tool_calls: [call],
					hasToolCalls: true
				});
			}
		}
	}
};
function findFirstOpener(text, spans) {
	TOOL_OPEN_PATTERN.lastIndex = 0;
	const match = TOOL_OPEN_PATTERN.exec(text);
	if (!match) return void 0;
	if (positionIgnored(spans, match.index)) return void 0;
	return {
		start: match.index,
		end: match.index + match[0].length
	};
}
function findCloseOutsideSpans(afterOpen) {
	const spans = ignoredSpans(afterOpen);
	TOOL_CLOSE_PATTERN.lastIndex = 0;
	const match = TOOL_CLOSE_PATTERN.exec(afterOpen);
	if (!match) return void 0;
	if (positionIgnored(spans, match.index)) return void 0;
	return {
		index: match.index,
		length: match[0].length
	};
}
function parseToolBody(body, declaredNames) {
	let parsed;
	try {
		parsed = JSON.parse(body.trim());
	} catch {
		return;
	}
	const record = parsed !== null && typeof parsed === "object" ? parsed : void 0;
	if (!record) return void 0;
	const written = typeof record.name === "string" ? record.name : "";
	if (!written) return void 0;
	const name = declaredNames.has(written) ? written : nearMissNameFor(written, declaredNames);
	if (!name) return void 0;
	const args = record.arguments !== void 0 ? record.arguments : record.args;
	const argumentsText = typeof args === "string" ? args : JSON.stringify(args ?? {});
	return {
		id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
		type: "function",
		function: {
			name,
			arguments: argumentsText
		}
	};
}
/** Convenience: recover all tool calls and plain text from a complete string. */
function recoverTools(text, declaredNames) {
	const stream = new ToolRecoveryStream(declaredNames);
	stream.push(text);
	return stream.finish();
}
/**
* Extract both optional companion `content` and OpenAI-style `toolCalls` from
* model text (JSON `{"content":"...","tool_calls":[...]}`, fenced JSON,
* truncated JSON, bare `{"name":...,"arguments":...}`, or `<<<DSH_TOOL_CALL>>>`).
*/
function extractToolResponseFromText(text, allowedToolNames) {
	const calls = [];
	let extractedContent = "";
	let idx = 1;
	const allowed = allowedToolNames === void 0 ? void 0 : new Set(allowedToolNames);
	const addCall = (name, args) => {
		if (typeof name !== "string" || name.trim() === "") return;
		if (allowed !== void 0 && !allowed.has(name)) return;
		const argumentsText = typeof args === "string" ? args : JSON.stringify(args ?? {});
		calls.push({
			id: `call_${idx}`,
			type: "function",
			function: {
				name,
				arguments: argumentsText
			}
		});
		idx += 1;
	};
	const recordOf = (value) => value !== null && typeof value === "object" ? value : void 0;
	/** Find the next balanced `{...}` after `from` (string/escape aware). */
	const nextObject = (source, from) => {
		const open = source.indexOf("{", from);
		if (open === -1) return void 0;
		let depth = 0;
		let inString = false;
		let escape = false;
		for (let p = open; p < source.length; p += 1) {
			const ch = source[p];
			if (escape) {
				escape = false;
				continue;
			}
			if (inString) {
				if (ch === "\\") {
					escape = true;
					continue;
				}
				if (ch === "\"") inString = false;
				continue;
			}
			if (ch === "\"") {
				inString = true;
				continue;
			}
			if (ch === "{") depth += 1;
			else if (ch === "}") {
				depth -= 1;
				if (depth === 0) try {
					return {
						open,
						json: JSON.parse(source.slice(open, p + 1)),
						end: p + 1
					};
				} catch {
					return {
						open,
						json: void 0,
						end: p + 1
					};
				}
			}
		}
		return {
			open,
			json: void 0,
			end: -1
		};
	};
	const source = text.replace(/```(?:json)?\s*/gi, "").replace(/```\s*/gi, "");
	let pos = 0;
	while (pos < source.length) {
		const found = nextObject(source, pos);
		if (found === void 0) break;
		if (found.end === -1) {
			pos = found.open + 1;
			continue;
		}
		const record = recordOf(found.json);
		if (record !== void 0) {
			if (Array.isArray(record.tool_calls)) {
				if (typeof record.content === "string" && record.content.trim() !== "" && extractedContent === "") extractedContent = record.content;
				for (const item of record.tool_calls) {
					const call = recordOf(item);
					if (call === void 0) continue;
					const fn = recordOf(call.function);
					addCall(call.name ?? fn?.name, call.arguments ?? fn?.arguments ?? call.args);
				}
			} else if (typeof record.name === "string") addCall(record.name, record.arguments ?? record.args);
			pos = found.end;
		} else pos = found.open + 1;
	}
	return {
		content: extractedContent,
		toolCalls: calls
	};
}
function extractToolCallsFromText(text, allowedToolNames) {
	return extractToolResponseFromText(text, allowedToolNames).toolCalls;
}
/**
* Exhaustion phrase. Matched anywhere in the text, then checked to be within
* `HEAD_LIMIT`. Covers the measured "免费额度已用完" and common variants.
*/
const EXHAUSTED_RE = /(?:免费)?(?:额度|积分|次数|credits?)\s*(?:已经?|已)?\s*(?:用完|用尽|耗尽|不足|超限|不够)/i;
/** Recovery phrase, checked within `RECOVER_ZONE`. */
const RECOVER_AT_WORD_RE = /(?:预计|恢复|重置|将于|下次|expect|recover|resume)/i;
/** Known beginnings of the wall text, used by the streaming prefix probe. */
const WALL_HEADS = Object.freeze([
	"近7天免费额度已用完",
	"近 7 天免费额度已用完",
	"当前免费额度已用完",
	"本周免费额度已用完",
	"免费额度已用完",
	"额度已用完"
]);
/** Detect a quota wall with BOTH conditions: exhaustion in the head, recovery nearby. */
function detectQuotaWall(text) {
	if (typeof text !== "string" || text.length === 0) return null;
	const exhausted = EXHAUSTED_RE.exec(text);
	if (exhausted === null || exhausted.index >= 40) return null;
	const recover = RECOVER_AT_WORD_RE.exec(text);
	if (recover === null || recover.index >= 120) return null;
	const resetsAt = resetAtOf(text);
	return resetsAt === void 0 ? {} : { resetsAt };
}
/**
* Parse a Beijing-time recovery phrase into unix seconds.
*
* Accepts `预计12月11日 19:57 恢复` and `预计 12-11 19:57 恢复`. If the parsed
* instant is already in the past for the current Beijing year, the next year
* is used. Returns `undefined` when anything is missing or out of range — it
* never fabricates a timestamp.
*
* @param text - text possibly containing the recovery phrase
* @param nowMs - reference instant in milliseconds (defaults to `Date.now()`)
*/
function resetAtOf(text, nowMs = Date.now()) {
	if (typeof text !== "string") return void 0;
	const mdMatch = /(\d{1,2})\s*月\s*(\d{1,2})\s*日?/.exec(text) ?? /(\d{1,2})\s*-\s*(\d{1,2})/.exec(text);
	if (mdMatch === null) return void 0;
	const month = Number(mdMatch[1]);
	const day = Number(mdMatch[2]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return void 0;
	const hmMatch = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(text);
	if (hmMatch === null) return void 0;
	const hour = Number(hmMatch[1]);
	const minute = Number(hmMatch[2]);
	if (hour > 23 || minute > 59) return void 0;
	const candidateSeconds = (year) => Math.floor(Date.UTC(year, month - 1, day, hour - 8, minute, 0) / 1e3);
	let year = new Date(nowMs + 288e5).getUTCFullYear();
	let seconds = candidateSeconds(year);
	if (seconds * 1e3 <= nowMs) seconds = candidateSeconds(year + 1);
	return Number.isFinite(seconds) ? seconds : void 0;
}
/**
* Streaming prefix probe. A reply is held only while its prefix could still
* become a wall; an ordinary reply is released on its very first character,
* so there is zero added latency for normal traffic.
*/
function probeQuotaWall(text) {
	if (typeof text !== "string" || text.length === 0) return {
		wall: false,
		hold: true
	};
	const prefix = text.slice(0, 200);
	const detection = detectQuotaWall(prefix);
	if (detection !== null) return detection.resetsAt === void 0 ? {
		wall: true,
		hold: false
	} : {
		wall: true,
		hold: false,
		resetsAt: detection.resetsAt
	};
	const trimmed = prefix.trimStart();
	for (const head of WALL_HEADS) if (head.startsWith(trimmed) || trimmed.startsWith(head)) return {
		wall: false,
		hold: true
	};
	return {
		wall: false,
		hold: false
	};
}
// src/errors.ts
/**
* Unified Doubao upstream error classification + full-text diagnostics redaction.
*
* Two JSON envelopes reach this module:
*   - `/alice/*` routes: top-level `{ error_code, error_msg }`.
*   - `/passport/*` routes: nested `{ data: { error_code: 13, description } }`,
*     whose outer `message` is the useless constant `"error"` — the inner
*     `description` must win.
*
* Pure functions only: no IO, no network, no module state.
*/
var DoubaoProviderError = class extends Error {
	status;
	code;
	signIn;
	resetsAt;
	isChallenge;
	subtype;
	constructor(message, options) {
		super(message);
		this.name = "DoubaoProviderError";
		this.status = options.status;
		this.code = options.code;
		if (options.signIn !== void 0) this.signIn = options.signIn;
		if (options.resetsAt !== void 0) this.resetsAt = options.resetsAt;
		if (options.isChallenge !== void 0) this.isChallenge = options.isChallenge;
		if (options.subtype !== void 0) this.subtype = options.subtype;
	}
};
function asRecord$5(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function firstString$4(...values) {
	for (const value of values) {
		if (typeof value === "string" && value !== "") return value;
		if (typeof value === "number" && Number.isFinite(value)) return String(value);
	}
}
/** Extract the decision object (risk-control metadata) from either envelope. */
function decisionOf(root, data) {
	return asRecord$5(data?.decision) ?? asRecord$5(root.decision) ?? asRecord$5(asRecord$5(data?.extra)?.decision) ?? asRecord$5(asRecord$5(root.extra)?.decision);
}
/** The subtype string used to choose the对症 Chinese hint. */
function subtypeOf(decision) {
	if (decision === void 0) return void 0;
	return firstString$4(decision.subtype, decision.reason, decision.type);
}
/** Chinese, actionable hint keyed by the risk-control decision subtype. */
function challengeHint(subtype) {
	const key = (subtype ?? "").toLowerCase();
	if (/device|session|fingerprint/.test(key)) return "登录状态或设备校验已变化，请重新登录后再试";
	if (/rate|frequen|speed/.test(key)) return "操作过于频繁，请暂停重试，稍后再试";
	return "请前往 https://www.doubao.com/chat/ 完成验证后再试";
}
/** Exact business-code table. Specific codes always win over HTTP status. */
const CODE_RULES = Object.freeze({
	"710012000": {
		status: 401,
		code: "sign_in_required"
	},
	"710012001": {
		status: 401,
		code: "sign_in_expired",
		signIn: "expired"
	},
	"13": {
		status: 401,
		code: "sign_in_expired",
		signIn: "expired"
	},
	"710010202": {
		status: 400,
		code: "invalid_param"
	},
	"710020202": {
		status: 400,
		code: "invalid_param"
	},
	"710022004": {
		status: 403,
		code: "captcha_required"
	},
	"710010702": {
		status: 403,
		code: "checkin_rejected"
	}
});
/** `710012004` is rate_limited UNLESS a decision marks it as a risk challenge. */
const RATE_LIMIT_CODE = "710012004";
/**
* Classify a Doubao error payload into a `DoubaoProviderError`.
*
* @param payload - parsed JSON object, raw JSON/text string, or an `Error`.
* @param fallbackStatus - HTTP status to use when no code decides one.
*/
function classifyDoubaoError(payload, fallbackStatus) {
	let root = asRecord$5(payload);
	let rawText = "";
	if (payload instanceof Error) rawText = payload.message;
	else if (typeof payload === "string") {
		rawText = payload;
		try {
			root = asRecord$5(JSON.parse(payload)) ?? root;
		} catch {}
	}
	const data = asRecord$5(root?.data);
	const decision = root ? decisionOf(root, data) : void 0;
	const subtype = subtypeOf(decision);
	const hasDecision = decision !== void 0;
	const message = firstString$4(data?.description, data?.error_msg, data?.errorMsg, data?.message, root?.error_msg, root?.errorMsg, root?.message, root?.msg) ?? (rawText !== "" ? rawText : "");
	const rawCode = firstString$4(data?.error_code, data?.errorCode, root?.error_code, root?.errorCode, root?.code) ?? /(\d{4,9})/.exec(rawText)?.[1];
	if (message !== "") {
		const wall = detectQuotaWall(message);
		if (wall !== null) return quotaWallError(message, wall.resetsAt);
	}
	const rule = rawCode !== void 0 ? CODE_RULES[rawCode] : void 0;
	if (rawCode === RATE_LIMIT_CODE && hasDecision) return new DoubaoProviderError(`${message || "上游风控拦截"}；${challengeHint(subtype)}`, {
		status: 403,
		code: "captcha_required",
		isChallenge: true,
		...subtype === void 0 ? {} : { subtype }
	});
	if (rawCode === RATE_LIMIT_CODE) return new DoubaoProviderError(message || "请求过于频繁，请稍后重试", {
		status: 429,
		code: "rate_limited"
	});
	if (rule !== void 0) return new DoubaoProviderError(hasDecision && rule.code === "captcha_required" ? `${message || "需要验证"}；${challengeHint(subtype)}` : message || codeDefaultMessage(rule.code), {
		status: rule.status,
		code: rule.code,
		...rule.signIn === void 0 ? {} : { signIn: rule.signIn },
		...subtype === void 0 ? {} : { subtype },
		...rule.code === "captcha_required" ? { isChallenge: true } : {}
	});
	return new DoubaoProviderError(message || "upstream error", {
		status: fallbackStatus ?? 400,
		code: "upstream_error",
		...subtype === void 0 ? {} : { subtype }
	});
}
function codeDefaultMessage(code) {
	switch (code) {
		case "sign_in_required": return "请先登录豆包账号";
		case "sign_in_expired": return "登录已过期，请重新登录";
		case "invalid_param": return "请求参数无效";
		case "captcha_required": return "需要完成验证";
		case "checkin_rejected": return "签到请求被拒绝";
		default: return "上游错误";
	}
}
/** Convert a quota-wall body into a `429 quota_exhausted` provider error. */
function quotaWallError(text, resetsAt) {
	const detection = detectQuotaWall(text);
	const resolvedResetsAt = resetsAt ?? detection?.resetsAt;
	return new DoubaoProviderError("免费额度已用完" + (resolvedResetsAt === void 0 ? "" : `，预计 ${(/* @__PURE__ */ new Date(resolvedResetsAt * 1e3)).toISOString()} 恢复`), {
		status: 429,
		code: "quota_exhausted",
		...resolvedResetsAt === void 0 ? {} : { resetsAt: resolvedResetsAt }
	});
}
/** Patterns whose captured value must be replaced, in order. */
const SECRET_PATTERNS = [
	{
		re: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
		replacement: "[redacted jwt]"
	},
	{
		re: /\b(Cookie|Authorization|Set-Cookie)\s*:\s*[^\r\n]*/gi,
		replacement: "$1: [redacted]"
	},
	{
		re: /\bBearer\s+[A-Za-z0-9._~-]+/gi,
		replacement: "Bearer [redacted]"
	},
	{
		re: /\b(sessionid|sid_guard|sid_tt|token|refresh_token|access_token|password|api_key|secret)\s*=\s*[^&\s;]*/gi,
		replacement: "$1=[redacted]"
	},
	{
		re: /\bsk_[A-Za-z0-9_-]{8,}/g,
		replacement: "sk_[redacted]"
	},
	{
		re: /\bghp_[A-Za-z0-9]{8,}/g,
		replacement: "ghp_[redacted]"
	},
	{
		re: /\bAKIA[A-Z0-9]{8,}/g,
		replacement: "AKIA[redacted]"
	}
];
/**
* Redact secrets from ANY text, regardless of length. There is deliberately no
* `<200`-character fast path: a short string is exactly where a token often
* lives, and skipping it would leak credentials into diagnostics.
*/
function redactSensitiveText(text) {
	if (typeof text !== "string") return "";
	let out = text;
	for (const { re, replacement } of SECRET_PATTERNS) out = out.replace(re, replacement);
	return out;
}
// src/upstream.ts
/** Doubao's chat assistant id; required in `client_meta.bot_id` on every turn. */
const DOUBAO_BOT_ID = "7338286299411103781";
/** Upstream conversation_mode enum (numbers, not the catalog's words). */
const DOUBAO_CONVERSATION_MODE = Object.freeze({
	chat: 1,
	office: 2,
	creation: 3
});
/** Reasoning effort names → Doubao's numeric levels (3 low … 7 max). */
const DOUBAO_EFFORT_LEVEL = Object.freeze({
	minimal: 3,
	low: 3,
	medium: 4,
	high: 5,
	xhigh: 6,
	max: 7
});
/** Safe upper bound for one `/chat/completion` JSON body (UTF-8 bytes). */
const DOUBAO_CHAT_BODY_LIMIT_BYTES = 245760;
/** Soft character threshold: older history turns are dropped above this. */
const DOUBAO_SAFE_CHARS = 24e4;
/** Hard character ceiling: one turn above this is a clear 400 prompt_too_long. */
const DOUBAO_MAX_CHARS = 262144;
/** Connect / response-header timeout: fail fast when the server never answers. */
const DOUBAO_CONNECT_TIMEOUT_MS = 6e4;
/** Idle timeout while reading the stream: reset on every received chunk. */
const DOUBAO_STREAM_READ_IDLE_MS = 9e4;
/** Upstream endpoints (verbatim, no trailing slash surprises). */
const CHAT_ENDPOINT = "https://www.doubao.com/chat/completion";
const QUOTA_ENDPOINT = "https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/";
const ACCOUNT_ENDPOINT = "https://www.doubao.com/passport/account/info/v2/";
const BRIEF_LIST_ENDPOINT = "https://www.doubao.com/alice/slot/action_bar_v3/brief_list";
/** Per-account launch handshake: authoritative source of the real device triple. */
const LAUNCH_ENDPOINT = "/alice/user/launch";
/** Read-only check-in campaign detail endpoint (appended to DOUBAO_UPSTREAM_ORIGIN). */
const DETAIL_ENDPOINT = "/alice/ug/campaign/v3/detail/";
const DOUBAO_UPSTREAM_ORIGIN = "https://www.doubao.com";
/** Launch context is cached per account for 10 minutes. */
const LAUNCH_CONTEXT_TTL_MS = 6e5;
/**
* Desktop identity. `SamanthaDoubao/2.38.14` + `chrome://doubao-chat/` and
* `aid=582478` belong together; none of these fields may leak into a web
* request. `device_id` / `web_id` / `tea_uuid` are filled from the credential
* cookies at request time.
*/
const DESKTOP_CLIENT_PARAMS = Object.freeze({
	aid: "582478",
	real_aid: "582478",
	version_code: "20800",
	pc_version: "2.38.14",
	doubao_pc_version: "2.38.14",
	chromium_version: "147.0.7727.149",
	client_platform: "pc_client",
	device_platform: "web",
	doubao_device_platform: "desktop",
	web_platform: "desktop",
	samantha_web: "1",
	"use-olympus-account": "1",
	pkg_type: "release_version",
	runtime: "web",
	runtime_version: "3.44.9",
	region: "CN",
	sys_region: "CN",
	language: "zh",
	channel: "win"
});
/** Web-only defaults used when a web credential somehow has no fingerprint. */
const WEB_FALLBACK_PARAMS = Object.freeze({
	aid: "497858",
	real_aid: "497858",
	device_platform: "web",
	doubao_device_platform: "web",
	web_platform: "browser"
});
const DESKTOP_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/2.38.14";
const DESKTOP_REFERER = "chrome://doubao-chat/";
/** Volatile signature params captured fingerprints must drop. */
const VOLATILE_QUERY_KEYS = /* @__PURE__ */ new Set([
	"mstoken",
	"a_bogus",
	"web_tab_id",
	"msToken",
	"_signature"
]);
/**
* Strip volatile signature fields from a captured web query. The upstream
* signs them itself in the browser; replaying stale values is harmful.
*/
function sanitizeFingerprintQuery(query) {
	const out = {};
	for (const [key, value] of Object.entries(query)) {
		if (VOLATILE_QUERY_KEYS.has(key) || VOLATILE_QUERY_KEYS.has(key.toLowerCase())) continue;
		if (typeof value !== "string" || value === "") continue;
		out[key] = value;
	}
	return out;
}
function identityHeaders(userAgent, referer, secChUa) {
	return {
		"content-type": "application/json",
		"agw-js-conv": "str",
		accept: "text/event-stream, application/json, text/plain, */*",
		"accept-language": "zh-CN,zh;q=0.9",
		"user-agent": userAgent,
		referer,
		origin: DOUBAO_UPSTREAM_ORIGIN,
		...secChUa ? { "sec-ch-ua": secChUa } : {}
	};
}
/** First non-empty string (or finite number stringified); no fabrication. */
function firstNonEmpty(...values) {
	for (const value of values) {
		if (typeof value === "string" && value !== "") return value;
		if (typeof value === "number" && Number.isFinite(value)) return String(value);
	}
}
/**
* Build the complete request identity for one credential — WITHOUT fabricating
* any device fingerprint. `fp` comes only from the real `s_v_web_id` cookie or
* the captured browser fingerprint; the device triple comes from cookies, then
* the fingerprint query, then a fresh launch context. Missing values are
* OMITTED, never replaced with a hardcoded id: a fake `verify_<id>` paired with
* a real `s_v_web_id` is exactly what trips the `710022004` risk challenge.
*/
function buildRequestIdentity(credential, launchCtx) {
	const fingerprint = credential.fingerprint;
	const cookies = credential.cookies ?? {};
	const fpQuery = fingerprint?.query ?? {};
	const query = { ...DESKTOP_CLIENT_PARAMS };
	const deviceId = firstNonEmpty(cookies.device_id, fpQuery.device_id, launchCtx?.webId);
	const webId = firstNonEmpty(cookies.web_id, fpQuery.web_id, launchCtx?.webId);
	const teaUuid = firstNonEmpty(cookies.tea_uuid, fpQuery.tea_uuid, launchCtx?.webId);
	if (deviceId !== void 0) query.device_id = deviceId;
	if (webId !== void 0) query.web_id = webId;
	if (teaUuid !== void 0) query.tea_uuid = teaUuid;
	const realFp = firstNonEmpty(cookies.s_v_web_id, fpQuery.fp);
	if (realFp !== void 0) query.fp = realFp;
	const realTtwid = firstNonEmpty(launchCtx?.ttwid, cookies.ttwid);
	if (realTtwid !== void 0) query.ttwid = realTtwid;
	const userAgent = DESKTOP_USER_AGENT;
	const referer = DESKTOP_REFERER;
	return {
		query,
		userAgent,
		referer,
		origin: DOUBAO_UPSTREAM_ORIGIN,
		...fingerprint?.secChUa ? { secChUa: fingerprint.secChUa } : {},
		headers: identityHeaders(userAgent, referer, fingerprint?.secChUa)
	};
}
/** Encode a request identity's query into a URL suffix. */
function buildQueryUrl(identity) {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(identity.query)) params.set(key, value);
	const encoded = params.toString();
	return encoded ? `?${encoded}` : "";
}
async function* iterateChunks(stream) {
	const decoder = new TextDecoder("utf-8");
	const decode = (chunk) => typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
	const anyStream = stream;
	if (typeof anyStream?.getReader === "function") {
		const reader = anyStream.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (value !== void 0) yield decode(value);
			}
		} finally {
			reader.releaseLock?.();
		}
		yield decoder.decode();
		return;
	}
	if (typeof anyStream?.[Symbol.asyncIterator] === "function") {
		for await (const chunk of anyStream) yield decode(chunk);
		yield decoder.decode();
		return;
	}
	if (typeof anyStream?.[Symbol.iterator] === "function") {
		for (const chunk of anyStream) yield decode(chunk);
		yield decoder.decode();
		return;
	}
	yield decoder.decode();
}
/** Split a raw upstream byte stream into parsed `id/event/data` frames. */
async function* parseRawDoubaoFrames(stream) {
	let buffer = "";
	for await (const text of iterateChunks(stream)) {
		buffer += text;
		let boundary = findFrameBoundary(buffer);
		while (boundary !== null) {
			const block = buffer.slice(0, boundary.offset);
			buffer = buffer.slice(boundary.offset + boundary.length);
			const frame = parseFrameBlock(block);
			if (frame) yield frame;
			boundary = findFrameBoundary(buffer);
		}
	}
	const tail = parseFrameBlock(buffer);
	if (tail) yield tail;
}
function findFrameBoundary(buffer) {
	let index = buffer.indexOf("\n\n");
	let length = 2;
	const crlf = buffer.indexOf("\r\n\r\n");
	if (crlf !== -1 && (index === -1 || crlf < index)) {
		index = crlf;
		length = 4;
	}
	return index === -1 ? null : {
		offset: index,
		length
	};
}
function parseFrameBlock(block) {
	if (!block.trim()) return null;
	const frame = {};
	const dataLines = [];
	for (const rawLine of block.split(/\r?\n/)) {
		if (!rawLine) continue;
		const match = /^(id|event|data):\s?(.*)$/.exec(rawLine);
		if (!match) continue;
		const [, field, value] = match;
		if (field === "data") dataLines.push(value);
		else if (field === "id") frame.id = value;
		else if (field === "event") frame.event = value;
	}
	if (dataLines.length === 0 && frame.event === void 0 && frame.id === void 0) return null;
	if (dataLines.length > 0) {
		const raw = dataLines.join("\n");
		frame.rawData = raw;
		try {
			frame.data = JSON.parse(raw);
		} catch {
			frame.data = raw;
		}
	}
	return frame;
}
function asRecord$4(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function firstString$3(...values) {
	for (const value of values) {
		if (typeof value === "string" && value !== "") return value;
		if (typeof value === "number") return String(value);
	}
}
/** Tail overlap de-duplication: strip the prefix of `incoming` already present at the end of `accumulated`. */
function dedupeOverlap(accumulated, incoming) {
	if (!accumulated || !incoming) return incoming;
	const max = Math.min(accumulated.length, incoming.length);
	for (let size = max; size > 0; size -= 1) if (accumulated.endsWith(incoming.slice(0, size))) return incoming.slice(size);
	return incoming;
}
/** A finite, non-negative token count, or undefined for anything else. */
function tokenCount(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
/**
* Parse token usage from Doubao's `context_window_usage` extension. The value
* arrives either as an object or as a JSON string, and the gateway uses several
* key spellings (`prompt_tokens`/`input_tokens`, `output_tokens`/`completion_tokens`,
* an optional `prompt_tokens_details.cached_tokens`). Everything else is
* ignored; a payload with no recognizable counters yields undefined.
*/
function parseContextWindowUsage(raw) {
	let record = asRecord$4(raw);
	if (!record && typeof raw === "string" && raw.trim() !== "") try {
		record = asRecord$4(JSON.parse(raw));
	} catch {}
	if (!record) return void 0;
	const details = asRecord$4(record.prompt_tokens_details);
	const promptTokens = tokenCount(record.prompt_tokens) ?? tokenCount(record.input_tokens) ?? tokenCount(record.prompt_token_count) ?? tokenCount(record.inputTokenCount);
	const completionTokens = tokenCount(record.completion_tokens) ?? tokenCount(record.output_tokens) ?? tokenCount(record.completion_token_count) ?? tokenCount(record.outputTokenCount);
	const totalTokens = tokenCount(record.total_tokens) ?? tokenCount(record.totalTokens) ?? (promptTokens !== void 0 && completionTokens !== void 0 ? promptTokens + completionTokens : void 0);
	const cachedTokens = tokenCount(details?.cached_tokens) ?? tokenCount(record.prompt_cache_hit_tokens) ?? tokenCount(record.cached_tokens);
	const credit = tokenCount(record.credit);
	if (promptTokens === void 0 && completionTokens === void 0 && totalTokens === void 0 && cachedTokens === void 0 && credit === void 0) return void 0;
	return {
		...promptTokens === void 0 ? {} : { promptTokens },
		...completionTokens === void 0 ? {} : { completionTokens },
		...totalTokens === void 0 ? {} : { totalTokens },
		...cachedTokens === void 0 ? {} : { cachedTokens },
		...credit === void 0 ? {} : { credit }
	};
}
/** True when a notification is an action-bar announcement that must not be spoken. */
function isAnnouncement(payload, block) {
	const ext = asRecord$4(payload.ext) ?? {};
	const blockExt = asRecord$4(block.ext) ?? {};
	const merged = {
		...ext,
		...blockExt
	};
	return merged.llm_intention_detail === "Agent-TaskHead" || merged.disable_action_view === "1" || block.content_type === 9999 || payload.content_type === 9999;
}
function contentBlocks(payload) {
	const out = [];
	const content = asRecord$4(payload.content);
	let parsedContentBlocks;
	if (typeof payload.content === "string" && payload.content.trimStart().startsWith("[")) try {
		const parsed = JSON.parse(payload.content);
		if (Array.isArray(parsed)) parsedContentBlocks = parsed;
	} catch {}
	const direct = payload.content_block ?? payload.content_blocks ?? content?.content_block ?? content?.content_blocks ?? parsedContentBlocks;
	if (Array.isArray(direct)) for (const item of direct) {
		const record = asRecord$4(item);
		if (record) out.push(record);
	}
	if (Array.isArray(payload.patch_op)) for (const op of payload.patch_op) {
		const opRecord = asRecord$4(op);
		const patch = asRecord$4(opRecord?.patch_value);
		const blocks = patch?.content_block ?? patch?.content_blocks ?? opRecord?.content_block;
		if (!Array.isArray(blocks)) continue;
		for (const item of blocks) {
			const record = asRecord$4(item);
			if (record) out.push(record);
		}
	}
	return out;
}
function blockText(block) {
	const textBlock = asRecord$4(block.text_block);
	const content = asRecord$4(block.content);
	return firstString$3(asRecord$4(content?.text_block)?.text, textBlock?.text, block.text, content?.text);
}
function imageUrlOf(block) {
	const creation = asRecord$4(block.creation_block) ?? block;
	return firstString$3(creation.image_url, creation.url, creation.image_uri, creation.uri, asRecord$4(creation.image)?.uri);
}
function conversationIdOf(payload) {
	const ack = asRecord$4(payload.ack_client_meta);
	return firstString$3(ack?.conversation_id, payload.conversation_id, ack?.conversationId);
}
/**
* Error classification shared by the client and downstream account pool.
* Specific business codes win over HTTP status; "rate limit" text alone is
* NOT enough to outrank `shark_admin` (the two appear together on the slide).
*/
function classifyUpstreamError(status, bodyOrCode) {
	const raw = String(bodyOrCode);
	const codeMatch = /(7100\d{5})/.exec(raw);
	const code = codeMatch ? codeMatch[1] : "";
	const combined = `${code} ${typeof bodyOrCode === "string" ? bodyOrCode : ""}`.toLowerCase();
	if (code === "710022004" || /shark_admin|slide|captcha|\bverify\b|滑块/.test(combined)) return "risk_challenge";
	if (code === "710022002" || status === 429) return "rate_limit";
	if (code === "710012000" || code === "710012001" || status === 401) return "session_dead";
	if (/(quota|额度|积分|credit|次数).*(exhaust|用尽|用完|不足|耗尽|超限)|exhausted|insufficient|out of credit|超出限额/.test(combined)) return "quota_exhausted";
	if (/content.?moderation|内容审核|违规内容|敏感内容|命中审核|审核未通过/.test(combined)) return "content_moderation";
	if (code === "710020202" || status === 400 || status >= 400 && status < 500) return "client";
	if (status >= 500) return "server";
	if (status === 0 || /fetch failed|econnreset|enotfound|etimedout|network|socket hang up|aborted/.test(combined)) return "transport";
	return "server";
}
function dispatchFrame(frame, state) {
	const payload = asRecord$4(frame.data) ?? {};
	const eventName = typeof frame.event === "string" ? frame.event : typeof payload.event === "string" ? payload.event : "";
	const events = [];
	if (!eventName) return events;
	if (eventName === "SSE_HEARTBEAT") return events;
	if (eventName === "SSE_ACK") {
		const conversationId = conversationIdOf(payload);
		if (conversationId) state.conversationId = conversationId;
		events.push({
			type: "ack",
			conversationId
		});
		return events;
	}
	if (eventName === "SSE_ERROR" || eventName === "STREAM_ERROR" || eventName === "STREAM_MSG_ERROR") {
		const code = firstString$3(payload.error_code, payload.code);
		const message = firstString$3(payload.error_msg, payload.message, payload.msg) ?? "upstream stream error";
		events.push({
			type: "error",
			kind: classifyUpstreamError(0, code ?? message),
			...code ? { code } : {},
			message,
			raw: frame.data
		});
		return events;
	}
	if (eventName === "SSE_REPLY_END") {
		const endType = firstString$3(payload.end_type, asRecord$4(payload.data)?.end_type, payload.type);
		if (endType === "1") {
			const brief = firstString$3((asRecord$4(payload.msg_finish_attr) ?? asRecord$4(payload.finish_attr) ?? {}).brief, payload.brief);
			if (brief) state.brief = brief;
			return events;
		}
		if (endType === "3") {
			events.push({
				type: "done",
				...state.brief ? { brief: state.brief } : {},
				...state.conversationId ? { conversationId: state.conversationId } : {}
			});
			return events;
		}
		return events;
	}
	if (eventName === "STREAM_CHUNK") {
		const ext = asRecord$4(payload.ext);
		if (ext) {
			const finishReason = firstString$3(ext.finish_reason_chat, ext.finish_reason);
			const usage = ext.context_window_usage;
			const parsedUsage = parseContextWindowUsage(usage);
			if (finishReason !== void 0 || usage !== void 0) events.push({
				type: "usage",
				...finishReason ? { finishReason } : {},
				...usage !== void 0 ? { contextWindowUsage: usage } : {},
				...parsedUsage ?? {}
			});
		}
		if (Array.isArray(payload.patch_op)) for (const op of payload.patch_op) {
			const opRecord = asRecord$4(op);
			if (Number(opRecord?.patch_object) !== 50) continue;
			const patch = asRecord$4(opRecord?.patch_value);
			const raw = patch?.context_window_usage ?? patch?.usage ?? opRecord?.context_window_usage;
			const parsed = parseContextWindowUsage(raw);
			if (parsed) events.push({
				type: "usage",
				...raw !== void 0 ? { contextWindowUsage: raw } : {},
				...parsed
			});
		}
	}
	if (eventName === "STREAM_MSG_NOTIFY" || eventName === "FULL_MSG_NOTIFY" || eventName === "STREAM_CHUNK") {
		for (const block of contentBlocks(payload)) {
			if (isAnnouncement(payload, block)) continue;
			const blockType = firstString$3(block.block_type);
			const url = imageUrlOf(block);
			if (url) {
				events.push({
					type: "image",
					url
				});
				continue;
			}
			const text = blockText(block);
			if (!text) continue;
			if (blockType === "10040") {
				const fresh = dedupeOverlap(state.reasoning, text);
				if (fresh) {
					state.reasoning += fresh;
					events.push({
						type: "reasoning",
						text: fresh
					});
				}
			} else if (blockType === "10000" || blockType === void 0) {
				const fresh = dedupeOverlap(state.text, text);
				if (fresh) {
					state.text += fresh;
					events.push({
						type: "text",
						text: fresh
					});
				}
			}
		}
		return events;
	}
	if (eventName === "CHUNK_DELTA") {
		const delta = asRecord$4(payload.delta);
		const text = firstString$3(payload.text, delta?.text, payload.content);
		if (!text) return events;
		if (isAnnouncement(payload, payload)) return events;
		const fresh = dedupeOverlap(state.text, text);
		if (fresh) {
			state.text += fresh;
			events.push({
				type: "text",
				text: fresh
			});
		}
	}
	return events;
}
/**
* Parse the upstream frame stream into semantic events. Handles three-line
* frames, bare SSE, announcements, dual text channels, tail de-duplication,
* and the `end_type === 3` final-end rule.
*/
async function* parseDoubaoFrames(stream) {
	const state = {
		text: "",
		reasoning: ""
	};
	for await (const frame of parseRawDoubaoFrames(stream)) for (const event of dispatchFrame(frame, state)) yield event;
	if (state.brief && !state.text) yield {
		type: "text",
		text: state.brief,
		fallback: true
	};
}
const DEFAULT_EFFORTS = {
	supportedEfforts: [
		"low",
		"medium",
		"high",
		"xhigh",
		"max"
	],
	defaultEffort: "high",
	canDisableThinking: true
};
function parseNumber(value, fallback) {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
	}
	return fallback;
}
function parseCreditMultiplier(value) {
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
	if (typeof value !== "string") return void 0;
	if (/免费|free/i.test(value)) return 0;
	const match = /([0-9]+(?:\.[0-9]+)?)\s*x/.exec(value);
	return match ? Number(match[1]) : void 0;
}
const EFFORT_LEVELS = {
	3: "low",
	4: "medium",
	5: "high",
	6: "xhigh",
	7: "max"
};
function reasoningOf(raw) {
	const effortConfig = asRecord$4(raw.reasoning_effort_config);
	if (effortConfig) {
		const options = Array.isArray(effortConfig.option_list) ? effortConfig.option_list : [];
		const supported = [];
		for (const option of options) {
			const level = Number(asRecord$4(option)?.level);
			const mapped = EFFORT_LEVELS[level];
			if (mapped && !supported.includes(mapped)) supported.push(mapped);
		}
		const defaultLevel = Number(effortConfig.default_level);
		const defaultEffort = EFFORT_LEVELS[defaultLevel];
		if (supported.length === 0) return void 0;
		return {
			supportedEfforts: supported,
			...defaultEffort ? { defaultEffort } : {},
			canDisableThinking: true
		};
	}
	const reasoning = asRecord$4(raw.reasoning) ?? asRecord$4(raw.reasoning_config);
	const supported = Array.isArray(reasoning?.supportedEfforts) ? reasoning.supportedEfforts.filter((v) => typeof v === "string") : void 0;
	if (!reasoning && !supported) return void 0;
	return {
		supportedEfforts: supported?.length ? supported : [...DEFAULT_EFFORTS.supportedEfforts],
		...firstString$3(reasoning?.defaultEffort) ? { defaultEffort: firstString$3(reasoning?.defaultEffort) } : {},
		...reasoning?.canDisableThinking !== void 0 ? { canDisableThinking: Boolean(reasoning.canDisableThinking) } : {}
	};
}
/** Locate the `menuConfV2` document inside any of the shapes the upstream returns. */
function menuConfOf(payload) {
	const root = asRecord$4(payload);
	if (!root) return void 0;
	const direct = asRecord$4(root.menuConfV2) ?? asRecord$4(root.menu_conf_v2);
	if (direct) return direct;
	const modeSelect = asRecord$4(root.modeSelectData) ?? asRecord$4(root.mode_select_data);
	const fromModeSelect = asRecord$4(modeSelect?.menuConfV2) ?? asRecord$4(modeSelect?.menu_conf_v2);
	if (fromModeSelect) return fromModeSelect;
	const data = asRecord$4(root.data) ?? root;
	const entries = Array.isArray(data.entry_list) ? data.entry_list : Array.isArray(data.entryList) ? data.entryList : [];
	for (const entry of entries) {
		const active = asRecord$4(asRecord$4(entry)?.active_switch_conf) ?? asRecord$4(asRecord$4(entry)?.activeSwitchConf);
		const v2 = asRecord$4(active?.menu_conf_v2) ?? asRecord$4(active?.menuConfV2) ?? asRecord$4(active?.menu_conf) ?? asRecord$4(active?.menuConf);
		if (v2) return v2;
	}
	return asRecord$4(root.model_list) ?? asRecord$4(root.modelList) ? root : void 0;
}
/** Extract `window._ROUTER_DATA = {...}` JSON from the chat HTML page. */
function parseRouterData(html) {
	if (typeof html !== "string") return void 0;
	const match = /window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/.exec(html);
	if (!match) return void 0;
	try {
		return asRecord$4(JSON.parse(match[1]));
	} catch {
		return;
	}
}
/** Decode the model menu from a router-data payload (GET /chat/ page). */
function parseRouterModels(payload) {
	const root = asRecord$4(payload);
	if (!root) return [];
	const layouts = asRecord$4(root.loaderData) ?? root;
	const found = [];
	const seen = /* @__PURE__ */ new Set();
	const visit = (node, depth) => {
		if (depth > 8 || node === null || typeof node !== "object") return;
		const record = asRecord$4(node);
		if (record) {
			const brief = asRecord$4(record.actionBarBriefList) ?? asRecord$4(record.action_bar_brief_list);
			if (brief) {
				for (const model of parseModelMenu(brief.rawResponse ?? brief.raw_response ?? brief)) if (!seen.has(model.id)) {
					seen.add(model.id);
					found.push(model);
				}
			}
			if (found.length > 0) return;
			for (const value of Object.values(record)) visit(value, depth + 1);
		} else if (Array.isArray(node)) for (const value of node) visit(value, depth + 1);
	};
	visit(layouts, 0);
	return found;
}
/** Decode `menuConfV2.model_list.item_list` into catalog entries. */
function parseModelMenu(payload) {
	const root = asRecord$4(payload);
	if (!root) return [];
	const menu = menuConfOf(root) ?? root;
	const modelList = asRecord$4(menu.model_list) ?? asRecord$4(menu.modelList);
	const items = modelList?.item_list ?? modelList?.itemList ?? menu.item_list;
	if (!Array.isArray(items)) return [];
	const models = [];
	const seen = /* @__PURE__ */ new Set();
	for (const entry of items) {
		const raw = asRecord$4(entry);
		if (!raw) continue;
		const modelItemKey = firstString$3(raw.model_item_key, raw.modelItemKey, raw.key, raw.id);
		if (!modelItemKey || seen.has(modelItemKey)) continue;
		seen.add(modelItemKey);
		const id = firstString$3(raw.id, raw.model_id, raw.modelId, modelItemKey);
		const name = firstString$3(raw.name, raw.display_name, raw.model_name, id);
		const firstTag = asRecord$4((Array.isArray(raw.tag_list) ? raw.tag_list : Array.isArray(raw.tagList) ? raw.tagList : [])[0]);
		const rateLabel = firstString$3(raw.credits, raw.rate_label, raw.tag, raw.price_label, firstTag?.text);
		const multiplier = parseCreditMultiplier(rateLabel ?? raw.creditMultiplier);
		const supportsImages = typeof raw.supportsImages === "boolean" ? raw.supportsImages : typeof raw.vision === "boolean" ? raw.vision : Array.isArray(raw.inputModalities) ? raw.inputModalities.includes("image") : void 0;
		const reasoning = reasoningOf(raw);
		const extra = asRecord$4(raw.model_extra_params) ?? asRecord$4(raw.modelExtraParams);
		const conversationModes = Array.isArray(raw.conversation_mode_list) ? raw.conversation_mode_list.filter((v) => typeof v === "string") : [];
		const modeId = firstString$3(raw.mode_id, raw.default_mode, raw.defaultMode);
		const conversationMode = firstString$3(raw.conversation_mode, conversationModes[0]);
		models.push({
			id,
			name,
			modelItemKey,
			...modeId ? { modeId } : {},
			...firstString$3(raw.agent_mode) ? { agentMode: firstString$3(raw.agent_mode) } : {},
			...conversationMode ? { conversationMode } : {},
			contextWindow: parseNumber(raw.context_window ?? raw.contextWindow ?? extra?.total_window_size, 128e3),
			maxTokens: parseNumber(raw.max_tokens ?? raw.maxTokens, 32768),
			...multiplier !== void 0 ? { creditMultiplier: multiplier } : {},
			...rateLabel ? { rateLabel } : {},
			...supportsImages !== void 0 ? {
				supportsImages,
				multimodal: supportsImages
			} : {},
			...reasoning ? { reasoning } : {}
		});
	}
	return models;
}
function contentToText(content) {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((part) => {
		if (typeof part === "string") return part;
		if (part && typeof part === "object") {
			const record = part;
			if (typeof record.text === "string") return record.text;
			if (typeof record.content === "string") return record.content;
		}
		return "";
	}).join("");
	if (content && typeof content === "object" && typeof content.text === "string") return String(content.text);
	return content === void 0 || content === null ? "" : JSON.stringify(content);
}
function renderToolCallText(calls) {
	if (!Array.isArray(calls) || calls.length === 0) return "";
	const parts = [];
	for (const call of calls) {
		const fn = call?.function ?? call;
		const name = typeof fn?.name === "string" && fn.name !== "" ? fn.name : "unknown";
		let args = fn?.arguments ?? {};
		if (typeof args === "string") try {
			args = JSON.parse(args);
		} catch {
			args = { raw: args };
		}
		parts.push(`${TOOL_CALL_OPEN}${JSON.stringify({
			name,
			arguments: args
		})}${TOOL_CALL_CLOSE}`);
	}
	return parts.join("\n");
}
/**
* OpenAI transcript → Doubao's two-role transcript. Doubao only accepts
* `user` (message_status 0) and `assistant` (message_status 1):
*  - system / developer → system section prepended to the first user turn;
*  - tool results → one merged user turn `【工具执行结果】…` flushed before the
*    next assistant/user message;
*  - assistant tool_calls → re-rendered as DSH tool-call markers;
*  - tool definitions → textual protocol appended to the system section.
*/
function normalizeDoubaoMessages(messages, tools, toolOptions) {
	const systemParts = [];
	const toolPrompt = Array.isArray(tools) && tools.length > 0 ? buildToolSystemPrompt(tools, toolOptions) : "";
	if (toolPrompt) systemParts.push(toolPrompt);
	const items = [];
	let pendingToolResults = [];
	const flushToolResults = () => {
		if (pendingToolResults.length === 0) return;
		const text = pendingToolResults.join("\n\n");
		pendingToolResults = [];
		items.push({
			role: "user",
			text: `【工具执行结果】\n${text}`
		});
	};
	for (const message of Array.isArray(messages) ? messages : []) {
		if (!message || typeof message !== "object") continue;
		const role = String(message.role ?? "user");
		if (role === "system" || role === "developer") {
			const text = contentToText(message.content).trim();
			if (text) systemParts.push(text);
			continue;
		}
		if (role === "tool") {
			const text = contentToText(message.content).trim();
			const name = message.name ?? message.tool_call_id ?? "tool";
			pendingToolResults.push(`[${name}] ${text}`);
			continue;
		}
		if (role === "assistant") {
			flushToolResults();
			const merged = [contentToText(message.content), renderToolCallText(message.tool_calls)].filter((part) => part && part.length > 0).join("\n");
			if (merged.trim()) items.push({
				role: "assistant",
				text: merged
			});
			continue;
		}
		flushToolResults();
		const text = contentToText(message.content);
		if (text.trim()) items.push({
			role: "user",
			text
		});
	}
	flushToolResults();
	return {
		items,
		system: systemParts.join("\n\n")
	};
}
/** Map any effort spelling to Doubao's numeric level, honoring model support. */
function resolveDoubaoEffort(raw, model) {
	const supported = (model?.reasoning?.supportedEfforts ?? []).map((name) => DOUBAO_EFFORT_LEVEL[String(name).toLowerCase()]).filter((level) => typeof level === "number");
	const allowed = supported.length > 0 ? supported : [
		3,
		4,
		5
	];
	const pick = (level) => allowed.includes(level) ? level : allowed[allowed.length - 1];
	if (raw === void 0 || raw === null || raw === "") return 5;
	const num = Number(raw);
	if (Number.isInteger(num) && num >= 3 && num <= 7) return pick(num);
	const byName = DOUBAO_EFFORT_LEVEL[String(raw).toLowerCase().trim()];
	if (byName !== void 0) return pick(byName);
	const parsed = Number.parseInt(String(raw), 10);
	if (Number.isInteger(parsed) && parsed >= 3 && parsed <= 7) return pick(parsed);
	return 5;
}
function abortErrorOf(signal) {
	const reason = signal.reason;
	if (reason instanceof Error) return reason;
	if (typeof reason === "string" && reason !== "") return new Error(reason);
	return /* @__PURE__ */ new Error("请求已取消");
}
function minHandshakeGapMs() {
	const raw = process.env.DOUBAO_MIN_GAP_MS;
	if (raw === void 0 || raw.trim() === "") return 0;
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? value : 0;
}
function delayWithAbort(ms, signal) {
	if (ms <= 0) return Promise.resolve();
	if (signal?.aborted) return Promise.reject(abortErrorOf(signal));
	return new Promise((resolve, reject) => {
		let timer;
		const onAbort = () => {
			clearTimeout(timer);
			reject(abortErrorOf(signal));
		};
		timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}
var DoubaoUpstreamClient = class {
	fetchImpl;
	onSetCookies;
	/** accountId -> { value, at, inflight } for the launch handshake. */
	launchCache = /* @__PURE__ */ new Map();
	/** Per-account serial queue for connect + response headers. */
	handshakeStates = /* @__PURE__ */ new Map();
	/** Last `/chat/completion` connect start per account (for DOUBAO_MIN_GAP_MS). */
	lastChatConnectAt = /* @__PURE__ */ new Map();
	constructor(options = {}) {
		this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
		this.onSetCookies = options.onSetCookies;
	}
	acquireAccountHandshake(accountId, signal) {
		if (signal?.aborted) return Promise.reject(abortErrorOf(signal));
		let state = this.handshakeStates.get(accountId);
		if (!state) {
			state = {
				busy: true,
				waiters: []
			};
			this.handshakeStates.set(accountId, state);
			return Promise.resolve(() => this.releaseAccountHandshake(accountId, state));
		}
		return new Promise((resolve, reject) => {
			const stateRef = state;
			if (signal?.aborted) {
				reject(abortErrorOf(signal));
				return;
			}
			const waiter = { resolve: () => {
				if (waiter.onAbort) signal?.removeEventListener("abort", waiter.onAbort);
				resolve(() => this.releaseAccountHandshake(accountId, stateRef));
			} };
			const onAbort = () => {
				const index = stateRef.waiters.indexOf(waiter);
				if (index >= 0) stateRef.waiters.splice(index, 1);
				reject(abortErrorOf(signal));
			};
			waiter.onAbort = onAbort;
			stateRef.waiters.push(waiter);
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}
	releaseAccountHandshake(accountId, state) {
		const next = state.waiters.shift();
		if (next) {
			next.resolve();
			return;
		}
		state.busy = false;
		if (this.handshakeStates.get(accountId) === state) this.handshakeStates.delete(accountId);
	}
	async waitForHandshakeGap(accountId, signal) {
		const gap = minHandshakeGapMs();
		if (gap <= 0) return;
		const last = this.lastChatConnectAt.get(accountId);
		if (last === void 0) return;
		const wait = last + gap - Date.now();
		if (wait > 0) await delayWithAbort(wait, signal);
	}
	/**
	* Resolve (and cache for 10 minutes) the real device context from the
	* per-account `/alice/user/launch` handshake. Concurrent callers for the
	* same account share one in-flight POST; any failure degrades silently to an
	* empty context so chat is never blocked by this enrichment.
	*/
	async ensureLaunchContext(credential, signal) {
		const key = credential.accountId;
		const cached = this.launchCache.get(key);
		const now = Date.now();
		if (cached?.value !== void 0 && now - cached.at < 6e5) return cached.value;
		if (cached?.inflight) return cached.inflight;
		const identity = buildRequestIdentity(credential);
		const inflight = (async () => {
			try {
				const response = await this.fetchImpl(`${DOUBAO_UPSTREAM_ORIGIN}${LAUNCH_ENDPOINT}${buildQueryUrl(identity)}`, {
					method: "POST",
					headers: {
						...this.headers(credential, identity),
						"content-type": "application/json"
					},
					body: JSON.stringify({}),
					...signal ? { signal } : {}
				});
				if (!response.ok) return {};
				const payload = asRecord$4(await response.json()) ?? {};
				const data = asRecord$4(payload.data) ?? payload;
				const config = asRecord$4(data.config) ?? {};
				const campaign = asRecord$4(data.ug_campaign_info) ?? asRecord$4(config.ug_campaign_info) ?? {};
				const webId = firstString$3(config.web_id, config.webId, data.web_id, data.webId);
				const ttwid = firstString$3(config.ttwid, data.ttwid);
				const assistantBotId = firstString$3(data.assistant_bot_id, data.assistantBotId);
				const country = firstString$3(data.country);
				const campaignGroupCode = firstString$3(campaign.campaign_group_code, campaign.campaignGroupCode);
				const value = {
					...webId ? { webId } : {},
					...ttwid ? { ttwid } : {},
					...assistantBotId ? { assistantBotId } : {},
					...country ? { country } : {},
					...campaignGroupCode ? { campaignGroupCode } : {}
				};
				this.launchCache.set(key, {
					value,
					at: Date.now()
				});
				return value;
			} catch {
				return {};
			}
		})();
		this.launchCache.set(key, {
			...cached,
			at: cached?.at ?? 0,
			inflight
		});
		try {
			return await inflight;
		} finally {
			const current = this.launchCache.get(key);
			if (current?.inflight === inflight && current.value === void 0) this.launchCache.delete(key);
		}
	}
	headers(credential, identity) {
		return {
			...identity.headers,
			cookie: credential.cookieHeader
		};
	}
	/** Resolve `uid` (and optionally nickname) from the passport endpoint. */
	async fetchAccountProfile(credential, signal) {
		const identity = buildRequestIdentity(credential);
		const response = await this.fetchImpl(`${ACCOUNT_ENDPOINT}${buildQueryUrl(identity)}`, {
			method: "GET",
			headers: this.headers(credential, identity),
			...signal ? { signal } : {}
		});
		if (!response.ok) {
			const text = await response.text().catch(() => "");
			throw new Error(`account profile failed: ${classifyUpstreamError(response.status, text || response.status)}`);
		}
		const payload = asRecord$4(await response.json()) ?? {};
		const data = asRecord$4(payload.data) ?? payload;
		const uid = firstString$3(data.user_id_str, data.userIdStr, data.uid, data.user_id, data.id) ?? credential.uid;
		const nickname = firstString$3(data.nickname, data.screen_name, data.name);
		return {
			uid,
			...nickname ? { nickname } : {}
		};
	}
	/**
	* Read-only check-in detail query. Issues a pure GET + JSON request and never
	* sends any write request (no POST/PUT/DELETE, no mutation body).
	*/
	async fetchCheckinDetail(credential, groupCode, signal) {
		const identity = buildRequestIdentity(credential);
		const querySuffix = buildQueryUrl(identity);
		const url = `${DOUBAO_UPSTREAM_ORIGIN}${DETAIL_ENDPOINT}${querySuffix}${querySuffix ? "&" : "?"}group_code=${encodeURIComponent(groupCode)}`;
		const response = await this.fetchImpl(url, {
			method: "GET",
			headers: this.headers(credential, identity),
			...signal ? { signal } : {}
		});
		if (!response.ok) {
			const text = await response.text().catch(() => "");
			throw new Error(`checkin detail failed: ${classifyUpstreamError(response.status, text || response.status)}`);
		}
		return response.json();
	}
	/** Raw quota response; normalization lives in `src/quota.ts`. */
	async fetchQuota(credential, signal) {
		const identity = buildRequestIdentity(credential);
		const response = await this.fetchImpl(`${QUOTA_ENDPOINT}${buildQueryUrl(identity)}`, {
			method: "POST",
			headers: this.headers(credential, identity),
			body: JSON.stringify({ product_line: "membership" }),
			...signal ? { signal } : {}
		});
		if (!response.ok) {
			const text = await response.text().catch(() => "");
			throw new Error(`quota fetch failed: ${classifyUpstreamError(response.status, text || response.status)}`);
		}
		return response.json();
	}
	/**
	* Fetch the live model menu. A failure here degrades to an empty roster with
	* a reason rather than throwing, so a catalog refresh never breaks the app.
	*
	* Measured upstream: the direct `brief_list` POST answers 710010202 with the
	* legacy body, while the logged-in `/chat/` page embeds the full live menu in
	* `window._ROUTER_DATA` (actionBarBriefList). So try `brief_list` first and
	* fall back to the page payload.
	*/
	async fetchModels(credential, signal) {
		const identity = buildRequestIdentity(credential);
		let degraded = "";
		try {
			const response = await this.fetchImpl(`${BRIEF_LIST_ENDPOINT}${buildQueryUrl(identity)}`, {
				method: "POST",
				headers: this.headers(credential, identity),
				body: JSON.stringify({
					bot_id: "7338286299411103781",
					language_code: "zh"
				}),
				...signal ? { signal } : {}
			});
			if (response.ok) {
				const models = parseModelMenu(await response.json());
				if (models.length) return { models };
				degraded = "brief_list returned no model items";
			} else degraded = `brief_list HTTP ${response.status}`;
		} catch (error) {
			degraded = error instanceof Error ? error.message : String(error);
		}
		try {
			const page = await this.fetchImpl("https://www.doubao.com/chat/", {
				method: "GET",
				headers: {
					...identity.headers,
					accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
					cookie: credential.cookieHeader
				},
				...signal ? { signal } : {}
			});
			if (page.ok) {
				const router = parseRouterData(await page.text());
				const models = router ? parseRouterModels(router) : [];
				if (models.length) return { models };
				degraded = `${degraded}; chat page carried no model menu`.replace(/^; /, "");
			} else degraded = `${degraded}; chat page HTTP ${page.status}`.replace(/^; /, "");
		} catch (error) {
			degraded = `${degraded}; chat page ${error instanceof Error ? error.message : String(error)}`.replace(/^; /, "");
		}
		return {
			models: [],
			degraded: degraded || "model menu unavailable"
		};
	}
	/** Build the `/chat/completion` JSON body for one request. */
	buildChatBody(request, launchCtx) {
		const nowMs = Date.now();
		const modelKey = request.model?.modelItemKey ?? request.model?.id ?? "9";
		const hasTools = Array.isArray(request.tools) && request.tools.length > 0;
		const attachments = Array.isArray(request.attachments) ? request.attachments : [];
		const hasAttachments = attachments.length > 0;
		const agentMode = request.agentMode ?? (hasTools ? 2 : 1);
		const convMode = DOUBAO_CONVERSATION_MODE[String(request.model?.conversationMode ?? "").toLowerCase()] ?? DOUBAO_CONVERSATION_MODE.office;
		const modeId = String(request.model?.modeId ?? (convMode === DOUBAO_CONVERSATION_MODE.chat ? "1" : "3"));
		const effort = resolveDoubaoEffort(request.reasoningEffort, request.model);
		const deepThink = request.deepThinking === false ? false : agentMode === 1;
		const windowSize = request.model?.contextWindow ?? 128e3;
		const memoryProfile = windowSize >= 3e5 ? "300k_230" : "256k";
		const agentTaskParam = JSON.stringify({
			runtime_type: 2,
			agent_task_param: {},
			project_id: "",
			server_do_compare: true
		});
		const generalTaskParam = {
			runtime_type: 0,
			agent_task_param: {},
			project_id: "",
			server_do_compare: true
		};
		const toolsActive = hasTools && request.toolChoice !== "none";
		const normalized = normalizeDoubaoMessages(request.messages ?? [], request.tools, {
			...request.toolChoice !== void 0 ? { toolChoice: request.toolChoice } : {},
			...request.parallelToolCalls !== void 0 ? { parallelToolCalls: request.parallelToolCalls } : {}
		});
		let items = normalized.items;
		const toolNames = [];
		if (Array.isArray(request.tools)) {
			const seen = /* @__PURE__ */ new Set();
			for (const tool of request.tools) {
				const name = String((tool?.function)?.name ?? tool?.name ?? "").trim();
				if (name !== "" && !seen.has(name)) {
					seen.add(name);
					toolNames.push(name);
				}
			}
		}
		const TOOL_ANCHOR = `\n\n[提示：所有本地文件、命令与插件状态检查必须调用工具在用户本机执行，禁止口头让用户自己运行命令、禁止编造结果；如需调用工具，仅输出一个完整 JSON 对象 {"content":"","tool_calls":[{"name":"...","arguments":{}}]}；收到【工具执行结果】后若任务未完成（如含 nextOffset 分页或未定位目标），直接继续输出下一个 tool_calls JSON，不要中途反问用户${toolNames.length > 0 ? `；当前可用工具名：[${toolNames.join(", ")}]` : ""}]`;
		const unifiedText = (current, system) => {
			const withSystem = system.trim() !== "";
			if (current.length === 1 && !withSystem) return current[0].text;
			const parts = [];
			if (withSystem) parts.push(`【系统设定】\n${system}`);
			let lastUserPart = -1;
			for (const item of current) {
				parts.push(`${item.role === "assistant" ? "助手" : "用户"}：${item.text}`);
				if (item.role === "user") lastUserPart = parts.length - 1;
			}
			if (toolsActive && lastUserPart >= 0) parts[lastUserPart] = `${parts[lastUserPart]}${TOOL_ANCHOR}`;
			return parts.join("\n\n");
		};
		const assemble = (current) => {
			const rawText = unifiedText(current, normalized.system);
			const text = hasAttachments && rawText.trim() === "" ? "请看这张图片并说明内容。" : rawText;
			const contentBlock = [];
			if (hasAttachments) contentBlock.push({
				block_type: 10052,
				block_id: randomUUID(),
				content: {
					attachment_block: { attachments },
					pc_event_block: ""
				},
				parent_id: "",
				meta_info: [],
				extra_info: {},
				append_fields: []
			});
			contentBlock.push({
				block_type: 1e4,
				block_id: randomUUID(),
				content: {
					text_block: {
						text,
						icon_url: "",
						icon_url_dark: "",
						summary: ""
					},
					pc_event_block: ""
				},
				parent_id: "",
				meta_info: [],
				extra_info: {},
				append_fields: []
			});
			const messages = [{
				local_message_id: randomUUID(),
				content_block: contentBlock,
				message_status: 0,
				index_in_section: 0
			}];
			const reuse = typeof request.conversationId === "string" && request.conversationId !== "";
			const lastMessageIndex = request.lastMessageIndex === void 0 ? null : request.lastMessageIndex;
			return {
				client_meta: {
					local_conversation_id: `local_${nowMs}`,
					conversation_id: request.conversationId ?? "",
					bot_id: firstString$3(launchCtx?.assistantBotId) ?? "7338286299411103781",
					last_section_id: "",
					last_message_index: reuse ? lastMessageIndex : null,
					local_permissions: [
						{
							permission_name: "ACCESS_COARSE_LOCATION",
							status: 2
						},
						{
							permission_name: "ACCESS_FINE_LOCATION",
							status: 2
						},
						{
							permission_name: "ACCESS_BACKGROUND_LOCATION",
							status: 2
						}
					]
				},
				messages,
				option: {
					create_time_ms: nowMs,
					agent_mode: agentMode,
					need_deep_think: deepThink ? 10001 : 0,
					scene_type: 0,
					unique_key: randomUUID(),
					start_seq: 0,
					need_create_conversation: !reuse,
					conversation_init_option: { need_ack_conversation: true },
					conversation_init_ext: {
						model_item_key: modelKey,
						reasoning_effort: String(effort),
						mode_id: modeId,
						agent_task_param: agentTaskParam
					},
					sse_recv_event_options: { support_chunk_delta: true },
					support_lazy_fetch_stream: true,
					recovery_option: {
						is_recovery: false,
						req_create_time_sec: Math.floor(nowMs / 1e3)
					},
					model_config: {
						model_item_key: modelKey,
						model_extra_params: {
							memory_profile: memoryProfile,
							total_window_size: String(windowSize)
						},
						reasoning_effort: effort
					},
					aggregate_params: {
						conversation_mode: String(convMode),
						mode_id: modeId,
						model_item_key: modelKey,
						agent_mode: String(agentMode),
						reasoning_effort: String(effort),
						mention_skill_list: JSON.stringify(request.mentionSkills ?? []),
						mention_plugin_list: "[]",
						mention_ext: "[{}]",
						provider_id: ""
					},
					conversation_mode: convMode,
					send_message_scene: "",
					collect_id: "",
					is_audio: false,
					answer_with_suggest: false,
					tts_switch: false,
					click_clear_context: false,
					from_suggest: false,
					is_regen: false,
					is_replace: false,
					is_from_click_option: false,
					is_from_click_softlink: false,
					disable_sse_cache: false,
					select_text_action: "",
					is_select_text: false,
					resend_for_regen: false,
					regen_query_id: [],
					edit_query_id: [],
					regen_instruction: "",
					no_replace_for_regen: false,
					message_from: 0,
					shared_app_name: "",
					shared_app_id: "",
					is_ai_playground: false,
					is_old_user: true,
					general_task_param: generalTaskParam,
					message_storage_type: 0,
					related_deleted_message_ids: {},
					connector_info_list: [],
					...typeof request.maxTokens === "number" && request.maxTokens > 0 ? { max_tokens: Math.min(Math.floor(request.maxTokens), 32768) } : {}
				},
				user_context: [],
				ext: {
					agent_mode: String(agentMode),
					use_deep_think: deepThink ? "10001" : "0",
					is_finish: "1",
					general_task_param: JSON.stringify(generalTaskParam),
					collection_id: "",
					commerce_credit_config_enable: "0"
				}
			};
		};
		const combinedChars = (current) => unifiedText(current, normalized.system).length;
		while (combinedChars(items) > 24e4 && items.length > 1) items = items.slice(1);
		const finalChars = combinedChars(items);
		if (finalChars > 262144) throw new DoubaoProviderError(`prompt too long: ${finalChars} characters exceed the ${DOUBAO_MAX_CHARS} limit`, {
			status: 400,
			code: "prompt_too_long"
		});
		return assemble(items);
	}
	/**
	* Stream chat events from `/chat/completion`.
	*
	* Transport hardening: a connect/header deadline plus a read-idle deadline
	* (reset on every chunk), both cancelled as soon as headers arrive / the
	* stream ends, and both chained to the caller's AbortSignal. A quota wall
	* that arrives as HTTP 200 is intercepted by buffering only while the text
	* prefix could still become a wall — ordinary replies are released on their
	* first event with zero added latency.
	*/
	async *chatStream(credential, request, signal) {
		const controller = new AbortController();
		const onAbort = () => controller.abort(signal?.reason);
		let connectTimer;
		let releaseHandshake;
		const releaseSlot = () => {
			const release = releaseHandshake;
			releaseHandshake = void 0;
			release?.();
		};
		let response;
		try {
			releaseHandshake = await this.acquireAccountHandshake(credential.accountId, signal);
			const launchCtx = await this.ensureLaunchContext(credential, signal);
			const identity = buildRequestIdentity(credential, launchCtx);
			const url = `${CHAT_ENDPOINT}${buildQueryUrl(identity)}`;
			const body = JSON.stringify(this.buildChatBody(request, launchCtx));
			await this.waitForHandshakeGap(credential.accountId, signal);
			if (signal?.aborted) throw abortErrorOf(signal);
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			connectTimer = setTimeout(() => controller.abort(/* @__PURE__ */ new Error(`连接上游超时（${DOUBAO_CONNECT_TIMEOUT_MS}ms）`)), DOUBAO_CONNECT_TIMEOUT_MS);
			this.lastChatConnectAt.set(credential.accountId, Date.now());
			response = await this.fetchImpl(url, {
				method: "POST",
				headers: this.headers(credential, identity),
				body,
				signal: controller.signal
			});
		} catch (error) {
			if (connectTimer !== void 0) clearTimeout(connectTimer);
			signal?.removeEventListener("abort", onAbort);
			releaseSlot();
			if (error instanceof DoubaoProviderError) {
				yield {
					type: "error",
					kind: classifyUpstreamError(error.status, error.code),
					code: error.code,
					message: redactSensitiveText(error.message),
					raw: error
				};
				return;
			}
			const provider = classifyDoubaoError(error instanceof Error ? error : new Error(String(error)), 502);
			const message = redactSensitiveText(provider.message);
			yield {
				type: "error",
				kind: providerKindOf(provider),
				code: provider.code,
				message,
				raw: provider
			};
			return;
		} finally {
			releaseSlot();
		}
		if (connectTimer !== void 0) clearTimeout(connectTimer);
		const setCookieHeader = readSetCookie(response.headers);
		if (setCookieHeader && this.onSetCookies) this.onSetCookies(credential.accountId, setCookieHeader);
		if (!response.ok || !response.body) {
			const text = response.body ? await response.text().catch(() => "") : "";
			signal?.removeEventListener("abort", onAbort);
			const provider = classifyDoubaoError(text || `HTTP ${response.status}`, response.status);
			const message = redactSensitiveText(provider.message || text);
			yield {
				type: "error",
				kind: providerKindOf(provider),
				code: provider.code,
				message,
				raw: provider
			};
			return;
		}
		const idleState = {};
		const armIdle = () => {
			if (idleState.timer !== void 0) clearTimeout(idleState.timer);
			idleState.timer = setTimeout(() => controller.abort(/* @__PURE__ */ new Error(`读取上游流超时（${DOUBAO_STREAM_READ_IDLE_MS}ms 无数据）`)), DOUBAO_STREAM_READ_IDLE_MS);
		};
		const streamWithIdle = { async *[Symbol.asyncIterator]() {
			const reader = response.body.getReader();
			try {
				armIdle();
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					armIdle();
					if (value !== void 0) yield value;
				}
			} finally {
				if (idleState.timer !== void 0) clearTimeout(idleState.timer);
				reader.releaseLock();
			}
		} };
		try {
			let heldText = "";
			let buffering = true;
			let released = false;
			for await (const event of parseDoubaoFrames(streamWithIdle)) {
				if (event.type === "reasoning") {
					yield event;
					continue;
				}
				if (buffering && !released && event.type === "text") {
					heldText += event.text;
					const probe = probeQuotaWall(heldText);
					if (probe.wall) {
						const wall = quotaWallError(heldText, probe.resetsAt);
						const message = redactSensitiveText(wall.message);
						yield {
							type: "error",
							kind: "quota_exhausted",
							code: wall.code,
							message,
							raw: wall
						};
						controller.abort();
						return;
					}
					if (!probe.hold) {
						buffering = false;
						released = true;
						yield {
							type: "text",
							text: heldText
						};
						heldText = "";
					}
					continue;
				}
				if (buffering && !released && event.type !== "ack") {
					buffering = false;
					if (heldText !== "") {
						yield {
							type: "text",
							text: heldText
						};
						heldText = "";
					}
				}
				yield event;
			}
			if (heldText !== "") yield {
				type: "text",
				text: heldText
			};
		} catch (error) {
			const provider = classifyDoubaoError(error instanceof Error ? error : new Error(String(error)), 502);
			const message = redactSensitiveText(provider.message);
			yield {
				type: "error",
				kind: providerKindOf(provider),
				code: provider.code,
				message,
				raw: provider
			};
		} finally {
			if (idleState.timer !== void 0) clearTimeout(idleState.timer);
			signal?.removeEventListener("abort", onAbort);
		}
	}
	/**
	* Low-level IM call for conversation lease bookkeeping (find / delete).
	* Mirrors the desktop client's `request()` on the `/im/*` routes.
	*/
	async imRequest(credential, path, cmd, key, body, timeoutMs = DOUBAO_CONNECT_TIMEOUT_MS) {
		const identity = buildRequestIdentity(credential);
		const url = `${DOUBAO_UPSTREAM_ORIGIN}${path}${buildQueryUrl(identity)}`;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(/* @__PURE__ */ new Error("IM 请求超时")), timeoutMs);
		try {
			const response = await this.fetchImpl(url, {
				method: "POST",
				headers: {
					...this.headers(credential, identity),
					"content-type": "application/json",
					"x-dsh-im-cmd": String(cmd)
				},
				body: JSON.stringify({
					cmd,
					...body,
					...key ? { key } : {}
				}),
				signal: controller.signal
			});
			const text = await response.text().catch(() => "");
			if (!response.ok) {
				const provider = classifyDoubaoError(text || `HTTP ${response.status}`, response.status);
				throw new Error(redactSensitiveText(provider.message || text));
			}
			if (text === "") return void 0;
			try {
				return JSON.parse(text);
			} catch {
				return text;
			}
		} finally {
			clearTimeout(timer);
		}
	}
};
/** Map a unified provider error onto the shim's `UpstreamErrorKind` vocabulary. */
function providerKindOf(error) {
	switch (error.code) {
		case "sign_in_required":
		case "sign_in_expired": return "session_dead";
		case "invalid_param": return "client";
		case "captcha_required": return "risk_challenge";
		case "checkin_rejected": return "risk_challenge";
		case "rate_limited": return "rate_limit";
		case "quota_exhausted": return "quota_exhausted";
		case "upstream_error": return "server";
		default: return "transport";
	}
}
function readSetCookie(headers) {
	const withGetSetCookie = headers;
	if (typeof withGetSetCookie.getSetCookie === "function") {
		const values = withGetSetCookie.getSetCookie();
		if (values.length) return values.join("; ");
	}
	return headers.get("set-cookie") ?? void 0;
}
// src/catalog.ts
/** pi-ai thinking tiers, in DSH order (`off` is handled separately). */
const THINKING_LEVELS = [
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
/** Models whose thinking cannot be disabled by the user's `off` selection. */
const REFUSES_OFF_MODEL_IDS = Object.freeze(["doubao-thinking-pro", "deepseek-r1"]);
function reasoning(efforts, defaultEffort, canDisableThinking = true) {
	return {
		supportedEfforts: efforts,
		defaultEffort,
		canDisableThinking
	};
}
/**
* Static fallback roster, mirroring the live web model menu captured on
* 2026-12-15 (21 real models). Used only until a live `_ROUTER_DATA` read
* succeeds; `creditMultiplier`/`rateLabel` are refreshed from the live answer.
* `id` is the upstream `model_item_key`, so a chat request always names the
* exact model the web client would send.
*/
const FALLBACK_DOUBAO_MODELS = [
	{
		id: "9",
		name: "自动",
		modelItemKey: "9",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 256e3,
		maxTokens: 32768,
		creditMultiplier: 0,
		rateLabel: "小额免费",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "high")
	},
	{
		id: "person-deepseek-v4-1-flash-261017",
		name: "DeepSeek V4.1 Flash",
		modelItemKey: "person-deepseek-v4-1-flash-261017",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .01,
		rateLabel: "限时优惠 0.01x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "seed-2-2-preview",
		name: "豆包 2.2 Preview",
		modelItemKey: "seed-2-2-preview",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 256e3,
		maxTokens: 32768,
		creditMultiplier: .05,
		rateLabel: "限时优惠 0.05x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "high")
	},
	{
		id: "seed-lite-7b",
		name: "豆包 2.1 Lite",
		modelItemKey: "seed-lite-7b",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 256e3,
		maxTokens: 32768,
		creditMultiplier: .01,
		rateLabel: "限时优惠 0.01x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "high")
	},
	{
		id: "0",
		name: "快速",
		modelItemKey: "0",
		modeId: "1",
		conversationMode: "chat",
		contextWindow: 128e3,
		maxTokens: 32768,
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "low")
	},
	{
		id: "3",
		name: "专家",
		modelItemKey: "3",
		modeId: "1",
		conversationMode: "chat",
		contextWindow: 128e3,
		maxTokens: 32768,
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "medium")
	},
	{
		id: "5",
		name: "豆包 2.1 Pro",
		modelItemKey: "5",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 256e3,
		maxTokens: 32768,
		creditMultiplier: .65,
		rateLabel: "0.65x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "high")
	},
	{
		id: "person-glm-5-4",
		name: "GLM 5.4",
		modelItemKey: "person-glm-5-4",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .8,
		rateLabel: "0.80x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"high",
			"max"
		], "high")
	},
	{
		id: "person-qwen4-max",
		name: "Qwen 4 Max",
		modelItemKey: "person-qwen4-max",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .47,
		rateLabel: "0.47x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"high",
			"xhigh"
		], "high")
	},
	{
		id: "person-kimi-k3-1-pro-261111",
		name: "Kimi K3.1 Pro",
		modelItemKey: "person-kimi-k3-1-pro-261111",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .95,
		rateLabel: "0.95x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "person-kimi-k3-1-pro-highspeed-261111",
		name: "Kimi K3.1 Pro 高速",
		modelItemKey: "person-kimi-k3-1-pro-highspeed-261111",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: 1.44,
		rateLabel: "1.44x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "person-kimi-k3-261111",
		name: "Kimi K3",
		modelItemKey: "person-kimi-k3-261111",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: 1.48,
		rateLabel: "1.48x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "person-glm-5-3-261111",
		name: "GLM 5.3",
		modelItemKey: "person-glm-5-3-261111",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .8,
		rateLabel: "0.80x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"high",
			"max"
		], "high")
	},
	{
		id: "person-glm-5-3-flash-261111",
		name: "GLM 5.3 Flash",
		modelItemKey: "person-glm-5-3-flash-261111",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .08,
		rateLabel: "0.08x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"high",
			"max"
		], "high")
	},
	{
		id: "person-deepseek-v4-pro-ga-260813",
		name: "DeepSeek V4 Pro",
		modelItemKey: "person-deepseek-v4-pro-ga-260813",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .46,
		rateLabel: "0.46x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "person-qwen3-8-max",
		name: "Qwen 3.8 Max",
		modelItemKey: "person-qwen3-8-max",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .74,
		rateLabel: "0.74x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"high",
			"xhigh"
		], "high")
	},
	{
		id: "person-qwen3-8-flash",
		name: "Qwen 3.8 Flash",
		modelItemKey: "person-qwen3-8-flash",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .05,
		rateLabel: "0.05x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"high",
			"xhigh"
		], "high")
	},
	{
		id: "person-minimax-m4",
		name: "MiniMax M4",
		modelItemKey: "person-minimax-m4",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .38,
		rateLabel: "0.38x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "person-step-5",
		name: "Step 5",
		modelItemKey: "person-step-5",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .38,
		rateLabel: "0.38x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high",
			"xhigh",
			"max"
		], "high")
	},
	{
		id: "person-mimo-v2-6-pro",
		name: "MiMo V2.6 Pro",
		modelItemKey: "person-mimo-v2-6-pro",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .07,
		rateLabel: "0.07x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "high")
	},
	{
		id: "person-mimo-v2-6-flash",
		name: "MiMo V2.6 Flash",
		modelItemKey: "person-mimo-v2-6-flash",
		modeId: "3",
		conversationMode: "office",
		contextWindow: 3e5,
		maxTokens: 32768,
		creditMultiplier: .03,
		rateLabel: "0.03x",
		supportsImages: true,
		multimodal: true,
		reasoning: reasoning([
			"low",
			"medium",
			"high"
		], "high")
	}
];
function fallbackModelsFor() {
	return FALLBACK_DOUBAO_MODELS.map((model) => ({ ...model }));
}
/**
* Normalize a model id into its stable comparison key. Upstream sometimes
* emits `person-deepseek-v4.1-flash` where the baseline uses
* `person-deepseek-v4-1-flash`; treating the two as different produced
* duplicate rows in the served catalog. Dots collapse to dashes so both spell
* the same key.
*/
function normalizeModelId(id) {
	return id.replace(/\./gu, "-");
}
/**
* Overlay live capability onto a saved entry. The saved row keeps IDENTITY
* (id/name/context window); the live row contributes capability fields only.
*/
function overlayLiveCapabilities(saved, live) {
	if (!live) return saved;
	const overlay = {};
	if (live.reasoning !== void 0) overlay.reasoning = live.reasoning;
	if (live.supportsImages !== void 0) overlay.supportsImages = live.supportsImages;
	if (live.multimodal !== void 0) overlay.multimodal = live.multimodal;
	if (Object.keys(overlay).length === 0) return saved;
	return {
		...saved,
		...overlay
	};
}
/**
* The live roster, with saved-only models appended. Live order is preserved;
* live wins on every shared id.
*/
function mergeRoster(saved, live) {
	const savedByKey = /* @__PURE__ */ new Map();
	for (const model of saved) {
		const key = normalizeModelId(model.id);
		if (!savedByKey.has(key)) savedByKey.set(key, model);
	}
	const merged = [];
	const seen = /* @__PURE__ */ new Set();
	for (const model of live) {
		const key = normalizeModelId(model.id);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(overlayLiveCapabilities(savedByKey.get(key) ?? model, model));
	}
	for (const model of saved) {
		const key = normalizeModelId(model.id);
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(model);
	}
	return merged;
}
/**
* SSR `/chat` menu union with the built-in baseline: live rows win, any
* baseline row whose normalized id is absent is appended. This is strictly
* additive — a free/Feishu account menu that lists only two models never
* overwrites the full baseline roster.
*/
function unionWithBaseline(live, baseline = FALLBACK_DOUBAO_MODELS) {
	return mergeRoster(baseline, live);
}
/** The roster served by an upstream read: live-first, saved rows kept. */
function resolveRoster(saved, live) {
	return mergeRoster(saved, live);
}
/** Fingerprint of the fields that matter, for write-decision identity checks. */
function catalogFingerprint(models) {
	return JSON.stringify(models.map((model) => ({
		id: model.id,
		...model.reasoning === void 0 ? {} : { reasoning: model.reasoning },
		...model.creditMultiplier === void 0 ? {} : { creditMultiplier: model.creditMultiplier },
		...model.supportsImages === void 0 ? {} : { supportsImages: model.supportsImages }
	})));
}
/** The saved directory repaired against the live roster. Selection untouched. */
function repairedCatalog(saved, live) {
	return mergeRoster(saved, live);
}
/**
* Overlay ONLY price fields onto saved rows. Never adds or removes a row,
* never touches a user selection, and keeps the saved rate when the live row
* has no price (an absent price is not a price of zero).
*/
function withLiveMultipliers(saved, live) {
	const liveById = /* @__PURE__ */ new Map();
	for (const model of live) {
		const key = normalizeModelId(model.id);
		if (!liveById.has(key)) liveById.set(key, model);
	}
	let changed = false;
	const next = saved.map((model) => {
		const fresh = liveById.get(normalizeModelId(model.id));
		if (!fresh) return model;
		if (!(fresh.rateLabel !== void 0 && (fresh.rateLabel !== model.rateLabel || fresh.creditMultiplier !== model.creditMultiplier))) return model;
		changed = true;
		return {
			...model,
			...fresh.rateLabel !== void 0 ? { rateLabel: fresh.rateLabel } : {},
			...fresh.creditMultiplier !== void 0 ? { creditMultiplier: fresh.creditMultiplier } : {}
		};
	});
	return changed ? next : saved;
}
/**
* Apply the user's enabled-id selection and per-model context budgets. An
* empty `enabledIds` means "no explicit selection — expose the whole roster".
*/
function deriveCatalog(roster, enabledIds, contextBudgets) {
	const enabled = new Set([...enabledIds].map(normalizeModelId));
	return roster.filter((model) => enabled.size === 0 || enabled.has(normalizeModelId(model.id))).map((model) => {
		const budget = contextBudgets[model.id] ?? contextBudgets[normalizeModelId(model.id)];
		if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) return model;
		return {
			...model,
			contextWindow: Math.floor(budget)
		};
	});
}
/** Stamp image capability from the saved image-id selection. */
function withImageSelection(models, imageIds) {
	const selected = new Set([...imageIds].map(normalizeModelId));
	return models.map((model) => {
		const supports = selected.has(normalizeModelId(model.id));
		if (model.supportsImages === supports && model.multimodal === supports) return model;
		return {
			...model,
			supportsImages: supports,
			multimodal: supports
		};
	});
}
/** Resolve which model ids are image-capable: explicit selection wins. */
function effectiveImageIds(savedImageIds, explicit, roster) {
	if (explicit) return [...savedImageIds];
	return roster.filter((model) => model.supportsImages === true).map((model) => model.id);
}
/** Stamp effective thinking-off state. `REFUSES_OFF_MODEL_IDS` always wins. */
function withEffectiveOff(models, offIds) {
	const off = new Set([...offIds].map(normalizeModelId));
	const refuses = new Set(REFUSES_OFF_MODEL_IDS.map(normalizeModelId));
	return models.map((model) => {
		const reasoningBlock = model.reasoning;
		const mustRefuse = refuses.has(normalizeModelId(model.id));
		const canDisable = mustRefuse ? false : reasoningBlock?.canDisableThinking !== false;
		const wantsOff = off.has(normalizeModelId(model.id)) && !mustRefuse;
		const nextReasoning = reasoningBlock ? {
			...reasoningBlock,
			canDisableThinking: canDisable,
			refusesOff: mustRefuse,
			...wantsOff ? { defaultEffort: void 0 } : {}
		} : void 0;
		if (nextReasoning?.canDisableThinking === reasoningBlock?.canDisableThinking && nextReasoning?.refusesOff === reasoningBlock?.refusesOff && !wantsOff) return model;
		return {
			...model,
			...nextReasoning ? { reasoning: nextReasoning } : {}
		};
	});
}
/** The one tier a model dispatches at when the caller names none. */
function defaultEffortFor(model, savedEfforts = {}) {
	const supported = model.reasoning?.supportedEfforts ?? [];
	const declared = THINKING_LEVELS.filter((level) => supported.includes(level));
	if (declared.length === 0) return void 0;
	const asked = savedEfforts[model.id] ?? savedEfforts[normalizeModelId(model.id)];
	if (typeof asked === "string" && declared.includes(asked)) return asked;
	const upstreamDefault = model.reasoning?.defaultEffort;
	if (typeof upstreamDefault === "string" && declared.includes(upstreamDefault)) return upstreamDefault;
	return declared[Math.floor(declared.length / 2)];
}
// src/catalog-sync.ts
/** Cache lifetimes for the upstream catalog read. */
const CATALOG_SUCCESS_TTL_MS = 6e4;
const CATALOG_FAILURE_TTL_MS = 6e5;
/**
* Single-flight, TTL-cached upstream fetch. Concurrent callers share one
* in-flight promise; a success is cached for 60s, a failure for 10m so a
* failing upstream is never hammered by repeated refreshes.
*/
var CatalogSingleFlight = class {
	fetchImpl;
	cache;
	inFlight;
	constructor(fetchImpl) {
		this.fetchImpl = fetchImpl;
	}
	/** Number of upstream calls actually issued (exposed for tests). */
	calls = 0;
	get(nowMs = Date.now()) {
		if (this.cache === void 0) return void 0;
		if (this.cache.expiresAtMs <= nowMs) {
			this.cache = void 0;
			return;
		}
		return this.cache.value;
	}
	/** Whether an unexpired cache entry exists (including a cached failure). */
	hasFreshCache(nowMs) {
		if (this.cache === void 0) return false;
		if (this.cache.expiresAtMs <= nowMs) {
			this.cache = void 0;
			return false;
		}
		return true;
	}
	async run(nowMs = Date.now()) {
		if (this.hasFreshCache(nowMs)) return this.cache?.value;
		if (this.inFlight !== void 0) return this.inFlight;
		this.inFlight = (async () => {
			let value;
			let ttl;
			try {
				this.calls += 1;
				value = await this.fetchImpl();
				ttl = CATALOG_SUCCESS_TTL_MS;
			} catch {
				value = void 0;
				ttl = CATALOG_FAILURE_TTL_MS;
			}
			this.cache = {
				expiresAtMs: nowMs + ttl,
				value
			};
			return value;
		})().finally(() => {
			this.inFlight = void 0;
		});
		return this.inFlight;
	}
	invalidate() {
		this.cache = void 0;
	}
};
var DoubaoCatalog = class {
	models;
	currentOrigin;
	degradation;
	usableFlag = false;
	constructor(initial, origin = "fallback") {
		this.models = initial ? initial.map((model) => ({ ...model })) : fallbackModelsFor();
		this.currentOrigin = initial ? origin : "fallback";
	}
	/** The roster currently served. */
	current() {
		return this.models;
	}
	get origin() {
		return this.currentOrigin;
	}
	get degraded() {
		return this.degradation;
	}
	/** Whether any live account has made this catalog usable. */
	setUsable(hasAccount) {
		this.usableFlag = Boolean(hasAccount);
	}
	get usable() {
		return this.usableFlag;
	}
	/** Whether a fresh upstream (not fallback/saved) roster has been loaded. */
	hasLiveRoster() {
		return this.currentOrigin === "upstream" || this.currentOrigin === "derived";
	}
	/** Replace the roster. `degraded` records why an upstream read fell back. */
	set(models, origin, degraded) {
		this.models = models.map((model) => ({ ...model }));
		this.currentOrigin = origin;
		this.degradation = degraded;
	}
	/** Refresh only the price fields of existing rows (no add/remove). */
	applyLiveMultipliers(live) {
		const next = withLiveMultipliers(this.models, live);
		if (next === this.models) return false;
		this.models = next;
		return true;
	}
	/** Whether the saved roster is byte-identical to the static fallback. */
	isFallbackSnapshot(saved = this.models) {
		if (saved.length !== FALLBACK_DOUBAO_MODELS.length) return false;
		return catalogFingerprint(saved) === catalogFingerprint(FALLBACK_DOUBAO_MODELS);
	}
	/**
	* Additive live-roster update: live wins, baseline models are never dropped.
	* Used by the SSR `/chat` menu path where a sparse menu must not shrink the
	* served catalog.
	*/
	unionBaseline(live, origin = "upstream") {
		this.set(unionWithBaseline(live, this.models), origin);
	}
};
// src/quota.ts
/** Five-minute quota TTL, matching the refresh cadence of the account panel. */
const QUOTA_TTL_MS = 3e5;
const QUOTA_SECTIONS = [
	"window_limit_section",
	"enterprise_window_limit_section",
	"quota_package_section",
	"incentive_quota_section"
];
function asRecord$3(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function toNumber$1(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value.trim().replace(/,/g, ""));
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}
function toMs(value) {
	if (value === void 0 || value === null || value === "") return void 0;
	const raw = toNumber$1(value);
	if (raw <= 0) return void 0;
	return raw > 1e11 ? Math.floor(raw) : Math.floor(raw * 1e3);
}
/** Map the upstream numeric/enum window type into the normalized vocabulary. */
function classifyWindowType(value) {
	if (typeof value === "number") {
		if (value === 1) return "5h";
		if (value === 2) return "7d";
		if (value === 4) return "package";
		if (value === 3) return "monthly";
		return "other";
	}
	if (typeof value === "string") {
		const key = value.toLowerCase();
		if (key === "5h" || key.includes("5hour") || key.includes("5_hour") || key === "1") return "5h";
		if (key === "7d" || key.includes("7day") || key.includes("7_day") || key === "2") return "7d";
		if (key.includes("package") || key.includes("套餐") || key === "4") return "package";
		if (key.includes("month") || key.includes("月") || key === "3") return "monthly";
		return "other";
	}
	return "other";
}
/** Normalize one upstream `window_limits[]` entry. */
function normalizeWindow(raw) {
	const total = toNumber$1(raw.total_amount ?? raw.totalAmount ?? raw.total);
	const used = toNumber$1(raw.used_amount ?? raw.usedAmount ?? raw.used);
	const unlimited = raw.unlimited === true || raw.unlimited === "true" || total <= 0;
	const exemption = raw.exemption === true || raw.exemption === "true" || unlimited;
	const usedPercent = total > 0 ? Math.max(0, Math.min(100, used / total * 100)) : toNumber$1(raw.used_percent ?? raw.usedPercent);
	return {
		windowType: classifyWindowType(raw.window_type ?? raw.windowType),
		total,
		used,
		usedPercent: Math.round(usedPercent * 100) / 100,
		remainingPercent: Math.round(Math.max(0, 100 - usedPercent) * 100) / 100,
		startTimeMs: toMs(raw.start_time ?? raw.startTime),
		endTimeMs: toMs(raw.end_time ?? raw.endTime),
		unlimited,
		exemption
	};
}
/**
* Flatten the raw quota response into a `DoubaoQuotaSummary`.
*
* `exhausted` is true only when every non-exempt, non-unlimited window is at
* or over its total. An empty window list means "not exhausted" (unknown is
* not exhausted). `nextResetAtMs` is the earliest future window end.
*/
function normalizeQuotaSummary(raw, nowMs = Date.now()) {
	const root = asRecord$3(raw) ?? {};
	const data = asRecord$3(root.data) ?? root;
	const windows = [];
	for (const sectionName of QUOTA_SECTIONS) {
		const section = asRecord$3(data[sectionName]);
		if (!section) continue;
		const groups = section.window_limit_groups ?? section.windowLimitGroups;
		if (!Array.isArray(groups)) continue;
		for (const groupValue of groups) {
			const group = asRecord$3(groupValue);
			const limits = group?.window_limits ?? group?.windowLimits;
			if (!Array.isArray(limits)) continue;
			for (const limitValue of limits) {
				const limit = asRecord$3(limitValue);
				if (limit) windows.push(normalizeWindow(limit));
			}
		}
	}
	const countable = windows.filter((window) => !window.unlimited && !window.exemption);
	const exhausted = countable.length > 0 && countable.every((window) => window.used >= window.total);
	const futureEnds = windows.map((window) => window.endTimeMs).filter((value) => value !== void 0 && value > nowMs);
	const nextResetAtMs = futureEnds.length ? Math.min(...futureEnds) : void 0;
	const memberInfo = asRecord$3(data.member_info) ?? asRecord$3(data.memberInfo);
	const hasActiveSubscription = memberInfo?.hasActiveSubscription === true || memberInfo?.has_active_subscription === true || data.hasActiveSubscription === true;
	const display = asRecord$3((asRecord$3(data.current_subscription) ?? asRecord$3(data.currentSubscription))?.display);
	const planName = firstString$2(display?.product_name, display?.productName, display?.short_name, display?.shortName, memberInfo?.plan_name, memberInfo?.planName, memberInfo?.membership_name, data.planName);
	return {
		hasActiveSubscription,
		...planName ? { planName } : {},
		windows,
		fetchedAtMs: nowMs,
		exhausted,
		...nextResetAtMs !== void 0 ? { nextResetAtMs } : {}
	};
}
function firstString$2(...values) {
	for (const value of values) if (typeof value === "string" && value !== "") return value;
}
/** Per-account quota cache with a five-minute TTL. */
var DoubaoQuotaCache = class {
	ttlMs;
	entries = /* @__PURE__ */ new Map();
	constructor(ttlMs = QUOTA_TTL_MS) {
		this.ttlMs = ttlMs;
	}
	get(accountId, nowMs = Date.now()) {
		const entry = this.entries.get(accountId);
		if (!entry) return void 0;
		if (entry.expiresAtMs <= nowMs) {
			this.entries.delete(accountId);
			return;
		}
		return entry.summary;
	}
	set(accountId, summary, nowMs = Date.now()) {
		this.entries.set(accountId, {
			summary,
			expiresAtMs: nowMs + this.ttlMs
		});
	}
	/** Invalidate one account, or every cached account. */
	invalidate(accountId) {
		if (accountId === void 0) this.entries.clear();
		else this.entries.delete(accountId);
	}
	get size() {
		return this.entries.size;
	}
};
// src/account-pool-store.ts
/**
* Measurement-only persistence for pool probes. User preferences live in
* `Config.pool`; this file NEVER writes preferences, only observed facts.
*/
/** Default pool-probe file: `<DSH_HOME>/.doubao-pool.json`. */
function defaultPoolProbesPath() {
	const home = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : join(homedir(), ".dsh");
	return join(home, ".doubao-pool.json");
}
var AccountPoolStore = class {
	path;
	cache;
	constructor(options = {}) {
		this.path = options.path ?? defaultPoolProbesPath();
	}
	async read() {
		if (this.cache) return this.cache;
		const map = /* @__PURE__ */ new Map();
		try {
			const raw = await readFile(this.path, "utf8");
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				const doc = parsed;
				const source = Array.isArray(doc.probes) ? doc.probes : Object.values(parsed);
				for (const item of source) if (isProbe(item) && item.accountId !== "") map.set(item.accountId, item);
			}
		} catch {}
		this.cache = map;
		return map;
	}
	async readAll() {
		const map = await this.read();
		return Object.fromEntries(map);
	}
	async writeAll(probes) {
		const map = /* @__PURE__ */ new Map();
		for (const [key, value] of Object.entries(probes)) if (isProbe(value)) map.set(key, value);
		await this.persist(map);
	}
	async mergeProbe(record) {
		const map = await this.read();
		map.set(record.accountId, record);
		await this.persist(map);
	}
	async remove(accountId) {
		const map = await this.read();
		if (map.delete(accountId)) await this.persist(map);
	}
	/**
	* Clear cooldownUntilMs from one probe record (when accountId is given) or
	* from every probe record. Returns how many records were actually changed.
	*/
	async clearCooldown(accountId) {
		const map = await this.read();
		let cleared = 0;
		const ids = accountId === void 0 ? [...map.keys()] : [accountId];
		for (const id of ids) {
			const record = map.get(id);
			if (record === void 0 || record.cooldownUntilMs === void 0) continue;
			const updated = { ...record };
			delete updated.cooldownUntilMs;
			map.set(id, updated);
			cleared += 1;
		}
		if (cleared > 0) await this.persist(map);
		return cleared;
	}
	async persist(map) {
		const dir = dirname(this.path);
		await mkdir(dir, { recursive: true });
		const tmp = join(dir, `.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
		const payload = JSON.stringify({
			version: 1,
			probes: [...map.values()]
		}, null, 2);
		await writeFile(tmp, payload, { mode: 384 });
		try {
			await rename(tmp, this.path);
		} catch (error) {
			await unlink(tmp).catch(() => void 0);
			throw error;
		}
		this.cache = map;
	}
};
function isProbe(value) {
	if (typeof value !== "object" || value === null) return false;
	const p = value;
	return typeof p.accountId === "string" && typeof p.modelId === "string" && typeof p.usable === "boolean" && typeof p.status === "number" && typeof p.checkedAtMs === "number";
}
/** Convenience free functions matching the module's public contract. */
async function readPoolProbes(path) {
	return new AccountPoolStore({ path }).readAll();
}
async function writePoolProbes(probes, path) {
	return new AccountPoolStore({ path }).writeAll(probes);
}
async function mergePoolProbe(record, path) {
	return new AccountPoolStore({ path }).mergeProbe(record);
}
// src/account-pool.ts
const MINUTE = 6e4;
const HOUR = 60 * MINUTE;
const CHALLENGE_CODES = /* @__PURE__ */ new Set(["710022004", "710012004"]);
/** Extract a 9-digit upstream code in numeric or string form. */
function nineDigitCode(code) {
	if (code === void 0) return void 0;
	return /(\d{9})/u.exec(String(code))?.[1];
}
function isChallengeCode(code) {
	const extracted = nineDigitCode(code);
	return extracted !== void 0 && CHALLENGE_CODES.has(extracted);
}
/**
* Account cooldown in milliseconds by upstream error kind.
* Non-account-blocking kinds return 0.
*/
function cooldownOf(input) {
	const nowMs = input.nowMs ?? Date.now();
	switch (input.kind) {
		case "risk_challenge":
			if (input.isChallenge === true || isChallengeCode(input.code)) return 5 * MINUTE;
			return 60 * MINUTE;
		case "quota_exhausted":
			if (input.resetsAt !== void 0) return Math.max(0, input.resetsAt * 1e3 - nowMs);
			if (input.nextResetAtMs !== void 0 && input.nextResetAtMs > nowMs) return input.nextResetAtMs - nowMs;
			return 30 * MINUTE;
		case "rate_limit": return input.retryAfterMs !== void 0 && input.retryAfterMs > 0 ? input.retryAfterMs : 5 * MINUTE;
		case "session_dead": return 24 * HOUR;
		case "transport":
		case "server": return 2 * MINUTE;
		case "client":
		case "content_moderation":
		case "model_unavailable": return 0;
	}
}
/**
* Detect a risk/slider challenge from an upstream code or error body.
* Pure: no I/O, no clock access.
*/
function isChallengeError(code, body) {
	if (isChallengeCode(code)) return true;
	const text = typeof body === "string" ? body : JSON.stringify(body ?? {});
	if (/decision["']?\s*[:=]\s*(?:true|1|"true")/iu.test(text)) return true;
	if (/slide[\s_-]*verify|shark_admin|captcha|\bchallenge\b/iu.test(text)) return true;
	return false;
}
/** Map an upstream error code to its kind (best-effort, message-based fallback). */
function upstreamErrorKindOf(status, body) {
	const text = typeof body === "string" ? body : JSON.stringify(body ?? {});
	const code = /(\d{9})/u.exec(text)?.[1];
	if (code === "710022004") return "risk_challenge";
	if (code === "710022002") return "rate_limit";
	if (code === "710012000") return "session_dead";
	if (status === 401 || status === 403) return "session_dead";
	if (status === 429) return "rate_limit";
	if (status === 0) return "transport";
	if (status >= 500) return "server";
	if (/credit|quota|额度|积分不足/iu.test(text)) return "quota_exhausted";
	if (/moderation|违规|content policy/iu.test(text)) return "content_moderation";
	if (/model.*(not found|unavailable)/iu.test(text)) return "model_unavailable";
	return "client";
}
/**
* Pure ranking: opt-in members only; exclude cooling-down / dead / below-floor
* accounts; manual order first, then soonest reset, higher remaining quota,
* freshest credential.
*/
function rankPool(input) {
	const nowMs = input.nowMs ?? Date.now();
	const prefs = input.preferences;
	const memberIds = new Set(prefs.memberAccountIds ?? []);
	const manualOrder = /* @__PURE__ */ new Map();
	for (const [index, id] of (prefs.orderAccountIds ?? []).entries()) if (!manualOrder.has(id)) manualOrder.set(id, index);
	const creditFloor = prefs.creditFloor ?? 0;
	const rows = input.members.map((member) => {
		const id = member.account.accountId;
		let excludedBy;
		if (!memberIds.has(id)) excludedBy = "not-member";
		else if (member.probe?.kind === "session_dead") excludedBy = "session-dead";
		else if (member.probe?.cooldownUntilMs !== void 0 && member.probe.cooldownUntilMs > nowMs) excludedBy = "cooldown";
		else if (creditFloor > 0 && member.remainingPercent !== void 0 && member.remainingPercent < creditFloor) excludedBy = "below-credit-floor";
		return {
			...member,
			...excludedBy === void 0 ? {} : { excludedBy }
		};
	});
	rows.sort((left, right) => {
		const lu = left.excludedBy === void 0;
		const ru = right.excludedBy === void 0;
		if (lu !== ru) return lu ? -1 : 1;
		if (!lu && !ru && left.excludedBy !== right.excludedBy) return String(left.excludedBy).localeCompare(String(right.excludedBy));
		const lo = manualOrder.get(left.account.accountId) ?? Number.POSITIVE_INFINITY;
		const ro = manualOrder.get(right.account.accountId) ?? Number.POSITIVE_INFINITY;
		if (lo !== ro) return lo - ro;
		const lReset = left.nextResetAtMs ?? Number.POSITIVE_INFINITY;
		const rReset = right.nextResetAtMs ?? Number.POSITIVE_INFINITY;
		if (lReset !== rReset) return lReset - rReset;
		const lRemain = left.remainingPercent ?? 0;
		const rRemain = right.remainingPercent ?? 0;
		if (lRemain !== rRemain) return rRemain - lRemain;
		const lIssued = left.account.issuedAtMs ?? 0;
		const rIssued = right.account.issuedAtMs ?? 0;
		if (lIssued !== rIssued) return rIssued - lIssued;
		return left.account.accountId.localeCompare(right.account.accountId);
	});
	return rows;
}
/** Select the first usable account from a ranked pool. */
function pickFromRanked(rows) {
	return rows.find((row) => row.excludedBy === void 0)?.account;
}
/**
* Probe every target serially (never parallel — a whole-pool burst is the
* fastest way to trip the upstream volume limit). Never throws: one dead
* account becomes a row and the batch continues.
*/
async function testAllAccounts(targets, modelId, deps) {
	const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const now = deps.nowMs ?? Date.now;
	const rows = [];
	for (const [index, target] of targets.entries()) {
		if (index > 0) await sleep(400);
		let row;
		try {
			const credential = await deps.credentialFor(target.accountId);
			if (!credential) row = {
				accountId: target.accountId,
				modelId,
				usable: false,
				status: 0,
				kind: "session_dead",
				message: "no stored credential for this account",
				checkedAtMs: now()
			};
			else row = await deps.probe(credential, modelId);
		} catch (error) {
			row = {
				accountId: target.accountId,
				modelId,
				usable: false,
				status: 0,
				kind: "transport",
				message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
				checkedAtMs: now()
			};
		}
		rows.push(row);
		deps.onRow?.(row);
	}
	return rows;
}
// src/conversation-reuse.ts
/**
* Real multi-turn conversation reuse for the Doubao upstream.
*
* The key insight: the query sent for turn N is `[..A1, U2]` while the
* message list persisted after turn N is `[..A1, U2, A2]`. Hashing the whole
* list with `slice(0, -1)` therefore yields two *different* keys and produces
* a 100% cache miss. We instead hash the "settled prefix": every message
* strictly before the last assistant reply. Both shapes then hash to the same
* key, so a follow-up turn actually reuses the stored conversation id.
*
* All persistence is atomic (`.part` + rename) and every timestamp comes from
* an injectable clock so tests can advance time without sleeping.
*/
const CONVERSATION_TTL_MS = 72e5;
function sha256$1(value) {
	return createHash("sha256").update(value).digest("hex");
}
/**
* Return every message strictly before the LAST assistant reply.
* When there is no assistant reply at all, the prefix is empty (cold start).
*/
function settledPrefix(messages) {
	if (!Array.isArray(messages) || messages.length === 0) return [];
	let lastAssistant = -1;
	for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i]?.role === "assistant") {
		lastAssistant = i;
		break;
	}
	return lastAssistant <= 0 ? [] : messages.slice(0, lastAssistant);
}
/** True when the message list contains at least one assistant reply. */
function hasAssistant(messages) {
	return Array.isArray(messages) && messages.some((message) => message?.role === "assistant");
}
/**
* Stable conversation key. Cold start (no assistant) => `{ key: 'empty' }`.
* Otherwise sha256(model + settled history + optional context fingerprint),
* first 32 hex chars. Omitting `contextFingerprint` preserves the legacy hash
* so existing persisted keys keep working.
*/
function conversationKey(messages, modelFingerprint, contextFingerprint) {
	if (!hasAssistant(messages)) return {
		key: "empty",
		prefixCount: 0
	};
	const prefix = settledPrefix(messages);
	const history = prefix.map((message) => [
		String(message?.role ?? ""),
		typeof message?.content === "string" ? message.content : JSON.stringify(message?.content ?? ""),
		Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0
	]);
	const context = contextFingerprint === void 0 || contextFingerprint === "" ? void 0 : String(contextFingerprint);
	return {
		key: sha256$1(JSON.stringify({
			model: String(modelFingerprint ?? ""),
			history,
			...context !== void 0 ? { context } : {}
		})).slice(0, 32),
		prefixCount: prefix.length
	};
}
/**
* Estimate `cached_tokens` from the ratio of prompt characters that were
* reused (not re-sent). `deltaChars` is the size of the newly appended turn.
* When the upstream reports prompt tokens we scale them; otherwise we use the
* conventional 4-chars-per-token approximation for the total.
*/
function estimateCachedTokens(fullPromptChars, deltaChars, reportedPromptTokens) {
	const full = Math.max(0, Math.floor(fullPromptChars));
	if (full === 0) return 0;
	const delta = Math.min(full, Math.max(0, Math.floor(deltaChars)));
	const total = Number.isFinite(reportedPromptTokens) && reportedPromptTokens >= 0 ? Math.floor(reportedPromptTokens) : Math.ceil(full / 4);
	const reusedRatio = (full - delta) / full;
	return Math.min(total, Math.max(0, Math.floor(total * reusedRatio)));
}
function isConversationRecord(value) {
	if (typeof value !== "object" || value === null) return false;
	const record = value;
	return typeof record.conversationId === "string" && typeof record.prefixCount === "number" && typeof record.updatedAtMs === "number";
}
var ConversationRegistry = class {
	static TTL_MS = CONVERSATION_TTL_MS;
	static MAX_ENTRIES = 32;
	dir;
	now;
	rand;
	constructor(options) {
		this.dir = join(options.cacheDir, "contexts", sha256$1(options.accountKey));
		this.now = options.clock ?? Date.now;
		this.rand = options.randomBytes ?? ((size) => {
			return Buffer.from(sha256$1(`${this.now()}-${size}-${Math.random()}`).slice(0, size * 2), "hex");
		});
	}
	/** Public directory, useful for diagnostics and tests. */
	get directory() {
		return this.dir;
	}
	fileFor(key) {
		return join(this.dir, `${key}.json`);
	}
	isFresh(record) {
		return this.now() - record.updatedAtMs < CONVERSATION_TTL_MS;
	}
	async get(key) {
		let raw;
		try {
			raw = await readFile(this.fileFor(key), "utf8");
		} catch (error) {
			if (error?.code === "ENOENT") return void 0;
			throw error;
		}
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch {
			await unlink(this.fileFor(key)).catch(() => void 0);
			return;
		}
		if (!isConversationRecord(parsed)) {
			await unlink(this.fileFor(key)).catch(() => void 0);
			return;
		}
		if (!this.isFresh(parsed)) {
			await unlink(this.fileFor(key)).catch(() => void 0);
			return;
		}
		return parsed;
	}
	async put(key, record) {
		await mkdir(this.dir, { recursive: true });
		const target = this.fileFor(key);
		const part = `${target}.${this.rand(6).toString("hex")}.part`;
		const stamp = this.now();
		const payload = JSON.stringify({
			...record,
			createdAtMs: Number.isFinite(record.createdAtMs) ? record.createdAtMs : stamp,
			updatedAtMs: stamp
		});
		try {
			await writeFile(part, payload, { mode: 384 });
			await rename(part, target);
		} catch (error) {
			await unlink(part).catch(() => void 0);
			throw error;
		}
	}
	async delete(key) {
		await unlink(this.fileFor(key)).catch((error) => {
			if (error?.code !== "ENOENT") throw error;
		});
	}
	/**
	* Remove stray `.part` files, expired records, and records beyond the cap.
	* `onEvict` is awaited BEFORE the local file is removed so the caller can
	* delete the server-side conversation; its failures are swallowed so a dead
	* server session can never trap the local cleanup in a retry loop.
	*/
	async prune(onEvict) {
		let entries;
		try {
			entries = await readdir(this.dir);
		} catch (error) {
			if (error?.code === "ENOENT") return;
			throw error;
		}
		for (const entry of entries) if (entry.endsWith(".part")) await unlink(join(this.dir, entry)).catch(() => void 0);
		const candidates = [];
		for (const entry of entries) {
			if (!entry.endsWith(".json")) continue;
			const file = join(this.dir, entry);
			let parsed;
			try {
				parsed = JSON.parse(await readFile(file, "utf8"));
			} catch {
				await unlink(file).catch(() => void 0);
				continue;
			}
			if (!isConversationRecord(parsed)) {
				await unlink(file).catch(() => void 0);
				continue;
			}
			if (!this.isFresh(parsed)) {
				if (onEvict) try {
					await onEvict(parsed);
				} catch {}
				await unlink(file).catch(() => void 0);
				continue;
			}
			candidates.push({
				file,
				record: parsed
			});
		}
		candidates.sort((a, b) => b.record.updatedAtMs - a.record.updatedAtMs);
		for (const extra of candidates.slice(32)) {
			if (onEvict) try {
				await onEvict(extra.record);
			} catch {}
			await unlink(extra.file).catch(() => void 0);
		}
	}
};
// src/conversation-lease.ts
/**
* Lease management for Doubao `conversation_type = 3` temporary conversations.
*
* A one-shot ("temporary") conversation must be deleted on the server once
* the turn finishes; a reused conversation belongs to the registry and must
* be released locally only. Orphans left by a crash are reclaimed by `begin()`
* under a strict budget (time / records / pages / staleness) so startup never
* hangs on a dead upstream.
*/
const DELETE_CONVERSATION_PATH = "/im/conversation/batch_del_user_conv";
const RECENT_CONVERSATION_PATH = "/im/chain/recent_conv";
const IM_CMD_DELETE = 4171;
const IM_CMD_RECENT = 3200;
const DOUBAO_BOT_ID$1 = "7338286299411103781";
const CLEANUP_BUDGET_MS = 3e3;
const CLEANUP_TIMEOUT_MS = 5e3;
const CLEANUP_GIVE_UP_MS = 6048e5;
/** A PID is only considered a live owner for five minutes after the last write. */
const LIVE_PID_GRACE_MS = 3e5;
function sha256(value) {
	return createHash("sha256").update(value).digest("hex");
}
function isLeaseRecord(value) {
	if (typeof value !== "object" || value === null) return false;
	const record = value;
	return typeof record.localId === "string" && typeof record.createdAtMs === "number" && typeof record.updatedAtMs === "number";
}
function ackConversationId(ack) {
	return ack.conversation_id ?? ack.conversationId ?? ack.conversationIdFromAck;
}
function ackLocalId(ack) {
	return ack.local_conversation_id ?? ack.localConversationId;
}
/**
* Delete a server-side temporary conversation. Never throws on transport
* errors so cleanup can always continue to remove the local placeholder.
*/
async function deleteConversation(imRequest, conversationId, timeoutMs = CLEANUP_TIMEOUT_MS) {
	if (!conversationId) return false;
	try {
		await imRequest(DELETE_CONVERSATION_PATH, {
			cmd: IM_CMD_DELETE,
			conversation_type: 3,
			conversation_ids: [conversationId],
			bot_id: DOUBAO_BOT_ID$1
		}, timeoutMs);
		return true;
	} catch {
		return false;
	}
}
/**
* Walk `/im/chain/recent_conv` pages and claim the conversation whose
* `local_conversation_id` AND `bot_id` both match our record. This prevents
* deleting a conversation that merely happens to share an id fragment with a
* user-owned chat.
*/
async function findOwnedConversation(imRequest, record, options = {}) {
	const maxPages = options.maxPages ?? 5;
	const timeoutMs = options.timeoutMs ?? 5e3;
	const pageSize = options.pageSize ?? 20;
	const wantedLocal = record.localConversationId;
	if (!wantedLocal) return void 0;
	for (let page = 0; page < maxPages; page += 1) {
		let response;
		try {
			response = await imRequest(RECENT_CONVERSATION_PATH, {
				cmd: IM_CMD_RECENT,
				conversation_type: 3,
				bot_id: DOUBAO_BOT_ID$1,
				limit: pageSize,
				offset: page * pageSize
			}, timeoutMs);
		} catch {
			return;
		}
		const rows = extractRecentRows(response);
		if (rows.length === 0) return void 0;
		for (const row of rows) {
			const rowLocal = row.local_conversation_id ?? row.localConversationId;
			const rowId = row.conversation_id ?? row.conversationId;
			if (rowLocal === wantedLocal && rowId) return rowId;
		}
		if (rows.length < pageSize) return void 0;
	}
}
function extractRecentRows(response) {
	if (!response || typeof response !== "object") return [];
	const data = response;
	const candidates = data.conversations ?? data.conversation_list ?? data.list ?? data.data;
	if (!Array.isArray(candidates)) return [];
	return candidates.filter((row) => typeof row === "object" && row !== null);
}
var ConversationLease = class {
	static CLEANUP_BUDGET_MS = CLEANUP_BUDGET_MS;
	static CLEANUP_MAX_RECORDS = 8;
	static CLEANUP_MAX_PAGES = 5;
	static CLEANUP_TIMEOUT_MS = CLEANUP_TIMEOUT_MS;
	static CLEANUP_GIVE_UP_MS = CLEANUP_GIVE_UP_MS;
	static LIVE_PID_GRACE_MS = LIVE_PID_GRACE_MS;
	dir;
	imRequest;
	now;
	isAlive;
	rand;
	active = /* @__PURE__ */ new Set();
	records = /* @__PURE__ */ new Map();
	constructor(options) {
		this.dir = join(options.cacheDir, "conversations", sha256(options.accountKey));
		this.imRequest = options.imRequest;
		this.now = options.clock ?? Date.now;
		this.isAlive = options.isProcessAlive ?? (() => true);
		this.rand = options.randomBytes ?? ((size) => Buffer.from(sha256(`${this.now()}-${size}-${Math.random()}`).slice(0, size * 2), "hex"));
	}
	get directory() {
		return this.dir;
	}
	fileFor(localId) {
		return join(this.dir, `${localId}.json`);
	}
	/**
	* On startup, reclaim orphan placeholders left by crashed processes.
	* The work is budgeted: at most 8 records, 5 pages per claim, 3 s total,
	* with per-call 5 s timeouts, skipping live PIDs and records older than 7 d
	* (which are removed locally without any network retry).
	*/
	async begin() {
		const started = this.now();
		let entries;
		try {
			entries = await readdir(this.dir);
		} catch (error) {
			if (error?.code === "ENOENT") return;
			throw error;
		}
		const files = entries.filter((entry) => entry.endsWith(".json")).slice(0, 8);
		for (const file of files) {
			if (this.now() - started >= 3e3) break;
			const full = join(this.dir, file);
			let record;
			try {
				const parsed = JSON.parse(await readFile(full, "utf8"));
				if (!isLeaseRecord(parsed)) {
					await unlink(full).catch(() => void 0);
					continue;
				}
				record = parsed;
			} catch {
				await unlink(full).catch(() => void 0);
				continue;
			}
			if (typeof record.pid === "number" && this.now() - record.updatedAtMs <= 3e5 && this.isAlive(record.pid)) continue;
			if (this.now() - record.updatedAtMs > 6048e5) {
				await unlink(full).catch(() => void 0);
				continue;
			}
			const conversationId = record.conversationId ?? await findOwnedConversation(this.imRequest, record, { maxPages: 5 });
			if (conversationId) await deleteConversation(this.imRequest, conversationId);
			await unlink(full).catch(() => void 0);
		}
	}
	/** Persist (or refresh) a local placeholder for a live lease. */
	async track(record) {
		await mkdir(this.dir, { recursive: true });
		const target = this.fileFor(record.localId);
		const part = `${target}.${this.rand(4).toString("hex")}.part`;
		const stamp = this.now();
		const payload = JSON.stringify({
			...record,
			createdAtMs: Number.isFinite(record.createdAtMs) ? record.createdAtMs : stamp,
			updatedAtMs: stamp
		});
		try {
			await writeFile(part, payload, { mode: 384 });
			await rename(part, target);
		} catch (error) {
			await unlink(part).catch(() => void 0);
			throw error;
		}
		this.active.add(record.localId);
		this.records.set(record.localId, record);
	}
	/**
	* Feed an upstream acknowledgement back into the lease. For a reused
	* conversation the ack's `conversation_id` is the authoritative id even
	* though `local_conversation_id` still holds the first-turn value.
	*
	* The local id can be supplied explicitly, or resolved from the ack's
	* `local_conversation_id` / a conversation id seen by `track()`.
	*/
	observeAck(ack, localId) {
		const id = ackConversationId(ack);
		const local = ackLocalId(ack);
		const resolved = localId ?? local ?? (id ? [...this.records.values()].find((record) => record.conversationId === id)?.localId : void 0) ?? "";
		if (ack.reused && id) {
			const result = {
				localId: resolved,
				conversationId: id,
				localConversationId: local,
				createdAtMs: this.now(),
				updatedAtMs: this.now(),
				reused: true
			};
			this.records.set(resolved, result);
			return result;
		}
		if (!id && !local) return void 0;
		const result = {
			localId: resolved,
			conversationId: id,
			localConversationId: local,
			createdAtMs: this.now(),
			updatedAtMs: this.now(),
			reused: ack.reused === true
		};
		this.records.set(resolved, result);
		return result;
	}
	/**
	* Release a REUSED conversation: only drop the local placeholder. The
	* server-side session is owned by `ConversationRegistry` and must survive.
	*/
	async release(localId) {
		this.active.delete(localId);
		this.records.delete(localId);
		await unlink(this.fileFor(localId)).catch((error) => {
			if (error?.code !== "ENOENT") throw error;
		});
	}
	/**
	* Finish a ONE-SHOT temporary conversation: delete the server session, then
	* remove the local placeholder. ENOENT on the local file is tolerated so a
	* crash between two calls never reports a spurious cleanup failure.
	*/
	async finish(localId, conversationId) {
		this.active.delete(localId);
		this.records.delete(localId);
		if (conversationId) await deleteConversation(this.imRequest, conversationId);
		await unlink(this.fileFor(localId)).catch((error) => {
			if (error?.code !== "ENOENT") throw error;
		});
	}
};
// src/image-upload.ts
/**
* Doubao multimodal image upload — a dependency-free four-step pipeline using
* only `node:crypto` and `fetch`:
*   1. POST /alice/resource/prepare_upload → temporary credentials + upload_host
*   2. GET  ApplyImageUpload (AWS S3 V4 signed) → UploadHosts / StoreUri / SessionKey / Auth
*   3. POST binary to /upload/v1/<StoreUri> (Authorization + Content-CRC32)
*   4. POST CommitImageUpload → final image uri
*
* Returns the NESTED attachment object Doubao requires (never a flat shape).
* An AbortSignal is threaded through every network step.
*/
var ImageUploadError = class extends Error {
	status;
	code;
	constructor(status, code, message) {
		super(message);
		this.name = "ImageUploadError";
		this.status = status;
		this.code = code;
	}
};
/** Maximum accepted image size (20 MiB). */
const MAX_IMAGE_BYTES = 20971520;
const DEFAULT_ORIGIN = "https://www.doubao.com";
const DEFAULT_REGION = "cn-north-1";
const DEFAULT_SERVICE = "imagex";
const SERVICE_ID = "5";
const TENANT_ID = "5";
const SCENE_ID = "5";
const RESOURCE_TYPE = 2;
function u16LE(b, o) {
	return (b[o] | b[o + 1] << 8) >>> 0;
}
function u32BE(b, o) {
	return (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0;
}
function u24LE(b, o) {
	return (b[o] | b[o + 1] << 8 | b[o + 2] << 16) >>> 0;
}
function startsWith(b, bytes, offset = 0) {
	if (b.length < offset + bytes.length) return false;
	for (let i = 0; i < bytes.length; i += 1) if (b[offset + i] !== bytes[i]) return false;
	return true;
}
function fourcc(b, offset) {
	return String.fromCharCode(b[offset], b[offset + 1], b[offset + 2], b[offset + 3]);
}
function jpegSize(b) {
	if (!startsWith(b, [255, 216])) return void 0;
	let i = 2;
	while (i + 9 < b.length) {
		if (b[i] !== 255) {
			i += 1;
			continue;
		}
		let marker = b[i + 1];
		while (marker === 255) {
			i += 1;
			marker = b[i + 1];
		}
		i += 2;
		if (marker === 216 || marker === 1 || marker >= 208 && marker <= 215) continue;
		if (marker === 217 || marker === 218) break;
		const len = u16LE(b.slice(i, i + 2).reverse(), 0);
		if (len < 2 || i + len > b.length) break;
		if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204 && i + 7 < b.length) {
			const height = b[i + 3] << 8 | b[i + 4];
			const width = b[i + 5] << 8 | b[i + 6];
			if (width > 0 && height > 0) return {
				width,
				height
			};
		}
		i += len;
	}
}
function webpSize(b) {
	if (!startsWith(b, [
		82,
		73,
		70,
		70
	]) || fourcc(b, 8) !== "WEBP") return void 0;
	const chunk = fourcc(b, 12);
	if (chunk === "VP8X" && b.length >= 30) return {
		width: u24LE(b, 24) + 1,
		height: u24LE(b, 27) + 1
	};
	if (chunk === "VP8L" && b.length >= 26 && b[21] === 47) {
		const bits = (b[22] | b[23] << 8 | b[24] << 16 | b[25] << 24) >>> 0;
		return {
			width: (bits & 16383) + 1,
			height: (bits >>> 14 & 16383) + 1
		};
	}
	if (chunk === "VP8 ") {
		for (let i = 20; i + 10 < b.length && i < 40; i += 1) if (b[i] === 157 && b[i + 1] === 1 && b[i + 2] === 42) return {
			width: u16LE(b, i + 3) & 16383,
			height: u16LE(b, i + 5) & 16383
		};
	}
}
/** Sniff PNG / JPEG / WEBP / GIF by magic bytes and read width/height. */
function sniffImage(buffer) {
	const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
	if (b.length > 20971520) throw new ImageUploadError(400, "image_too_large", `图片大小 ${b.length} 字节超过 ${MAX_IMAGE_BYTES} 字节上限。`);
	if (startsWith(b, [
		137,
		80,
		78,
		71,
		13,
		10,
		26,
		10
	]) && b.length >= 24) return {
		format: "png",
		mimeType: "image/png",
		width: u32BE(b, 16),
		height: u32BE(b, 20)
	};
	if (startsWith(b, [255, 216])) {
		const size = jpegSize(b);
		if (size) return {
			format: "jpeg",
			mimeType: "image/jpeg",
			...size
		};
	}
	if (startsWith(b, [
		82,
		73,
		70,
		70
	]) && fourcc(b, 8) === "WEBP") {
		const size = webpSize(b);
		if (size) return {
			format: "webp",
			mimeType: "image/webp",
			...size
		};
	}
	if (b.length >= 10 && fourcc(b, 0) !== "" && startsWith(b, [
		71,
		73,
		70
	])) return {
		format: "gif",
		mimeType: "image/gif",
		width: u16LE(b, 6),
		height: u16LE(b, 8)
	};
	throw new ImageUploadError(400, "unsupported_image", "不支持的图片格式：仅接受 PNG / JPEG / WEBP / GIF。");
}
let CRC_TABLE;
function crcTable() {
	if (CRC_TABLE) return CRC_TABLE;
	const table = /* @__PURE__ */ new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
		table[n] = c >>> 0;
	}
	CRC_TABLE = table;
	return table;
}
/** Standard IEEE CRC32, returned as 8 lowercase hex digits. */
function crc32(buffer) {
	const table = crcTable();
	let crc = 4294967295;
	for (let i = 0; i < buffer.length; i += 1) crc = table[(crc ^ buffer[i]) & 255] ^ crc >>> 8;
	return ((crc ^ 4294967295) >>> 0).toString(16).padStart(8, "0");
}
function sha256Hex(data) {
	return createHash("sha256").update(data).digest("hex");
}
function hmacSha256(key, data) {
	return createHmac("sha256", key).update(data, "utf8").digest();
}
/** RFC 3986 URI encoding as required by SigV4 (spaces → %20, not +). */
function uriEncode(value) {
	return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}
function amzTimestamp(date = /* @__PURE__ */ new Date()) {
	const iso = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
	return {
		amzDate: iso,
		shortDate: iso.slice(0, 8)
	};
}
/** Produce a standard AWS S3 Signature V4 Authorization header + companion headers. */
function signS3V4(opts) {
	const method = (opts.method ?? "GET").toUpperCase();
	const region = opts.region ?? DEFAULT_REGION;
	const service = opts.service ?? DEFAULT_SERVICE;
	const path = opts.path && opts.path !== "" ? opts.path : "/";
	const { amzDate, shortDate } = opts.amzDate ? {
		amzDate: opts.amzDate,
		shortDate: opts.amzDate.slice(0, 8)
	} : amzTimestamp();
	const contentSha256 = opts.payloadHash ?? sha256Hex(opts.payload ?? "");
	const scope = `${shortDate}/${region}/${service}/aws4_request`;
	const canonicalQuery = Object.entries(opts.query ?? {}).map(([k, v]) => [uriEncode(k), uriEncode(String(v))]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0).map(([k, v]) => `${k}=${v}`).join("&");
	const headerMap = {
		host: opts.host,
		"x-amz-content-sha256": contentSha256,
		"x-amz-date": amzDate
	};
	if (opts.sessionToken) headerMap["x-amz-security-token"] = opts.sessionToken;
	for (const [name, value] of Object.entries(opts.extraHeaders ?? {})) headerMap[name.toLowerCase()] = value;
	const signedHeaders = Object.keys(headerMap).sort().join(";");
	const canonicalRequest = [
		method,
		path,
		canonicalQuery,
		Object.keys(headerMap).sort().map((name) => `${name}:${String(headerMap[name]).trim().replace(/\s+/g, " ")}\n`).join(""),
		signedHeaders,
		contentSha256
	].join("\n");
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		sha256Hex(canonicalRequest)
	].join("\n");
	let key = hmacSha256(`AWS4${opts.secretAccessKey}`, shortDate);
	key = hmacSha256(key, region);
	key = hmacSha256(key, service);
	key = hmacSha256(key, "aws4_request");
	const signature = Buffer.from(hmacSha256(key, stringToSign)).toString("hex");
	const authorization = `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
	const headers = {
		Authorization: authorization,
		"X-Amz-Date": amzDate,
		"X-Amz-Content-Sha256": contentSha256
	};
	if (opts.sessionToken) headers["X-Amz-Security-Token"] = opts.sessionToken;
	return {
		authorization,
		amzDate,
		shortDate,
		contentSha256,
		signedHeaders,
		canonicalRequest,
		stringToSign,
		signature,
		scope,
		headers
	};
}
function findValue(obj, key) {
	if (obj === null || typeof obj !== "object") return void 0;
	if (Array.isArray(obj)) {
		for (const item of obj) {
			const value = findValue(item, key);
			if (value !== void 0) return value;
		}
		return;
	}
	const rec = obj;
	const direct = rec[key];
	if (direct !== void 0 && direct !== null && direct !== "") return direct;
	for (const value of Object.values(rec)) {
		const found = findValue(value, key);
		if (found !== void 0) return found;
	}
}
function firstString$1(obj, keys, fallback = "") {
	for (const key of keys) {
		const value = findValue(obj, key);
		if (typeof value === "string" && value !== "") return value;
		if (typeof value === "number") return String(value);
	}
	return fallback;
}
function firstOid(obj) {
	for (const key of [
		"oid",
		"Oid",
		"success_oid",
		"SuccessOid",
		"success_oids",
		"SuccessOids"
	]) {
		const value = findValue(obj, key);
		if (Array.isArray(value) && value.length > 0) return String(value[0]);
		if (typeof value === "string" && value !== "") return value;
		if (typeof value === "number") return String(value);
	}
	return "";
}
async function readJson(response, step) {
	const text = await response.text();
	if (!response.ok) throw new ImageUploadError(response.status, `upload_step_${step}_failed`, `${step} 失败：HTTP ${response.status} ${text.slice(0, 200)}`);
	try {
		return JSON.parse(text);
	} catch {
		throw new ImageUploadError(502, `upload_step_${step}_bad_json`, `${step} 返回了非 JSON 响应。`);
	}
}
async function uploadDoubaoImage(deps, image, signal) {
	const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
	const origin = (deps.origin ?? DEFAULT_ORIGIN).replace(/\/$/, "");
	const info = sniffImage(image);
	const crc = crc32(image);
	const prepare = await readJson(await fetchImpl(`${origin}/alice/resource/prepare_upload`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			...deps.headers ?? {}
		},
		body: JSON.stringify({
			tenant_id: TENANT_ID,
			scene_id: SCENE_ID,
			resource_type: RESOURCE_TYPE
		}),
		...signal ? { signal } : {}
	}), "prepare_upload");
	const uploadHost = firstString$1(prepare, [
		"upload_host",
		"uploadHost",
		"UploadHost"
	]);
	const serviceId = firstString$1(prepare, [
		"service_id",
		"serviceId",
		"ServiceId"
	], SERVICE_ID);
	const accessKeyId = firstString$1(prepare, [
		"access_key_id",
		"accessKeyId",
		"AccessKeyId",
		"ak"
	]);
	const secretAccessKey = firstString$1(prepare, [
		"secret_access_key",
		"secretAccessKey",
		"SecretAccessKey",
		"sk"
	]);
	const sessionToken = firstString$1(prepare, [
		"session_token",
		"sessionToken",
		"SessionToken",
		"security_token",
		"token"
	]);
	if (!uploadHost || !accessKeyId || !secretAccessKey) throw new ImageUploadError(502, "prepare_upload_incomplete", "prepare_upload 未返回完整的上传凭据。");
	const applyQuery = {
		Action: "ApplyImageUpload",
		Version: "2018-08-01",
		ServiceId: serviceId
	};
	const applySig = signS3V4({
		accessKeyId,
		secretAccessKey,
		...sessionToken ? { sessionToken } : {},
		method: "GET",
		host: uploadHost,
		path: "/",
		query: applyQuery
	});
	const applyRaw = await readJson(await fetchImpl(`https://${uploadHost}/?${Object.entries(applyQuery).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`, {
		method: "GET",
		headers: applySig.headers,
		...signal ? { signal } : {}
	}), "apply_image_upload");
	const apply = findValue(applyRaw, "Result") ?? applyRaw;
	const uploadHosts = findValue(apply, "UploadHosts");
	const firstUploadHost = Array.isArray(uploadHosts) && uploadHosts.length > 0 ? String(uploadHosts[0]) : uploadHost;
	const storeUri = firstString$1(apply, [
		"StoreUri",
		"store_uri",
		"storeUri"
	]);
	const sessionKey = firstString$1(apply, [
		"SessionKey",
		"session_key",
		"sessionKey"
	]);
	const auth = firstString$1(apply, ["Auth", "auth"]);
	if (!storeUri) throw new ImageUploadError(502, "apply_upload_incomplete", "ApplyImageUpload 未返回 StoreUri。");
	const oid = firstOid(await readJson(await fetchImpl(`https://${firstUploadHost}/upload/v1/${storeUri}`, {
		method: "POST",
		headers: {
			...auth ? { Authorization: auth } : {},
			"Content-CRC32": crc,
			"content-type": info.mimeType
		},
		body: image,
		...signal ? { signal } : {}
	}), "upload_binary")) || firstOid(apply);
	const uri = firstString$1(await readJson(await fetchImpl(`https://${uploadHost}/?${Object.entries({
		Action: "CommitImageUpload",
		Version: "2018-08-01",
		ServiceId: serviceId
	}).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			...auth ? { Authorization: auth } : {}
		},
		body: JSON.stringify({
			SessionKey: sessionKey,
			SuccessOids: oid ? [oid] : []
		}),
		...signal ? { signal } : {}
	}), "commit_image_upload"), [
		"uri",
		"Uri",
		"image_uri",
		"imageUri",
		"ImageUri"
	], storeUri);
	return {
		type: "image",
		identifier: oid || uri,
		image: {
			uri,
			width: info.width,
			height: info.height,
			format: info.format
		},
		upload_status: 2
	};
}
// src/diagnostics.ts
/**
* Fail-soft, redacted diagnostics for slow turns and 400-class errors.
*
* Design rules:
*  - EVERY field passing through `dumpRedactedDiagnostic` is recursively run
*    through `redactSensitiveText` before it reaches disk. Cookies, tokens and
*    credential-like strings are neutralized even in nested objects.
*  - Writes are atomic (tmp file + rename) and best-effort: an IO failure is
*    swallowed so a diagnostic can NEVER break a chat turn.
*  - The directory is capped at `maxFiles` newest entries (rotation by mtime).
*  - `TurnTimingTracker` measures the four hop timestamps of one turn with an
*    injectable clock; `formatSlowSummary` only speaks above a threshold.
*/
const nodeFs = {
	mkdir: (path) => mkdir(path, { recursive: true }),
	readdir,
	stat: async (path) => ({ mtimeMs: (await stat(path)).mtimeMs }),
	unlink,
	writeFile,
	rename
};
function redactValue(value, depth = 0) {
	if (depth > 12) return "[redacted:deep]";
	if (typeof value === "string") return redactSensitiveText(value);
	if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
	if (value instanceof Error) return {
		name: redactSensitiveText(value.name),
		message: redactSensitiveText(value.message)
	};
	if (value !== null && typeof value === "object") {
		const out = {};
		for (const [key, item] of Object.entries(value)) out[redactSensitiveText(key)] = redactValue(item, depth + 1);
		return out;
	}
	if (typeof value === "bigint") return value.toString();
	if (typeof value === "function" || typeof value === "symbol") return "[redacted]";
	return value;
}
/**
* Write one fully-redacted diagnostic JSON into `dir`, atomically, and rotate
* old files so at most `maxFiles` remain. Never throws: any IO problem silently
* degrades to "no diagnostic". Returns the written path, or undefined on a
* best-effort failure.
*/
async function dumpRedactedDiagnostic(dir, entry, maxFiles = 20, deps = {}) {
	const fs = deps.fs ?? nodeFs;
	const now = deps.now ?? Date.now;
	const rand = deps.randomBytes ?? ((size) => {
		return new Uint8Array(Array.from({ length: size }, () => Math.floor(Math.random() * 256)));
	});
	const tag = Array.from(rand(6), (b) => b.toString(16).padStart(2, "0")).join("");
	const ts = new Date(now()).toISOString().replace(/[:.]/g, "-");
	const finalPath = join(dir, `diag-${ts}-${tag}.json`);
	const tmpPath = `${finalPath}.tmp`;
	const payload = JSON.stringify({
		recordedAtMs: now(),
		...redactValue(entry)
	}, null, 2);
	try {
		await fs.mkdir(dir);
		await fs.writeFile(tmpPath, payload);
		await fs.rename(tmpPath, finalPath);
	} catch {
		return;
	}
	try {
		const names = (await fs.readdir(dir)).filter((name) => /^diag-.*\.json$/u.test(name));
		if (names.length > maxFiles) {
			const scored = await Promise.all(names.map(async (name) => {
				try {
					return {
						name,
						mtimeMs: (await fs.stat(join(dir, name))).mtimeMs
					};
				} catch {
					return {
						name,
						mtimeMs: 0
					};
				}
			}));
			scored.sort((a, b) => b.mtimeMs - a.mtimeMs);
			for (const old of scored.slice(maxFiles)) try {
				await fs.unlink(join(dir, old.name));
			} catch {}
		}
	} catch {}
	return finalPath;
}
/**
* Records the four hop timestamps of a single turn using a monotonic-ish
* injectable clock. `mark` overwrites a hop only if it has not been set, so the
* first observation of each hop wins.
*/
var TurnTimingTracker = class {
	clock;
	startMs;
	timings = {};
	constructor(clock = () => Date.now()) {
		this.clock = clock;
		this.startMs = clock();
	}
	mark(hop) {
		if (this.timings[hop] !== void 0) return;
		this.timings[hop] = this.clock() - this.startMs;
	}
	snapshot() {
		return { ...this.timings };
	}
	finish() {
		this.mark("totalMs");
		return this.snapshot();
	}
};
/** Human-readable slow-turn summary — only above `thresholdMs`. */
function formatSlowSummary(timings, thresholdMs = 1e4) {
	if ((timings.totalMs ?? 0) < thresholdMs) return void 0;
	const fmt = (value) => value === void 0 ? "n/a" : `${value}ms`;
	return [
		`slow turn total=${fmt(timings.totalMs)}`,
		`sessionReady=${fmt(timings.sessionReadyMs)}`,
		`upstreamHeaders=${fmt(timings.upstreamHeadersMs)}`,
		`firstDelta=${fmt(timings.upstreamFirstDeltaMs)}`
	].join(" ");
}
// src/oauth.ts
/**
* Asynchronous browser QR-code sign-in, in the WorkBuddy `oauth` shape:
* `start` returns immediately, a background task drives an isolated Chromium
* over CDP, and `poll` reads the in-process result. Sessions are NEVER persisted.
*/
const VERIFICATION_URI = "https://www.doubao.com/chat/";
const SESSION_TTL_MS = 6e5;
const EXPIRES_IN_SECONDS = 600;
/** In-process only: a restart discards every pending login. */
const sessions = /* @__PURE__ */ new Map();
function defaultSleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
async function defaultMakeTempDir$1(prefix) {
	return mkdtemp(join(tmpdir(), prefix));
}
async function defaultFreePort$1() {
	const { createServer } = await import("node:net");
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}
/**
* Start a login. Returns immediately; the browser work runs detached and its
* failures are collected into the session for the next poll.
*/
async function oauthStart(options = {}) {
	const now = options.now ?? Date.now;
	const loginId = `dbo_${randomUUID().replaceAll("-", "")}`;
	const session = {
		loginId,
		deadlineMs: now() + (options.timeoutMs ?? SESSION_TTL_MS),
		done: false,
		cancelled: false
	};
	sessions.set(loginId, session);
	runLogin(session, options).catch((error) => {
		session.done = true;
		session.error = `sign-in failed: ${error instanceof Error ? error.message : String(error)}`;
		cleanup$1(session);
	});
	return {
		loginId,
		status: "pending",
		expiresIn: EXPIRES_IN_SECONDS,
		verificationUri: VERIFICATION_URI
	};
}
async function runLogin(session, options) {
	const makeTempDir = options.makeTempDir ?? defaultMakeTempDir$1;
	const freePort = options.freePort ?? defaultFreePort$1;
	const launch = options.launchBrowser ?? launchLocalChromium;
	const sleep = options.sleep ?? defaultSleep;
	const now = options.now ?? Date.now;
	const pollMs = options.pollIntervalMs ?? 1e3;
	const userDataDir = await makeTempDir("dsh-doubao-login-");
	session.userDataDir = userDataDir;
	const launched = await launch({
		port: await freePort(),
		userDataDir,
		url: VERIFICATION_URI
	});
	session.cdp = launched.cdp;
	session.process = launched.process;
	const capture = createFingerprintCapture(now);
	launched.cdp.on("Network.requestWillBeSent", (params) => {
		capture.onRequest(params);
	});
	const browserProcess = launched.process;
	if (browserProcess?.once) {
		const onExit = () => {
			if (session.done || session.cancelled) return;
			session.done = true;
			session.error = "登录窗口已关闭";
			cleanup$1(session);
		};
		browserProcess.once("exit", onExit);
		browserProcess.once("close", onExit);
		if (browserProcess.exitCode !== void 0 && browserProcess.exitCode !== null) onExit();
	}
	const deadline = session.deadlineMs;
	while (!session.done && !session.cancelled) {
		if (now() > deadline) {
			session.done = true;
			session.error = "the sign-in timed out; start again";
			break;
		}
		const cookies = await readCookies(launched.cdp);
		const map = parseCookiePairs(cookies);
		if (hasCoreCookies(map)) {
			const uid = map.uid_tt || map.uid || map.sessionid || "";
			const issuedAtMs = now();
			const expiry = parseSidGuardExpiry(map.sid_guard);
			session.credential = {
				accountId: doubaoAccountId(uid),
				uid,
				source: "web",
				cookies: map,
				cookieHeader: cookies,
				...capture.current() === void 0 ? {} : { fingerprint: capture.current() },
				issuedAtMs,
				...expiry === void 0 ? {} : { expiresAtMs: expiry },
				provenance: "oauth-qr-browser"
			};
			session.done = true;
			break;
		}
		await sleep(pollMs);
	}
	await cleanup$1(session);
}
function hasCoreCookies(map) {
	return CORE_AUTH_COOKIES.every((name) => typeof map[name] === "string" && map[name] !== "");
}
function isDoubaoDomain(domain) {
	if (typeof domain !== "string") return false;
	const normalized = domain.trim().toLowerCase().replace(/^\./, "");
	return normalized === "doubao.com" || normalized.endsWith(".doubao.com");
}
function cookiePathLength(cookie) {
	return (typeof cookie.path === "string" && cookie.path.length > 0 ? cookie.path : "/").length;
}
async function readCookies(cdp) {
	const load = async (method) => {
		try {
			const result = await cdp.send(method);
			return Array.isArray(result?.cookies) ? result.cookies : [];
		} catch {
			return [];
		}
	};
	let list = await load("Storage.getCookies");
	if (!list.some((c) => isDoubaoDomain(c.domain))) list = await load("Network.getAllCookies");
	const best = /* @__PURE__ */ new Map();
	for (const cookie of list) {
		if (typeof cookie.name !== "string" || cookie.name === "" || typeof cookie.value !== "string") continue;
		if (cookie.domain && !isDoubaoDomain(cookie.domain)) continue;
		const previous = best.get(cookie.name);
		if (!previous || cookiePathLength(cookie) > cookiePathLength(previous)) best.set(cookie.name, cookie);
	}
	return [...best.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}
/** Build a same-origin fingerprint, dropping volatile query parameters. */
function fingerprintFromRequest(params, nowMs) {
	const request = params.request;
	if (!request || typeof request.url !== "string") return void 0;
	let url;
	try {
		url = new URL(request.url);
	} catch {
		return;
	}
	if (!/(^|\.)doubao\.com$/iu.test(url.hostname)) return void 0;
	const headers = request.headers ?? {};
	const pick = (name) => {
		const key = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
		return key === void 0 ? void 0 : headers[key];
	};
	const query = {};
	for (const [key, value] of url.searchParams.entries()) {
		if ([
			"msToken",
			"a_bogus",
			"web_tab_id"
		].includes(key)) continue;
		query[key] = value;
	}
	return {
		userAgent: pick("user-agent") ?? "",
		referer: pick("referer") ?? "",
		...pick("sec-ch-ua") === void 0 ? {} : { secChUa: pick("sec-ch-ua") },
		query
	};
}
/** Keep an ordinary request as fallback, but lock only on a same-origin `aid` request. */
function createFingerprintCapture(now) {
	let fallback;
	let locked;
	return {
		onRequest(params) {
			if (locked) return;
			const candidate = fingerprintFromRequest(params, now());
			if (!candidate) return;
			if (Object.prototype.hasOwnProperty.call(candidate.query, "aid")) locked = candidate;
			else fallback = candidate;
		},
		current: () => locked ?? fallback
	};
}
/** Poll the outcome once. Never throws for an unknown id. */
function oauthPoll(loginId) {
	const session = sessions.get(loginId);
	if (!session) return {
		done: true,
		error: "sign-in session not found; start a new one"
	};
	const now = Date.now;
	if (session.done) {
		sessions.delete(loginId);
		if (session.error) return {
			done: true,
			error: session.error
		};
		if (session.credential) return {
			done: true,
			credential: session.credential
		};
		return {
			done: true,
			error: "sign-in ended without a credential"
		};
	}
	if (session.cancelled) {
		sessions.delete(loginId);
		return {
			done: true,
			error: "sign-in cancelled"
		};
	}
	if (now() > session.deadlineMs) {
		session.done = true;
		session.error = "the sign-in timed out; start again";
		sessions.delete(loginId);
		cleanup$1(session);
		return {
			done: true,
			error: session.error
		};
	}
	return {
		done: false,
		status: "pending"
	};
}
/** Cancel a pending login and clean up its browser/temp profile. */
function cancelLogin(loginId) {
	const session = sessions.get(loginId);
	if (!session || session.done) return false;
	session.cancelled = true;
	session.done = true;
	sessions.delete(loginId);
	cleanup$1(session);
	return true;
}
async function cleanup$1(session) {
	try {
		session.cdp?.close();
	} catch {}
	try {
		session.process?.kill();
	} catch {}
	if (session.userDataDir) await rm(session.userDataDir, {
		recursive: true,
		force: true
	}).catch(() => void 0);
}
/** Bridge a WHATWG WebSocket (Node's built-in or a browser-compatible test double) to CDP. */
async function connectCdp(ws) {
	await new Promise((resolve, reject) => {
		const opened = () => {
			ws.removeEventListener?.("open", opened);
			ws.removeEventListener?.("error", failed);
			resolve();
		};
		const failed = () => {
			ws.removeEventListener?.("open", opened);
			ws.removeEventListener?.("error", failed);
			reject(/* @__PURE__ */ new Error("CDP WebSocket connection failed"));
		};
		ws.addEventListener("open", opened, { once: true });
		ws.addEventListener("error", failed, { once: true });
	});
	let seq = 0;
	let closed = false;
	const pending = /* @__PURE__ */ new Map();
	const handlers = /* @__PURE__ */ new Map();
	ws.addEventListener("message", (event) => {
		const raw = typeof event?.data === "string" ? event.data : String(event?.data);
		let msg;
		try {
			msg = JSON.parse(raw);
		} catch {
			return;
		}
		if (msg.id !== void 0) {
			const entry = pending.get(msg.id);
			if (entry) {
				pending.delete(msg.id);
				if (msg.error) entry.reject(msg.error);
				else entry.resolve(msg.result);
			}
		} else if (msg.method) for (const handler of handlers.get(msg.method) ?? []) handler(msg.params ?? {});
	});
	ws.addEventListener("close", () => {
		closed = true;
		const error = /* @__PURE__ */ new Error("CDP WebSocket closed");
		for (const entry of pending.values()) entry.reject(error);
		pending.clear();
	});
	return {
		send(method, params) {
			if (closed) return Promise.reject(/* @__PURE__ */ new Error("CDP WebSocket closed"));
			const id = ++seq;
			return new Promise((resolve, reject) => {
				pending.set(id, {
					resolve,
					reject
				});
				try {
					ws.send(JSON.stringify({
						id,
						method,
						params: params ?? {}
					}));
				} catch (error) {
					pending.delete(id);
					reject(error);
				}
			});
		},
		on(event, handler) {
			const set = handlers.get(event) ?? /* @__PURE__ */ new Set();
			set.add(handler);
			handlers.set(event, set);
		},
		close() {
			if (closed) return;
			closed = true;
			ws.close();
		}
	};
}
/** Browser executables in preference order, including per-user installs. */
function chromiumExecutableCandidates(env = process.env) {
	const localAppData = env.LOCALAPPDATA ?? "";
	return [
		env.DOUBAO_CHROME_PATH,
		localAppData ? join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : void 0,
		localAppData ? join(localAppData, "Google", "Chrome Dev", "Application", "chrome.exe") : void 0,
		localAppData ? join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe") : void 0,
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
	].filter((p) => typeof p === "string" && p !== "");
}
/** Fixed Chromium arguments for the isolated QR sign-in profile. */
function chromiumLaunchArgs(args) {
	return [
		`--remote-debugging-port=${args.port}`,
		"--remote-allow-origins=*",
		`--user-data-dir=${args.userDataDir}`,
		"--no-first-run",
		"--no-default-browser-check",
		args.url
	];
}
/** Default launcher: local Chrome/Edge with a dedicated debugging port. */
async function launchLocalChromium(args) {
	const WsCtor = globalThis.WebSocket;
	if (!WsCtor) throw new Error("global WebSocket is unavailable; inject launchBrowser instead");
	const candidates = chromiumExecutableCandidates();
	const { existsSync } = await import("node:fs");
	const executable = candidates.find((p) => existsSync(p));
	if (!executable) throw new Error("no local Chrome/Edge executable found");
	const child = spawn(executable, chromiumLaunchArgs(args), {
		stdio: "ignore",
		detached: false
	});
	try {
		const cdp = await connectCdp(new WsCtor((await waitForDebuggerTarget(args.port)).webSocketDebuggerUrl));
		await cdp.send("Network.enable");
		return {
			process: child,
			cdp
		};
	} catch (error) {
		try {
			child.kill();
		} catch {}
		throw error;
	}
}
async function waitForDebuggerTarget(port) {
	const { fetch: fetchImpl } = globalThis;
	for (let i = 0; i < 50; i += 1) {
		try {
			const page = (await (await fetchImpl(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page" && t.webSocketDebuggerUrl);
			if (page?.webSocketDebuggerUrl) return { webSocketDebuggerUrl: page.webSocketDebuggerUrl };
		} catch {}
		await defaultSleep(200);
	}
	throw new Error("timed out waiting for the browser debugger");
}
// src/verify.ts
/**
* Strictly user-triggered "过验证" browser window.
*
* The `710022004 / semantic_reasoning` risk challenge is bound to the account
* cookies held in OUR vault (sessionid / s_v_web_id), not to whatever the user
* has open in their daily browser. So the only reliable way to clear it is to
* open an isolated Chromium with exactly those cookies injected and let the
* user send one message in that same session.
*
* Safety invariants:
*  - NO automatic popup. `openVerifyWindow` is only ever called from the POST
*    route, which is only ever called from the explicit 账号行「过验证」button.
*  - Reuses oauth.ts's already-proven local Chrome/Edge detection, dedicated
*    debugging port, isolated temp profile and WHATWG WebSocket CDP bridge.
*  - Plaintext cookies are passed only to CDP `Network.setCookie`; they are
*    never logged, returned, or persisted.
*/
const VERIFY_URL = "https://www.doubao.com/chat/";
const VERIFY_COOKIE_DOMAIN = ".doubao.com";
/**
* In-process registry of live verify windows, keyed by accountId. Exported so
* tests can assert dedupe and cleanup without reaching into a real browser.
*/
const verifyWindows = /* @__PURE__ */ new Map();
async function defaultMakeTempDir(prefix) {
	return mkdtemp(join(tmpdir(), prefix));
}
async function defaultFreePort() {
	const { createServer } = await import("node:net");
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolve(port));
		});
	});
}
async function cleanup(accountId, window) {
	if (verifyWindows.get(accountId) === window) verifyWindows.delete(accountId);
	try {
		window.cdp?.close();
	} catch {}
	try {
		window.process?.kill();
	} catch {}
	if (window.userDataDir) await rm(window.userDataDir, {
		recursive: true,
		force: true
	}).catch(() => void 0);
}
/**
* Open (or refuse to duplicate) a verification window for one account.
* Cookies are injected via CDP into the doubao domain before navigating, so
* the challenge is cleared in the SAME session the shim later reuses.
*/
async function openVerifyWindow(credential, deps = {}) {
	const accountId = credential.accountId;
	if (verifyWindows.has(accountId)) return {
		opened: false,
		reason: "该账号的验证窗口已打开"
	};
	const window = {};
	verifyWindows.set(accountId, window);
	try {
		const makeTempDir = deps.makeTempDir ?? defaultMakeTempDir;
		const freePort = deps.freePort ?? defaultFreePort;
		const launch = deps.launchBrowser ?? launchLocalChromium;
		window.userDataDir = await makeTempDir("dsh-doubao-verify-");
		const launched = await launch({
			port: await freePort(),
			userDataDir: window.userDataDir,
			url: "about:blank"
		});
		window.cdp = launched.cdp;
		window.process = launched.process;
		for (const [name, value] of Object.entries(credential.cookies ?? {})) {
			if (name === "" || typeof value !== "string" || value === "") continue;
			await window.cdp.send("Network.setCookie", {
				name,
				value,
				domain: VERIFY_COOKIE_DOMAIN,
				path: "/",
				secure: true
			});
		}
		await window.cdp.send("Page.navigate", { url: VERIFY_URL });
		const proc = window.process;
		if (proc?.once) {
			const onExit = () => {
				cleanup(accountId, window);
			};
			proc.once("exit", onExit);
			proc.once("close", onExit);
			if (proc.exitCode !== void 0 && proc.exitCode !== null) onExit();
		}
		return { opened: true };
	} catch (error) {
		await cleanup(accountId, window);
		return {
			opened: false,
			reason: `验证窗口启动失败（${error instanceof Error ? error.name : "Error"}），请稍后重试`
		};
	}
}
// src/responses.ts
/**
* OpenAI Responses API compatibility layer.
*
* Translates `/v1/responses` requests into the Chat Completions shape the
* upstream already understands, and translates Chat Completion results (both
* buffered and streaming) back into Responses API objects / SSE events.
*
* This module is pure with respect to credentials, pools and upstream IO: the
* shim keeps owning auth / failover / error mapping and only calls the three
* exported translators here. Tool-call recovery reuses `tool-recovery.ts`, the
* same primitive the chat-completions path uses, so both wire formats recover
* Doubao's text-encoded calls identically.
*/
const asRecord$2 = (value) => value !== null && typeof value === "object" ? value : void 0;
function toolNameOf(tool) {
	const fn = asRecord$2(tool.function);
	return typeof fn?.name === "string" ? fn.name : typeof tool.name === "string" ? tool.name : "";
}
/** Convert a Responses `tools` entry into the Chat Completions function shape. */
function toChatTool(tool) {
	const rec = asRecord$2(tool);
	if (rec === void 0) return tool;
	if (asRecord$2(rec.function) !== void 0) return tool;
	if (rec.type !== "function") return tool;
	const name = rec.name;
	return {
		type: "function",
		function: {
			...typeof name === "string" ? { name } : {},
			...typeof rec.description === "string" ? { description: rec.description } : {},
			...rec.parameters !== void 0 ? { parameters: rec.parameters } : {},
			...rec.strict !== void 0 ? { strict: rec.strict } : {}
		}
	};
}
/** Convert a Responses `tool_choice` into the Chat Completions shape. */
function toChatToolChoice(choice) {
	const rec = asRecord$2(choice);
	if (rec === void 0) return choice;
	if (typeof rec.type !== "string") return choice;
	if (rec.type === "function") {
		const name = typeof rec.name === "string" ? rec.name : void 0;
		return {
			type: "function",
			function: name === void 0 ? {} : { name }
		};
	}
	return rec.type;
}
/** Convert one Responses input content part into a Chat message content part. */
function toChatContentPart(part) {
	const rec = asRecord$2(part);
	if (rec === void 0) return part;
	switch (rec.type) {
		case "input_text":
		case "output_text":
		case "text": return {
			type: "text",
			text: typeof rec.text === "string" ? rec.text : ""
		};
		case "input_image": {
			const image = rec.image_url;
			const url = typeof image === "string" ? image : typeof rec.detail === "string" ? {
				url: "",
				detail: rec.detail
			} : "";
			return {
				type: "image_url",
				image_url: typeof image === "object" && image !== null ? image : url
			};
		}
		default: return rec;
	}
}
function toChatRole(role) {
	return role === "developer" ? "system" : typeof role === "string" ? role : "user";
}
/**
* Convert one Responses input item into zero or more Chat messages.
* `function_call` becomes an assistant tool_calls message; `function_call_output`
* becomes a tool result message; `message` becomes a normal Chat message.
*/
function inputItemToMessages(item) {
	const rec = asRecord$2(item);
	if (rec === void 0) return [];
	const type = typeof rec.type === "string" ? rec.type : "message";
	if (type === "function_call") return [{
		role: "assistant",
		content: null,
		tool_calls: [{
			id: typeof rec.call_id === "string" ? rec.call_id : `call_${randomUUID()}`,
			type: "function",
			function: {
				name: typeof rec.name === "string" ? rec.name : "",
				arguments: typeof rec.arguments === "string" ? rec.arguments : JSON.stringify(rec.arguments ?? {})
			}
		}]
	}];
	if (type === "function_call_output") return [{
		role: "tool",
		tool_call_id: typeof rec.call_id === "string" ? rec.call_id : "",
		content: typeof rec.output === "string" ? rec.output : JSON.stringify(rec.output ?? "")
	}];
	if (type === "message") {
		const role = toChatRole(rec.role);
		const content = rec.content;
		if (typeof content === "string") return [{
			role,
			content
		}];
		if (Array.isArray(content)) return [{
			role,
			content: content.map(toChatContentPart)
		}];
		return [{
			role,
			content: ""
		}];
	}
	return [{
		role: "user",
		content: typeof rec.content === "string" ? rec.content : ""
	}];
}
/**
* Convert a Responses API request body (raw JSON string) into a Chat
* Completions request body, preserving every field that has a Chat equivalent.
* Returns the serialised chat body plus the derived flags the shim needs.
*/
function responsesBodyToChatRequest(raw) {
	const parsed = JSON.parse(raw);
	const src = asRecord$2(parsed);
	if (src === void 0) throw new TypeError("responses body must be a JSON object");
	const messages = [];
	if (typeof src.instructions === "string" && src.instructions !== "") messages.push({
		role: "system",
		content: src.instructions
	});
	const input = src.input;
	if (typeof input === "string") messages.push({
		role: "user",
		content: input
	});
	else if (Array.isArray(input)) for (const item of input) messages.push(...inputItemToMessages(item));
	else if (input !== void 0 && input !== null) messages.push(...inputItemToMessages(input));
	const chat = { ...src };
	for (const key of [
		"instructions",
		"input",
		"max_output_tokens",
		"parallel_tool_calls",
		"reasoning",
		"previous_response_id",
		"store",
		"truncation"
	]) delete chat[key];
	chat.messages = messages;
	if (Array.isArray(src.tools)) chat.tools = src.tools.map(toChatTool);
	if (src.tool_choice !== void 0) chat.tool_choice = toChatToolChoice(src.tool_choice);
	if (src.parallel_tool_calls !== void 0) chat.parallel_tool_calls = src.parallel_tool_calls;
	if (typeof src.max_output_tokens === "number") chat.max_tokens = src.max_output_tokens;
	const reasoning = asRecord$2(src.reasoning);
	if (typeof reasoning?.effort === "string") chat.reasoning_effort = reasoning.effort;
	if (typeof chat.model !== "string" || chat.model === "") chat.model = "doubao";
	const toolsArray = Array.isArray(chat.tools) ? chat.tools : [];
	const toolChoice = chat.tool_choice;
	const toolsEnabled = toolsArray.length > 0 && toolChoice !== "none";
	const allowedToolNames = toolsArray.map((t) => toolNameOf(asRecord$2(t) ?? {})).filter((name) => name !== "");
	const toolChoiceRequired = toolChoice === "required" || asRecord$2(toolChoice)?.type === "required" || asRecord$2(toolChoice)?.type === "function";
	const structured = toolsEnabled || asRecord$2(chat.response_format)?.type === "json_object";
	return {
		body: JSON.stringify(chat),
		chat,
		stream: chat.stream !== false,
		toolsEnabled,
		allowedToolNames: allowedToolNames.length > 0 ? allowedToolNames : void 0,
		toolChoiceRequired,
		structured
	};
}
function normalizeUsage(raw) {
	const usage = raw ?? {};
	const promptDetails = asRecord$2(usage.prompt_tokens_details) ?? asRecord$2(usage.input_tokens_details) ?? {};
	const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : 0;
	const input = num(usage.prompt_tokens ?? usage.input_tokens);
	const output = num(usage.completion_tokens ?? usage.output_tokens);
	return {
		input_tokens: input,
		output_tokens: output,
		total_tokens: num(usage.total_tokens) || input + output,
		input_tokens_details: { cached_tokens: num(promptDetails.cached_tokens) }
	};
}
function usageOf(completion) {
	return normalizeUsage(asRecord$2(completion.usage));
}
function extractMessage(completion) {
	const choices = Array.isArray(completion.choices) ? completion.choices : [];
	const first = asRecord$2(choices[0]) ?? {};
	const message = asRecord$2(first.message) ?? {};
	const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls.map(asRecord$2).filter((c) => c !== void 0) : [];
	const finish = typeof first.finish_reason === "string" ? first.finish_reason : null;
	return {
		content: typeof message.content === "string" ? message.content : "",
		reasoning: typeof message.reasoning_content === "string" ? message.reasoning_content : "",
		toolCalls,
		finishReason: finish
	};
}
function functionCallItem(call) {
	const fn = asRecord$2(call.function) ?? {};
	const callId = typeof call.id === "string" && call.id !== "" ? call.id : `call_${randomUUID()}`;
	const name = typeof fn.name === "string" ? fn.name : "";
	const rawArgs = fn.arguments;
	const args = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
	return {
		type: "function_call",
		id: `fc_${randomUUID()}`,
		call_id: callId,
		name,
		arguments: args,
		status: "completed"
	};
}
/** Convert a non-streaming Chat Completion into a Responses API object. */
function completionToResponsesObject(completion, model) {
	const rec = completion;
	const msg = extractMessage(rec);
	let contentText = msg.content;
	let recoveredCalls = [];
	if (msg.toolCalls.length === 0 && contentText.trim() !== "") {
		const recovered = extractToolResponseFromText(contentText);
		if (recovered.toolCalls.length > 0) {
			contentText = recovered.content;
			recoveredCalls = recovered.toolCalls.map((call) => ({
				id: call.id,
				type: "function",
				function: {
					name: call.function.name,
					arguments: call.function.arguments
				}
			}));
		}
	}
	const output = [];
	if (msg.reasoning !== "") output.push({
		type: "reasoning",
		id: `rs_${randomUUID()}`,
		summary: [{
			type: "summary_text",
			text: msg.reasoning
		}],
		status: "completed"
	});
	output.push({
		type: "message",
		id: `msg_${randomUUID()}`,
		role: "assistant",
		status: "completed",
		content: [{
			type: "output_text",
			text: contentText,
			annotations: []
		}]
	});
	for (const call of [...msg.toolCalls, ...recoveredCalls]) output.push(functionCallItem(call));
	return {
		id: `resp_${randomUUID()}`,
		object: "response",
		created: 0,
		status: "completed",
		model: typeof rec.model === "string" && rec.model !== "" ? rec.model : model,
		output,
		output_text: contentText,
		usage: usageOf(rec)
	};
}
function responseFrame(event, data) {
	return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
function baseResponse(id, model) {
	return {
		id,
		object: "response",
		created: 0,
		status: "in_progress",
		model,
		output: [],
		output_text: "",
		usage: {
			input_tokens: 0,
			output_tokens: 0,
			total_tokens: 0,
			input_tokens_details: { cached_tokens: 0 }
		}
	};
}
function parseSseChunk(line) {
	const trimmed = line.trim();
	if (!trimmed.startsWith("data:")) return void 0;
	const raw = trimmed.slice(5).trim();
	if (raw === "" || raw === "[DONE]") return void 0;
	try {
		const parsed = JSON.parse(raw);
		return asRecord$2(parsed);
	} catch {
		return;
	}
}
function chunkMessage(chunk) {
	const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
	const first = asRecord$2(choices[0]) ?? {};
	return {
		delta: asRecord$2(first.delta) ?? {},
		finish: typeof first.finish_reason === "string" && first.finish_reason !== "" ? first.finish_reason : null,
		usage: asRecord$2(chunk.usage) ?? void 0
	};
}
/**
* Stream an upstream Chat Completions SSE body as OpenAI Responses API events:
* created -> output_item.added -> text / reasoning / function_call deltas ->
* output_item.done -> completed. Disconnecting the client cancels the upstream
* reader, so no billing continues after the caller walks away.
*/
async function pipeChatSseToResponsesSse(chatBody, res, model, options = {}) {
	const id = `resp_${randomUUID()}`;
	const write = (event, data) => {
		if (res.writable) res.write(responseFrame(event, data));
	};
	res.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no"
	});
	write("response.created", {
		type: "response.created",
		response: baseResponse(id, model)
	});
	if (chatBody === null) {
		write("response.completed", {
			type: "response.completed",
			response: {
				...baseResponse(id, model),
				status: "completed",
				output_text: ""
			}
		});
		res.end();
		return;
	}
	const reader = chatBody.getReader();
	let cancelled = false;
	const onClose = () => {
		if (res.writableEnded) return;
		cancelled = true;
		reader.cancel().catch(() => void 0);
	};
	res.once("close", onClose);
	const onAbort = () => {
		cancelled = true;
		reader.cancel().catch(() => void 0);
	};
	options.signal?.addEventListener("abort", onAbort, { once: true });
	let contentAdded = false;
	let contentText = "";
	let reasoning = "";
	let finishReason = null;
	let usage;
	const calls = /* @__PURE__ */ new Map();
	const callOrder = [];
	const textItemId = `msg_${randomUUID()}`;
	const reasoningItemId = `rs_${randomUUID()}`;
	let reasoningAdded = false;
	const emitReasoningAdded = () => {
		if (reasoningAdded) return;
		reasoningAdded = true;
		write("response.output_item.added", {
			type: "response.output_item.added",
			output_index: 0,
			item: {
				type: "reasoning",
				id: reasoningItemId,
				summary: [],
				status: "in_progress"
			}
		});
	};
	const emitTextAdded = () => {
		if (contentAdded) return;
		contentAdded = true;
		write("response.output_item.added", {
			type: "response.output_item.added",
			output_index: reasoningAdded ? 1 : 0,
			item: {
				type: "message",
				id: textItemId,
				role: "assistant",
				status: "in_progress",
				content: [{
					type: "output_text",
					text: "",
					annotations: []
				}]
			}
		});
	};
	const callOutputIndex = (key) => (reasoningAdded ? 1 : 0) + (contentAdded ? 1 : 0) + callOrder.indexOf(key);
	const ensureCall = (key, name, callId) => {
		let entry = calls.get(key);
		if (entry === void 0) {
			entry = {
				item: {
					type: "function_call",
					id: `fc_${randomUUID()}`,
					call_id: callId,
					name,
					arguments: "",
					status: "in_progress"
				},
				delta: ""
			};
			calls.set(key, entry);
			callOrder.push(key);
		}
		return entry;
	};
	try {
		const decoder = new TextDecoder("utf-8");
		let carry = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (cancelled) break;
			carry += decoder.decode(value, { stream: true });
			let boundary = carry.indexOf("\n\n");
			while (boundary !== -1) {
				const event = carry.slice(0, boundary);
				carry = carry.slice(boundary + 2);
				for (const line of event.split("\n")) {
					const chunk = parseSseChunk(line);
					if (chunk === void 0) continue;
					const { delta, finish, usage: chunkUsage } = chunkMessage(chunk);
					if (chunkUsage !== void 0) {
						usage = {
							...usage,
							...chunkUsage
						};
						const credit = usage?.doubaoCredits ?? usage?.credit ?? usage?.totalCredit;
						if (typeof credit === "number" && options.onCredit !== void 0) options.onCredit(options.creditId ?? "", credit);
					}
					if (typeof delta.reasoning_content === "string" && delta.reasoning_content !== "") {
						reasoning += delta.reasoning_content;
						emitReasoningAdded();
						write("response.reasoning_summary_text.delta", {
							type: "response.reasoning_summary_text.delta",
							output_index: 0,
							item_id: reasoningItemId,
							summary_index: 0,
							delta: delta.reasoning_content
						});
					}
					if (typeof delta.content === "string" && delta.content !== "") {
						const notice = options.notice !== void 0 && !contentAdded ? options.notice + delta.content : delta.content;
						contentText += notice;
						emitTextAdded();
						write("response.output_text.delta", {
							type: "response.output_text.delta",
							output_index: reasoningAdded ? 1 : 0,
							item_id: textItemId,
							content_index: 0,
							delta: notice
						});
					}
					if (Array.isArray(delta.tool_calls)) for (const rawCall of delta.tool_calls) {
						const call = asRecord$2(rawCall);
						if (call === void 0) continue;
						const fn = asRecord$2(call.function) ?? {};
						const key = typeof call.index === "number" ? String(call.index) : typeof call.id === "string" && call.id !== "" ? call.id : `idx_${callOrder.length}`;
						const callId = typeof call.id === "string" && call.id !== "" ? call.id : `call_${key}`;
						const entry = ensureCall(key, typeof fn.name === "string" ? fn.name : "", callId);
						if (typeof fn.name === "string" && fn.name !== "") entry.item.name = fn.name;
						if (entry.added !== true) {
							entry.added = true;
							write("response.output_item.added", {
								type: "response.output_item.added",
								output_index: callOutputIndex(key),
								item: {
									...entry.item,
									arguments: ""
								}
							});
						}
						if (typeof fn.arguments === "string") {
							entry.delta += fn.arguments;
							entry.item.arguments += fn.arguments;
						}
						if (typeof fn.arguments === "string" && fn.arguments !== "") write("response.function_call_arguments.delta", {
							type: "response.function_call_arguments.delta",
							output_index: callOutputIndex(key),
							item_id: entry.item.id,
							delta: fn.arguments
						});
					}
					if (finish !== null) finishReason = finish;
				}
				boundary = carry.indexOf("\n\n");
			}
		}
		carry += decoder.decode();
		if (!cancelled && carry.trim() !== "") {
			const chunk = parseSseChunk(carry);
			if (chunk !== void 0) {
				const { delta, finish } = chunkMessage(chunk);
				if (typeof delta.content === "string" && delta.content !== "") {
					contentText += delta.content;
					emitTextAdded();
					write("response.output_text.delta", {
						type: "response.output_text.delta",
						output_index: reasoningAdded ? 1 : 0,
						item_id: textItemId,
						content_index: 0,
						delta: delta.content
					});
				}
				if (finish !== null) finishReason = finish;
			}
		}
	} finally {
		options.signal?.removeEventListener("abort", onAbort);
		res.off("close", onClose);
		try {
			reader.releaseLock();
		} catch {}
	}
	if (cancelled) {
		if (res.writable) res.end();
		return;
	}
	if (options.toolsEnabled !== true && finishReason === "tool_calls" && contentText.trim() !== "") options.toolsEnabled = true;
	if (options.toolsEnabled === true && contentText.trim() !== "") {
		const recovered = extractToolResponseFromText(contentText, options.allowedToolNames);
		if (recovered.toolCalls.length > 0) {
			contentText = recovered.content;
			for (const call of recovered.toolCalls) {
				const key = `rec_${callOrder.length}`;
				const entry = ensureCall(key, call.function.name, call.id);
				entry.item.name = call.function.name;
				entry.item.arguments = call.function.arguments;
				entry.delta = call.function.arguments;
				write("response.output_item.added", {
					type: "response.output_item.added",
					output_index: callOutputIndex(key),
					item: { ...entry.item }
				});
				write("response.function_call_arguments.delta", {
					type: "response.function_call_arguments.delta",
					output_index: callOutputIndex(key),
					item_id: entry.item.id,
					delta: call.function.arguments
				});
			}
		}
	}
	const output = [];
	let outputIndex = 0;
	if (reasoning !== "") {
		const item = {
			type: "reasoning",
			id: reasoningItemId,
			summary: [{
				type: "summary_text",
				text: reasoning
			}],
			status: "completed"
		};
		output.push(item);
		write("response.output_item.done", {
			type: "response.output_item.done",
			output_index: outputIndex,
			item
		});
		outputIndex += 1;
	}
	if (contentAdded || contentText !== "") {
		const item = {
			type: "message",
			id: textItemId,
			role: "assistant",
			status: "completed",
			content: [{
				type: "output_text",
				text: contentText,
				annotations: []
			}]
		};
		output.push(item);
		write("response.output_item.done", {
			type: "response.output_item.done",
			output_index: outputIndex,
			item
		});
		outputIndex += 1;
	}
	for (const key of callOrder) {
		const entry = calls.get(key);
		if (entry === void 0) continue;
		entry.item.status = "completed";
		output.push(entry.item);
		write("response.output_item.done", {
			type: "response.output_item.done",
			output_index: outputIndex,
			item: entry.item
		});
		outputIndex += 1;
	}
	write("response.completed", {
		type: "response.completed",
		response: {
			...baseResponse(id, model),
			status: "completed",
			output,
			output_text: contentText,
			usage: normalizeUsage(usage)
		}
	});
	res.end();
}
// src/shim.ts
/**
* In-process loopback OpenAI-compatible shim for the Doubao plugin.
*
* Mirrors dsh-connect-workbuddy's `src/shim.ts`: a random-port HTTP listener on
* 127.0.0.1, a per-process shared secret checked in constant time, strict
* loopback Host/Origin gates, account-pool pre-selection with automatic
* failover, and an OpenAI SSE writer.
*
* Every capability that belongs to a parallel feature agent (credential store,
* upstream client, model catalog, pool ranking) enters through the injected
* `DoubaoShimDeps` interface. This module imports only Node builtins plus
* `./types`, `./constants` and `./config`, so it stays independent of the
* not-yet-landed auth/upstream/catalog files and keeps the standalone CLI free
* of pi-ai.
*/
/** Maximum accepted chat-completion request body (20 MiB, matches image budget). */
const DOUBAO_REQUEST_BODY_LIMIT = 20971520;
/** Gap before a failover retry, so the upstream's window can breathe. */
const DOUBAO_FAILOVER_GAP_MS = 2e3;
/** Error thrown when a request body exceeds the cap. */
var RequestBodyTooLargeError = class extends Error {
	limitBytes;
	constructor(limitBytes) {
		super(`request body too large (limit ${limitBytes} bytes)`);
		this.name = "RequestBodyTooLargeError";
		this.limitBytes = limitBytes;
	}
};
/** Peel the port (and IPv6 brackets) off a Host header. */
function hostnameOfHost$1(host) {
	const value = host.trim();
	if (value.startsWith("[")) {
		const end = value.indexOf("]");
		return end === -1 ? value : value.slice(1, end);
	}
	const colon = value.lastIndexOf(":");
	return colon === -1 ? value : value.slice(0, colon);
}
function isIpv4Loopback(name) {
	return /^127(?:\.\d{1,3}){3}$/.test(name);
}
/** Whether a Host header names the loopback interface. Absent Host is refused. */
function hostIsLoopback(host) {
	if (host === void 0 || host.trim() === "") return false;
	const value = hostnameOfHost$1(host).toLowerCase();
	return value === "localhost" || value === "::1" || isIpv4Loopback(value);
}
/** Whether a browser Origin may drive the route. Absent Origin passes. */
function originIsLoopback$1(origin) {
	if (origin === void 0 || origin.trim() === "") return true;
	try {
		const parsed = new URL(origin);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		return hostIsLoopback(parsed.hostname);
	} catch {
		return false;
	}
}
const turnStore = new AsyncLocalStorage();
const pendingCaptures = /* @__PURE__ */ new Map();
/** Process-local correlation id handed only to the authenticated shim. */
function doubaoCreditRequestId() {
	return turnStore.getStore()?.id;
}
/** Accept a charge only while the owning request is still live. */
function recordDoubaoTurnUsage(id, credit) {
	const capture = typeof id === "string" ? pendingCaptures.get(id) : void 0;
	if (capture === void 0 || !Number.isFinite(credit) || credit < 0) return;
	const total = (capture.credits ?? 0) + credit;
	if (Number.isFinite(total)) capture.credits = total;
}
/**
* Wrap an upstream event stream so a settled credit charge is attached to the
* `usage` event just before the finish event, then the correlation is dropped.
*/
async function* captureDoubaoTurnUsage(stream) {
	const capture = { id: randomUUID() };
	const iterator = turnStore.run(capture, () => stream()[Symbol.asyncIterator]());
	pendingCaptures.set(capture.id, capture);
	let heldUsage;
	try {
		for (;;) {
			const result = await turnStore.run(capture, () => iterator.next());
			if (result.done === true) {
				if (heldUsage !== void 0) yield {
					...heldUsage,
					usage: {
						...heldUsage.usage,
						doubaoCredits: capture.credits ?? null
					}
				};
				break;
			}
			const event = result.value;
			if (event.type === "usage") {
				heldUsage = event;
				continue;
			}
			if (event.type === "finish" && heldUsage !== void 0) {
				yield {
					...heldUsage,
					usage: {
						...heldUsage.usage,
						doubaoCredits: capture.credits ?? null
					}
				};
				heldUsage = void 0;
			}
			yield event;
		}
	} finally {
		pendingCaptures.delete(capture.id);
	}
}
/**
* True only for account-level faults. A malformed request (`client`), a
* moderation refusal, or a model that does not exist is answered identically by
* every account, so walking the pool would only burn requests.
*/
function isFailoverWorthy(kind) {
	return kind === "quota_exhausted" || kind === "rate_limit" || kind === "risk_challenge" || kind === "session_dead" || kind === "transport" || kind === "server";
}
/** Chinese phrase for the in-reply failover notice. */
function failoverReasonText(kind) {
	switch (kind) {
		case "quota_exhausted": return "额度已用尽";
		case "rate_limit": return "被限流";
		case "risk_challenge": return "触发风控校验";
		case "session_dead": return "登录已失效";
		case "transport": return "网络连接失败";
		case "server": return "上游服务异常";
		default: return "暂时不可用";
	}
}
/** A readable, token-free account name. */
function describeAccount(credential) {
	if (credential.nickname !== void 0 && credential.nickname !== "") return credential.nickname;
	if (credential.uid !== "") return credential.uid;
	return credential.accountId;
}
function failoverNoticeText(from, reason) {
	return `> [dsh-connect-doubao] 「${from}」${reason}，已改用池中另一个账号回答\n\n`;
}
/**拒答类错误映射到宿主能理解的 OpenAI 风格 type。 */
function hostErrorType(kind) {
	switch (kind) {
		case "quota_exhausted": return "quota_exhausted";
		case "rate_limit": return "rate_limit";
		case "risk_challenge": return "risk_challenge";
		case "session_dead": return "session_dead";
		case "client": return "client";
		case "content_moderation": return "content_moderation";
		case "model_unavailable": return "model_unavailable";
		case "transport": return "transport";
		case "server": return "server";
	}
}
function kindStatus(kind) {
	switch (kind) {
		case "quota_exhausted": return 402;
		case "rate_limit": return 429;
		case "risk_challenge": return 400;
		case "session_dead": return 400;
		case "client": return 400;
		case "content_moderation": return 403;
		case "model_unavailable": return 502;
		case "transport": return 502;
		case "server": return 502;
	}
}
/** Operational guidance surfaced verbatim instead of being swallowed as AUTH. */
function kindGuidance(kind) {
	switch (kind) {
		case "risk_challenge": return "豆包触发风控校验：请点击 设置 → 豆包 账号行的「过验证」按钮，在弹出的对应会话窗口发一句话完成验证后再试";
		case "session_dead": return "豆包登录态已失效：请在 设置 → 豆包 中重新扫码登录";
		default: return;
	}
}
/**
* Risk-challenge detail MUST NOT contain upstream rate-limit English. DSH's
* text classifier matches `rate limited` / `too many requests` and turns our
* HTTP 400 into an automatic 5x retry, which keeps renewing the challenge.
* Render only a stable Chinese tag with the upstream numeric code when one is
* present (e.g. 710022004), otherwise a fixed code so the message stays
* actionable and retry-proof.
*/
function sanitizeRiskDetail(message) {
	return `风控拦截 ${/\b(7\d{8})\b/u.exec(message)?.[1] ?? "710022004"}`;
}
function writeJson(res, status, body, headers) {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(payload),
		...headers
	});
	res.end(payload);
}
function writeOpenAIError(res, status, kind, message, code) {
	writeJson(res, status, { error: {
		message,
		type: kind,
		code: code ?? kind
	} });
}
function isJsonContentType(req) {
	const type = req.headers["content-type"];
	return typeof type === "string" && type.trim().toLowerCase().startsWith("application/json");
}
/** Read a body with a size cap; an over-limit stream is paused, never destroyed. */
function readBody(req, limit) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		let settled = false;
		req.on("data", (chunk) => {
			if (settled) return;
			size += chunk.length;
			if (size > limit) {
				settled = true;
				chunks.length = 0;
				req.removeAllListeners("data");
				req.removeAllListeners("end");
				req.pause();
				reject(new RequestBodyTooLargeError(limit));
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (settled) return;
			resolve(Buffer.concat(chunks));
		});
		req.on("error", reject);
	});
}
function makeChunk(id, model, delta, finishReason = null, usage) {
	return {
		id,
		object: "chat.completion.chunk",
		created: 0,
		model,
		choices: [{
			index: 0,
			delta,
			finish_reason: finishReason
		}],
		...usage === void 0 ? {} : { usage }
	};
}
function frame(payload) {
	return `data: ${JSON.stringify(payload)}\n\n`;
}
/** Cap on the trailing streamed content kept for post-body tool-call recovery. */
const STREAMED_TAIL_LIMIT = 65536;
/** Parse one upstream SSE data line into a chunk object. */
function parseSseData(line) {
	const trimmed = line.trim();
	if (!trimmed.startsWith("data:")) return void 0;
	const raw = trimmed.slice(5).trim();
	if (raw === "" || raw === "[DONE]") return void 0;
	try {
		const parsed = JSON.parse(raw);
		return typeof parsed === "object" && parsed !== null ? parsed : void 0;
	} catch {
		return;
	}
}
function chunkFacts(chunk) {
	const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
	const first = choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null ? choices[0] : void 0;
	const delta = first !== void 0 && typeof first.delta === "object" && first.delta !== null ? first.delta : {};
	const finish = first?.finish_reason;
	return {
		delta,
		finishReason: typeof finish === "string" && finish !== "" ? finish : null,
		...typeof chunk.usage === "object" && chunk.usage !== null ? { usage: chunk.usage } : {},
		...typeof chunk.model === "string" ? { model: chunk.model } : {}
	};
}
/**
* Streams the upstream SSE body into a clean OpenAI stream: an assistant role
* head, reasoning/content/tool deltas, a finish chunk, a standalone usage
* chunk and a `[DONE]` terminator. A Chinese failover notice is injected at the
* head when the winning account is not the one the request started on.
*/
var DoubaoSseWriter = class {
	res;
	id = `chatcmpl-${randomUUID()}`;
	model;
	notice;
	onCredit;
	creditId;
	sawToolCalls = false;
	finishReason = null;
	usage;
	wroteHead = false;
	wroteContent = false;
	/** True when the request enabled tools or structured JSON output. */
	structured = false;
	/** True when the request declared OpenAI tools (not `tool_choice: 'none'`). */
	toolsEnabled = false;
	/** Optional allowlist of declared tool names for text-to-tool_calls recovery. */
	allowedToolNames;
	/** Buffered content while deciding whether the reply opens a tool/JSON call. */
	pending = "";
	/** State machine for content streaming vs. tool-JSON buffering. */
	decided = "pending";
	/** Bounded tail of content already streamed, scanned again at finish() for trailing tool calls. */
	streamedTail = "";
	constructor(options) {
		this.res = options.res;
		this.model = options.model;
		this.notice = options.notice;
		this.onCredit = options.onCredit;
		this.creditId = options.creditId;
		this.structured = options.structured === true;
		this.toolsEnabled = options.toolsEnabled === true;
		this.allowedToolNames = options.allowedToolNames;
	}
	emit(payload) {
		if (this.res.writable) this.res.write(frame(payload));
	}
	/** Emit the assistant role head and the optional failover notice. */
	writeHead() {
		if (this.wroteHead) return;
		this.wroteHead = true;
		this.emit(makeChunk(this.id, this.model, {
			role: "assistant",
			content: ""
		}));
		if (this.notice !== void 0) this.emit(makeChunk(this.id, this.model, { content: this.notice }));
	}
	/** Feed one upstream data line (with or without `data:` prefix). */
	pushLine(line) {
		const chunk = parseSseData(line);
		if (chunk === void 0) return;
		const facts = chunkFacts(chunk);
		if (facts.usage !== void 0) {
			this.usage = {
				...this.usage,
				...facts.usage
			};
			const credit = this.usage.doubaoCredits ?? this.usage.credit ?? this.usage.totalCredit;
			if (typeof credit === "number" && this.onCredit !== void 0) this.onCredit(this.creditId ?? "", credit);
		}
		const { delta } = facts;
		const reasoning = delta.reasoning_content;
		if (typeof reasoning === "string" && reasoning !== "") {
			this.emit(makeChunk(this.id, this.model, { reasoning_content: reasoning }));
			this.wroteContent = true;
		}
		const content = delta.content;
		if (typeof content === "string" && content !== "") this.handleContent(content);
		if (delta.tool_calls !== void 0) {
			if (!this.structured) {
				this.sawToolCalls = true;
				this.emit(makeChunk(this.id, this.model, { tool_calls: delta.tool_calls }));
				this.wroteContent = true;
			} else this.accumulateToolCalls(delta.tool_calls);
		}
		if (facts.finishReason !== null) this.finishReason = facts.finishReason;
	}
	/** Set from the request body by the handler before consuming the stream. */
	toolChoiceRequired = false;
	/** True when a `required` tool choice produced only malformed calls. */
	toolRequiredMissing = false;
	/** Accumulated tool-call fragments in structured mode, keyed by `index`. */
	toolCallFragments = /* @__PURE__ */ new Map();
	accumulateToolCalls(value) {
		if (!Array.isArray(value)) return;
		this.decided = "tool";
		for (let pos = 0; pos < value.length; pos += 1) {
			const call = value[pos];
			if (call === null || typeof call !== "object") continue;
			const record = call;
			const index = typeof record.index === "number" ? record.index : pos;
			const prior = this.toolCallFragments.get(index) ?? {
				index,
				id: ""
			};
			const merged = {
				...prior,
				...record,
				index
			};
			if (typeof record.id === "string" && record.id !== "") merged.id = record.id;
			const priorFn = prior.function !== null && typeof prior.function === "object" ? prior.function : void 0;
			const newFn = record.function !== null && typeof record.function === "object" ? record.function : void 0;
			if (priorFn !== void 0 || newFn !== void 0) merged.function = {
				...priorFn ?? {},
				...newFn ?? {}
			};
			this.toolCallFragments.set(index, merged);
		}
	}
	/** Flush validated tool calls (drop fragments that never gained a name). */
	flushToolCalls() {
		if (this.toolCallFragments.size === 0) {
			if (this.toolChoiceRequired) this.toolRequiredMissing = true;
			return;
		}
		const calls = [...this.toolCallFragments.values()].sort((a, b) => Number(a.index) - Number(b.index)).filter((call) => {
			const fn = call.function !== null && typeof call.function === "object" ? call.function : void 0;
			return fn !== void 0 && typeof fn.name === "string" && fn.name.trim() !== "";
		}).map((call, pos) => ({
			...call,
			id: typeof call.id === "string" && call.id !== "" ? call.id : `call_${pos}`
		}));
		if (calls.length === 0) {
			if (this.toolChoiceRequired) this.toolRequiredMissing = true;
			return;
		}
		this.flushPending();
		this.sawToolCalls = true;
		this.emit(makeChunk(this.id, this.model, { tool_calls: calls }));
		this.wroteContent = true;
	}
	handleContent(content) {
		if (!this.structured && !this.toolsEnabled) {
			this.emit(makeChunk(this.id, this.model, { content }));
			this.wroteContent = true;
			return;
		}
		if (this.decided === "buffer") {
			this.pending += content;
			return;
		}
		if (this.decided === "tool") {
			this.emit(makeChunk(this.id, this.model, { content }));
			this.wroteContent = true;
			return;
		}
		if (this.decided === "stream") {
			this.emit(makeChunk(this.id, this.model, { content }));
			this.wroteContent = true;
			this.appendStreamedTail(content);
			return;
		}
		this.pending += content;
		const trimmed = this.pending.trimStart();
		if (trimmed === "") return;
		const head = trimmed[0];
		if (this.toolsEnabled && (head === "{" || head === "`" || head === "<")) {
			this.decided = "buffer";
			return;
		}
		if (this.structured && (trimmed === "{" || trimmed === "`" || "```json".startsWith(trimmed) || "```".startsWith(trimmed))) {
			if (this.pending.length <= 8) return;
		}
		this.decided = "stream";
		this.emit(makeChunk(this.id, this.model, { content: this.pending }));
		this.wroteContent = true;
		this.appendStreamedTail(this.pending);
		this.pending = "";
	}
	/** Keep only the most recent STREAMED_TAIL_LIMIT chars of streamed content. */
	appendStreamedTail(content) {
		if (!this.toolsEnabled || content === "") return;
		this.streamedTail += content;
		if (this.streamedTail.length > STREAMED_TAIL_LIMIT) this.streamedTail = this.streamedTail.slice(-65536);
	}
	/** Recover a tool-call block that arrived after prose already streamed. */
	recoverStreamedTail() {
		if (this.sawToolCalls || !this.toolsEnabled || this.streamedTail === "") return;
		const recovered = extractToolResponseFromText(this.streamedTail, this.allowedToolNames);
		if (recovered.toolCalls.length === 0) return;
		const indexed = recovered.toolCalls.map((call, index) => ({
			index,
			...call
		}));
		this.sawToolCalls = true;
		this.finishReason = "tool_calls";
		this.emit(makeChunk(this.id, this.model, { tool_calls: indexed }));
		this.wroteContent = true;
	}
	flushPending() {
		if (this.pending === "") return;
		if (this.toolsEnabled && this.decided === "buffer") {
			const recovered = extractToolResponseFromText(this.pending, this.allowedToolNames);
			if (recovered.toolCalls.length > 0) {
				this.pending = "";
				if (recovered.content !== "") this.emit(makeChunk(this.id, this.model, { content: recovered.content }));
				const indexed = recovered.toolCalls.map((call, index) => ({
					index,
					...call
				}));
				this.sawToolCalls = true;
				this.finishReason = "tool_calls";
				this.emit(makeChunk(this.id, this.model, { tool_calls: indexed }));
				this.wroteContent = true;
				return;
			}
			if (this.toolChoiceRequired) this.toolRequiredMissing = true;
		}
		this.emit(makeChunk(this.id, this.model, { content: this.pending }));
		this.wroteContent = true;
		this.pending = "";
	}
	/** Consume a raw SSE byte stream, splitting on blank lines. */
	async consume(body) {
		if (body === null) return;
		const decoder = new TextDecoder("utf-8");
		let carry = "";
		const reader = body.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				carry += decoder.decode(value, { stream: true });
				let boundary = carry.indexOf("\n\n");
				while (boundary !== -1) {
					const event = carry.slice(0, boundary);
					carry = carry.slice(boundary + 2);
					for (const line of event.split("\n")) this.pushLine(line);
					boundary = carry.indexOf("\n\n");
				}
			}
			carry += decoder.decode();
			if (carry.trim() !== "") for (const line of carry.split("\n")) this.pushLine(line);
		} finally {
			reader.releaseLock();
		}
	}
	/** Emit finish, usage and [DONE], then end the response. */
	finish() {
		this.flushPending();
		if (this.structured) this.flushToolCalls();
		this.recoverStreamedTail();
		if (this.toolChoiceRequired && !this.sawToolCalls && this.toolRequiredMissing) this.finishReason = "tool_calls";
		const finish = this.finishReason ?? (this.sawToolCalls ? "tool_calls" : "stop");
		this.emit(makeChunk(this.id, this.model, {}, finish));
		this.emit({
			id: this.id,
			object: "chat.completion.chunk",
			created: 0,
			model: this.model,
			choices: [],
			usage: this.usage ?? {
				prompt_tokens: 0,
				completion_tokens: 0,
				total_tokens: 0
			}
		});
		if (this.res.writable) this.res.write("data: [DONE]\n\n");
		this.res.end();
	}
	get delivered() {
		return this.wroteContent;
	}
};
/** Accumulate a whole upstream stream into a non-streaming completion body. */
async function collectCompletion(body, model, options = {}) {
	let content = "";
	let reasoning = "";
	const toolCalls = [];
	const toolCallByKey = /* @__PURE__ */ new Map();
	let usage;
	let finish = null;
	if (body !== null) {
		const decoder = new TextDecoder("utf-8");
		const reader = body.getReader();
		try {
			let carry = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				carry += decoder.decode(value, { stream: true });
				let boundary = carry.indexOf("\n\n");
				while (boundary !== -1) {
					const event = carry.slice(0, boundary);
					carry = carry.slice(boundary + 2);
					for (const line of event.split("\n")) {
						const chunk = parseSseData(line);
						if (chunk === void 0) continue;
						const facts = chunkFacts(chunk);
						if (facts.usage !== void 0) usage = {
							...usage,
							...facts.usage
						};
						if (typeof facts.delta.content === "string") content += facts.delta.content;
						if (typeof facts.delta.reasoning_content === "string") reasoning += facts.delta.reasoning_content;
						if (Array.isArray(facts.delta.tool_calls)) for (const rawCall of facts.delta.tool_calls) {
							if (rawCall === null || typeof rawCall !== "object") continue;
							const call = rawCall;
							const fn = call.function !== null && typeof call.function === "object" ? call.function : void 0;
							const key = typeof call.index === "number" ? `i${call.index}` : typeof call.id === "string" && call.id !== "" ? `id:${call.id}` : `anon:${toolCallByKey.size}`;
							let entry = toolCallByKey.get(key);
							if (entry === void 0) {
								entry = {
									id: typeof call.id === "string" && call.id !== "" ? call.id : `call_${toolCallByKey.size}`,
									type: "function",
									function: {
										name: "",
										arguments: ""
									}
								};
								toolCallByKey.set(key, entry);
								toolCalls.push(entry);
							}
							if (typeof call.id === "string" && call.id !== "") entry.id = call.id;
							if (fn !== void 0) {
								if (typeof fn.name === "string" && fn.name !== "") entry.function.name += fn.name;
								if (typeof fn.arguments === "string" && fn.arguments !== "") entry.function.arguments += fn.arguments;
							}
						}
						if (facts.finishReason !== null) finish = facts.finishReason;
					}
					boundary = carry.indexOf("\n\n");
				}
			}
		} finally {
			reader.releaseLock();
		}
	}
	if (options.toolsEnabled === true && toolCalls.length === 0 && content.trim() !== "") {
		const recovered = extractToolResponseFromText(content, options.allowedToolNames);
		if (recovered.toolCalls.length > 0) {
			content = recovered.content;
			toolCalls.push(...recovered.toolCalls);
			finish = "tool_calls";
		}
	}
	const message = {
		role: "assistant",
		content
	};
	if (reasoning !== "") message.reasoning_content = reasoning;
	if (toolCalls.length > 0) message.tool_calls = toolCalls;
	return {
		id: `chatcmpl-${randomUUID()}`,
		object: "chat.completion",
		created: 0,
		model,
		choices: [{
			index: 0,
			message,
			finish_reason: finish ?? (toolCalls.length > 0 ? "tool_calls" : "stop")
		}],
		usage: usage ?? {
			prompt_tokens: 0,
			completion_tokens: 0,
			total_tokens: 0
		}
	};
}
/** Model id from a chat-completion JSON body. */
function modelIdOfBody(raw) {
	try {
		const parsed = JSON.parse(raw);
		if (typeof parsed === "object" && parsed !== null) {
			const model = parsed.model;
			if (typeof model === "string" && model !== "") return model;
		}
	} catch {}
	return "doubao";
}
/** Build the shared request handler used by the shim and the optional proxy. */
function createDoubaoShimHandler(options) {
	const { deps, secret } = options;
	const { store, client, catalog, logger } = deps;
	const bearerOk = (req) => {
		const header = req.headers.authorization;
		if (typeof header !== "string") return false;
		const match = /^Bearer\s+(.+)$/i.exec(header.trim());
		if (match === null) return false;
		const presented = Buffer.from(match[1]);
		const expected = Buffer.from(secret);
		if (presented.length !== expected.length) return false;
		return timingSafeEqual(presented, expected);
	};
	const wait = (ms, signal) => new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(resolve, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			resolve();
		}, { once: true });
	});
	return async function handler(req, res) {
		try {
			if (!hostIsLoopback(req.headers.host)) {
				writeOpenAIError(res, 403, "host_not_allowed", "Host header must name the loopback interface");
				return;
			}
			if (!originIsLoopback$1(req.headers.origin)) {
				writeOpenAIError(res, 403, "origin_not_allowed", "Origin must be a loopback origin");
				return;
			}
			if (!bearerOk(req)) {
				writeOpenAIError(res, 401, "unauthorized", "missing or invalid Authorization bearer");
				return;
			}
			const url = req.url ?? "/";
			if (req.method === "GET" && (url === "/healthz" || url === "/healthz/")) {
				writeJson(res, 200, { ok: true });
				return;
			}
			if (req.method === "GET" && (url === "/v1/models" || url === "/v1/models/")) {
				writeJson(res, 200, {
					object: "list",
					data: catalog.current().map((model) => ({
						id: model.id,
						object: "model",
						created: 0,
						owned_by: DOUBAO_PROVIDER
					}))
				});
				return;
			}
			if (req.method === "POST" && (url === "/v1/chat/completions" || url === "/v1/chat/completions/")) {
				await runCompletion(req, res, "chat");
				return;
			}
			if (req.method === "POST" && (url === "/v1/responses" || url === "/v1/responses/")) {
				await runCompletion(req, res, "responses");
				return;
			}
			writeOpenAIError(res, 404, "not_found", `no such route: ${req.method} ${url}`);
		} catch (error) {
			if (!res.headersSent) {
				if (error instanceof RequestBodyTooLargeError) writeOpenAIError(res, 413, "request_too_large", error.message, "request_too_large");
				else writeOpenAIError(res, 500, "internal", String(error));
			} else res.end();
		}
	};
	async function runCompletion(req, res, format = "chat") {
		if (!isJsonContentType(req)) {
			writeOpenAIError(res, 415, "unsupported_media_type", "Content-Type must be application/json");
			return;
		}
		const controller = new AbortController();
		res.on("close", () => controller.abort());
		if (deps.prepareAccount !== void 0) await deps.prepareAccount(controller.signal).catch((error) => {
			logger?.warn?.("dsh-connect-doubao: pool account selection failed", error);
		});
		if (controller.signal.aborted) return;
		let credential;
		try {
			credential = await store.resolve();
		} catch (error) {
			writeOpenAIError(res, 400, "not_signed_in", `豆包尚未登录：请在 设置 → 豆包 中扫码添加账号（${error instanceof Error ? error.name : "resolve failed"}）`);
			return;
		}
		const rawBody = (await readBody(req, DOUBAO_REQUEST_BODY_LIMIT)).toString("utf8");
		let raw = rawBody;
		if (format === "responses") try {
			raw = responsesBodyToChatRequest(rawBody).body;
		} catch (error) {
			writeOpenAIError(res, 400, "invalid_request_error", `invalid responses body: ${String(error)}`);
			return;
		}
		const model = modelIdOfBody(raw);
		let stream = true;
		let structured = false;
		let toolsEnabled = false;
		let allowedToolNames;
		let toolChoiceRequired = false;
		try {
			const parsed = JSON.parse(raw);
			if (typeof parsed === "object" && parsed !== null) {
				const body = parsed;
				if (body.stream === false) stream = false;
				toolsEnabled = Array.isArray(body.tools) && body.tools.length > 0 && body.tool_choice !== "none";
				if (toolsEnabled) {
					const names = body.tools.map((t) => {
						if (!t || typeof t !== "object") return "";
						const rec = t;
						const fn = rec.function && typeof rec.function === "object" ? rec.function : void 0;
						return typeof fn?.name === "string" ? fn.name : typeof rec.name === "string" ? rec.name : "";
					}).filter((name) => name !== "");
					if (names.length > 0) allowedToolNames = names;
				}
				structured = toolsEnabled || typeof body.response_format === "object" && body.response_format !== null && body.response_format.type === "json_object";
				const choice = body.tool_choice;
				toolChoiceRequired = choice === "required" || typeof choice === "object" && choice !== null && choice.type === "required";
			}
		} catch {}
		const creditHeader = req.headers[DOUBAO_CREDIT_HEADER];
		const creditId = typeof creditHeader === "string" ? creditHeader : void 0;
		let result = await client.chatStream(credential, raw, controller.signal);
		const triedAccountIds = [];
		const failures = [];
		const recordAttempt = (who, failure) => {
			if (failure.ok) return;
			failures.push({
				accountId: who.accountId,
				failure
			});
		};
		const reportFailures = () => {
			if (deps.onAccountFailure === void 0 || controller.signal.aborted) return;
			const batch = failures.splice(0, failures.length);
			for (const entry of batch) try {
				deps.onAccountFailure(entry.accountId, {
					status: entry.failure.status,
					kind: entry.failure.kind,
					message: entry.failure.message,
					modelId: model
				});
			} catch (error) {
				logger?.warn?.("dsh-connect-doubao: recording an account failure failed", error);
			}
		};
		let switchedFrom;
		let switchedBecause;
		const gap = deps.failoverGapMs ?? 2e3;
		while (!result.ok && isFailoverWorthy(result.kind) && deps.failoverAccount !== void 0) {
			if (controller.signal.aborted) break;
			recordAttempt(credential, result);
			triedAccountIds.push(credential.accountId);
			const next = await deps.failoverAccount(triedAccountIds).catch(() => void 0);
			if (next === void 0 || triedAccountIds.includes(next.accountId)) break;
			await wait(gap, controller.signal);
			if (controller.signal.aborted) break;
			switchedFrom ??= describeAccount(credential);
			switchedBecause ??= failoverReasonText(result.kind);
			logger?.warn?.(`dsh-connect-doubao: retrying chat on another pool account after ${result.kind}`);
			credential = next;
			result = await client.chatStream(credential, raw, controller.signal);
		}
		if (!result.ok && (failures.length === 0 || failures[failures.length - 1]?.accountId !== credential.accountId)) recordAttempt(credential, result);
		reportFailures();
		if (!result.ok) {
			const guidance = kindGuidance(result.kind);
			const detail = result.kind === "risk_challenge" ? sanitizeRiskDetail(result.message) : result.message;
			writeOpenAIError(res, kindStatus(result.kind), hostErrorType(result.kind), guidance ? `${guidance}（${detail}）` : `doubao 上游失败：${failoverReasonText(result.kind)}（http ${result.status}）：${detail}`);
			return;
		}
		const notice = switchedFrom === void 0 || switchedBecause === void 0 ? void 0 : failoverNoticeText(switchedFrom, switchedBecause);
		const onCredit = creditId === void 0 ? void 0 : (id, credit) => {
			deps.onCredit?.(id, credit);
			recordDoubaoTurnUsage(id, credit);
		};
		if (!stream) {
			const completion = await collectCompletion(result.response.body, model, {
				toolsEnabled,
				allowedToolNames
			});
			writeJson(res, 200, format === "responses" ? completionToResponsesObject(completion, model) : completion);
			return;
		}
		if (format === "responses") {
			await pipeChatSseToResponsesSse(result.response.body, res, model, {
				signal: controller.signal,
				notice,
				toolsEnabled,
				allowedToolNames,
				onCredit,
				creditId
			});
			return;
		}
		res.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no"
		});
		const writer = new DoubaoSseWriter({
			res,
			model,
			notice,
			onCredit,
			creditId,
			structured,
			toolsEnabled,
			allowedToolNames
		});
		writer.toolChoiceRequired = toolChoiceRequired;
		writer.writeHead();
		await writer.consume(result.response.body);
		writer.finish();
	}
}
/** Start the random-port loopback shim. */
function createDoubaoShim(deps) {
	const secret = deps.secret ?? randomBytes(32).toString("hex");
	const handler = createDoubaoShimHandler({
		deps,
		secret
	});
	const server = createServer((req, res) => {
		handler(req, res);
	});
	server.on("error", (error) => {
		if (server.listening) deps.logger?.error?.("dsh-connect-doubao: loopback listener error", error);
	});
	return {
		ready: new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				server.off("error", reject);
				resolve();
			});
		}),
		baseUrl: () => {
			const address = server.address();
			if (address === null || typeof address === "string") throw new Error("doubao shim has no listening address");
			return `http://127.0.0.1:${address.port}`;
		},
		token: () => secret,
		handler: (req, res) => {
			handler(req, res);
		},
		close: () => new Promise((resolve) => {
			if (!server.listening) return resolve();
			server.close(() => resolve());
			server.closeAllConnections();
		})
	};
}
/**
* Expose the same handler on a persistent `host:port` when explicitly enabled.
* Returns `undefined` when disabled, so a default install opens no extra port.
*/
function createOptionalLocalProxy(handler, options = {}) {
	if (options.enabled !== true) return void 0;
	const host = options.host ?? "127.0.0.1";
	const port = options.port ?? 18765;
	const server = createServer(handler);
	return {
		ready: new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, host, () => {
				server.off("error", reject);
				resolve();
			});
		}),
		baseUrl: () => {
			const address = server.address();
			if (address === null || typeof address === "string") throw new Error("doubao local proxy has no listening address");
			return `http://${host}:${address.port}`;
		},
		close: () => new Promise((resolve) => {
			if (!server.listening) return resolve();
			server.close(() => resolve());
			server.closeAllConnections();
		})
	};
}
// src/adapter.ts
/**
* Pi-AI adapter assembly for the Doubao plugin.
*
* Mirrors dsh-connect-workbuddy's `src/adapter.ts`: an inert auth plane, a
* version-spanning image budget set, 0.85/1.x transcript folding, assistant
* identity alignment, cross-model thinking repair, and an `openAICompletionsApi`
* provider pointed at the in-process shim.
*
* Pi-AI itself is deliberately NEVER statically imported: this file is also
* reachable from the standalone CLI, and the browser/CLI must keep working when
* the optional peer is absent. Provider objects are built from the runtime
* `createProvider` / `openAICompletionsApi` / `PiAiAdapter` passed in through
* `DoubaoAdapterDeps`.
*/
/** The identity stamped on every pi-ai model (distinct from the route id). */
const DOUBAO_MODEL_IDENTITY = "doubao";
/** Marker the host uses for assistant turns produced by a foreign provider. */
const HOST_FOREIGN_API = "dsh-foreign";
/** Provider ids whose assistant turns this bundle owns. */
const DOUBAO_OWNED_ROUTES = [DOUBAO_PROVIDER];
/** Fallback prompt when no system message exists (a placeholder beats a 400). */
const DOUBAO_FALLBACK_SYSTEM_PROMPT = "You are a helpful assistant.";
/** Default reasoning tier for models with no declared tier. */
const DOUBAO_DEFAULT_EFFORT = "high";
/** No per-token pricing is knowable for a subscription quota. */
const NO_COST = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0
};
const THINKING_LEVELS$1 = [
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
/**
* Image budgets that satisfy BOTH the DSH 0.2.x and 0.3.x field names at once.
* The caps are intentionally high: their job is to keep image-heavy sessions
* from being dropped before the host's own image offload policy applies.
*/
const REQUEST_IMAGE_BUDGETS = {
	maxRequestImages: 1e6,
	imageOffloadCountQuantum: 1e6,
	maxRequestImageBytes: 20971520,
	requestImagePixelBudget: 4194304,
	requestImageMaxBytes: 1048576,
	maxImageBytes: 1048576,
	requestImageBudgetCount: 14
};
/**
* Inert pi-ai auth plane. The Doubao route authenticates only through the shim
* shared secret returned by `resolveApiKey`, so every ambient credential
* question answers "nothing stored, nothing set".
*/
const INERT_AUTH = {
	credentials: {
		async read() {},
		async list() {
			return [];
		},
		async modify() {
			throw new Error("dsh-connect-doubao: the doubao route has no pi-ai credential lifecycle");
		},
		async delete() {}
	},
	authContext: {
		async env() {},
		async fileExists() {
			return false;
		}
	}
};
/** pi-ai input modalities: images only when the model advertises them. */
function doubaoModelInput(info) {
	return info.multimodal === true || info.supportsImages === true ? ["text", "image"] : ["text"];
}
/** Display name with the upstream credit multiplier, as the selector renders it. */
function doubaoDisplayName(info) {
	return info.creditMultiplier === void 0 ? info.name : `${info.name} · x${info.creditMultiplier.toFixed(2)}`;
}
/** Resolve a selector badge for free or promotional models. */
function resolveDoubaoModelBadge(info) {
	const rateLabel = info.rateLabel?.trim() ?? "";
	if (info.creditMultiplier === 0 || rateLabel.includes("免费")) return {
		text: {
			zh: rateLabel || "免费",
			en: "Free"
		},
		tone: "free"
	};
	if (rateLabel.includes("限时") || rateLabel.includes("优惠") || rateLabel.includes("新上线")) return {
		text: {
			zh: rateLabel,
			en: rateLabel
		},
		tone: "promo"
	};
}
/** Map only the thinking levels the model actually advertises. */
function doubaoThinkingLevelMap(info) {
	const supported = info.reasoning?.supportedEfforts?.filter((effort) => THINKING_LEVELS$1.includes(effort));
	if (supported === void 0 || supported.length === 0) return void 0;
	const map = Object.fromEntries(THINKING_LEVELS$1.map((level) => [level, supported.includes(level) ? level : null]));
	map.off = info.reasoning?.canDisableThinking === true && info.reasoning?.refusesOff !== true ? "off" : null;
	return map;
}
/** Build one pi-ai model descriptor pointing at the loopback shim. */
function toPiModel(info, baseUrl, options = {}) {
	const identity = options.identity ?? "doubao";
	const thinkingLevelMap = doubaoThinkingLevelMap(info);
	const compat = {
		...options.midConvoSystemMessages === true ? {
			supportsReasoningEffort: thinkingLevelMap !== void 0,
			supportsMidConvoSystemMessages: true
		} : { supportsReasoningEffort: thinkingLevelMap !== void 0 },
		...options.sessionAffinity === true ? {
			sendSessionAffinityHeaders: true,
			sessionAffinityFormat: "openai"
		} : {}
	};
	return {
		id: info.id,
		name: doubaoDisplayName(info),
		api: "openai-completions",
		provider: identity,
		baseUrl,
		input: doubaoModelInput(info),
		cost: NO_COST,
		contextWindow: info.contextWindow,
		maxTokens: info.maxTokens,
		reasoning: thinkingLevelMap !== void 0,
		...thinkingLevelMap === void 0 ? {} : { thinkingLevelMap },
		compat
	};
}
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** The text of a system message, whether it is a string or text blocks. */
function systemTextOf(message) {
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const texts = [];
	for (const block of content) if (isRecord(block) && block.type === "text" && typeof block.text === "string") texts.push(block.text);
	return texts.join("\n\n");
}
/** Replay one 0.87 system message's tool deltas into `state`. */
function replayToolState(message, state) {
	if (Array.isArray(message.toolsRemoved)) {
		for (const tool of message.toolsRemoved) if (isRecord(tool) && typeof tool.name === "string") state.delete(tool.name);
	}
	if (Array.isArray(message.toolsAdded)) {
		for (const tool of message.toolsAdded) if (isRecord(tool) && typeof tool.name === "string") state.set(tool.name, tool);
	}
}
/**
* Rewrite a 0.87-shaped transcript into the flat 0.85 shape. Idempotent: a
* context that already has `systemPrompt` is returned byte-for-byte.
*/
function adaptLegacyPiAiContext(context) {
	if (!isRecord(context)) return context;
	if (context.systemPrompt) return context;
	const messages = Array.isArray(context.messages) ? context.messages : void 0;
	if (messages === void 0) return context;
	const systemTexts = [];
	const rest = [];
	const toolState = /* @__PURE__ */ new Map();
	let sawSystem = false;
	for (const message of messages) {
		if (!isRecord(message) || message.role !== "system") {
			rest.push(message);
			continue;
		}
		sawSystem = true;
		const text = systemTextOf(message);
		if (text !== "") systemTexts.push(text);
		replayToolState(message, toolState);
	}
	const needsFallback = !sawSystem && rest.length > 0 && (!isRecord(rest[0]) || rest[0].role !== "system");
	if (!sawSystem && !needsFallback) return context;
	const systemPrompt = systemTexts.length > 0 ? systemTexts.join("\n\n") : sawSystem ? void 0 : DOUBAO_FALLBACK_SYSTEM_PROMPT;
	const tools = Array.isArray(context.tools) ? void 0 : [...toolState.values()];
	return {
		...context,
		...systemPrompt === void 0 ? {} : { systemPrompt },
		...tools !== void 0 && tools.length > 0 ? { tools } : {},
		messages: rest
	};
}
/**
* Fold a raw context into the normalized transcript pi-ai 1.x consumes: a
* leading system message carrying both the prompt and `toolsAdded`. Idempotent.
*/
function foldModernContext(context) {
	if (!isRecord(context)) return context;
	const prompt = context.systemPrompt;
	const tools = context.tools;
	const hasPrompt = typeof prompt === "string" && prompt !== "";
	const hasTools = Array.isArray(tools) && tools.length > 0;
	if (!hasPrompt && !hasTools) return context;
	const system = {
		role: "system",
		content: prompt ?? "",
		...hasTools ? { toolsAdded: tools } : {},
		timestamp: 0
	};
	const { systemPrompt: _prompt, tools: _tools, ...rest } = context;
	return {
		...rest,
		messages: [system, ...Array.isArray(context.messages) ? context.messages : []]
	};
}
/**
* Rewrite historical assistant turns so their identity matches this adapter.
* pi-ai only replays a `thinking` block when provider/api/model all match.
*/
function alignAssistantIdentities(context, identity = DOUBAO_MODEL_IDENTITY, ownedRoutes = DOUBAO_OWNED_ROUTES) {
	if (!isRecord(context) || !Array.isArray(context.messages)) return context;
	const owned = new Set(ownedRoutes);
	let changed = false;
	const next = context.messages.map((message) => {
		if (!isRecord(message) || message.role !== "assistant") return message;
		const provider = message.provider;
		if (typeof provider !== "string" || !owned.has(provider) && provider !== identity) return message;
		const providerAligned = provider === identity;
		const apiAligned = message.api !== HOST_FOREIGN_API;
		if (providerAligned && apiAligned) return message;
		changed = true;
		const aligned = { ...message };
		if (!providerAligned) aligned.provider = identity;
		if (!apiAligned) aligned.api = "openai-completions";
		return aligned;
	});
	return changed ? {
		...context,
		messages: next
	} : context;
}
function blocksOf(message) {
	if (!isRecord(message) || !Array.isArray(message.content)) return [];
	return message.content;
}
function foreignThinkingOf(context, identity, requestModelId) {
	const messages = context.messages;
	if (!Array.isArray(messages)) return [];
	const found = [];
	messages.forEach((message, messageIndex) => {
		if (!isRecord(message) || message.role !== "assistant") return;
		blocksOf(message).forEach((block, blockIndex) => {
			if (!isRecord(block) || block.type !== "thinking") return;
			if (isForeignAssistant(message, identity, requestModelId)) found.push({
				messageIndex,
				blockIndex
			});
		});
	});
	return found;
}
function isForeignAssistant(message, identity, requestModelId) {
	if (message.api === "dsh-foreign") return true;
	const provider = message.provider;
	if (typeof provider !== "string" || provider !== identity && !DOUBAO_OWNED_ROUTES.includes(provider)) return true;
	return requestModelId !== void 0 && typeof message.model === "string" && message.model !== requestModelId;
}
function isCrossProviderAssistant(message, identity) {
	if (!isRecord(message) || message.role !== "assistant") return false;
	if (message.api === "dsh-foreign") return true;
	const provider = message.provider;
	if (typeof provider !== "string") return true;
	return provider !== identity && !DOUBAO_OWNED_ROUTES.includes(provider);
}
function allThinkingOf(context) {
	const messages = context.messages;
	if (!Array.isArray(messages)) return [];
	const found = [];
	messages.forEach((message, messageIndex) => {
		blocksOf(message).forEach((block, blockIndex) => {
			if (isRecord(block) && block.type === "thinking") found.push({
				messageIndex,
				blockIndex
			});
		});
	});
	return found;
}
function dropThinkingBlocks(context, affected) {
	if (!isRecord(context) || !Array.isArray(context.messages) || affected.length === 0) return context;
	const byMessage = /* @__PURE__ */ new Map();
	for (const hit of affected) {
		const set = byMessage.get(hit.messageIndex) ?? /* @__PURE__ */ new Set();
		set.add(hit.blockIndex);
		byMessage.set(hit.messageIndex, set);
	}
	const messages = context.messages.map((message, index) => {
		const remove = byMessage.get(index);
		if (remove === void 0) return message;
		return {
			...message,
			content: blocksOf(message).filter((_, i) => !remove.has(i))
		};
	});
	return {
		...context,
		messages
	};
}
/** Pick and apply the transcript repair. `dropAll` takes precedence. */
function applyTranscriptRepair(context, repair, identity = DOUBAO_MODEL_IDENTITY, requestModelId) {
	if (!isRecord(context)) return context;
	const affected = repair?.dropAllThinking === true ? allThinkingOf(context) : repair?.dropForeignThinking === true ? foreignThinkingOf(context, identity, requestModelId) : (() => {
		const messages = Array.isArray(context.messages) ? context.messages : [];
		return foreignThinkingOf(context, identity).filter((hit) => isCrossProviderAssistant(messages[hit.messageIndex], identity));
	})();
	if (affected.length === 0) return context;
	try {
		repair?.onForeignThinking?.(affected);
	} catch {}
	return dropThinkingBlocks(context, affected);
}
/** The full prepare pipeline used by the api wrapper. */
function prepareContext(context, generation, repair, options = {}) {
	const identity = options.identity ?? "doubao";
	return applyTranscriptRepair(alignAssistantIdentities(generation === "modern" ? foldModernContext(context) : adaptLegacyPiAiContext(context), identity, DOUBAO_OWNED_ROUTES), repair, identity, options.requestModelId);
}
function streamFn(api, name) {
	const fn = api[name];
	if (typeof fn !== "function") return () => void 0;
	return fn;
}
/** Stamp the process-local correlation id on the loopback request. */
function withCreditHeader(api) {
	const withHeader = (model) => {
		const id = doubaoCreditRequestId();
		return id === void 0 ? model : {
			...model,
			headers: {
				...model.headers,
				[DOUBAO_CREDIT_HEADER]: id
			}
		};
	};
	const originalStream = streamFn(api, "stream");
	const originalSimple = streamFn(api, "streamSimple");
	return {
		...api,
		stream: (model, context, options) => originalStream(withHeader(model), context, options),
		streamSimple: (model, context, options) => originalSimple(withHeader(model), context, options)
	};
}
/** Wrap an api so both stream entry points receive a generation-compatible context. */
function withLegacyContext(api, generation, repair) {
	const originalStream = streamFn(api, "stream");
	const originalSimple = streamFn(api, "streamSimple");
	const prepare = (context, modelId) => prepareContext(context, generation, repair, { requestModelId: modelId });
	return {
		...api,
		stream: (model, context, options) => originalStream(model, prepare(context, model.id), options),
		streamSimple: (model, context, options) => originalSimple(model, prepare(context, model.id), options)
	};
}
/**
* Assemble the adapter. Model descriptors are rebuilt on every read so the
* shim's ephemeral port applies from the first snapshot after startup.
*/
function createDoubaoAdapter(deps) {
	const { shim, catalog, runtime } = deps;
	const providerId = deps.provider ?? "doubao";
	const providerName = deps.displayName ?? "Doubao";
	const modelIdentity = deps.modelIdentity ?? "doubao";
	const generation = deps.generation ?? "modern";
	const buildModels = () => {
		const baseUrl = `${shim.baseUrl()}/v1`;
		return catalog.current().map((info) => toPiModel(info, baseUrl, {
			identity: modelIdentity,
			sessionAffinity: deps.sessionConversationId?.() === true
		}));
	};
	const api = withLegacyContext(withCreditHeader(runtime.openAICompletionsApi()), generation, {
		get dropForeignThinking() {
			return deps.dropForeignThinking?.() === true;
		},
		get dropAllThinking() {
			return deps.dropAllThinking?.() === true;
		},
		...deps.onForeignThinking === void 0 ? {} : { onForeignThinking: deps.onForeignThinking }
	});
	const provider = {
		...runtime.createProvider({
			id: providerId,
			name: providerName,
			auth: { apiKey: {
				name: "Doubao shim bearer token",
				async resolve({ credential }) {
					const apiKey = credential?.key;
					return apiKey === void 0 || apiKey.length === 0 ? void 0 : {
						auth: { apiKey },
						source: "Doubao"
					};
				}
			} },
			models: buildModels(),
			api
		}),
		getModels: buildModels
	};
	const profileFor = (key) => ({
		provider: key,
		displayName: providerName,
		streamIdleTimeoutMs: DOUBAO_STREAM_IDLE_TIMEOUT_MS,
		configuredMaxTokens: /* @__PURE__ */ new Map(),
		modelErrors: /* @__PURE__ */ new Map(),
		reasoning: DOUBAO_DEFAULT_EFFORT,
		...REQUEST_IMAGE_BUDGETS,
		piProvider: key === providerId ? provider : {
			...provider,
			id: key
		}
	});
	let profiles = /* @__PURE__ */ new Map([[providerId, profileFor(providerId)]]);
	const resolveModelBadge = (modelId) => {
		const found = catalog.current().find((info) => info.id === modelId);
		return found === void 0 ? void 0 : resolveDoubaoModelBadge(found);
	};
	return {
		adapter: new runtime.PiAiAdapter({
			profiles: () => profiles,
			auth: INERT_AUTH,
			resolveApiKey: async () => shim.token(),
			resolveModelBadge
		}),
		invalidate: () => {
			profiles = /* @__PURE__ */ new Map([[providerId, profileFor(providerId)]]);
		},
		listModels: buildModels,
		resolveModelBadge
	};
}
// src/client/contract.ts
const DOUBAO_VERIFY_OPEN_PATH = "/plugins/dsh-connect-doubao/verify/open";
const DOUBAO_AUTH_COOKIE_PATH = "/plugins/dsh-connect-doubao/auth/cookie";
// src/checkin.ts
/**
* Strictly read-only Doubao daily-checkin support.
*
* SAFETY INVARIANT: this module NEVER sends a checkin / reward-claim write
* request. It only (1) parses the read-only `/alice/ug/campaign/v3/detail/`
* response, (2) maintains a local, token-free daily receipt cache, and
* (3) optionally launches the Doubao desktop app so the user can check in
* themselves. There is deliberately no code path that POSTs to
* `/alice/ug/campaign/landing/checkin` or `item/reward/claim/`.
*
* All IO enters through injected `CheckinDeps`, so the module is testable with
* a fake fetch and a temp cache dir.
*
* CONTRACT: `accountKey` written into the receipt file MUST be an opaque key
* (e.g. sha256(uid)), never a plaintext uid/nickname. The receipt value object
* stores only `{ day, streak?, points?, checkedAt }` — no token or account
* text — so callers uphold the "no plaintext account" rule by passing an
* opaque key here, consistent with the other modules' hashed directory names.
*/
const DEFAULT_CAMPAIGN_GROUP_CODE = "pc_incentive_task_mvp_v3";
const CHECKIN_RECEIPTS_FILE = "checkin-receipts.json";
/** Unclaimed state is cached for ten minutes to avoid polling. */
const UNCLAIMED_CACHE_MS = 6e5;
function asRecord$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function firstString(...values) {
	for (const value of values) {
		if (typeof value === "string" && value !== "") return value;
		if (typeof value === "number" && Number.isFinite(value)) return String(value);
	}
}
/** Visit every `tasks` array in `tasks` / `campaign_group.tasks`, yield each task. */
function* iterTasks(detail) {
	const root = asRecord$1(detail);
	if (root === void 0) return;
	const containers = [root];
	const data = asRecord$1(root.data);
	if (data !== void 0) containers.push(data);
	for (const container of containers) {
		if (Array.isArray(container.tasks)) for (const task of container.tasks) {
			const record = asRecord$1(task);
			if (record !== void 0) yield record;
		}
		const group = asRecord$1(container.campaign_group) ?? asRecord$1(container.campaignGroup);
		if (group !== void 0 && Array.isArray(group.tasks)) for (const task of group.tasks) {
			const record = asRecord$1(task);
			if (record !== void 0) yield record;
		}
	}
}
function isSigninTask(task) {
	const key = firstString(task.task_key, task.taskKey, task.task_name, task.name, task.type, task.id) ?? "";
	return /daily[_-]?signin|daily[_-]?checkin|每日签到|每日打卡/i.test(key);
}
function toNumber(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
}
/**
* Parse the read-only campaign detail into a checkin summary.
* `claimable = task_status === 2`.
*/
function readCheckinDetail(detail) {
	const root = asRecord$1(detail) ?? {};
	const data = asRecord$1(root.data) ?? root;
	const group = asRecord$1(data.campaign_group) ?? asRecord$1(data.campaignGroup);
	const groupCode = firstString(group?.group_code, group?.groupCode, data.campaign_group_code, data.campaignGroupCode);
	for (const task of iterTasks(detail)) {
		if (!isSigninTask(task)) continue;
		const rawStatus = toNumber(task.task_status ?? task.taskStatus);
		const claimable = rawStatus === 2;
		const claimed = rawStatus === 3 || task.is_claimed === true || task.claimed === true;
		const points = toNumber(task.points ?? task.reward_points ?? task.rewardPoints);
		const streak = toNumber(task.streak ?? task.continuous_days ?? task.continuousDays);
		return {
			found: true,
			...groupCode === void 0 ? {} : { group: groupCode },
			claimed,
			...points === void 0 ? {} : { points },
			...streak === void 0 ? {} : { streak },
			...firstString(task.last_date, task.lastDate) ? { lastDate: firstString(task.last_date, task.lastDate) } : {},
			claimable,
			status: claimed ? "claimed" : claimable ? "claimable" : "unknown"
		};
	}
	return {
		found: false,
		...groupCode === void 0 ? {} : { group: groupCode },
		status: "inactive"
	};
}
/** Local calendar day key in `YYYY-MM-DD` (local time, no UTC drift). */
function localDayKey(nowMs = Date.now()) {
	const d = new Date(nowMs);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** Read the daily-receipt file. Missing/corrupt files yield an empty map. */
async function readDoneTodayReceipts(cacheDir) {
	try {
		const text = await readFile(join(cacheDir, CHECKIN_RECEIPTS_FILE), "utf8");
		const record = asRecord$1(JSON.parse(text));
		if (record === void 0) return {};
		const out = {};
		for (const [key, value] of Object.entries(record)) {
			const receipt = asRecord$1(value);
			if (receipt === void 0) continue;
			const day = firstString(receipt.day);
			const checkedAt = toNumber(receipt.checkedAt);
			if (day === void 0 || checkedAt === void 0) continue;
			out[key] = {
				day,
				checkedAt,
				...toNumber(receipt.streak) === void 0 ? {} : { streak: toNumber(receipt.streak) },
				...toNumber(receipt.points) === void 0 ? {} : { points: toNumber(receipt.points) }
			};
		}
		return out;
	} catch {
		return {};
	}
}
/** Write a token-free receipt for `accountKey`, marking today as checked in. */
async function markCheckedInToday(cacheDir, accountKey, info = {}) {
	const nowMs = info.nowMs ?? Date.now();
	await mkdir(cacheDir, { recursive: true });
	const receipts = await readDoneTodayReceipts(cacheDir);
	receipts[accountKey] = {
		day: localDayKey(nowMs),
		checkedAt: nowMs,
		...info.streak === void 0 ? {} : { streak: info.streak },
		...info.points === void 0 ? {} : { points: info.points }
	};
	await writeFile(join(cacheDir, CHECKIN_RECEIPTS_FILE), JSON.stringify(receipts, null, 2), "utf8");
}
/** In-memory ten-minute cache of the "unclaimed" state, keyed by account. */
const unclaimedCache = /* @__PURE__ */ new Map();
/**
* Strictly read-only checkin state query.
*
* Order: local today receipt → in-memory unclaimed cache → launch group code
* → campaign detail. Never issues a checkin or claim write request.
*/
async function fetchReadOnlyCheckin(deps, accountKey, options = {}) {
	const nowMs = options.nowMs ?? Date.now();
	const today = localDayKey(nowMs);
	const receipt = (await readDoneTodayReceipts(deps.cacheDir))[accountKey];
	if (receipt !== void 0 && receipt.day === today) return {
		outcome: "done",
		cached: true,
		...receipt.streak === void 0 ? {} : { streak: receipt.streak },
		...receipt.points === void 0 ? {} : { points: receipt.points },
		message: "今日已签到（本地收据）"
	};
	const cached = unclaimedCache.get(accountKey);
	if (cached !== void 0 && cached.expiresAtMs > nowMs) return cached.value;
	if (cached !== void 0) unclaimedCache.delete(accountKey);
	try {
		let groupCode;
		if (deps.fetchLaunch !== void 0) {
			const launch = asRecord$1(await deps.fetchLaunch(accountKey, options.signal));
			const info = asRecord$1(launch?.ug_campaign_info) ?? asRecord$1(launch?.ugCampaignInfo);
			groupCode = firstString(info?.campaign_group_code, info?.campaignGroupCode);
		}
		if (groupCode === void 0 || groupCode === "") groupCode = DEFAULT_CAMPAIGN_GROUP_CODE;
		const parsed = readCheckinDetail(await deps.fetchDetail(groupCode, options.signal));
		if (parsed.found && parsed.claimed === true) {
			await markCheckedInToday(deps.cacheDir, accountKey, {
				...parsed.streak === void 0 ? {} : { streak: parsed.streak },
				...parsed.points === void 0 ? {} : { points: parsed.points },
				nowMs
			});
			return {
				outcome: "done",
				cached: false,
				...parsed.streak === void 0 ? {} : { streak: parsed.streak },
				...parsed.points === void 0 ? {} : { points: parsed.points },
				message: "今日已签到"
			};
		}
		if (parsed.found && parsed.claimable === true && parsed.claimed !== true) {
			const reward = parsed.points === void 0 ? "额度" : `${parsed.points} 额度`;
			const value = {
				outcome: "unclaimed",
				...parsed.streak === void 0 ? {} : { streak: parsed.streak },
				...parsed.points === void 0 ? {} : { points: parsed.points },
				message: `今日未签，可领 ${reward}（请去豆包电脑版签到）`
			};
			unclaimedCache.set(accountKey, {
				expiresAtMs: nowMs + UNCLAIMED_CACHE_MS,
				value
			});
			return value;
		}
		return {
			outcome: "inactive",
			message: "签到活动未开放或当前无签到任务"
		};
	} catch (error) {
		return {
			outcome: "error",
			message: error instanceof Error ? error.message : String(error)
		};
	}
}
/** Windows desktop-app launch candidates. */
const DOUBAO_DESKTOP_CANDIDATES = Object.freeze([
	"%LOCALAPPDATA%\\Doubao\\Doubao.exe",
	"%LOCALAPPDATA%\\DoubaoWork\\DoubaoWork.exe",
	"%LOCALAPPDATA%\\Programs\\Doubao\\Doubao.exe",
	"%PROGRAMFILES%\\Doubao\\Doubao.exe"
]);
/** Expand `%VAR%` using an explicit env map. */
function expandEnvWith(value, env) {
	return value.replace(/%([^%]+)%/g, (_match, name) => env[name] ?? "");
}
/** Find the first existing Doubao desktop executable (Windows only). */
function findDoubaoDesktopExe(env = process.env) {
	if (process.platform !== "win32") return {
		launched: false,
		reason: "not-windows"
	};
	for (const candidate of DOUBAO_DESKTOP_CANDIDATES) {
		const expanded = expandEnvWith(candidate, env);
		if (expanded !== "" && existsSync(expanded)) return {
			launched: true,
			path: expanded
		};
	}
	return {
		launched: false,
		reason: "not-found"
	};
}
/**
* Launch the Doubao desktop app detached so the user can complete the checkin
* themselves. Never throws an uncaught error; returns a reason on failure.
*/
function launchDoubaoDesktopForCheckin(env = process.env) {
	const found = findDoubaoDesktopExe(env);
	if (!found.launched || found.path === void 0) return {
		launched: false,
		reason: found.reason ?? "not-found"
	};
	try {
		const child = spawn(found.path, [], {
			detached: true,
			stdio: "ignore",
			shell: false,
			env
		});
		child.on("error", () => {});
		child.unref();
		return {
			launched: true,
			path: found.path
		};
	} catch (error) {
		return {
			launched: false,
			reason: error instanceof Error ? error.message : String(error)
		};
	}
}
// src/status-routes.ts
/** Local route path for the desktop-app launch action. */
const DOUBAO_CHECKIN_LAUNCH_PATH = "/plugins/dsh-connect-doubao/checkin/launch";
/** Default private cache directory for checkin receipts. */
const DOUBAO_CHECKIN_CACHE_DIR = join(tmpdir(), "dsh-connect-doubao", "checkin");
/** Body cap for probe-style routes (model ids, never content). */
const DOUBAO_PROBE_BODY_LIMIT = 65536;
/** Body cap for transfer routes that carry a whole account-export file. */
const DOUBAO_TRANSFER_BODY_LIMIT = 67108864;
/** Default body cap. */
const DOUBAO_JSON_BODY_LIMIT = DOUBAO_PROBE_BODY_LIMIT;
/**
* Config fields the `__save` route is allowed to write. A closed allow-list —
* deriving it from the schema would let an unrelated future field quietly widen
* what the browser can mutate.
*/
const WRITABLE_FIELDS = /* @__PURE__ */ new Set([
	"enabled",
	"accountId",
	"enabledModelIds",
	"imageModelIds",
	"imageSelectionExplicit",
	"offModelIds",
	"contextBudgets",
	"defaultThinkingEfforts",
	"pool",
	"imageToolEnabled",
	"webSearch",
	"sidebarPanel",
	"creditPosition",
	"showCreditsInMainUi",
	"pollIntervalMs",
	"autoRefreshMultipliers",
	"multiplierRefreshHours",
	"dropForeignThinking",
	"dropAllThinking",
	"sessionConversationId",
	"localProxy",
	"trustedHosts"
]);
/** Raised when a JSON body exceeds its route cap. */
var JsonBodyTooLargeError = class extends Error {
	limitBytes;
	constructor(limitBytes) {
		super(`request body too large (limit ${limitBytes} bytes)`);
		this.name = "JsonBodyTooLargeError";
		this.limitBytes = limitBytes;
	}
};
/** Redact JWT / secret-bearing query strings and cap the length. */
function safeMessage(error) {
	return (error instanceof Error ? error.message : String(error)).replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[redacted token]").replace(/(\b(?:code|token|refresh_token|access_token|sessionid|cookie)=)[^&\s]+/giu, "$1[redacted]").slice(0, 500);
}
/** A JSON response. */
function json(res, status, body) {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(payload)
	});
	res.end(payload);
}
/** A JSON response that must never be cached (token-bearing exports). */
function jsonPrivate(res, status, body) {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Content-Length": Buffer.byteLength(payload),
		"Cache-Control": "no-store"
	});
	res.end(payload);
}
/** Replace any pasted Cookie material (whole header and each value) in free text. */
function redactPastedCookie(text, rawCookie) {
	let out = text;
	const secrets = [];
	const trimmed = rawCookie.trim();
	if (trimmed !== "") secrets.push(trimmed);
	for (const part of rawCookie.split(/[;\r\n]+/u)) {
		const eq = part.indexOf("=");
		if (eq <= 0) continue;
		const value = part.slice(eq + 1).trim().replace(/^(['"])([\s\S]*)\1$/u, "$2");
		if (value.length >= 4) secrets.push(value);
	}
	for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) {
		if (secret === "") continue;
		out = out.split(secret).join("[redacted]");
	}
	return out;
}
/** Redact secrets and cap an import failure message before it crosses the wire. */
function sanitizeImportError(error, rawCookie = "") {
	return safeMessage(redactPastedCookie(error instanceof Error ? error.message : String(error), rawCookie));
}
function hostnameOfHost(host) {
	const value = host.trim();
	if (value.startsWith("[")) {
		const end = value.indexOf("]");
		return end === -1 ? value.slice(1) : value.slice(1, end);
	}
	const colon = value.lastIndexOf(":");
	return colon === -1 ? value : value.slice(0, colon);
}
function isIpLiteral(value) {
	return /^127(?:\.\d{1,3}){3}$/.test(value) || value === "::1" || /^[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){2,7}$/i.test(value);
}
function isLocalHostname(hostname) {
	const name = hostname.endsWith(".") && !hostname.endsWith("..") ? hostname.slice(0, -1) : hostname;
	return name.toLowerCase() === "localhost" || name === "::1" || isIpLiteral(name);
}
/** Split an authority into hostname and port under a scheme. */
function authorityParts(authority, scheme = "http:") {
	let value = authority.trim();
	const schemeMatch = /^(https?):\/\//i.exec(value);
	const effectiveScheme = schemeMatch === null ? scheme : `${schemeMatch[1].toLowerCase()}:`;
	if (schemeMatch !== null) value = value.slice(schemeMatch[0].length);
	const slash = value.indexOf("/");
	if (slash !== -1) value = value.slice(0, slash);
	try {
		const url = new URL(`${effectiveScheme}//${value}`);
		return {
			host: url.host,
			hostname: url.hostname
		};
	} catch {
		return;
	}
}
function trustedEntries(getter) {
	if (getter === void 0) return [];
	return typeof getter === "function" ? getter() : getter;
}
function matchesTrustedAuthority(parts, trusted, scheme = "http:") {
	if (parts === void 0) return false;
	return trusted.some((entry) => {
		const configured = authorityParts(entry, scheme);
		if (configured === void 0) return false;
		if (configured.host === configured.hostname) return configured.hostname === parts.hostname;
		return configured.host === parts.host;
	});
}
/**
* Whether the Host header names this listener. Loopback always passes; a
* deployer-declared trusted authority passes; otherwise it must equal the
* socket's local IP (blocks DNS rebinding).
*/
function hostMatchesListener(host, localAddress, trustedHosts) {
	if (host === void 0 || host.trim() === "") return false;
	const hostname = hostnameOfHost(host);
	if (isLocalHostname(hostname)) return true;
	if (hostname === "0.0.0.0" || hostname === "[::]") return false;
	if (matchesTrustedAuthority(authorityParts(host.trim()), trustedEntries(trustedHosts))) return true;
	if (localAddress === void 0 || localAddress.trim() === "") return false;
	const local = localAddress.trim().toLowerCase();
	if (!isIpLiteral(local)) return false;
	return hostname.replace(/^\[|\]$/g, "").toLowerCase() === local.replace(/^\[|\]$/g, "");
}
/** Whether a browser Origin may drive the route. Absent Origin passes. */
function originIsLoopback(origin, localAddress, trustedHosts) {
	if (origin === void 0 || origin.trim() === "") return true;
	try {
		const parsed = new URL(origin);
		const scheme = parsed.protocol === "https:" ? "https:" : parsed.protocol === "http:" ? "http:" : void 0;
		if (scheme === void 0) return false;
		if (isLocalHostname(parsed.hostname)) return true;
		if (matchesTrustedAuthority(authorityParts(parsed.host, scheme), trustedEntries(trustedHosts), scheme)) return true;
		return hostMatchesListener(parsed.hostname, localAddress, trustedHosts);
	} catch {
		return false;
	}
}
function requireLoopback(req, res, trustedHosts) {
	const localAddress = req.socket?.localAddress;
	if (!hostMatchesListener(req.headers.host, localAddress, trustedHosts)) {
		json(res, 403, { error: "host-not-trusted" });
		return false;
	}
	if (!originIsLoopback(req.headers.origin, localAddress, trustedHosts)) {
		json(res, 403, { error: "origin-not-trusted" });
		return false;
	}
	if (req.headers["sec-fetch-site"] === "cross-site") {
		json(res, 403, { error: "cross-site-not-trusted" });
		return false;
	}
	return true;
}
/** Read a bounded JSON object body; over-limit pauses the stream, never destroys it. */
function readJsonBodyCapped(req, limit = DOUBAO_JSON_BODY_LIMIT) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		let settled = false;
		req.on("data", (chunk) => {
			if (settled) return;
			size += chunk.length;
			if (size > limit) {
				settled = true;
				chunks.length = 0;
				req.removeAllListeners("data");
				req.removeAllListeners("end");
				req.pause();
				reject(new JsonBodyTooLargeError(limit));
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (settled) return;
			try {
				const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
				if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
					reject(/* @__PURE__ */ new Error("request body must be a JSON object"));
					return;
				}
				resolve(parsed);
			} catch (error) {
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
		req.on("error", reject);
	});
}
function queryParam(url, key) {
	const question = url.indexOf("?");
	if (question === -1) return void 0;
	return new URLSearchParams(url.slice(question + 1)).get(key) ?? void 0;
}
function unavailable(name) {
	throw new Error(`dsh-connect-doubao: ${name} is not available in this build`);
}
/** Hash an account id into an opaque key. Never returns plaintext. */
function opaqueAccountKey(accountId) {
	return createHash("sha256").update(accountId).digest("hex");
}
function checkinViewOf(outcome) {
	const hasStats = outcome.outcome === "done" || outcome.outcome === "unclaimed";
	return {
		outcome: outcome.outcome === "error" ? "failed" : outcome.outcome,
		...hasStats ? {
			...outcome.streak === void 0 ? {} : { streak: outcome.streak },
			...outcome.points === void 0 ? {} : { points: outcome.points }
		} : {},
		...outcome.message === void 0 ? {} : { message: outcome.message },
		...outcome.outcome === "done" ? { cached: outcome.cached } : {}
	};
}
/** Register every status route; returns a single disposer for all of them. */
function registerDoubaoStatusRoutes(ctx, deps) {
	const disposers = [];
	const register = (entry) => {
		if (typeof ctx.effect === "function") disposers.push(ctx.effect(() => ctx.webServer.register(entry)));
		else disposers.push(ctx.webServer.register(entry));
	};
	/** Method gate → loopback → optional write header → business → 500. */
	const raw = (spec, run) => {
		register({
			kind: "exact",
			path: spec.path,
			...spec.auth === void 0 ? {} : { auth: spec.auth },
			handler: async (req, res) => {
				if (!spec.method.split("|").includes(req.method ?? "")) return json(res, 405, { error: "method not allowed" });
				if (!requireLoopback(req, res, deps.trustedHosts)) return;
				if (req.method === "POST" && spec.write && !req.headers["x-dsh-doubao-write"]) return json(res, 403, { error: "write header required" });
				try {
					await run(req, res);
				} catch (error) {
					if (error instanceof JsonBodyTooLargeError) return json(res, 413, { error: safeMessage(error) });
					json(res, 500, { error: safeMessage(error) });
				}
			}
		});
	};
	const postBody = async (req, limit = DOUBAO_JSON_BODY_LIMIT) => readJsonBodyCapped(req, limit);
	const defaultCheckin = async (detail, refresh) => {
		const accountId = deps.checkinAccountKey?.();
		if (accountId === void 0 || accountId.trim() === "") return void 0;
		const key = opaqueAccountKey(accountId);
		const cacheDir = deps.checkinCacheDir ?? DOUBAO_CHECKIN_CACHE_DIR;
		if (detail === "fast" && refresh !== true) {
			const receipt = (await readDoneTodayReceipts(cacheDir))[key];
			if (receipt !== void 0) return {
				outcome: "done",
				cached: true,
				...receipt.streak === void 0 ? {} : { streak: receipt.streak },
				...receipt.points === void 0 ? {} : { points: receipt.points },
				message: "今日已签到（本地收据）",
				desktopAvailable: findDoubaoDesktopExe().launched
			};
			return;
		}
		if (deps.checkinFetchDetail === void 0) return void 0;
		return {
			...checkinViewOf(await fetchReadOnlyCheckin({
				cacheDir,
				fetchImpl: async () => ({ ok: false }),
				...deps.checkinFetchLaunch === void 0 ? {} : { fetchLaunch: deps.checkinFetchLaunch },
				fetchDetail: deps.checkinFetchDetail
			}, key)),
			desktopAvailable: findDoubaoDesktopExe().launched
		};
	};
	const buildCheckin = async (detail, refresh) => {
		if (deps.checkin !== void 0) return deps.checkin();
		return defaultCheckin(detail, refresh);
	};
	raw({
		path: DOUBAO_USAGE_PATH,
		method: "GET",
		auth: "anonymous"
	}, async (req, res) => {
		const detail = queryParam(req.url ?? "", "detail") === "fast" ? "fast" : "full";
		const refresh = queryParam(req.url ?? "", "refresh") === "1";
		const base = await (refresh ? deps.usage?.(detail, true) : deps.usage?.(detail)) ?? unavailable("usage");
		const checkin = await buildCheckin(detail, refresh);
		json(res, 200, {
			...base,
			...checkin === void 0 ? {} : { checkin }
		});
	});
	raw({
		path: DOUBAO_ACCOUNT_CREDITS_PATH,
		method: "GET",
		auth: "anonymous"
	}, async (_req, res) => {
		json(res, 200, { accounts: await (deps.accountCredits?.() ?? unavailable("account-credits")) });
	});
	raw({
		path: DOUBAO_ACCOUNTS_REFRESH_PATH,
		method: "POST",
		write: true
	}, async (_req, res) => {
		json(res, 200, await (deps.accountsRefresh?.() ?? unavailable("accounts refresh")));
	});
	raw({
		path: DOUBAO_MODELS_REFRESH_PATH,
		method: "POST",
		write: true
	}, async (_req, res) => {
		json(res, 200, await (deps.modelsRefresh?.() ?? unavailable("models refresh")));
	});
	raw({
		path: DOUBAO_MULTIPLIERS_REFRESH_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		const body = await postBody(req);
		json(res, 200, await (deps.multipliersRefresh?.(body) ?? unavailable("multipliers refresh")));
	});
	raw({
		path: DOUBAO_PROBE_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		const body = await postBody(req);
		body.modelId ??= queryParam(req.url ?? "", "model");
		json(res, 200, await (deps.probe?.(body) ?? unavailable("probe")));
	});
	raw({
		path: DOUBAO_TPS_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		const body = await postBody(req);
		body.modelId ??= queryParam(req.url ?? "", "model");
		json(res, 200, await (deps.tps?.(body) ?? unavailable("tps")));
	});
	raw({
		path: DOUBAO_POOL_PATH,
		method: "GET|POST",
		write: true
	}, async (req, res) => {
		if (req.method === "GET") {
			if ((queryParam(req.url ?? "", "action") ?? "state") !== "state") return json(res, 400, { error: "read only" });
			return json(res, 200, await (deps.pool?.("state", {}) ?? unavailable("pool")));
		}
		const action = queryParam(req.url ?? "", "action") ?? "test";
		if (action === "clear-cooldown") {
			const body = await postBody(req);
			const accountId = typeof body.accountId === "string" && body.accountId.trim() !== "" ? body.accountId.trim() : void 0;
			if (deps.clearCooldown === void 0) return json(res, 503, {
				ok: false,
				error: "clear-cooldown unavailable"
			});
			const result = await deps.clearCooldown(accountId);
			return json(res, 200, {
				ok: result.ok ?? true,
				cleared: result.cleared
			});
		}
		if (![
			"test",
			"remove",
			"activate"
		].includes(action)) return json(res, 400, { error: "invalid pool action" });
		const body = await postBody(req);
		if (action !== "test" && (typeof body.accountId !== "string" || !body.accountId.trim())) return json(res, 400, { error: "accountId required" });
		json(res, 200, await (deps.pool?.(action, body) ?? unavailable("pool")));
	});
	register({
		kind: "exact",
		path: DOUBAO_SAVE_PATH,
		handler: async (req, res) => {
			if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "method not allowed" });
			if (!requireLoopback(req, res, deps.trustedHosts)) return;
			if (req.method === "POST" && req.headers["x-dsh-doubao-write"] === void 0) return json(res, 403, { error: "write header required" });
			try {
				if (req.method === "GET") {
					json(res, 200, await (deps.readSettings?.() ?? unavailable("settings read")));
					return;
				}
				const body = await postBody(req);
				for (const [field, value] of Object.entries(body)) if (!WRITABLE_FIELDS.has(field)) return json(res, 400, { error: `field not writable: ${field}` });
				for (const [field, value] of Object.entries(body)) await (deps.mutateSettings?.(field, value) ?? unavailable("settings write"));
				json(res, 200, { ok: true });
			} catch (error) {
				if (error instanceof JsonBodyTooLargeError) return json(res, 413, { error: safeMessage(error) });
				json(res, 500, { error: safeMessage(error) });
			}
		}
	});
	raw({
		path: DOUBAO_OAUTH_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		const action = queryParam(req.url ?? "", "action");
		if (action !== "start" && action !== "poll" && action !== "cancel") return json(res, 400, { error: "action must be start, poll, or cancel" });
		const body = action === "start" ? {} : await postBody(req);
		if (action !== "start") body.loginId ??= queryParam(req.url ?? "", "loginId");
		json(res, 200, await (deps.oauth?.(action, body) ?? unavailable("oauth")));
	});
	raw({
		path: DOUBAO_TRANSFER_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		const action = queryParam(req.url ?? "", "action");
		if (action !== "export" && action !== "preview" && action !== "import") return json(res, 400, { error: "action must be export, preview, or import" });
		const body = await postBody(req, action === "export" ? DOUBAO_PROBE_BODY_LIMIT : DOUBAO_TRANSFER_BODY_LIMIT);
		const answer = await (deps.transfer?.(action, body) ?? unavailable("transfer"));
		if (action === "export") jsonPrivate(res, 200, answer);
		else json(res, 200, answer);
	});
	raw({
		path: DOUBAO_CHECKIN_LAUNCH_PATH,
		method: "POST",
		write: true
	}, async (_req, res) => {
		const result = (deps.launchDesktop ?? launchDoubaoDesktopForCheckin)();
		json(res, 200, {
			ok: result.launched,
			launched: result.launched,
			...result.reason === void 0 ? {} : { reason: result.reason }
		});
	});
	raw({
		path: DOUBAO_VERIFY_OPEN_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		const body = await postBody(req);
		const accountId = typeof body.accountId === "string" && body.accountId !== "" ? body.accountId : void 0;
		json(res, 200, {
			ok: true,
			...await (deps.openVerify?.(accountId) ?? Promise.resolve({
				opened: false,
				reason: "验证窗口功能不可用"
			}))
		});
	});
	raw({
		path: DOUBAO_AUTH_COOKIE_PATH,
		method: "POST",
		write: true
	}, async (req, res) => {
		let body;
		try {
			body = await postBody(req);
		} catch (error) {
			if (error instanceof JsonBodyTooLargeError) return jsonPrivate(res, 413, {
				ok: false,
				error: safeMessage(error)
			});
			return jsonPrivate(res, 400, {
				ok: false,
				error: "请求体不是合法的 JSON 对象"
			});
		}
		const rawCookie = typeof body.cookie === "string" ? body.cookie : "";
		if (rawCookie.trim() === "") return jsonPrivate(res, 400, {
			ok: false,
			error: "请提供要导入的 Cookie 请求头"
		});
		try {
			parseCookieHeader(rawCookie);
		} catch (error) {
			return jsonPrivate(res, 400, {
				ok: false,
				error: sanitizeImportError(error, rawCookie)
			});
		}
		const importer = deps.importCookie;
		if (importer === void 0) return jsonPrivate(res, 503, {
			ok: false,
			error: "dsh-connect-doubao: importCookie is not available in this build"
		});
		let result;
		try {
			result = await importer(rawCookie);
		} catch (error) {
			return jsonPrivate(res, 500, {
				ok: false,
				error: sanitizeImportError(error, rawCookie)
			});
		}
		if (result?.ok === true) {
			const accountId = typeof result.accountId === "string" ? redactPastedCookie(result.accountId, rawCookie).slice(0, 128) : void 0;
			const nickname = typeof result.nickname === "string" ? redactPastedCookie(result.nickname, rawCookie).slice(0, 128) : void 0;
			return jsonPrivate(res, 200, {
				ok: true,
				...accountId === void 0 || accountId === "" ? {} : { accountId },
				...nickname === void 0 || nickname === "" ? {} : { nickname }
			});
		}
		return jsonPrivate(res, 400, {
			ok: false,
			error: typeof result?.error === "string" && result.error !== "" ? sanitizeImportError(result.error, rawCookie) : "Cookie 导入失败，请检查 Cookie 是否有效或已过期"
		});
	});
	return () => {
		for (const dispose of disposers) try {
			dispose();
		} catch {}
	};
}
// src/image-tool.ts
const DOUBAO_IMAGE_TOOL_NAME = "doubao_draw_image";
const DOUBAO_IMAGE_COOLDOWN_MS = 3e4;
const DRAW_SKILL = "image_creation";
/** Raw JSON Schema (hand-written, no zod) for the draw-image tool. */
function doubaoImageToolSchema() {
	return {
		type: "object",
		properties: {
			prompt: {
				type: "string",
				description: "The image description to draw.",
				minLength: 1
			},
			size: {
				type: "string",
				description: "Optional output size, e.g. \"1024x1024\"."
			},
			aspectRatio: {
				type: "string",
				enum: [
					"1:1",
					"16:9",
					"9:16",
					"4:3",
					"3:4"
				],
				description: "Optional aspect ratio; ignored when size is set."
			}
		},
		required: ["prompt"],
		additionalProperties: false
	};
}
/** Simple per-account cooldown ledger shared by one tool instance. */
var DoubaoImageCooldown = class {
	until = /* @__PURE__ */ new Map();
	mark(accountId, nowMs = Date.now()) {
		this.until.set(accountId, nowMs + DOUBAO_IMAGE_COOLDOWN_MS);
	}
	isCooling(accountId, nowMs = Date.now()) {
		const value = this.until.get(accountId);
		return value !== void 0 && value > nowMs;
	}
	clear(accountId) {
		this.until.delete(accountId);
	}
};
function buildPrompt(args) {
	const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
	const size = typeof args.size === "string" ? args.size : void 0;
	const ratio = typeof args.aspectRatio === "string" ? args.aspectRatio : void 0;
	return `Draw an image: ${prompt}${size || ratio ? `\n[output: ${size ?? ratio}]` : ""}`;
}
/**
* Create the tool definition. Invocation tries the active credential first,
* then at most one failover account on a retryable upstream error.
*/
function createDoubaoImageTool(deps) {
	const cooldown = new DoubaoImageCooldown();
	async function runOnce(credential, prompt, signal) {
		const urls = [];
		let degraded;
		for await (const event of deps.upstream.chatStream(credential, {
			messages: [{
				role: "user",
				content: prompt
			}],
			mentionSkills: [DRAW_SKILL]
		}, signal)) if (event.type === "image") urls.push(event.url);
		else if (event.type === "error") degraded = event.message;
		return {
			images: urls,
			accountId: credential.accountId,
			...degraded ? { degraded } : {}
		};
	}
	return {
		name: DOUBAO_IMAGE_TOOL_NAME,
		description: "Generate an image with Doubao from a text prompt. Returns one or more image URLs.",
		parameters: doubaoImageToolSchema(),
		async invoke(args, signal) {
			const prompt = buildPrompt(args);
			if (!prompt || prompt === "Draw an image: ") return {
				images: [],
				accountId: (await deps.credential()).accountId,
				degraded: "empty prompt"
			};
			let credential = await deps.credential();
			let result = await runOnce(credential, prompt, signal);
			if (Boolean(result.degraded) && result.images.length === 0 && deps.failover) {
				cooldown.mark(credential.accountId);
				const next = await deps.failover(credential.accountId);
				if (next && next.accountId !== credential.accountId && !cooldown.isCooling(next.accountId)) {
					credential = next;
					result = await runOnce(credential, prompt, signal);
				}
			}
			return result;
		}
	};
}
// src/web-search.ts
const DOUBAO_SEARCH_PROVIDER_ID = "dsh-connect-doubao-search";
const DOUBAO_SEARCH_PROVIDER_TITLE = "Doubao Search";
const SEARCH_PROVIDER_PATH = "searchProvider";
const SEARCH_SKILL = "web_search";
const DEEP_SEARCH_SKILL = "deep_search";
const DEFAULT_MAX_CONTENT_CHARS = 3e4;
var DoubaoWebSearchError = class extends Error {
	code;
	status;
	constructor(message, code, status) {
		super(message);
		this.code = code;
		this.status = status;
		this.name = "DoubaoWebSearchError";
	}
};
function parseSources(text, maxResults) {
	const sources = [];
	const seen = /* @__PURE__ */ new Set();
	let answer;
	const trimmed = text.trim();
	try {
		const parsed = JSON.parse(trimmed);
		const rows = Array.isArray(parsed) ? parsed : parsed?.results;
		if (Array.isArray(rows)) {
			for (const row of rows) {
				if (!row || typeof row !== "object") continue;
				const item = row;
				const url = typeof item.url === "string" ? item.url : "";
				if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
				seen.add(url);
				sources.push({
					url,
					...typeof item.title === "string" && item.title ? { title: item.title } : {},
					...typeof item.snippet === "string" && item.snippet ? { snippet: item.snippet } : {},
					...typeof item.date === "string" && item.date ? { publishedAt: item.date } : {}
				});
				if (maxResults !== void 0 && sources.length >= maxResults) break;
			}
			return {
				sources,
				truncated: sources.length < rows.length
			};
		}
	} catch {}
	const maxChars = DEFAULT_MAX_CONTENT_CHARS;
	answer = trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
	return {
		sources,
		...answer ? { answer } : {}
	};
}
function createDoubaoSearchProvider(deps) {
	return {
		id: DOUBAO_SEARCH_PROVIDER_ID,
		title: DOUBAO_SEARCH_PROVIDER_TITLE,
		description: "Search the web through the signed-in Doubao account. Fast snippets by default; enable agentic mode for a synthesized, cited answer.",
		available() {
			return true;
		},
		async search(request, signal) {
			const query = request.query.trim();
			if (!query) throw new DoubaoWebSearchError("query must not be empty", "DOUBAO_SEARCH_BAD_QUERY");
			const agentic = deps.agentic?.() === true;
			const credential = await deps.credential();
			let answerText = "";
			for await (const event of deps.upstream.chatStream(credential, {
				messages: [{
					role: "user",
					content: `Search the web: ${query}`
				}],
				mentionSkills: [agentic ? DEEP_SEARCH_SKILL : SEARCH_SKILL]
			}, signal)) if (event.type === "text") answerText += event.text;
			else if (event.type === "error") throw new DoubaoWebSearchError(`Doubao search failed: ${event.message}`, "DOUBAO_SEARCH_UPSTREAM_ERROR");
			const result = parseSources(answerText, request.maxResults);
			const maxChars = deps.maxContentChars?.() ?? DEFAULT_MAX_CONTENT_CHARS;
			if (result.answer && result.answer.length > maxChars) {
				result.answer = result.answer.slice(0, maxChars);
				result.truncated = true;
			}
			return result;
		}
	};
}
/**
* Compute the exact value to restore after we stop owning the field. Our own
* id in the snapshot is treated as ABSENT so a restart+disable unsets instead
* of re-pinning a now-unregistered provider.
*/
function providerRestorePlan(snapshot, ownId = DOUBAO_SEARCH_PROVIDER_ID) {
	const from = (section) => {
		const value = section?.[SEARCH_PROVIDER_PATH];
		if (typeof value !== "string" || value === "") return void 0;
		if (value === ownId) return void 0;
		return value;
	};
	const saved = from(snapshot?.user) ?? from(snapshot?.base);
	return saved === void 0 ? { kind: "unset" } : {
		kind: "set",
		value: saved
	};
}
/** Decide whether a takeover write is needed at all. */
function providerTakeoverDecision(entry, ownId = DOUBAO_SEARCH_PROVIDER_ID) {
	if (!entry) return { kind: "skip" };
	if (entry.user?.[SEARCH_PROVIDER_PATH] === ownId) return { kind: "skip" };
	return {
		kind: "takeover",
		restore: providerRestorePlan(entry, ownId)
	};
}
/** Decide whether a persisted restore marker may be applied right now. */
function providerRestoreDecision(marker, currentValue, ownId = DOUBAO_SEARCH_PROVIDER_ID) {
	if (!marker || currentValue !== ownId) return { kind: "skip" };
	return {
		kind: "apply",
		plan: marker
	};
}
// src/transfer.ts
/**
* Credential import/export bundle, mirroring WorkBuddy's `transfer` module.
* Parsing and preview are pure; only `mergeTransferRecords` touches a store.
*/
/** Maximum accepted transfer request body (64 MiB). */
const TRANSFER_BODY_LIMIT = 67108864;
const TRANSFER_FORMAT = "dsh-connect-doubao-transfer";
const TRANSFER_VERSION = 1;
const VALID_SOURCES = /* @__PURE__ */ new Set([
	"web",
	"desktop",
	"import"
]);
function displayString(value) {
	return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}
/** Project credentials into an exportable, cookie-carrying bundle. */
function exportTransferBundle(credentials, exportedAtMs = Date.now()) {
	return {
		format: TRANSFER_FORMAT,
		version: 1,
		exportedAtMs,
		accounts: credentials.map((c) => ({
			accountId: c.accountId,
			uid: c.uid,
			...c.nickname === void 0 ? {} : { nickname: c.nickname },
			source: c.source,
			cookies: { ...c.cookies },
			...c.fingerprint === void 0 ? {} : { fingerprint: { ...c.fingerprint } },
			issuedAtMs: c.issuedAtMs,
			...c.expiresAtMs === void 0 ? {} : { expiresAtMs: c.expiresAtMs },
			...c.lastRefreshAtMs === void 0 ? {} : { lastRefreshAtMs: c.lastRefreshAtMs },
			provenance: c.provenance
		}))
	};
}
/** Extract the record array from a parsed value or JSON string. */
function parseTransferFile(raw) {
	let parsed = raw;
	if (typeof raw === "string") {
		const text = raw.trim();
		if (text === "") throw new Error("transfer file is empty");
		try {
			parsed = JSON.parse(text);
		} catch (error) {
			throw new Error(`transfer file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("transfer file must be a transfer bundle object");
	const doc = parsed;
	if (doc.format !== "dsh-connect-doubao-transfer") throw new Error(`unsupported transfer format: ${displayString(doc.format)}`);
	if (doc.version !== 1) throw new Error(`unsupported transfer version: ${displayString(doc.version)}`);
	if (!Array.isArray(doc.accounts)) throw new Error("transfer bundle accounts must be an array");
	const accounts = doc.accounts.map((item, index) => normalizeRecord(item, index));
	return {
		format: TRANSFER_FORMAT,
		version: 1,
		exportedAtMs: typeof doc.exportedAtMs === "number" ? doc.exportedAtMs : 0,
		accounts
	};
}
function normalizeRecord(item, index) {
	if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`transfer account ${index + 1} is not an object`);
	const record = item;
	if (typeof record.cookies !== "object" || record.cookies === null || Array.isArray(record.cookies)) throw new Error(`transfer account ${index + 1} has invalid cookies`);
	const cookies = {};
	for (const [name, value] of Object.entries(record.cookies)) if (typeof value === "string" && name !== "") cookies[name] = value;
	if (typeof record.source !== "string" || !VALID_SOURCES.has(record.source)) throw new Error(`transfer account ${index + 1} has invalid source: ${displayString(record.source)}`);
	const uid = displayString(record.uid);
	const accountId = typeof record.accountId === "string" && record.accountId !== "" ? record.accountId : doubaoAccountId(uid);
	const issuedAtMs = typeof record.issuedAtMs === "number" && Number.isFinite(record.issuedAtMs) ? record.issuedAtMs : Date.now();
	const fingerprint = isFingerprint(record.fingerprint) ? record.fingerprint : void 0;
	return {
		accountId,
		uid,
		...typeof record.nickname === "string" ? { nickname: record.nickname } : {},
		source: record.source,
		cookies,
		...fingerprint === void 0 ? {} : { fingerprint },
		issuedAtMs,
		...typeof record.expiresAtMs === "number" ? { expiresAtMs: record.expiresAtMs } : {},
		...typeof record.lastRefreshAtMs === "number" ? { lastRefreshAtMs: record.lastRefreshAtMs } : {},
		...typeof record.provenance === "string" ? { provenance: record.provenance } : {}
	};
}
/** Strictly desensitized preview — never returns any cookie value. */
function previewTransferFile(raw) {
	return parseTransferFile(raw).accounts.map((record) => ({
		accountId: record.accountId,
		uid: record.uid,
		...record.nickname === void 0 ? {} : { nickname: record.nickname },
		source: record.source,
		cookieCount: Object.keys(record.cookies).length,
		hasFingerprint: record.fingerprint !== void 0,
		...record.expiresAtMs === void 0 ? {} : { expiresAtMs: record.expiresAtMs }
	}));
}
/** Deduplicate records by accountId; later records overwrite earlier ones. */
function dedupeTransferRecords(records) {
	const byId = /* @__PURE__ */ new Map();
	for (const record of records) byId.set(record.accountId, record);
	return [...byId.values()];
}
/** Merge a transfer bundle into the vault, counting new vs overwritten accounts. */
async function mergeTransferRecords(store, raw) {
	const bundle = parseTransferFile(raw);
	const result = {
		imported: 0,
		updated: 0,
		skipped: 0,
		errors: []
	};
	const seen = /* @__PURE__ */ new Set();
	for (const record of bundle.accounts) {
		if (Object.keys(record.cookies).length === 0) {
			result.skipped += 1;
			continue;
		}
		try {
			const existing = await store.credentialFor(record.accountId);
			const credential = {
				accountId: record.accountId,
				uid: record.uid,
				...record.nickname === void 0 ? {} : { nickname: record.nickname },
				source: record.source,
				cookies: record.cookies,
				cookieHeader: formatCookieHeader(record.cookies),
				...record.fingerprint === void 0 ? {} : { fingerprint: record.fingerprint },
				issuedAtMs: record.issuedAtMs,
				...record.expiresAtMs === void 0 ? {} : { expiresAtMs: record.expiresAtMs },
				...record.lastRefreshAtMs === void 0 ? {} : { lastRefreshAtMs: record.lastRefreshAtMs },
				provenance: record.provenance ?? "transfer-import"
			};
			await store.saveCredential(credential);
			if (seen.has(record.accountId) || existing !== void 0) result.updated += 1;
			else result.imported += 1;
			seen.add(record.accountId);
		} catch (error) {
			result.errors.push(`${record.accountId}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return result;
}
function isFingerprint(value) {
	if (typeof value !== "object" || value === null) return false;
	const fp = value;
	return typeof fp.userAgent === "string" && typeof fp.referer === "string" && typeof fp.query === "object" && fp.query !== null;
}
/** Re-export helper: parse a cookie header from an imported flat record. */
function cookiesFromHeader(header) {
	return parseCookieHeader(header);
}
// src/schedule.ts
/** Hours a user may select for the background multiplier refresh. */
const DOUBAO_MULTIPLIER_REFRESH_HOURS = [
	1,
	3,
	6,
	12,
	24
];
/** Default cycle when the stored value is absent or unrecognized. */
const DOUBAO_MULTIPLIER_REFRESH_DEFAULT_HOURS = 6;
/** Retry ladder after a failed attempt (5m, 15m, 60m). */
const MULTIPLIER_REFRESH_BACKOFF_MS = [
	3e5,
	9e5,
	36e5
];
const JITTER_RATIO = .1;
const JITTER_MAX_MS = 9e5;
/** Coerce a stored hour count onto the offered set; unknown values degrade to 6h. */
function multiplierRefreshHoursOf(value) {
	return typeof value === "number" && DOUBAO_MULTIPLIER_REFRESH_HOURS.includes(value) ? value : 6;
}
/** The interval in milliseconds for a given (coerced) hour count. */
function multiplierRefreshIntervalMs(value) {
	return multiplierRefreshHoursOf(value) * 60 * 6e4;
}
/** The state before anything has ever run. */
function emptyMultiplierRefreshState() {
	return {
		changed: 0,
		degraded: false
	};
}
/** Parse an RFC-9110 `Retry-After` (delay-seconds or HTTP-date), else undefined. */
function parseRetryAfter(value, nowMs = Date.now()) {
	if (value === null || value === void 0) return void 0;
	const trimmed = String(value).trim();
	if (trimmed === "") return void 0;
	if (/^\d+$/u.test(trimmed)) {
		const seconds = Number(trimmed);
		if (!Number.isFinite(seconds) || seconds <= 0) return void 0;
		return nowMs + seconds * 1e3;
	}
	const parsed = Date.parse(trimmed);
	if (Number.isNaN(parsed) || parsed <= nowMs) return void 0;
	return parsed;
}
/** How long a settled state says to wait, ignoring jitter. */
function settledWaitMs(state, intervalMs, nowMs) {
	if (state.rateLimitedUntilMs !== void 0 && state.rateLimitedUntilMs > nowMs) return Math.min(state.rateLimitedUntilMs - nowMs, intervalMs);
	const failures = state.failures ?? 0;
	if (failures <= 0) return intervalMs;
	const step = MULTIPLIER_REFRESH_BACKOFF_MS[Math.min(failures, MULTIPLIER_REFRESH_BACKOFF_MS.length) - 1];
	return Math.min(step, intervalMs);
}
/** Whether a refresh attempt is due now. Never-run is always due. */
function isMultiplierRefreshDue(state, hours, nowMs = Date.now()) {
	if (state.paused === "signed-out") return false;
	if (state.lastAttemptAtMs === void 0) return true;
	const interval = multiplierRefreshIntervalMs(hours);
	if (state.rateLimitedUntilMs !== void 0 && state.rateLimitedUntilMs > nowMs) return false;
	return nowMs - state.lastAttemptAtMs >= settledWaitMs(state, interval, nowMs);
}
function jitterMs(baseMs, random) {
	const span = Math.min(baseMs * JITTER_RATIO, JITTER_MAX_MS);
	const draw = Math.min(1, Math.max(0, random()));
	return Math.floor(span * draw);
}
/** How long to wait before the next attempt, with additive jitter. */
function nextMultiplierRefreshDelayMs(state, hours, nowMs = Date.now(), random = Math.random) {
	const interval = multiplierRefreshIntervalMs(hours);
	if (state.rateLimitedUntilMs !== void 0 && state.rateLimitedUntilMs > nowMs) return state.rateLimitedUntilMs - nowMs;
	if (state.lastAttemptAtMs === void 0) return 0;
	const wait = settledWaitMs(state, interval, nowMs);
	return Math.min(wait, Math.max(0, state.lastAttemptAtMs + wait - nowMs)) + jitterMs(wait, random);
}
/** Next state after a successful refresh: clears failures and any rate limit. */
function multiplierRefreshSucceeded(changed, degraded, nowMs = Date.now()) {
	return {
		lastAttemptAtMs: nowMs,
		changed,
		degraded
	};
}
/** Next state after a failed attempt: advances the backoff ladder. */
function multiplierRefreshFailed(state, message, nowMs = Date.now(), pauseMs) {
	const { rateLimitedUntilMs: _stale, paused: _paused, ...rest } = state;
	return {
		...rest,
		lastAttemptAtMs: nowMs,
		changed: 0,
		degraded: false,
		lastError: message,
		failures: Math.min((state.failures ?? 0) + 1, MULTIPLIER_REFRESH_BACKOFF_MS.length),
		...pauseMs === void 0 ? {} : { rateLimitedUntilMs: nowMs + pauseMs }
	};
}
/** Next state when a tick declines to run because nobody is signed in. */
function multiplierRefreshPaused(state) {
	const { lastError: _cleared, ...rest } = state;
	return {
		...rest,
		paused: "signed-out"
	};
}
/** Read the configured refresh hours from pool preferences, coerced safely. */
function refreshHoursOf(preferences) {
	return multiplierRefreshHoursOf(preferences?.multiplierRefreshHours);
}
// src/index.ts
/**
* Host assembly for dsh-connect-doubao.
*
* The lifecycle below mirrors dsh-connect-workbuddy's `apply(ctx, config)`
* (lib/index.js 16974-20113 of the installed profile build): volatile live
* config, late-bound optional services, a loopback shim whose readiness gates
* adapter/provider registration, reversible `replace([])` provider toggles,
* all 14 status routes, and effect-scoped cleanup. Every optional peer is
* fail-soft: a missing pi-ai / tools / web / webServer service degrades one
* capability without taking down the plugin or the CLI.
*/
const name = PLUGIN_ID;
const inject = ["llm", "settings"];
/**
* Whether a request carries tool context that forbids incremental conversation
* reuse: with tools/tool results the FULL system prompt + history must be sent
* every turn, otherwise slicing at the last assistant drops the system section
* and tool_loop loses its instructions mid-run.
*/
function hasToolCallContext(tools, messages) {
	if (Array.isArray(tools) && tools.length > 0) return true;
	return messages.some((m) => m?.role === "tool" || Array.isArray(m?.tool_calls) && m.tool_calls.length > 0);
}
/**
* last_message_index for a reused upstream conversation, derived from the real
* number of completed upstream turns (each turn = one user + one assistant =
* 2 messages), never from the OpenAI-side settled prefixCount.
*/
function reuseLastMessageIndex(record) {
	return typeof record.upstreamTurnCount === "number" ? record.upstreamTurnCount * 2 : 2;
}
/** Resolve the pi-ai constructors from peer packages; fail-soft when absent. */
async function loadAdapterRuntime() {
	try {
		const [pi, lazy, dsh] = await Promise.all([
			import(
				/* @vite-ignore */
				"@earendil-works/pi-ai"
),
			import(
				/* @vite-ignore */
				"@earendil-works/pi-ai/api/openai-completions.lazy"
),
			import(
				/* @vite-ignore */
				"@deepseek-ai/dsh-llm-pi-ai"
)
		]);
		return {
			createProvider: pi.createProvider,
			openAICompletionsApi: lazy.openAICompletionsApi,
			PiAiAdapter: dsh.PiAiAdapter
		};
	} catch {
		return;
	}
}
/** Peel the volatile live reference the loader commits in place. */
function live(value) {
	return unwrapVolatile(value);
}
function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
/** profile entry id that actually owns this plugin's Config (WorkBuddy parity). */
function entryNs(ctx, fallback) {
	try {
		const id = ctx.fiber?.entry?.options?.id;
		if (typeof id === "string" && id !== "") return id;
	} catch {}
	return settingsNamespaceOf(void 0);
}
function apply(ctx, config) {
	const logger = ctx.logger ?? {};
	const warn = (message, error) => {
		if (error === void 0) logger.warn?.(message);
		else logger.warn?.(message, error);
	};
	const settingsNs = entryNs(ctx, PLUGIN_ID);
	let stopped = false;
	/** current() always returns the SAME live object; the loader mutates volatile
	* fields in place, so every reader observes hot changes without a reload. */
	const current = () => config;
	const store = new DoubaoCredentialStore({ activeAccountId: live(config.accountId) || void 0 });
	let syncedAccountId = live(config.accountId) || "";
	ctx.__doubaoStore = store;
	const syncSelected = () => {
		const accountId = live(config.accountId);
		const next = typeof accountId === "string" ? accountId : "";
		if (next !== syncedAccountId) {
			store.selectAccount(next || void 0);
			store.setActiveOverride(void 0);
			syncedAccountId = next;
		}
	};
	const resolveActive = async () => {
		syncSelected();
		return store.resolve();
	};
	const client = new DoubaoUpstreamClient({ onSetCookies: (accountId, cookies) => {
		store.applySetCookies(accountId, cookies.split("\n")).catch((error) => {
			warn("dsh-connect-doubao: could not persist rotated cookies", error);
		});
	} });
	const catalog = new DoubaoCatalog();
	const quota = new DoubaoQuotaCache();
	const poolStore = new AccountPoolStore();
	const conversationCacheDir = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? join(process.env.DSH_HOME, ".doubao-conversations") : join(tmpdir(), "dsh-connect-doubao", "conversations");
	const diagnosticDir = process.env.DSH_HOME && process.env.DSH_HOME !== "" ? join(process.env.DSH_HOME, ".doubao-diagnostics") : join(tmpdir(), "dsh-connect-doubao", "diagnostics");
	/** Best-effort redacted diagnostic dump; a slow turn or a 400 class error. */
	const emitDiagnostic = (entry) => {
		dumpRedactedDiagnostic(diagnosticDir, entry).catch(() => void 0);
	};
	const imRequest = async (path, body, timeoutMs) => {
		const credential = await store.resolve();
		const cmd = typeof body.cmd === "number" ? body.cmd : 0;
		return client.imRequest(credential, path, cmd, "", body, timeoutMs);
	};
	const registryOf = (accountKey) => new ConversationRegistry({
		cacheDir: conversationCacheDir,
		accountKey,
		randomBytes: (size) => randomBytes(size)
	});
	const leaseOf = (accountKey) => new ConversationLease({
		cacheDir: conversationCacheDir,
		accountKey,
		imRequest,
		randomBytes: (size) => randomBytes(size)
	});
	const poolPrefs = (value) => ({
		enabled: live(value.pool)?.enabled === true,
		memberAccountIds: live(value.pool)?.memberAccountIds ?? [],
		orderAccountIds: live(value.pool)?.orderAccountIds ?? [],
		targetModelId: live(value.pool)?.targetModelId ?? "",
		creditFloor: live(value.pool)?.creditFloor ?? 0,
		probeInputTokens: live(value.pool)?.probeInputTokens ?? 0,
		autoRefreshMultipliers: live(value.autoRefreshMultipliers) !== false,
		multiplierRefreshHours: live(value.multiplierRefreshHours) ?? 6
	});
	const rankedMembers = async (value) => {
		syncSelected();
		const prefs = poolPrefs(value);
		if (!prefs.enabled || prefs.memberAccountIds.length === 0) return [];
		const accounts = await store.accounts();
		const probes = await poolStore.readAll();
		const members = accounts.filter((a) => prefs.memberAccountIds.includes(a.accountId)).map((summary) => ({ accountId: summary.accountId }));
		return rankPool({
			members: (await Promise.all(members.map((m) => store.credentialForUse(m.accountId).catch(() => void 0)))).filter((c) => c !== void 0).map((credential) => ({
				account: credential,
				probe: probes[credential.accountId]
			})),
			preferences: prefs
		});
	};
	let lastFailureMeta;
	const imageUrlToBytes = async (url) => {
		try {
			if (url.startsWith("data:")) {
				const comma = url.indexOf(",");
				if (comma < 0) return void 0;
				if (url.slice(0, comma).includes(";base64")) return new Uint8Array(Buffer.from(url.slice(comma + 1), "base64"));
				return new Uint8Array(Buffer.from(decodeURIComponent(url.slice(comma + 1)), "utf8"));
			}
			if (/^https?:\/\//u.test(url)) {
				const response = await fetch(url, { signal: AbortSignal.timeout(15e3) });
				if (!response.ok) return void 0;
				return new Uint8Array(await response.arrayBuffer());
			}
		} catch {}
	};
	const bridgeClient = { async chatStream(credential, raw, signal) {
		const tracker = new TurnTimingTracker();
		let request;
		const imageUrls = [];
		try {
			const parsed = JSON.parse(raw);
			const messages = Array.isArray(parsed.messages) ? parsed.messages.filter((m) => m !== null && typeof m === "object").map((m) => {
				const role = m.role === "assistant" ? "assistant" : m.role === "system" || m.role === "developer" ? "system" : m.role === "tool" ? "tool" : "user";
				const textOf = (content) => {
					if (typeof content === "string") return content;
					if (Array.isArray(content)) return content.map((part) => {
						if (typeof part === "string") return part;
						if (part && typeof part === "object") {
							const record = part;
							if (record.type === "image_url") {
								const imageUrl = record.image_url?.url;
								if (typeof imageUrl === "string" && imageUrl !== "") imageUrls.push(imageUrl);
								return "";
							}
							if (typeof record.text === "string") return record.text;
							if (typeof record.content === "string") return record.content;
						}
						return "";
					}).join("");
					return content === void 0 || content === null ? "" : JSON.stringify(content);
				};
				return {
					role,
					content: textOf(m.content),
					...typeof m.name === "string" ? { name: m.name } : {},
					...typeof m.tool_call_id === "string" ? { tool_call_id: m.tool_call_id } : {},
					...Array.isArray(m.tool_calls) ? { tool_calls: m.tool_calls } : {}
				};
			}) : [];
			const modelInfo = catalog.current().find((m) => m.id === parsed.model || m.modelItemKey === parsed.model);
			const effort = parsed.reasoning_effort ?? parsed.reasoningEffort ?? parsed.thinking_effort;
			request = {
				messages: messages.length ? messages : [{
					role: "user",
					content: ""
				}],
				...modelInfo ? { model: modelInfo } : {},
				...typeof parsed.max_tokens === "number" ? { maxTokens: parsed.max_tokens } : {},
				...typeof effort === "string" && effort !== "" ? { reasoningEffort: effort } : {},
				...Array.isArray(parsed.tools) ? { tools: parsed.tools } : {},
				...typeof parsed.tool_choice !== "undefined" ? { toolChoice: parsed.tool_choice } : {},
				...typeof parsed.parallel_tool_calls === "boolean" ? { parallelToolCalls: parsed.parallel_tool_calls } : {}
			};
		} catch {
			emitDiagnostic({
				event: "request-error",
				status: 400,
				kind: "client",
				message: "malformed request body"
			});
			return {
				ok: false,
				kind: "client",
				status: 400,
				message: "malformed request body"
			};
		}
		if (imageUrls.length > 0) {
			const attachments = [];
			for (const url of imageUrls) {
				const bytes = await imageUrlToBytes(url);
				if (bytes === void 0) continue;
				try {
					attachments.push(await uploadDoubaoImage({ headers: { cookie: credential.cookieHeader } }, bytes, signal));
				} catch (error) {
					warn("dsh-connect-doubao: image upload failed", redactSensitiveText(error instanceof Error ? error.message : String(error)));
				}
			}
			if (attachments.length > 0) request.attachments = attachments;
		}
		const accountKey = createHash("sha256").update(credential.accountId).digest("hex");
		const registry = registryOf(accountKey);
		const lease = leaseOf(accountKey);
		await lease.begin().catch(() => void 0);
		const fingerprint = request.model?.modelItemKey ?? request.model?.id ?? "default";
		const toolNames = Array.isArray(request.tools) ? request.tools.map((tool) => String(tool?.function?.name ?? tool?.name ?? "").trim()).filter(Boolean).sort() : [];
		const systemTexts = request.messages.filter((m) => m?.role === "system" || m?.role === "developer").map((m) => typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
		const systemDigest = systemTexts.length > 0 ? createHash("sha256").update(systemTexts.join("\n")).digest("hex").slice(0, 16) : "";
		const contextFingerprint = toolNames.length > 0 || systemDigest ? `tools:${toolNames.join(",")}|sys:${systemDigest}` : void 0;
		const { key: queryKeyHex } = conversationKey(request.messages, fingerprint, contextFingerprint);
		const settleKey = conversationKey([...request.messages, {
			role: "assistant",
			content: ""
		}], fingerprint, contextFingerprint);
		const reused = !hasToolCallContext(request.tools, request.messages) && queryKeyHex !== "empty" ? await registry.get(queryKeyHex).catch(() => void 0) : void 0;
		let localId = `local_${Date.now()}_${Math.random().toString(16).slice(2)}`;
		let reusedConversationId;
		const deltaChars = request.messages.length > 0 ? String(request.messages[request.messages.length - 1]?.content ?? "").length : 0;
		const fullPromptChars = request.messages.reduce((total, m) => total + String(m?.content ?? "").length, 0);
		if (reused) {
			reusedConversationId = reused.conversationId;
			request.conversationId = reusedConversationId;
			request.lastMessageIndex = reuseLastMessageIndex(reused);
			let lastAssistantIndex = -1;
			for (let i = request.messages.length - 1; i >= 0; i -= 1) if (request.messages[i]?.role === "assistant") {
				lastAssistantIndex = i;
				break;
			}
			if (lastAssistantIndex >= 0) {
				const deltaMessages = request.messages.slice(lastAssistantIndex + 1);
				if (deltaMessages.length > 0) request.messages = deltaMessages;
			}
		}
		let settledConversationId;
		let upstreamAckLocalId;
		const settleConversation = (conversationId) => {
			if (!conversationId) return;
			settledConversationId = conversationId;
			const ack = {
				conversation_id: conversationId,
				local_conversation_id: upstreamAckLocalId,
				reused: reused !== void 0
			};
			const record = lease.observeAck(ack, localId);
			if (record) lease.track({
				...record,
				pid: process.pid
			}).catch(() => void 0);
			if (settleKey.key !== "empty") {
				const stored = {
					conversationId,
					localConversationId: upstreamAckLocalId ?? localId,
					modelFingerprint: fingerprint,
					prefixCount: settleKey.prefixCount,
					upstreamTurnCount: reused ? (typeof reused.upstreamTurnCount === "number" ? reused.upstreamTurnCount : 1) + 1 : 1,
					createdAtMs: Date.now(),
					updatedAtMs: Date.now()
				};
				registry.put(settleKey.key, stored).catch(() => void 0);
				if (reused) lease.release(localId).catch(() => void 0);
			}
		};
		const failAndCleanup = () => {
			lease.finish(localId, settledConversationId).catch(() => void 0);
			registry.prune(async (record) => {
				await deleteConversation(imRequest, record.conversationId);
			}).catch(() => void 0);
		};
		tracker.mark("sessionReadyMs");
		const iterator = client.chatStream(credential, request, signal)[Symbol.asyncIterator]();
		let first;
		try {
			first = await iterator.next();
		} catch (error) {
			tracker.mark("upstreamHeadersMs");
			failAndCleanup();
			return {
				ok: false,
				kind: classifyUpstreamError(0, error instanceof Error ? error.message : String(error)),
				status: 0,
				message: error instanceof Error ? error.message : String(error)
			};
		}
		tracker.mark("upstreamHeadersMs");
		if (!first.done && first.value.type === "error") {
			const e = first.value;
			const raw = e.raw;
			const status = typeof e.code === "number" ? e.code : typeof raw?.status === "number" ? raw.status : 0;
			lastFailureMeta = {
				code: e.code ?? raw?.code,
				resetsAt: raw?.resetsAt,
				isChallenge: raw?.isChallenge
			};
			failAndCleanup();
			if (status === 400) emitDiagnostic({
				event: "upstream-error",
				status,
				kind: e.kind,
				code: e.code,
				message: e.message,
				model: request.model?.id ?? "doubao",
				messageCount: request.messages.length,
				reused: reused !== void 0
			});
			return {
				ok: false,
				kind: e.kind,
				status,
				message: e.message
			};
		}
		const cachedTokens = reused ? estimateCachedTokens(fullPromptChars, deltaChars) : 0;
		const toFrame = (event) => {
			const chunk = (delta, finishReason = null, usage) => `data: ${JSON.stringify({
				id: "chatcmpl-doubao",
				object: "chat.completion.chunk",
				created: 0,
				model: request.model?.id ?? "doubao",
				choices: [{
					index: 0,
					delta,
					finish_reason: finishReason
				}],
				...usage ? { usage } : {}
			})}\n\n`;
			switch (event.type) {
				case "text": return chunk({ content: event.text });
				case "reasoning": return chunk({ reasoning_content: event.text });
				case "usage": {
					const usage = {};
					if (typeof event.promptTokens === "number") usage.prompt_tokens = event.promptTokens;
					if (typeof event.completionTokens === "number") usage.completion_tokens = event.completionTokens;
					if (typeof event.totalTokens === "number") usage.total_tokens = event.totalTokens;
					const cached = typeof event.cachedTokens === "number" ? event.cachedTokens : cachedTokens;
					if (typeof event.cachedTokens === "number" || cached > 0) usage.prompt_tokens_details = { cached_tokens: cached };
					return chunk({}, event.finishReason ?? "stop", Object.keys(usage).length > 0 ? usage : void 0);
				}
				case "done": return chunk({}, "stop");
				case "ack":
				case "image": return;
				case "error": return chunk({}, "stop");
			}
		};
		const encoder = new TextEncoder();
		return {
			ok: true,
			response: { body: new ReadableStream({
				async start(controller) {
					const emit = (value) => {
						if ((value.type === "text" || value.type === "reasoning") && value.text) tracker.mark("upstreamFirstDeltaMs");
						const frame = toFrame(value);
						if (frame !== void 0) controller.enqueue(encoder.encode(frame));
					};
					try {
						const observe = (value) => {
							if (value.type === "ack" && value.conversationId) {
								upstreamAckLocalId = value.conversationId;
								settleConversation(value.conversationId);
							} else if (value.type === "done" && value.conversationId) settleConversation(value.conversationId);
							else if (value.type === "error") {
								failAndCleanup();
								const raw = value.raw;
								const status = typeof value.code === "number" ? value.code : typeof raw?.status === "number" ? raw.status : 0;
								if (status === 400) emitDiagnostic({
									event: "upstream-error",
									status,
									kind: value.kind,
									code: value.code,
									message: value.message,
									model: request.model?.id ?? "doubao",
									messageCount: request.messages.length,
									reused: reused !== void 0
								});
							}
						};
						if (!first.done) {
							observe(first.value);
							emit(first.value);
						}
						for (;;) {
							const next = await iterator.next();
							if (next.done) break;
							observe(next.value);
							emit(next.value);
						}
						if (!reused && settledConversationId === void 0) lease.finish(localId, void 0).catch(() => void 0);
					} catch (error) {
						failAndCleanup();
						const message = redactSensitiveText(error instanceof Error ? error.message : String(error));
						controller.enqueue(encoder.encode(`data: ${JSON.stringify({
							id: "chatcmpl-doubao",
							object: "chat.completion.chunk",
							created: 0,
							model: request.model?.id ?? "doubao",
							choices: [{
								index: 0,
								delta: { content: `\n[upstream error: ${message}]` },
								finish_reason: "stop"
							}]
						})}\n\n`));
					} finally {
						const summary = formatSlowSummary(tracker.finish());
						if (summary) warn(`dsh-connect-doubao: ${summary}`);
						controller.close();
					}
				},
				cancel() {
					iterator.return?.(void 0);
				}
			}) }
		};
	} };
	let lastRequestModel;
	const selectedModels = () => {
		const state = current();
		return deriveCatalog(catalog.current(), new Set(live(state.enabledModelIds) ?? []), live(state.contextBudgets) ?? {});
	};
	const shim = createDoubaoShim({
		store,
		client: bridgeClient,
		catalog: { current: selectedModels },
		logger: {
			warn: (...a) => warn("dsh-connect-doubao:", ...a),
			error: (...a) => logger.error?.(...a)
		},
		prepareAccount: async (signal) => {
			if (!poolPrefs(current()).enabled || signal.aborted) return;
			const picked = pickFromRanked(await rankedMembers(current()));
			if (picked) store.setActiveOverride(picked.accountId);
		},
		failoverAccount: async (tried) => {
			const rows = await rankedMembers(current());
			for (const row of rows) {
				if (row.excludedBy !== void 0) continue;
				if (tried.includes(row.account.accountId)) continue;
				return row.account;
			}
		},
		onAccountFailure: (accountId, failure) => {
			if (!poolPrefs(current()).enabled) return;
			const meta = lastFailureMeta;
			lastFailureMeta = void 0;
			const code = meta?.code;
			const isChallenge = meta?.isChallenge === true || isChallengeError(code) || isChallengeError(void 0, failure.message);
			const delay = cooldownOf({
				kind: failure.kind,
				nowMs: Date.now(),
				...meta?.resetsAt !== void 0 ? { resetsAt: meta.resetsAt } : {},
				...code !== void 0 ? { code } : {},
				...isChallenge ? { isChallenge: true } : {}
			});
			poolStore.mergeProbe({
				accountId,
				modelId: failure.modelId ?? lastRequestModel ?? "",
				usable: false,
				status: failure.status,
				kind: failure.kind,
				message: failure.message,
				checkedAtMs: Date.now(),
				...delay > 0 ? { cooldownUntilMs: Date.now() + delay } : {}
			}).catch((error) => warn("dsh-connect-doubao: could not record account failure", error));
		},
		onCredit: (id, credit) => {
			recordDoubaoTurnUsage(id, credit);
		}
	});
	ctx.__doubaoShim = shim;
	let localProxy;
	const syncLocalProxy = () => {
		const raw = live(config.localProxy);
		const enabled = raw?.enabled === true;
		if (enabled && localProxy === void 0) {
			localProxy = createOptionalLocalProxy((req, res) => shim.handler(req, res), {
				enabled: true,
				host: raw.host ?? "127.0.0.1",
				port: raw.port ?? 18765
			});
			localProxy?.ready.catch((error) => warn("dsh-connect-doubao: local proxy failed to start", error));
		} else if (!enabled && localProxy !== void 0) {
			localProxy.close().catch((error) => warn("dsh-connect-doubao: local proxy failed to stop", error));
			localProxy = void 0;
		}
	};
	syncLocalProxy();
	const effect = (fn) => {
		if (typeof ctx.effect === "function") return ctx.effect(fn);
		const dispose = fn();
		return typeof dispose === "function" ? dispose : () => {};
	};
	const inject = (deps, fn) => {
		if (typeof ctx.inject === "function") ctx.inject(deps, fn);
	};
	inject(["settings"], (sctx) => {
		const settings = sctx.settings;
		if (!settings) return;
		if (typeof settings.configure === "function") effect(() => settings.configure({ auto: true }, ctx.fiber));
	});
	let adapterRegistration;
	let directoryRegistration;
	let invalidateCatalog = () => {};
	let registeredAdapter;
	const directoryEntry = () => ({
		provider: DOUBAO_PROVIDER,
		displayName: DOUBAO_PROVIDER_DISPLAY_NAME,
		settingsNs,
		settingsPath: [],
		declared: false
	});
	shim.ready.then(async () => {
		if (stopped) return;
		const runtime = ctx.__piAiRuntime ?? await loadAdapterRuntime();
		if (stopped) return;
		if (!runtime) {
			warn("dsh-connect-doubao: pi-ai peer unavailable; provider not registered");
			return;
		}
		try {
			const handle = createDoubaoAdapter({
				shim,
				catalog: { current: selectedModels },
				runtime,
				provider: DOUBAO_PROVIDER,
				displayName: DOUBAO_PROVIDER_DISPLAY_NAME,
				sessionConversationId: () => live(config.sessionConversationId) === true,
				dropForeignThinking: () => live(config.dropForeignThinking) === true,
				dropAllThinking: () => live(config.dropAllThinking) === true
			});
			registeredAdapter = handle;
			invalidateCatalog = () => handle.invalidate();
			if (ctx.llm) {
				adapterRegistration = normalizeRegistration(ctx.llm.registerAdapter([DOUBAO_PROVIDER], handle.adapter));
				directoryRegistration = normalizeRegistration(ctx.llm.registerConfigurableProviders([directoryEntry()]));
				effect(() => () => {
					adapterRegistration?.release?.();
					directoryRegistration?.release?.();
				});
				syncProviderRegistration();
				ctx.llm.registerModelDiscovery(settingsNs, async (request, signal) => {
					if (request.provider !== "doubao") return [];
					if (live(config.enabled) === false) return [];
					const credential = await resolveActive().catch(() => void 0);
					if (!credential) return [];
					const read = await client.fetchModels(credential, signal);
					const liveIds = new Set(read.models.map((model) => model.id));
					const saved = (live(config.lastCatalog) ?? []).filter((model) => read.models.length === 0 || liveIds.has(model.id));
					const roster = read.models.length ? mergeRoster(saved, read.models) : mergeRoster(saved.length ? saved : [], catalog.current());
					const state = current();
					return withImageSelection(deriveCatalog(roster, new Set(live(state.enabledModelIds) ?? []), live(state.contextBudgets) ?? {}), effectiveImageIds(live(state.imageModelIds) ?? [], live(state.imageSelectionExplicit) === true, roster)).map((m) => ({
						id: m.id,
						name: doubaoDisplayName(m),
						contextWindow: m.contextWindow,
						maxTokens: m.maxTokens,
						inputModalities: doubaoModelInput(m)
					}));
				});
			}
		} catch (error) {
			logger.error?.("dsh-connect-doubao: provider registration failed", error);
			return;
		}
		refreshCatalogOnce();
	}).catch((error) => {
		logger.error?.("dsh-connect-doubao: loopback endpoint failed to start", error);
	});
	function normalizeRegistration(handle) {
		if (typeof handle === "function") return { release: handle };
		if (handle && typeof handle === "object") {
			const h = handle;
			return {
				release: typeof h === "function" ? h : void 0,
				replace: h.replace
			};
		}
		return {};
	}
	function syncProviderRegistration() {
		const enabled = live(config.enabled) !== false;
		adapterRegistration?.replace?.(enabled ? [DOUBAO_PROVIDER] : []);
		directoryRegistration?.replace?.(enabled ? [directoryEntry()] : []);
	}
	const catalogFlight = new CatalogSingleFlight(async () => {
		const credential = await resolveActive();
		return (await client.fetchModels(credential)).models;
	});
	async function refreshCatalogOnce() {
		try {
			const models = await catalogFlight.run();
			if (stopped || models === void 0 || models.length === 0) return;
			const state = current();
			const liveIds = new Set(models.map((model) => model.id));
			const roster = mergeRoster((live(state.lastCatalog) ?? []).filter((model) => liveIds.has(model.id)), models);
			catalog.unionBaseline(roster, "upstream");
			const accounts = await store.accounts();
			catalog.setUsable(accounts.length > 0);
			registeredAdapter?.invalidate();
			invalidateCatalog();
			try {
				await mutateSettings("lastCatalog", roster);
			} catch {}
		} catch {}
	}
	const settingsSvc = () => {
		const found = ctx.get?.("settings");
		return found && typeof found.describe === "function" ? found : void 0;
	};
	const trustedHosts = () => {
		const value = live(config.trustedHosts) ?? [];
		return Array.isArray(value) ? value.filter((h) => typeof h === "string") : [];
	};
	const readSettings = async () => {
		const svc = settingsSvc();
		if (!svc) return {
			ns: settingsNs,
			note: "settings service unavailable"
		};
		const entry = svc.describe?.().find((r) => r.ns === settingsNs);
		return entry ? {
			ns: settingsNs,
			value: entry.value ?? entry.user ?? {},
			revision: entry.revision
		} : {
			ns: settingsNs,
			value: {}
		};
	};
	const mutateSettings = async (field, value) => {
		const svc = settingsSvc();
		if (!svc?.update) throw new Error("settings service unavailable");
		const entry = svc.describe?.().find((r) => r.ns === settingsNs);
		await svc.update(settingsNs, { [field]: value }, entry?.revision);
		if (field === "accountId" && typeof value === "string") {
			store.selectAccount(value);
			store.setActiveOverride(void 0);
			const committed = live(config.accountId);
			syncedAccountId = typeof committed === "string" ? committed : "";
		}
		return {
			ok: true,
			field
		};
	};
	const publicProbes = async () => Object.fromEntries(Object.entries(await poolStore.readAll()).map(([id, { usable, modelId, checkedAtMs, cooldownUntilMs }]) => [id, {
		usable,
		modelId,
		checkedAtMs,
		cooldownUntilMs
	}]));
	const usage = async (detail, refresh = false) => {
		const accounts = await store.accounts();
		const activeId = accounts.find((a) => a.active)?.accountId;
		let summary = refresh ? void 0 : quota.get(activeId ?? "");
		if (refresh) quota.invalidate(activeId ?? void 0);
		if (activeId && !summary) {
			const credential = await store.credentialFor(activeId).catch(() => void 0);
			if (credential) {
				const raw = await client.fetchQuota(credential).catch(() => void 0);
				if (raw !== void 0) {
					summary = normalizeQuotaSummary(raw);
					quota.set(activeId, summary);
				}
			}
		}
		return {
			provider: DOUBAO_PROVIDER,
			hasActiveSubscription: summary?.hasActiveSubscription ?? false,
			...summary?.planName ? { planName: summary.planName } : {},
			windows: summary?.windows ?? [],
			exhausted: summary?.exhausted ?? false,
			...summary?.nextResetAtMs ? { nextResetAtMs: summary.nextResetAtMs } : {},
			fetchedAtMs: summary?.fetchedAtMs ?? Date.now(),
			models: catalog.current(),
			probes: await publicProbes(),
			sidebarPanelEnabled: live(config.sidebarPanel) === true,
			accounts,
			...activeId ? { activeAccountId: activeId } : {}
		};
	};
	const accountCredits = async () => {
		const accounts = await store.accounts();
		return Promise.all(accounts.map(async (a) => {
			const credential = await store.credentialFor(a.accountId).catch(() => void 0);
			if (!credential) return {
				accountId: a.accountId,
				loading: false
			};
			const raw = await client.fetchQuota(credential).catch(() => void 0);
			if (raw === void 0) return {
				accountId: a.accountId,
				loading: false
			};
			const summary = normalizeQuotaSummary(raw);
			quota.set(a.accountId, summary);
			return {
				accountId: a.accountId,
				remainingPercent: summary.windows.find((w) => !w.unlimited)?.remainingPercent,
				windows: summary.windows
			};
		}));
	};
	const statusDeps = {
		trustedHosts,
		usage,
		accountCredits,
		accountsRefresh: async () => {
			const accounts = await store.accounts();
			await Promise.all(accounts.map(async (summary) => {
				const credential = await store.credentialFor(summary.accountId).catch(() => void 0);
				if (!credential) return;
				const profile = await client.fetchAccountProfile(credential).catch(() => void 0);
				const expiresAtMs = parseSidGuardExpiry(credential.cookies.sid_guard);
				if (!profile && expiresAtMs === void 0) return;
				await store.updateProfile(summary.accountId, {
					...profile?.uid ? { uid: profile.uid } : {},
					...profile?.nickname ? { nickname: profile.nickname } : {},
					...expiresAtMs !== void 0 ? { expiresAtMs } : {}
				}).catch(() => void 0);
			}));
			const probes = await publicProbes();
			return {
				accounts: await store.accounts(),
				probes
			};
		},
		modelsRefresh: async () => {
			await refreshCatalogOnce();
			return {
				models: catalog.current(),
				origin: catalog.origin,
				degraded: catalog.degraded
			};
		},
		multipliersRefresh: async () => {
			return {
				changed: await refreshMultipliers(),
				models: catalog.current()
			};
		},
		probe: async (body) => {
			const modelId = typeof body.modelId === "string" ? body.modelId : live(config.pool)?.targetModelId ?? "";
			const credential = await resolveActive().catch(() => void 0);
			if (!credential || modelId === "") return { results: [] };
			const started = Date.now();
			let status = 0;
			try {
				for await (const event of client.chatStream(credential, {
					model: catalog.current().find((m) => m.id === modelId),
					messages: [{
						role: "user",
						content: "ping"
					}],
					maxTokens: 1
				}, new AbortController().signal)) if (event.type === "error") status = typeof event.code === "number" ? event.code : status;
			} catch (error) {
				status = upstreamErrorKindOf(0, error) === "client" ? 400 : 500;
			}
			const usable = status === 0;
			const record = {
				accountId: credential.accountId,
				modelId,
				usable,
				status,
				checkedAtMs: Date.now(),
				ttftMs: Date.now() - started
			};
			if (poolPrefs(current()).enabled) await poolStore.mergeProbe(record);
			return { results: [record] };
		},
		tps: async (body) => {
			const modelId = typeof body.modelId === "string" ? body.modelId : "";
			const credential = await resolveActive().catch(() => void 0);
			if (!credential || modelId === "") return { results: [] };
			const started = Date.now();
			let chars = 0;
			try {
				for await (const event of client.chatStream(credential, {
					model: catalog.current().find((m) => m.id === modelId),
					messages: [{
						role: "user",
						content: "Write a short sentence."
					}],
					maxTokens: 32
				}, new AbortController().signal)) if (event.type === "text") chars += event.text.length;
			} catch {}
			const elapsed = Math.max(1, Date.now() - started) / 1e3;
			return { results: [{
				modelId,
				tokensPerSecond: chars > 0 ? Math.round(chars / 4 / elapsed) : void 0,
				samples: 1
			}] };
		},
		pool: async (action, body) => {
			syncSelected();
			const accountId = typeof body.accountId === "string" ? body.accountId : "";
			const accounts = await store.accounts();
			if (action === "state") return {
				ok: true,
				accounts,
				activeAccountId: accounts.find((a) => a.active)?.accountId ?? "",
				probes: await publicProbes(),
				pool: poolPrefs(current())
			};
			if (action === "activate") {
				if (!accounts.some((a) => a.accountId === accountId)) throw new Error("unknown account");
				await mutateSettings("accountId", accountId);
				if (live(config.accountId) !== accountId || store.selectedAccountId() !== accountId) throw new Error("active account did not persist");
				store.setActiveOverride(void 0);
				return {
					ok: true,
					activeAccountId: accountId
				};
			}
			if (action === "remove") {
				if (!accountId || !accounts.some((a) => a.accountId === accountId)) throw new Error("unknown account");
				const wasActive = accounts.find((a) => a.accountId === accountId)?.active === true;
				if (!await store.removeAccount(accountId)) throw new Error("account removal failed");
				await poolStore.remove(accountId);
				const prefs = poolPrefs(current());
				const memberAccountIds = prefs.memberAccountIds.filter((id) => id !== accountId);
				const orderAccountIds = prefs.orderAccountIds.filter((id) => id !== accountId);
				await mutateSettings("pool", {
					...live(config.pool) ?? {},
					memberAccountIds,
					orderAccountIds
				});
				if (wasActive) await mutateSettings("accountId", (await store.accounts())[0]?.accountId ?? "");
				return {
					ok: true,
					removed: accountId
				};
			}
			const ids = Array.isArray(body.accountIds) ? body.accountIds : accountId ? [accountId] : void 0;
			return { members: (await rankedMembers(current())).filter((r) => !ids || ids.includes(r.account.accountId)).map((r) => ({
				accountId: r.account.accountId,
				excludedBy: r.excludedBy
			})) };
		},
		clearCooldown: async (accountId) => {
			return {
				ok: true,
				cleared: await poolStore.clearCooldown(accountId)
			};
		},
		readSettings,
		mutateSettings,
		oauth: async (action, body) => {
			if (action === "start") return oauthStart();
			syncSelected();
			const loginId = typeof body.loginId === "string" ? body.loginId : "";
			if (action === "cancel") return { cancelled: cancelLogin(loginId) };
			const answer = oauthPoll(loginId);
			if (answer.done && "credential" in answer) {
				await store.saveCredential(answer.credential);
				await mutateSettings("accountId", answer.credential.accountId);
				store.setActiveOverride(void 0);
				const profile = await client.fetchAccountProfile(answer.credential).catch(() => void 0);
				const expiresAtMs = parseSidGuardExpiry(answer.credential.cookies.sid_guard);
				if (profile?.nickname || expiresAtMs !== void 0) await store.updateProfile(answer.credential.accountId, {
					...profile?.nickname ? { nickname: profile.nickname } : {},
					...expiresAtMs !== void 0 ? { expiresAtMs } : {}
				}).catch(() => void 0);
				try {
					catalogFlight.invalidate();
					catalog.setUsable(true);
					await refreshCatalogOnce();
					registeredAdapter?.invalidate();
				} catch {}
				const account = (await store.accounts()).find((a) => a.accountId === answer.credential.accountId);
				return {
					done: true,
					status: "done",
					accountId: answer.credential.accountId,
					account
				};
			}
			return answer;
		},
		transfer: async (action, body) => {
			if (action === "preview") return previewTransferFile(body);
			if (action === "import") return mergeTransferRecords(store, body);
			const accountIds = Array.isArray(body.accountIds) ? body.accountIds.filter((id) => typeof id === "string") : [];
			return exportTransferBundle((await Promise.all(accountIds.map((id) => store.credentialForUse(id)))).filter((c) => c !== void 0));
		},
		checkinAccountKey: () => {
			const accountId = live(config.accountId);
			return typeof accountId === "string" && accountId !== "" ? accountId : void 0;
		},
		checkinFetchDetail: async (groupCode, signal) => {
			const credential = await resolveActive().catch(() => void 0);
			if (!credential) return void 0;
			return client.fetchCheckinDetail(credential, groupCode, signal).catch(() => void 0);
		},
		openVerify: async (accountId) => {
			const credential = accountId ? await store.credentialForUse(accountId).catch(() => void 0) : await resolveActive().catch(() => void 0);
			if (!credential) return {
				opened: false,
				reason: "未找到该账号凭据，请先扫码登录"
			};
			return openVerifyWindow(credential);
		},
		importCookie: async (rawCookie) => {
			let cookies;
			try {
				cookies = parseCookieHeader(rawCookie);
			} catch (error) {
				return {
					ok: false,
					error: error instanceof Error ? error.message : String(error)
				};
			}
			const usable = formatCookieHeader(cookies);
			if (usable === "") return {
				ok: false,
				error: "未识别到有效的登录 Cookie"
			};
			const seed = cookies.uid_tt || cookies.uid || cookies.sessionid || cookies.sid_tt || usable;
			const provisional = {
				accountId: doubaoAccountId(seed),
				uid: "",
				source: "import",
				cookies,
				cookieHeader: usable,
				issuedAtMs: Date.now(),
				provenance: "cookie-import"
			};
			const invalidCookie = {
				ok: false,
				error: "Cookie 无效或已过期：无法获取账号信息，请重新复制登录 Cookie"
			};
			let profile;
			try {
				profile = await client.fetchAccountProfile(provisional);
			} catch {
				return invalidCookie;
			}
			const uid = (profile.uid ?? "").trim();
			if (uid === "") return invalidCookie;
			const accountId = doubaoAccountId(uid);
			const expiresAtMs = parseSidGuardExpiry(cookies.sid_guard);
			const credential = {
				accountId,
				uid,
				...profile?.nickname ? { nickname: profile.nickname } : {},
				source: "import",
				cookies,
				cookieHeader: usable,
				issuedAtMs: Date.now(),
				...expiresAtMs !== void 0 ? { expiresAtMs } : {},
				provenance: "cookie-import"
			};
			await store.saveCredential(credential);
			await mutateSettings("accountId", accountId);
			store.setActiveOverride(void 0);
			try {
				catalogFlight.invalidate();
				catalog.setUsable(true);
				await refreshCatalogOnce();
				registeredAdapter?.invalidate();
			} catch {}
			return {
				ok: true,
				accountId,
				...profile?.nickname ? { nickname: profile.nickname } : {}
			};
		}
	};
	inject(["webServer"], (wctx) => {
		const webServer = wctx.webServer;
		if (!webServer) return;
		const dispose = registerDoubaoStatusRoutes({
			webServer,
			effect: ctx.effect
		}, statusDeps);
		effect(() => dispose);
	});
	let disposeImageTool;
	const syncImageTool = (value) => {
		const wanted = live(value.imageToolEnabled) === true;
		if (wanted && disposeImageTool === void 0 && toolSurface) try {
			const tool = createDoubaoImageTool({
				upstream: client,
				credential: async () => resolveActive(),
				failover: async () => {
					return pickFromRanked(await rankedMembers(current()));
				}
			});
			disposeImageTool = toolSurface.register({
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
				output: {
					schema: {
						type: "object",
						properties: {
							images: {
								type: "array",
								items: { type: "string" }
							},
							accountId: { type: "string" }
						}
					},
					render: (_args, value) => [{
						type: "text",
						text: JSON.stringify(value)
					}]
				},
				execute: (args, exec) => tool.invoke(args, exec?.signal)
			});
		} catch (error) {
			warn("dsh-connect-doubao: could not register the image tool", error);
		}
		else if (!wanted && disposeImageTool !== void 0) {
			disposeImageTool();
			disposeImageTool = void 0;
		}
	};
	let toolSurface;
	inject(["tools"], (tctx) => {
		toolSurface = tctx.tools;
		if (!toolSurface) return;
		syncImageTool(current());
		tctx.effect?.(() => () => {
			disposeImageTool?.();
			disposeImageTool = void 0;
			toolSurface = void 0;
		});
	});
	let webSurface;
	let disposeSearch;
	let restorePlan;
	let searchGeneration = 0;
	let takeoverInFlight = false;
	const webSettings = () => settingsSvc();
	const webDescriptor = () => webSettings()?.describe?.().find((r) => r.ns === "web");
	const applySearchProviderSetting = async (plan) => {
		const svc = webSettings();
		if (!svc?.mutate) return false;
		const entry = webDescriptor();
		const ops = plan.kind === "set" ? [{
			op: "set",
			path: ["searchProvider"],
			value: plan.value
		}] : [{
			op: "unset",
			path: ["searchProvider"]
		}];
		try {
			await svc.mutate("web", ops, entry?.revision);
			return true;
		} catch (error) {
			warn("dsh-connect-doubao: could not update web.searchProvider", error);
			return false;
		}
	};
	const takeOver = async (generation) => {
		if (disposeSearch === void 0 || takeoverInFlight) return;
		if (!webSettings()) return;
		takeoverInFlight = true;
		try {
			const entry = webDescriptor();
			const user = asRecord(entry?.user);
			const decision = providerTakeoverDecision(entry ? { user } : void 0, DOUBAO_SEARCH_PROVIDER_ID);
			if (decision.kind === "skip") return;
			restorePlan = decision.restore;
			const applied = await applySearchProviderSetting({
				kind: "set",
				value: DOUBAO_SEARCH_PROVIDER_ID
			});
			if (generation !== searchGeneration) {
				if (applied && restorePlan) await applySearchProviderSetting(restorePlan);
				return;
			}
		} finally {
			takeoverInFlight = false;
		}
	};
	const restore = async () => {
		if (!webSettings() || restorePlan === void 0) return;
		const currentValue = asRecord(webDescriptor()?.user).searchProvider;
		const decision = providerRestoreDecision(restorePlan, typeof currentValue === "string" ? currentValue : void 0, DOUBAO_SEARCH_PROVIDER_ID);
		if (decision.kind === "apply") await applySearchProviderSetting(decision.plan);
		restorePlan = void 0;
	};
	const syncSearch = (value) => {
		searchGeneration += 1;
		const generation = searchGeneration;
		if (live(value.webSearch)?.enabled === true) {
			if (disposeSearch === void 0 && webSurface) {
				const provider = createDoubaoSearchProvider({
					upstream: client,
					credential: () => resolveActive(),
					agentic: () => live(current().webSearch)?.agentic === true,
					maxContentChars: () => live(current().webSearch)?.maxContentChars ?? 3e4
				});
				try {
					disposeSearch = webSurface.registerSearchProvider(provider);
				} catch (error) {
					warn("dsh-connect-doubao: could not register the search provider", error);
				}
			}
			takeOver(generation);
		} else {
			disposeSearch?.();
			disposeSearch = void 0;
			restore();
		}
	};
	inject(["web"], (wctx) => {
		webSurface = wctx.web;
		if (!webSurface) return;
		syncSearch(current());
		wctx.effect?.(() => () => {
			disposeSearch?.();
			disposeSearch = void 0;
			webSurface = void 0;
			restore();
		});
	});
	let multiplierTimer;
	async function refreshMultipliers() {
		try {
			const credential = await resolveActive();
			const read = await client.fetchModels(credential);
			if (read.models.length === 0) return 0;
			catalog.current();
			const changed = catalog.applyLiveMultipliers(read.models);
			if (changed) {
				registeredAdapter?.invalidate();
				invalidateCatalog();
			}
			return changed ? read.models.length : 0;
		} catch {
			return 0;
		}
	}
	const armMultiplierTimer = () => {
		if (multiplierTimer !== void 0) clearTimeout(multiplierTimer);
		const delay = multiplierRefreshIntervalMs(multiplierRefreshHoursOf(poolPrefs(current())));
		multiplierTimer = setTimeout(() => {
			multiplierTimer = void 0;
			refreshMultipliers().finally(() => {
				if (!stopped && live(config.autoRefreshMultipliers) !== false) armMultiplierTimer();
			});
		}, delay);
		multiplierTimer.unref?.();
	};
	const syncMultiplierTimer = () => {
		if (live(config.autoRefreshMultipliers) !== false) armMultiplierTimer();
		else if (multiplierTimer !== void 0) {
			clearTimeout(multiplierTimer);
			multiplierTimer = void 0;
		}
	};
	syncMultiplierTimer();
	effect(() => () => {
		if (multiplierTimer !== void 0) clearTimeout(multiplierTimer);
		multiplierTimer = void 0;
	});
	ctx.on?.("loader/volatile-update", () => {
		if (stopped) return;
		try {
			syncProviderRegistration();
			syncImageTool(current());
			syncSearch(current());
			syncMultiplierTimer();
			syncLocalProxy();
			store.accounts().catch(() => []).then((list) => catalog.setUsable(list.length > 0));
			registeredAdapter?.invalidate();
			invalidateCatalog();
		} catch (error) {
			logger.error?.("dsh-connect-doubao: volatile update failed", error);
		}
	});
	effect(() => async () => {
		stopped = true;
		if (multiplierTimer !== void 0) clearTimeout(multiplierTimer);
		disposeImageTool?.();
		disposeSearch?.();
		if (restorePlan) restore();
		if (localProxy) localProxy.close();
		adapterRegistration?.release?.();
		directoryRegistration?.release?.();
		await shim.close();
	});
}
var src_default = {
	name,
	inject,
	apply,
	Config,
	asVolatile
};
export { ACCOUNT_ENDPOINT, AccountPoolStore, BRIEF_LIST_ENDPOINT, CATALOG_FAILURE_TTL_MS, CATALOG_SUCCESS_TTL_MS, CHAT_ENDPOINT, CORE_AUTH_COOKIES, CatalogSingleFlight, Config, DESKTOP_CLIENT_PARAMS, DESKTOP_REFERER, DESKTOP_USER_AGENT, DETAIL_ENDPOINT, DOUBAO_ACCOUNTS_REFRESH_PATH, DOUBAO_ACCOUNT_CREDITS_PATH, DOUBAO_BOT_ID, DOUBAO_CHAT_BODY_LIMIT_BYTES, DOUBAO_CONNECT_TIMEOUT_MS, DOUBAO_CONVERSATION_MODE, DOUBAO_CREDIT_HEADER, DOUBAO_DEFAULT_EFFORT, DOUBAO_EFFORT_LEVEL, DOUBAO_FAILOVER_GAP_MS, DOUBAO_FALLBACK_SYSTEM_PROMPT, DOUBAO_IMAGE_COOLDOWN_MS, DOUBAO_IMAGE_TOOL_NAME, DOUBAO_JSON_BODY_LIMIT, DOUBAO_MAX_CHARS, DOUBAO_MODELS_REFRESH_PATH, DOUBAO_MODEL_IDENTITY, DOUBAO_MULTIPLIERS_REFRESH_PATH, DOUBAO_MULTIPLIER_REFRESH_DEFAULT_HOURS, DOUBAO_MULTIPLIER_REFRESH_HOURS, DOUBAO_OAUTH_PATH, DOUBAO_OWNED_ROUTES, DOUBAO_POOL_PATH, DOUBAO_PROBE_BODY_LIMIT, DOUBAO_PROBE_PATH, DOUBAO_PROVIDER, DOUBAO_PROVIDER_DISPLAY_NAME, DOUBAO_REQUEST_BODY_LIMIT, DOUBAO_SAFE_CHARS, DOUBAO_SAVE_PATH, DOUBAO_SEARCH_PROVIDER_ID, DOUBAO_SEARCH_PROVIDER_TITLE, DOUBAO_SETTINGS_NS, DOUBAO_STREAM_IDLE_TIMEOUT_MS, DOUBAO_STREAM_READ_IDLE_MS, DOUBAO_TPS_PATH, DOUBAO_TRANSFER_BODY_LIMIT, DOUBAO_TRANSFER_PATH, DOUBAO_UPSTREAM_ORIGIN, DOUBAO_USAGE_PATH, DOUBAO_WRITE_HEADER, DoubaoCatalog, DoubaoCredentialStore, DoubaoImageCooldown, DoubaoNotSignedInError, DoubaoQuotaCache, DoubaoSseWriter, DoubaoUpstreamClient, DoubaoVaultError, DoubaoWebSearchError, FALLBACK_DOUBAO_MODELS, HOST_FOREIGN_API, INERT_AUTH, JsonBodyTooLargeError, LAUNCH_CONTEXT_TTL_MS, LAUNCH_ENDPOINT, MULTIPLIER_REFRESH_BACKOFF_MS, NO_COST, PLUGIN_ID, QUOTA_ENDPOINT, QUOTA_TTL_MS, REFUSES_OFF_MODEL_IDS, REQUEST_IMAGE_BUDGETS, REQUIRED_COOKIES, RequestBodyTooLargeError, THINKING_LEVELS, TOOL_CALL_CLOSE, TOOL_CALL_OPEN, TOOL_PROMPT_BUDGET, TRANSFER_BODY_LIMIT, TRANSFER_FORMAT, TRANSFER_VERSION, ToolRecoveryStream, VAULT_ERROR_MESSAGES, WEB_FALLBACK_PARAMS, WRITABLE_FIELDS, adaptLegacyPiAiContext, alignAssistantIdentities, apply, applyTranscriptRepair, asVolatile, buildQueryUrl, buildRequestIdentity, buildToolSystemPrompt, cancelLogin, captureDoubaoTurnUsage, catalogFingerprint, chromiumExecutableCandidates, chromiumLaunchArgs, classifyUpstreamError, classifyWindowType, connectCdp, cookiesFromHeader, cooldownOf, createDoubaoAdapter, createDoubaoImageTool, createDoubaoSearchProvider, createDoubaoShim, createDoubaoShimHandler, createDpapiCipher, createFingerprintCapture, createInMemoryCipher, createOptionalLocalProxy, dedupeOverlap, dedupeTransferRecords, src_default as default, defaultEffortFor, defaultPoolProbesPath, defaultVaultDir, deriveCatalog, doubaoAccountId, doubaoCreditRequestId, doubaoDisplayName, doubaoImageToolSchema, doubaoModelInput, doubaoThinkingLevelMap, effectiveImageIds, emptyMultiplierRefreshState, exportTransferBundle, extractToolCallsFromText, extractToolResponseFromText, failoverReasonText, fallbackModelsFor, foldModernContext, formatCookieHeader, hasCoreAuthCookies, hasLoginCookies, hasToolCallContext, hostIsLoopback, hostMatchesListener, ignoredSpans, inject, isChallengeError, isFailoverWorthy, isMultiplierRefreshDue, json, jsonPrivate, launchLocalChromium, mergePoolProbe, mergeRoster, mergeTransferRecords, modelIdOfBody, multiplierRefreshFailed, multiplierRefreshHoursOf, multiplierRefreshIntervalMs, multiplierRefreshPaused, multiplierRefreshSucceeded, name, nearMissNameFor, nextMultiplierRefreshDelayMs, normalizeDoubaoMessages, normalizeQuotaSummary, oauthPoll, oauthStart, originIsLoopback, parseContextWindowUsage, parseCookieHeader, parseCookiePairs, parseDoubaoFrames, parseModelMenu, parseRawDoubaoFrames, parseRetryAfter, parseRouterData, parseRouterModels, parseSidGuardExpiry, parseTransferFile, pickFromRanked, prepareContext, previewTransferFile, providerRestoreDecision, providerRestorePlan, providerTakeoverDecision, rankPool, readJsonBodyCapped, readPoolProbes, recordDoubaoTurnUsage, recoverTools, refreshHoursOf, registerDoubaoStatusRoutes, repairedCatalog, resolveDoubaoEffort, resolveDoubaoModelBadge, resolveRoster, reuseLastMessageIndex, safeMessage, sanitizeFingerprintQuery, sessions, settingsNamespaceOf, testAllAccounts, toPiModel, unwrapVolatile, upstreamErrorKindOf, withCreditHeader, withEffectiveOff, withImageSelection, withLegacyContext, withLiveMultipliers, withinOneEdit, writePoolProbes };
