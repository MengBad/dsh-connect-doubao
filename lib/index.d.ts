import z from "@deepseek-ai/schemastery";
import { ChildProcess } from "node:child_process";
import { IncomingMessage, ServerResponse } from "node:http";
/** String/symbol keyed dictionary type. */
type Dict<T = any, K extends string | symbol = string> = { [key in K]: T; };
/** Plugin identity and upstream provider constants shared by every module. */
declare const PLUGIN_ID = "dsh-connect-doubao";
declare const DOUBAO_PROVIDER = "doubao";
declare const DOUBAO_PROVIDER_DISPLAY_NAME = "Doubao";
declare const DOUBAO_SETTINGS_NS = "dsh-connect-doubao";
/** Idle stream timeout applied to upstream SSE reads (5 minutes). */
declare const DOUBAO_STREAM_IDLE_TIMEOUT_MS = 300000;
/** Internal request headers used by the loopback shim. */
declare const DOUBAO_CREDIT_HEADER = "x-dsh-doubao-credit-request";
declare const DOUBAO_WRITE_HEADER = "x-dsh-doubao-write";
/** Host web routes exposed by this plugin. */
declare const DOUBAO_USAGE_PATH = "/plugins/dsh-connect-doubao/usage";
declare const DOUBAO_ACCOUNT_CREDITS_PATH = "/plugins/dsh-connect-doubao/account-credits";
declare const DOUBAO_ACCOUNTS_REFRESH_PATH = "/plugins/dsh-connect-doubao/accounts/refresh";
declare const DOUBAO_MODELS_REFRESH_PATH = "/plugins/dsh-connect-doubao/models/refresh";
declare const DOUBAO_MULTIPLIERS_REFRESH_PATH = "/plugins/dsh-connect-doubao/models/multipliers";
declare const DOUBAO_PROBE_PATH = "/plugins/dsh-connect-doubao/probe";
declare const DOUBAO_TPS_PATH = "/plugins/dsh-connect-doubao/tps";
declare const DOUBAO_POOL_PATH = "/plugins/dsh-connect-doubao/pool";
declare const DOUBAO_SAVE_PATH = "/plugins/dsh-connect-doubao/__save";
declare const DOUBAO_OAUTH_PATH = "/plugins/dsh-connect-doubao/oauth";
declare const DOUBAO_TRANSFER_PATH = "/plugins/dsh-connect-doubao/transfer";
/**
 * Mirrors dsh-connect-workbuddy's volatile pattern exactly. A volatile field is
 * a live `{ get(): T }` reference on schemastery >= the 0.1.7 line and an
 * identity no-op on older lines; `asVolatile` degrades gracefully.
 */
declare function asVolatile<T>(schema: T): T;
/** Peel the single volatile layer a caller reads. */
declare function unwrapVolatile<T>(value: T | {
  get: () => T;
}): T;
interface SettingsHostContext {
  fiber?: {
    entry?: {
      options?: {
        id?: string;
      };
    };
  };
}
/** The namespace the HOST actually serves this plugin under. */
declare function settingsNamespaceOf(ctx?: SettingsHostContext): string;
declare const Config: z<Schemastery.ObjectS<NoInfer<{
  enabled: z<boolean, boolean, "defined">;
  accountId: z<string, string, "defined">;
  lastCatalog: z<({
    id?: string | null | undefined;
    name?: string | null | undefined;
    modelItemKey?: string | null | undefined;
    contextWindow?: number | null | undefined;
    maxTokens?: number | null | undefined;
    creditMultiplier?: number | null | undefined;
  } & Dict)[], Schemastery.ObjectT<NoInfer<{
    id: z<string, string, "defined">;
    name: z<string, string, "defined">;
    modelItemKey: z<string, string, "defined">;
    contextWindow: z<number, number, "defined">;
    maxTokens: z<number, number, "defined">;
    creditMultiplier: z<number, number, "plain">;
  }>>[], "defined">;
  enabledModelIds: z<string[], string[], "defined">;
  imageModelIds: z<string[], string[], "defined">;
  imageSelectionExplicit: z<boolean, boolean, "defined">;
  offModelIds: z<string[], string[], "defined">;
  contextBudgets: z<Dict<number, string>, Dict<number, string>, "defined">;
  defaultThinkingEfforts: z<Dict<string, string>, Dict<string, string>, "defined">;
  pool: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    memberAccountIds: z<string[], string[], "defined">;
    orderAccountIds: z<string[], string[], "defined">;
    targetModelId: z<string, string, "defined">;
    creditFloor: z<number, number, "defined">;
    probeInputTokens: z<number, number, "defined">;
    autoRefreshMultipliers: z<boolean, boolean, "defined">;
    multiplierRefreshHours: z<number, number, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    memberAccountIds: z<string[], string[], "defined">;
    orderAccountIds: z<string[], string[], "defined">;
    targetModelId: z<string, string, "defined">;
    creditFloor: z<number, number, "defined">;
    probeInputTokens: z<number, number, "defined">;
    autoRefreshMultipliers: z<boolean, boolean, "defined">;
    multiplierRefreshHours: z<number, number, "defined">;
  }>>, "defined">;
  imageToolEnabled: z<boolean, boolean, "defined">;
  webSearch: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    agentic: z<boolean, boolean, "defined">;
    maxContentChars: z<number, number, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    agentic: z<boolean, boolean, "defined">;
    maxContentChars: z<number, number, "defined">;
  }>>, "defined">;
  sidebarPanel: z<boolean, boolean, "defined">;
  creditPosition: z<"composer" | "stats", "composer" | "stats", "defined">;
  showCreditsInMainUi: z<boolean, boolean, "defined">;
  pollIntervalMs: z<number, number, "defined">;
  autoRefreshMultipliers: z<boolean, boolean, "defined">;
  multiplierRefreshHours: z<number, number, "defined">;
  dropForeignThinking: z<boolean, boolean, "defined">;
  dropAllThinking: z<boolean, boolean, "defined">;
  sessionConversationId: z<boolean, boolean, "defined">;
  localProxy: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    host: z<string, string, "defined">;
    port: z<number, number, "defined">;
    allowLan: z<boolean, boolean, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    host: z<string, string, "defined">;
    port: z<number, number, "defined">;
    allowLan: z<boolean, boolean, "defined">;
  }>>, "defined">;
  trustedHosts: z<string[], string[], "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
  enabled: z<boolean, boolean, "defined">;
  accountId: z<string, string, "defined">;
  lastCatalog: z<({
    id?: string | null | undefined;
    name?: string | null | undefined;
    modelItemKey?: string | null | undefined;
    contextWindow?: number | null | undefined;
    maxTokens?: number | null | undefined;
    creditMultiplier?: number | null | undefined;
  } & Dict)[], Schemastery.ObjectT<NoInfer<{
    id: z<string, string, "defined">;
    name: z<string, string, "defined">;
    modelItemKey: z<string, string, "defined">;
    contextWindow: z<number, number, "defined">;
    maxTokens: z<number, number, "defined">;
    creditMultiplier: z<number, number, "plain">;
  }>>[], "defined">;
  enabledModelIds: z<string[], string[], "defined">;
  imageModelIds: z<string[], string[], "defined">;
  imageSelectionExplicit: z<boolean, boolean, "defined">;
  offModelIds: z<string[], string[], "defined">;
  contextBudgets: z<Dict<number, string>, Dict<number, string>, "defined">;
  defaultThinkingEfforts: z<Dict<string, string>, Dict<string, string>, "defined">;
  pool: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    memberAccountIds: z<string[], string[], "defined">;
    orderAccountIds: z<string[], string[], "defined">;
    targetModelId: z<string, string, "defined">;
    creditFloor: z<number, number, "defined">;
    probeInputTokens: z<number, number, "defined">;
    autoRefreshMultipliers: z<boolean, boolean, "defined">;
    multiplierRefreshHours: z<number, number, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    memberAccountIds: z<string[], string[], "defined">;
    orderAccountIds: z<string[], string[], "defined">;
    targetModelId: z<string, string, "defined">;
    creditFloor: z<number, number, "defined">;
    probeInputTokens: z<number, number, "defined">;
    autoRefreshMultipliers: z<boolean, boolean, "defined">;
    multiplierRefreshHours: z<number, number, "defined">;
  }>>, "defined">;
  imageToolEnabled: z<boolean, boolean, "defined">;
  webSearch: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    agentic: z<boolean, boolean, "defined">;
    maxContentChars: z<number, number, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    agentic: z<boolean, boolean, "defined">;
    maxContentChars: z<number, number, "defined">;
  }>>, "defined">;
  sidebarPanel: z<boolean, boolean, "defined">;
  creditPosition: z<"composer" | "stats", "composer" | "stats", "defined">;
  showCreditsInMainUi: z<boolean, boolean, "defined">;
  pollIntervalMs: z<number, number, "defined">;
  autoRefreshMultipliers: z<boolean, boolean, "defined">;
  multiplierRefreshHours: z<number, number, "defined">;
  dropForeignThinking: z<boolean, boolean, "defined">;
  dropAllThinking: z<boolean, boolean, "defined">;
  sessionConversationId: z<boolean, boolean, "defined">;
  localProxy: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    host: z<string, string, "defined">;
    port: z<number, number, "defined">;
    allowLan: z<boolean, boolean, "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    host: z<string, string, "defined">;
    port: z<number, number, "defined">;
    allowLan: z<boolean, boolean, "defined">;
  }>>, "defined">;
  trustedHosts: z<string[], string[], "defined">;
}>>, "plain">;
/**
 * Shared core data structures. Pure TypeScript only — no Node runtime imports,
 * so both the Host side and the browser client can consume this module.
 */
type DoubaoCredentialSource = 'web' | 'desktop' | 'import';
interface DoubaoBrowserFingerprint {
  userAgent: string;
  referer: string;
  secChUa?: string;
  query: Record<string, string>;
}
interface DoubaoCredential {
  accountId: string;
  uid: string;
  nickname?: string;
  source: DoubaoCredentialSource;
  cookies: Record<string, string>;
  cookieHeader: string;
  fingerprint?: DoubaoBrowserFingerprint;
  issuedAtMs: number;
  expiresAtMs?: number;
  lastRefreshAtMs?: number;
  provenance: string;
}
/** Sanitized front-end account view — MUST NOT contain cookies or tokens. */
interface DoubaoAccountSummary {
  accountId: string;
  uid: string;
  nickname?: string;
  source: DoubaoCredentialSource;
  active: boolean;
  issuedAtMs: number;
  expiresAtMs?: number;
  lastRefreshAtMs?: number;
}
type DoubaoQuotaWindowType = '5h' | '7d' | 'package' | 'monthly' | 'other';
interface DoubaoQuotaWindow {
  windowType: DoubaoQuotaWindowType;
  total: number;
  used: number;
  usedPercent: number;
  remainingPercent: number;
  startTimeMs?: number;
  endTimeMs?: number;
  unlimited: boolean;
  exemption: boolean;
}
interface DoubaoQuotaSummary {
  hasActiveSubscription: boolean;
  planName?: string;
  windows: DoubaoQuotaWindow[];
  fetchedAtMs: number;
  exhausted: boolean;
  nextResetAtMs?: number;
}
interface DoubaoReasoning {
  supportedEfforts: string[];
  defaultEffort?: string;
  canDisableThinking?: boolean;
  refusesOff?: boolean;
}
interface DoubaoModelInfo {
  id: string;
  name: string;
  modelItemKey: string;
  modeId?: string;
  agentMode?: string;
  conversationMode?: string;
  contextWindow: number;
  maxTokens: number;
  creditMultiplier?: number;
  rateLabel?: string;
  multimodal?: boolean;
  supportsImages?: boolean;
  supportsToolCall?: boolean;
  reasoning?: DoubaoReasoning;
}
type UpstreamErrorKind = 'quota_exhausted' | 'rate_limit' | 'risk_challenge' | 'session_dead' | 'client' | 'content_moderation' | 'model_unavailable' | 'transport' | 'server';
interface DoubaoPoolPreferences {
  enabled: boolean;
  memberAccountIds: string[];
  orderAccountIds: string[];
  targetModelId: string;
  creditFloor: number;
  probeInputTokens: number;
  autoRefreshMultipliers: boolean;
  multiplierRefreshHours: number;
}
interface DoubaoPoolProbeRecord {
  accountId: string;
  modelId: string;
  usable: boolean;
  status: number;
  kind?: UpstreamErrorKind;
  message?: string;
  checkedAtMs: number;
  cooldownUntilMs?: number;
  ttftMs?: number;
  tps?: number;
}
/** Sanitized DTO consumed by the /usage route and both UI surfaces. */
interface DoubaoUsageView {
  provider: string;
  hasActiveSubscription: boolean;
  planName?: string;
  windows: DoubaoQuotaWindow[];
  exhausted: boolean;
  nextResetAtMs?: number;
  fetchedAtMs: number;
  accounts: DoubaoAccountSummary[];
  activeAccountId?: string;
}
/** Sanitized web status DTO — no credential material ever crosses this boundary. */
interface DoubaoWebStatus {
  installed: boolean;
  loggedIn: boolean;
  accountCount: number;
  activeAccountId?: string;
  poolEnabled: boolean;
  message?: string;
}
interface CooldownInput {
  kind: UpstreamErrorKind;
  retryAfterMs?: number;
  nextResetAtMs?: number;
  nowMs?: number;
  message?: string;
  /** Quota reset time in unix seconds (preferred over nextResetAtMs). */
  resetsAt?: number;
  /** Upstream error code, numeric or string form. */
  code?: string | number;
  /** Explicit risk-challenge flag. */
  isChallenge?: boolean;
  /** Risk decision flag from upstream. */
  decision?: boolean;
}
/**
 * Account cooldown in milliseconds by upstream error kind.
 * Non-account-blocking kinds return 0.
 */
declare function cooldownOf(input: CooldownInput): number;
/**
 * Detect a risk/slider challenge from an upstream code or error body.
 * Pure: no I/O, no clock access.
 */
declare function isChallengeError(code: string | number | undefined, body?: unknown): boolean;
/** Map an upstream error code to its kind (best-effort, message-based fallback). */
declare function upstreamErrorKindOf(status: number, body: unknown): UpstreamErrorKind;
interface PoolMember {
  account: DoubaoCredential;
  /** Remaining quota percentage (0–100), when known. */
  remainingPercent?: number;
  /** Earliest known quota reset, epoch ms. */
  nextResetAtMs?: number;
  probe?: DoubaoPoolProbeRecord;
}
interface RankedMember extends PoolMember {
  excludedBy?: 'not-member' | 'cooldown' | 'session-dead' | 'below-credit-floor';
}
interface RankPoolInput {
  members: PoolMember[];
  preferences: Partial<DoubaoPoolPreferences>;
  nowMs?: number;
}
/**
 * Pure ranking: opt-in members only; exclude cooling-down / dead / below-floor
 * accounts; manual order first, then soonest reset, higher remaining quota,
 * freshest credential.
 */
declare function rankPool(input: RankPoolInput): RankedMember[];
/** Select the first usable account from a ranked pool. */
declare function pickFromRanked(rows: RankedMember[]): DoubaoCredential | undefined;
interface ProbeTarget {
  accountId: string;
}
interface ProbeDeps {
  credentialFor(accountId: string): Promise<DoubaoCredential | undefined>;
  probe(credential: DoubaoCredential, modelId: string): Promise<DoubaoPoolProbeRecord>;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onRow?: (row: DoubaoPoolProbeRecord) => void;
}
/**
 * Probe every target serially (never parallel — a whole-pool burst is the
 * fastest way to trip the upstream volume limit). Never throws: one dead
 * account becomes a row and the batch continues.
 */
declare function testAllAccounts(targets: ProbeTarget[], modelId: string, deps: ProbeDeps): Promise<DoubaoPoolProbeRecord[]>;
/** Default pool-probe file: `<DSH_HOME>/.doubao-pool.json`. */
declare function defaultPoolProbesPath(): string;
interface AccountPoolStoreOptions {
  path?: string;
}
declare class AccountPoolStore {
  private readonly path;
  private cache?;
  constructor(options?: AccountPoolStoreOptions);
  private read;
  readAll(): Promise<Record<string, DoubaoPoolProbeRecord>>;
  writeAll(probes: Record<string, DoubaoPoolProbeRecord>): Promise<void>;
  mergeProbe(record: DoubaoPoolProbeRecord): Promise<void>;
  remove(accountId: string): Promise<void>;
  /**
   * Clear cooldownUntilMs from one probe record (when accountId is given) or
   * from every probe record. Returns how many records were actually changed.
   */
  clearCooldown(accountId?: string): Promise<number>;
  private persist;
}
/** Convenience free functions matching the module's public contract. */
declare function readPoolProbes(path?: string): Promise<Record<string, DoubaoPoolProbeRecord>>;
declare function writePoolProbes(probes: Record<string, DoubaoPoolProbeRecord>, path?: string): Promise<void>;
declare function mergePoolProbe(record: DoubaoPoolProbeRecord, path?: string): Promise<void>;
/** The identity stamped on every pi-ai model (distinct from the route id). */
declare const DOUBAO_MODEL_IDENTITY = "doubao";
/** Marker the host uses for assistant turns produced by a foreign provider. */
declare const HOST_FOREIGN_API = "dsh-foreign";
/** Provider ids whose assistant turns this bundle owns. */
declare const DOUBAO_OWNED_ROUTES: string[];
/** Fallback prompt when no system message exists (a placeholder beats a 400). */
declare const DOUBAO_FALLBACK_SYSTEM_PROMPT = "You are a helpful assistant.";
/** Default reasoning tier for models with no declared tier. */
declare const DOUBAO_DEFAULT_EFFORT = "high";
/** No per-token pricing is knowable for a subscription quota. */
declare const NO_COST: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};
/**
 * Image budgets that satisfy BOTH the DSH 0.2.x and 0.3.x field names at once.
 * The caps are intentionally high: their job is to keep image-heavy sessions
 * from being dropped before the host's own image offload policy applies.
 */
declare const REQUEST_IMAGE_BUDGETS: {
  maxRequestImages: number;
  imageOffloadCountQuantum: number;
  maxRequestImageBytes: number;
  requestImagePixelBudget: number;
  requestImageMaxBytes: number;
  maxImageBytes: number;
  requestImageBudgetCount: number;
};
/**
 * Inert pi-ai auth plane. The Doubao route authenticates only through the shim
 * shared secret returned by `resolveApiKey`, so every ambient credential
 * question answers "nothing stored, nothing set".
 */
declare const INERT_AUTH: {
  credentials: {
    read(): Promise<undefined>;
    list(): Promise<never[]>;
    modify(): Promise<never>;
    delete(): Promise<undefined>;
  };
  authContext: {
    env(): Promise<undefined>;
    fileExists(): Promise<boolean>;
  };
};
/** pi-ai input modalities: images only when the model advertises them. */
declare function doubaoModelInput(info: DoubaoModelInfo): string[];
/** Display name with the upstream credit multiplier, as the selector renders it. */
declare function doubaoDisplayName(info: DoubaoModelInfo): string;
/** Badge rendered next to a model in the host model selector. */
interface DoubaoModelBadge {
  text: string | {
    en: string;
    zh: string;
  };
  tone: 'free' | 'promo';
}
/** Resolve a selector badge for free or promotional models. */
declare function resolveDoubaoModelBadge(info: DoubaoModelInfo): DoubaoModelBadge | undefined;
/** Map only the thinking levels the model actually advertises. */
declare function doubaoThinkingLevelMap(info: DoubaoModelInfo): Record<string, string | null> | undefined;
/** Build one pi-ai model descriptor pointing at the loopback shim. */
declare function toPiModel(info: DoubaoModelInfo, baseUrl: string, options?: {
  identity?: string;
  midConvoSystemMessages?: boolean;
  sessionAffinity?: boolean;
}): Record<string, unknown>;
type AnyRecord = Record<string, unknown>;
/**
 * Rewrite a 0.87-shaped transcript into the flat 0.85 shape. Idempotent: a
 * context that already has `systemPrompt` is returned byte-for-byte.
 */
declare function adaptLegacyPiAiContext<T>(context: T): T;
/**
 * Fold a raw context into the normalized transcript pi-ai 1.x consumes: a
 * leading system message carrying both the prompt and `toolsAdded`. Idempotent.
 */
declare function foldModernContext<T>(context: T): T;
/**
 * Rewrite historical assistant turns so their identity matches this adapter.
 * pi-ai only replays a `thinking` block when provider/api/model all match.
 */
declare function alignAssistantIdentities<T>(context: T, identity?: string, ownedRoutes?: string[]): T;
interface BlockHit {
  messageIndex: number;
  blockIndex: number;
}
interface ThinkingRepairOptions {
  dropForeignThinking?: boolean;
  dropAllThinking?: boolean;
  onForeignThinking?: (blocks: BlockHit[]) => void;
}
/** Pick and apply the transcript repair. `dropAll` takes precedence. */
declare function applyTranscriptRepair<T>(context: T, repair: ThinkingRepairOptions | undefined, identity?: string, requestModelId?: string): T;
/** The full prepare pipeline used by the api wrapper. */
declare function prepareContext<T>(context: T, generation: 'legacy' | 'modern', repair: ThinkingRepairOptions | undefined, options?: {
  identity?: string;
  requestModelId?: string;
}): T;
/** Stamp the process-local correlation id on the loopback request. */
declare function withCreditHeader(api: AnyRecord): AnyRecord;
/** Wrap an api so both stream entry points receive a generation-compatible context. */
declare function withLegacyContext(api: AnyRecord, generation: 'legacy' | 'modern', repair: ThinkingRepairOptions | undefined): AnyRecord;
/** Minimal shim surface the adapter needs. */
interface DoubaoAdapterShim {
  baseUrl(): string;
  token(): string;
}
/** Minimal catalog surface the adapter needs. */
interface DoubaoAdapterCatalog {
  current(): DoubaoModelInfo[];
}
/** Runtime-provided pi-ai constructors (never statically imported). */
interface DoubaoAdapterRuntime {
  createProvider(input: AnyRecord): AnyRecord;
  openAICompletionsApi(): AnyRecord;
  PiAiAdapter: new (options: AnyRecord, ...rest: unknown[]) => AnyRecord;
}
interface DoubaoAdapterDeps {
  shim: DoubaoAdapterShim;
  catalog: DoubaoAdapterCatalog;
  /** Supplied by Stage 3, which resolves the optional pi-ai peer at runtime. */
  runtime: DoubaoAdapterRuntime;
  provider?: string;
  displayName?: string;
  modelIdentity?: string;
  generation?: 'legacy' | 'modern';
  sessionConversationId?: () => boolean;
  dropForeignThinking?: () => boolean;
  dropAllThinking?: () => boolean;
  onForeignThinking?: (blocks: BlockHit[]) => void;
}
interface DoubaoAdapterHandle {
  adapter: AnyRecord;
  invalidate(): void;
  listModels(): AnyRecord[];
  resolveModelBadge(modelId: string): DoubaoModelBadge | undefined;
}
/**
 * Assemble the adapter. Model descriptors are rebuilt on every read so the
 * shim's ephemeral port applies from the first snapshot after startup.
 */
declare function createDoubaoAdapter(deps: DoubaoAdapterDeps): DoubaoAdapterHandle;
/** Cookies that actually authenticate an upstream request. */
declare const CORE_AUTH_COOKIES: readonly ["sessionid", "sessionid_ss", "sid_tt", "uid_tt"];
/** Full set expected from a browser sign-in; the first four are the hard core. */
declare const REQUIRED_COOKIES: readonly ["sessionid", "sessionid_ss", "sid_tt", "uid_tt", "sid_guard", "ttwid", "odin_tt", "passport_csrf_token", "s_v_web_id"];
declare class DoubaoNotSignedInError extends Error {
  readonly code = "DOUBAO_NOT_SIGNED_IN";
  constructor(message?: string);
}
/** Actionable Chinese messages for every credential-vault failure class. */
declare const VAULT_ERROR_MESSAGES: {
  readonly credentialNotFound: "本地保管库中未找到该账号凭据，请在 设置 → 豆包 重新扫码或粘贴 Cookie 登录";
  readonly credentialDecryptFailed: "凭据解密失败（可能是换机或系统凭据已失效），请移除该账号后重新登录";
  readonly credentialCorrupt: "凭据文件已损坏，请移除该账号后重新登录";
  readonly credentialMissingCookies: "凭据缺少必要登录 Cookie，请重新登录";
  readonly cookieHeaderInvalid: "未识别到有效的登录 Cookie：请粘贴包含 sessionid 或 sid_guard 的 Cookie 请求头";
};
type DoubaoVaultErrorCode = 'CREDENTIAL_NOT_FOUND' | 'CREDENTIAL_DECRYPT_FAILED' | 'CREDENTIAL_CORRUPT' | 'CREDENTIAL_MISSING_COOKIES' | 'COOKIE_HEADER_INVALID';
/** Classified vault failure whose `message` is safe, actionable Chinese copy. */
declare class DoubaoVaultError extends Error {
  readonly code: DoubaoVaultErrorCode;
  readonly accountId?: string;
  constructor(code: DoubaoVaultErrorCode, message: string, options?: {
    accountId?: string;
    cause?: unknown;
  });
}
/** Sealing pluggable so unit tests never need the Windows DPAPI. */
interface CredentialCipher {
  protect(plaintext: string): string | Promise<string>;
  unprotect(payload: string): string | Promise<string>;
}
/** Opaque, stable, non-reversible account id derived from a uid or seed. */
declare function doubaoAccountId(uidOrSeed: string): string;
/** Whether a cookie map carries at least one critical login cookie (`sessionid` / `sid_guard`). */
declare function hasLoginCookies(map: Record<string, string>): boolean;
/**
 * Parse a browser-DevTools `Cookie:` header into a name→value map.
 *
 * Tolerates a leading `Cookie:` prefix, surrounding quotes and CR/LF. Throws a
 * readable DoubaoVaultError unless the header yields a non-empty `sessionid`
 * or `sid_guard` — the two critical login cookies.
 */
declare function parseCookieHeader(raw: string): Record<string, string>;
/**
 * Lenient name→value parse without login-cookie validation.
 *
 * For progressive cookie collection (OAuth polling, CDP cookie reads) where an
 * empty or partial jar is expected before the user finishes signing in.
 */
declare function parseCookiePairs(raw: string): Record<string, string>;
/** Serialize a name→value map into a `Cookie` request header. */
declare function formatCookieHeader(map: Record<string, string>): string;
/**
 * Absolute expiry (epoch ms) encoded in a `sid_guard` cookie.
 *
 * Shape observed on the web gateway: `<session>|<issuedSeconds>|<ttlSeconds>|…`.
 * Some variants carry a leading `key=`; both are tolerated. Returns undefined
 * for anything that cannot be trusted rather than guessing.
 */
declare function parseSidGuardExpiry(sidGuard?: string): number | undefined;
/** Whether a cookie map carries the four hard auth cookies. */
declare function hasCoreAuthCookies(map: Record<string, string>): boolean;
/** The plugin-owned vault root: `<DSH_HOME>/.doubao-vault/`. */
declare function defaultVaultDir(): string;
/** CurrentUser DPAPI, driven through PowerShell without shell interpolation. */
declare function createDpapiCipher(): CredentialCipher;
/** Reversible base64 cipher for unit tests and non-Windows hosts. */
declare function createInMemoryCipher(): CredentialCipher;
interface DoubaoCredentialStoreOptions {
  vaultDir?: string;
  cipher?: CredentialCipher;
  now?: () => number;
  activeAccountId?: string;
}
declare class DoubaoCredentialStore {
  private readonly vaultDir;
  private readonly explicitVaultDir;
  private readonly cipher;
  private readonly now;
  private selected?;
  private override?;
  private readonly renewals;
  private cache?;
  constructor(options?: DoubaoCredentialStoreOptions);
  private get indexFile();
  private fileFor;
  private readIndex;
  private writeIndex;
  private effectiveSelected;
  accounts(): Promise<DoubaoAccountSummary[]>;
  selectAccount(accountId?: string): void;
  selectedAccountId(): string | undefined;
  /** Borrow an account for one request without touching the persisted choice. */
  setActiveOverride(accountId?: string): void;
  resolve(): Promise<DoubaoCredential>;
  /**
   * Strictly load one stored credential, classifying each failure with an
   * actionable Chinese message: missing file (ENOENT), DPAPI/cipher failure,
   * corrupt JSON, or missing critical login cookies (`sessionid` / `sid_guard`).
   */
  requireCredential(accountId: string): Promise<DoubaoCredential>;
  /** Lenient variant for best-effort paths; `requireCredential` exposes the readable failure. */
  credentialFor(accountId: string): Promise<DoubaoCredential | undefined>;
  /**
   * Read-through under a per-account serial lock. An optional `renew` hook may
   * return fresh Set-Cookie values for a near-expiry credential; the lock makes
   * concurrent callers share one renewal instead of stampeding the upstream.
   */
  credentialForUse(accountId: string): Promise<DoubaoCredential | undefined>;
  /** Register/replace the optional renewal hook for one account. */
  setRenewer(accountId: string, renew?: (credential: DoubaoCredential) => Promise<string[] | undefined> | string[] | undefined): void;
  saveCredential(credential: DoubaoCredential): Promise<DoubaoAccountSummary>;
  /** Persist profile fields (nickname / expiry) fetched from the account endpoint. */
  updateProfile(accountId: string, profile: {
    uid?: string;
    nickname?: string;
    expiresAtMs?: number;
  }): Promise<DoubaoAccountSummary | undefined>;
  /** Merge upstream Set-Cookie values into the sealed credential atomically. */
  applySetCookies(accountId: string, setCookies: string[]): Promise<void>;
  removeAccount(accountId: string): Promise<boolean>;
  /**
   * Remove ONLY this plugin's vault contents. Never touches any path outside
   * `<vaultDir>`; the guard refuses a directory not named `.doubao-vault`.
   */
  logout(): Promise<{
    removed: string[];
  }>;
  status(): Promise<{
    loggedIn: boolean;
    accountCount: number;
    activeAccountId?: string;
    vaultDir: string;
  }>;
}
/** pi-ai thinking tiers, in DSH order (`off` is handled separately). */
declare const THINKING_LEVELS: readonly ["minimal", "low", "medium", "high", "xhigh", "max"];
/** Models whose thinking cannot be disabled by the user's `off` selection. */
declare const REFUSES_OFF_MODEL_IDS: readonly string[];
/**
 * Static fallback roster, mirroring the live web model menu captured on
 * 2026-12-15 (21 real models). Used only until a live `_ROUTER_DATA` read
 * succeeds; `creditMultiplier`/`rateLabel` are refreshed from the live answer.
 * `id` is the upstream `model_item_key`, so a chat request always names the
 * exact model the web client would send.
 */
declare const FALLBACK_DOUBAO_MODELS: DoubaoModelInfo[];
declare function fallbackModelsFor(): DoubaoModelInfo[];
/**
 * The live roster, with saved-only models appended. Live order is preserved;
 * live wins on every shared id.
 */
declare function mergeRoster(saved: DoubaoModelInfo[], live: DoubaoModelInfo[]): DoubaoModelInfo[];
/** The roster served by an upstream read: live-first, saved rows kept. */
declare function resolveRoster(saved: DoubaoModelInfo[], live: DoubaoModelInfo[]): DoubaoModelInfo[];
/** Fingerprint of the fields that matter, for write-decision identity checks. */
declare function catalogFingerprint(models: DoubaoModelInfo[]): string;
/** The saved directory repaired against the live roster. Selection untouched. */
declare function repairedCatalog(saved: DoubaoModelInfo[], live: DoubaoModelInfo[]): DoubaoModelInfo[];
/**
 * Overlay ONLY price fields onto saved rows. Never adds or removes a row,
 * never touches a user selection, and keeps the saved rate when the live row
 * has no price (an absent price is not a price of zero).
 */
declare function withLiveMultipliers(saved: DoubaoModelInfo[], live: DoubaoModelInfo[]): DoubaoModelInfo[];
/**
 * Apply the user's enabled-id selection and per-model context budgets. An
 * empty `enabledIds` means "no explicit selection — expose the whole roster".
 */
declare function deriveCatalog(roster: DoubaoModelInfo[], enabledIds: Iterable<string>, contextBudgets: Record<string, number>): DoubaoModelInfo[];
/** Stamp image capability from the saved image-id selection. */
declare function withImageSelection(models: DoubaoModelInfo[], imageIds: Iterable<string>): DoubaoModelInfo[];
/** Resolve which model ids are image-capable: explicit selection wins. */
declare function effectiveImageIds(savedImageIds: string[], explicit: boolean, roster: DoubaoModelInfo[]): string[];
/** Stamp effective thinking-off state. `REFUSES_OFF_MODEL_IDS` always wins. */
declare function withEffectiveOff(models: DoubaoModelInfo[], offIds: Iterable<string>): DoubaoModelInfo[];
/** The one tier a model dispatches at when the caller names none. */
declare function defaultEffortFor(model: DoubaoModelInfo, savedEfforts?: Record<string, string>): string | undefined;
type CatalogOrigin = 'fallback' | 'saved' | 'derived' | 'upstream';
/** Cache lifetimes for the upstream catalog read. */
declare const CATALOG_SUCCESS_TTL_MS = 60000;
declare const CATALOG_FAILURE_TTL_MS: number;
/**
 * Single-flight, TTL-cached upstream fetch. Concurrent callers share one
 * in-flight promise; a success is cached for 60s, a failure for 10m so a
 * failing upstream is never hammered by repeated refreshes.
 */
declare class CatalogSingleFlight {
  private readonly fetchImpl;
  private cache;
  private inFlight;
  constructor(fetchImpl: () => Promise<DoubaoModelInfo[]>);
  /** Number of upstream calls actually issued (exposed for tests). */
  calls: number;
  get(nowMs?: number): DoubaoModelInfo[] | undefined;
  /** Whether an unexpired cache entry exists (including a cached failure). */
  private hasFreshCache;
  run(nowMs?: number): Promise<DoubaoModelInfo[] | undefined>;
  invalidate(): void;
}
declare class DoubaoCatalog {
  private models;
  private currentOrigin;
  private degradation;
  private usableFlag;
  constructor(initial?: DoubaoModelInfo[], origin?: CatalogOrigin);
  /** The roster currently served. */
  current(): DoubaoModelInfo[];
  get origin(): CatalogOrigin;
  get degraded(): string | undefined;
  /** Whether any live account has made this catalog usable. */
  setUsable(hasAccount: boolean): void;
  get usable(): boolean;
  /** Whether a fresh upstream (not fallback/saved) roster has been loaded. */
  hasLiveRoster(): boolean;
  /** Replace the roster. `degraded` records why an upstream read fell back. */
  set(models: DoubaoModelInfo[], origin: CatalogOrigin, degraded?: string): void;
  /** Refresh only the price fields of existing rows (no add/remove). */
  applyLiveMultipliers(live: DoubaoModelInfo[]): boolean;
  /** Whether the saved roster is byte-identical to the static fallback. */
  isFallbackSnapshot(saved?: DoubaoModelInfo[]): boolean;
  /**
   * Additive live-roster update: live wins, baseline models are never dropped.
   * Used by the SSR `/chat` menu path where a sparse menu must not shrink the
   * served catalog.
   */
  unionBaseline(live: DoubaoModelInfo[], origin?: CatalogOrigin): void;
}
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
declare const TOOL_CALL_OPEN = "<<<DSH_TOOL_CALL>>>";
declare const TOOL_CALL_CLOSE = "<<<END_DSH_TOOL_CALL>>>";
/** Character budget for rendering tool schemas. */
declare const TOOL_PROMPT_BUDGET = 80000;
interface ToolDefinitionLike {
  type?: string;
  name?: string;
  description?: string;
  function?: {
    name?: string;
    description?: string;
    parameters?: unknown;
  };
  parameters?: unknown;
}
/** Options that tune the tool protocol rendered into the system prompt. */
interface ToolPromptOptions {
  /** 'none' suppresses the tool-call instruction entirely. */
  toolChoice?: unknown;
  /** When true, the model may emit more than one call in a single response. */
  parallelToolCalls?: boolean;
}
/**
 * Render OpenAI-style tool definitions into a compact, explicit contract for
 * the system prompt. Built-in tools keep their full schema; oversized MCP
 * schemas are reduced to name + description + top-level parameter names under
 * the shared budget.
 */
declare function buildToolSystemPrompt(tools: ToolDefinitionLike[], options?: ToolPromptOptions): string;
interface IgnoredSpan {
  start: number;
  end: number;
  open: boolean;
}
/**
 * Single-pass scan of markdown code fences (```` ``` ```` / `~~~`) and inline
 * backtick spans. Open spans run to end-of-text (a closer may still be in
 * flight). Semantics mirror the reference: fences only count at line start.
 */
declare function ignoredSpans(text: string): IgnoredSpan[];
/** True when `a` and `b` differ by at most one edit (insert/delete/substitute). */
declare function withinOneEdit(a: string, b: string): boolean;
declare function nearMissNameFor(written: string, declaredNames: Set<string>): string | undefined;
interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}
interface ToolRecoveryChunk {
  /** Plain text to append to `delta.content`. */
  content?: string;
  /** Structured calls to append to `delta.tool_calls`. */
  tool_calls?: ToolCall[];
  /** Set when at least one tool call was emitted; caller sets `finish_reason: 'tool_calls'`. */
  hasToolCalls?: boolean;
}
/**
 * Incremental consumer for tool-marker text. Feed chunks with `push`, drain
 * emitted output with `drain`, then `finish`. Only fully closed, declared
 * tool blocks become calls; everything else is plain content.
 */
declare class ToolRecoveryStream {
  private readonly declaredNames;
  private pending;
  private out;
  private counter;
  constructor(declaredNames: Iterable<string>);
  private declared;
  /** Feed a new text fragment. */
  push(fragment: string): void;
  /** Drain accumulated output chunks (idempotent between pushes). */
  drain(): ToolRecoveryChunk[];
  /** Flush any remaining plain text at end of stream. */
  finish(): ToolRecoveryChunk[];
  private consume;
}
/** Convenience: recover all tool calls and plain text from a complete string. */
declare function recoverTools(text: string, declaredNames: Iterable<string>): ToolRecoveryChunk[];
/**
 * Extract zero or more OpenAI-style `{"content":"...","tool_calls":[{"name":"...","arguments":{}}]}` blocks from `text`,
 * supporting three variants:
 *   a) bare JSON (possibly with leading/trailing prose, code fences, or adjacent markers);
 *   b) `<<<DSH_TOOL_CALL>>>...<<<END_DSH_TOOL_CALL>>>` markers spanning possibly multiple lines;
 *   c) any such block with extra text before/after it that must be preserved.
 * In all cases:
 *   - Markdown fences ``` or ```json are stripped from the extracted JSON;
 *   - If a block has surrounding non-JSON text (before the opening brace or after the closing brace),
 *     that surrounding text is discarded and only the complete JSON object is returned;
 *   - If a JSON block is truncated/malformed (e.g. missing `}` or missing `name`), it is silently skipped;
 *   - If `allowedToolNames` is provided, only keep calls whose name appears in that set;
 *   - Returned `arguments` strings are always normalised to valid JSON (stringify an object if needed);
 *   - Each emitted `ToolCall` receives a stable `id: 'call_<idx>'` starting from 1, and
 *     `type: 'function'` is prepended.
 *   - The overall return order follows the left-to-right order of the blocks in `text`.
 */
interface ExtractedToolResponse {
  content: string;
  toolCalls: ToolCall[];
}
/**
 * Extract both optional companion `content` and OpenAI-style `toolCalls` from
 * model text (JSON `{"content":"...","tool_calls":[...]}`, fenced JSON,
 * truncated JSON, bare `{"name":...,"arguments":...}`, or `<<<DSH_TOOL_CALL>>>`).
 */
declare function extractToolResponseFromText(text: string, allowedToolNames?: Iterable<string>): ExtractedToolResponse;
declare function extractToolCallsFromText(text: string, allowedToolNames?: Iterable<string>): ToolCall[];
interface DoubaoImageAttachment {
  type: 'image';
  identifier: string;
  image: {
    uri: string;
    width: number;
    height: number;
    format: string;
  };
  upload_status: 2;
}
/** Doubao's chat assistant id; required in `client_meta.bot_id` on every turn. */
declare const DOUBAO_BOT_ID = "7338286299411103781";
/** Upstream conversation_mode enum (numbers, not the catalog's words). */
declare const DOUBAO_CONVERSATION_MODE: Readonly<Record<string, number>>;
/** Reasoning effort names → Doubao's numeric levels (3 low … 7 max). */
declare const DOUBAO_EFFORT_LEVEL: Readonly<Record<string, number>>;
/** Safe upper bound for one `/chat/completion` JSON body (UTF-8 bytes). */
declare const DOUBAO_CHAT_BODY_LIMIT_BYTES: number;
/** Soft character threshold: older history turns are dropped above this. */
declare const DOUBAO_SAFE_CHARS = 240000;
/** Hard character ceiling: one turn above this is a clear 400 prompt_too_long. */
declare const DOUBAO_MAX_CHARS = 262144;
/** Connect / response-header timeout: fail fast when the server never answers. */
declare const DOUBAO_CONNECT_TIMEOUT_MS = 60000;
/** Idle timeout while reading the stream: reset on every received chunk. */
declare const DOUBAO_STREAM_READ_IDLE_MS = 90000;
/** Upstream endpoints (verbatim, no trailing slash surprises). */
declare const CHAT_ENDPOINT = "https://www.doubao.com/chat/completion";
declare const QUOTA_ENDPOINT = "https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/";
declare const ACCOUNT_ENDPOINT = "https://www.doubao.com/passport/account/info/v2/";
declare const BRIEF_LIST_ENDPOINT = "https://www.doubao.com/alice/slot/action_bar_v3/brief_list";
/** Per-account launch handshake: authoritative source of the real device triple. */
declare const LAUNCH_ENDPOINT = "/alice/user/launch";
/** Read-only check-in campaign detail endpoint (appended to DOUBAO_UPSTREAM_ORIGIN). */
declare const DETAIL_ENDPOINT = "/alice/ug/campaign/v3/detail/";
declare const DOUBAO_UPSTREAM_ORIGIN = "https://www.doubao.com";
/** Launch context is cached per account for 10 minutes. */
declare const LAUNCH_CONTEXT_TTL_MS: number;
/**
 * Desktop identity. `SamanthaDoubao/2.38.14` + `chrome://doubao-chat/` and
 * `aid=582478` belong together; none of these fields may leak into a web
 * request. `device_id` / `web_id` / `tea_uuid` are filled from the credential
 * cookies at request time.
 */
declare const DESKTOP_CLIENT_PARAMS: Readonly<Record<string, string>>;
/** Web-only defaults used when a web credential somehow has no fingerprint. */
declare const WEB_FALLBACK_PARAMS: Readonly<Record<string, string>>;
declare const DESKTOP_USER_AGENT: string;
declare const DESKTOP_REFERER = "chrome://doubao-chat/";
interface DoubaoRequestIdentity {
  /** Complete query parameter set — never merge the other identity's fields. */
  query: Record<string, string>;
  userAgent: string;
  referer: string;
  origin: string;
  secChUa?: string;
  /** Ready-to-spread upstream headers (excluding cookie, added by the caller). */
  headers: Record<string, string>;
}
/**
 * Strip volatile signature fields from a captured web query. The upstream
 * signs them itself in the browser; replaying stale values is harmful.
 */
declare function sanitizeFingerprintQuery(query: Record<string, string>): Record<string, string>;
/**
 * Snapshot from `POST /alice/user/launch`. Web QR-scanned accounts carry only
 * `s_v_web_id`/`ttwid` in their cookie jar (no `device_id`/`web_id`); this is
 * the authoritative source for a REAL device triple. Fetched once per account,
 * cached 10 minutes, single-flight; a failure degrades silently.
 */
interface DoubaoLaunchContext {
  webId?: string;
  ttwid?: string;
  assistantBotId?: string;
  country?: string;
  campaignGroupCode?: string;
}
/**
 * Build the complete request identity for one credential — WITHOUT fabricating
 * any device fingerprint. `fp` comes only from the real `s_v_web_id` cookie or
 * the captured browser fingerprint; the device triple comes from cookies, then
 * the fingerprint query, then a fresh launch context. Missing values are
 * OMITTED, never replaced with a hardcoded id: a fake `verify_<id>` paired with
 * a real `s_v_web_id` is exactly what trips the `710022004` risk challenge.
 */
declare function buildRequestIdentity(credential: DoubaoCredential, launchCtx?: DoubaoLaunchContext): DoubaoRequestIdentity;
/** Encode a request identity's query into a URL suffix. */
declare function buildQueryUrl(identity: DoubaoRequestIdentity): string;
type DoubaoStreamChunk = string | Uint8Array;
type DoubaoFrameStream = AsyncIterable<DoubaoStreamChunk> | Iterable<DoubaoStreamChunk> | ReadableStream<DoubaoStreamChunk>;
interface DoubaoRawFrame {
  id?: string;
  event?: string;
  data?: unknown;
  rawData?: string;
}
type DoubaoStreamEvent = {
  type: 'ack';
  conversationId?: string;
} | {
  type: 'text';
  text: string;
  fallback?: boolean;
} | {
  type: 'reasoning';
  text: string;
} | {
  type: 'image';
  url: string;
} | {
  type: 'usage';
  finishReason?: string;
  contextWindowUsage?: unknown;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  credit?: number;
} | {
  type: 'done';
  brief?: string;
  conversationId?: string;
} | {
  type: 'error';
  kind: UpstreamErrorKind;
  code?: string | number;
  message: string;
  raw?: unknown;
};
/** Split a raw upstream byte stream into parsed `id/event/data` frames. */
declare function parseRawDoubaoFrames(stream: DoubaoFrameStream): AsyncGenerator<DoubaoRawFrame>;
/** Tail overlap de-duplication: strip the prefix of `incoming` already present at the end of `accumulated`. */
declare function dedupeOverlap(accumulated: string, incoming: string): string;
interface DoubaoTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  credit?: number;
}
/**
 * Parse token usage from Doubao's `context_window_usage` extension. The value
 * arrives either as an object or as a JSON string, and the gateway uses several
 * key spellings (`prompt_tokens`/`input_tokens`, `output_tokens`/`completion_tokens`,
 * an optional `prompt_tokens_details.cached_tokens`). Everything else is
 * ignored; a payload with no recognizable counters yields undefined.
 */
declare function parseContextWindowUsage(raw: unknown): DoubaoTokenUsage | undefined;
/**
 * Error classification shared by the client and downstream account pool.
 * Specific business codes win over HTTP status; "rate limit" text alone is
 * NOT enough to outrank `shark_admin` (the two appear together on the slide).
 */
declare function classifyUpstreamError(status: number, bodyOrCode: string | number): UpstreamErrorKind;
/**
 * Parse the upstream frame stream into semantic events. Handles three-line
 * frames, bare SSE, announcements, dual text channels, tail de-duplication,
 * and the `end_type === 3` final-end rule.
 */
declare function parseDoubaoFrames(stream: DoubaoFrameStream): AsyncGenerator<DoubaoStreamEvent>;
/** Extract `window._ROUTER_DATA = {...}` JSON from the chat HTML page. */
declare function parseRouterData(html: string): Record<string, unknown> | undefined;
/** Decode the model menu from a router-data payload (GET /chat/ page). */
declare function parseRouterModels(payload: unknown): DoubaoModelInfo[];
/** Decode `menuConfV2.model_list.item_list` into catalog entries. */
declare function parseModelMenu(payload: unknown): DoubaoModelInfo[];
interface DoubaoChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool' | 'developer';
  content: string;
  /** Tool result name (role === 'tool'), folded into the user text. */
  name?: string;
  tool_call_id?: string;
  /** Legacy assistant tool calls, re-rendered with the text protocol. */
  tool_calls?: Array<{
    function?: {
      name?: string;
      arguments?: unknown;
    };
    name?: string;
    arguments?: unknown;
  }>;
}
interface NormalizedDoubaoMessage {
  role: 'user' | 'assistant';
  text: string;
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
declare function normalizeDoubaoMessages(messages: DoubaoChatMessage[], tools?: unknown[], toolOptions?: ToolPromptOptions): {
  items: NormalizedDoubaoMessage[];
  system: string;
};
/** Map any effort spelling to Doubao's numeric level, honoring model support. */
declare function resolveDoubaoEffort(raw: unknown, model?: DoubaoChatRequest['model']): number;
interface DoubaoChatRequest {
  messages: DoubaoChatMessage[];
  model?: Pick<DoubaoModelInfo, 'id' | 'modelItemKey'> & Partial<DoubaoModelInfo>;
  reasoningEffort?: string;
  maxTokens?: number;
  conversationId?: string;
  /** Nested image attachments produced by `uploadDoubaoImage`. */
  attachments?: DoubaoImageAttachment[];
  /** Attachments belong to an EXISTING conversation: reuse it instead of creating a new one. */
  lastMessageIndex?: number | null;
  /** When tools are present the upstream expects `agent_mode = 2`. */
  tools?: unknown[];
  agentMode?: number;
  /** Set true for deep-thinking requests. */
  deepThinking?: boolean;
  /** Optional tool choice: 'none' | 'required' | 'auto' | any tool name */
  toolChoice?: unknown;
  /** Whether to allow parallel tool calls. */
  parallelToolCalls?: boolean;
  /** Optional skill/plugin overrides used by image and search tools. */
  mentionSkills?: string[];
  [key: string]: unknown;
}
interface DoubaoUpstreamClientOptions {
  /** Injectable fetch for unit tests; defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
  /** Notified when an upstream response rotates the session cookies. */
  onSetCookies?: (accountId: string, cookies: string) => void;
}
declare class DoubaoUpstreamClient {
  private readonly fetchImpl;
  private readonly onSetCookies?;
  /** accountId -> { value, at, inflight } for the launch handshake. */
  private readonly launchCache;
  /** Per-account serial queue for connect + response headers. */
  private readonly handshakeStates;
  /** Last `/chat/completion` connect start per account (for DOUBAO_MIN_GAP_MS). */
  private readonly lastChatConnectAt;
  constructor(options?: DoubaoUpstreamClientOptions);
  private acquireAccountHandshake;
  private releaseAccountHandshake;
  private waitForHandshakeGap;
  /**
   * Resolve (and cache for 10 minutes) the real device context from the
   * per-account `/alice/user/launch` handshake. Concurrent callers for the
   * same account share one in-flight POST; any failure degrades silently to an
   * empty context so chat is never blocked by this enrichment.
   */
  ensureLaunchContext(credential: DoubaoCredential, signal?: AbortSignal): Promise<DoubaoLaunchContext>;
  private headers;
  /** Resolve `uid` (and optionally nickname) from the passport endpoint. */
  fetchAccountProfile(credential: DoubaoCredential, signal?: AbortSignal): Promise<{
    uid: string;
    nickname?: string;
  }>;
  /**
   * Read-only check-in detail query. Issues a pure GET + JSON request and never
   * sends any write request (no POST/PUT/DELETE, no mutation body).
   */
  fetchCheckinDetail(credential: DoubaoCredential, groupCode: string, signal?: AbortSignal): Promise<unknown>;
  /** Raw quota response; normalization lives in `src/quota.ts`. */
  fetchQuota(credential: DoubaoCredential, signal?: AbortSignal): Promise<unknown>;
  /**
   * Fetch the live model menu. A failure here degrades to an empty roster with
   * a reason rather than throwing, so a catalog refresh never breaks the app.
   *
   * Measured upstream: the direct `brief_list` POST answers 710010202 with the
   * legacy body, while the logged-in `/chat/` page embeds the full live menu in
   * `window._ROUTER_DATA` (actionBarBriefList). So try `brief_list` first and
   * fall back to the page payload.
   */
  fetchModels(credential: DoubaoCredential, signal?: AbortSignal): Promise<{
    models: DoubaoModelInfo[];
    degraded?: string;
  }>;
  /** Build the `/chat/completion` JSON body for one request. */
  buildChatBody(request: DoubaoChatRequest, launchCtx?: DoubaoLaunchContext): Record<string, unknown>;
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
  chatStream(credential: DoubaoCredential, request: DoubaoChatRequest, signal?: AbortSignal): AsyncGenerator<DoubaoStreamEvent>;
  /**
   * Low-level IM call for conversation lease bookkeeping (find / delete).
   * Mirrors the desktop client's `request()` on the `/im/*` routes.
   */
  imRequest(credential: DoubaoCredential, path: string, cmd: number, key: string, body: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}
declare const DOUBAO_IMAGE_TOOL_NAME = "doubao_draw_image";
declare const DOUBAO_IMAGE_COOLDOWN_MS = 30000;
interface DoubaoImageToolDeps {
  upstream: DoubaoUpstreamClient;
  /** Resolve the currently active credential (sync or async). */
  credential: () => DoubaoCredential | Promise<DoubaoCredential>;
  /** Ask the caller/pool to rotate away from a failing account. */
  failover?: (failedAccountId: string) => Promise<DoubaoCredential | undefined> | DoubaoCredential | undefined;
}
interface DoubaoImageToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  invoke(args: Record<string, unknown>, signal?: AbortSignal): Promise<DoubaoImageToolResult>;
}
interface DoubaoImageToolResult {
  images: string[];
  accountId: string;
  degraded?: string;
}
/** Raw JSON Schema (hand-written, no zod) for the draw-image tool. */
declare function doubaoImageToolSchema(): Record<string, unknown>;
/** Simple per-account cooldown ledger shared by one tool instance. */
declare class DoubaoImageCooldown {
  private readonly until;
  mark(accountId: string, nowMs?: number): void;
  isCooling(accountId: string, nowMs?: number): boolean;
  clear(accountId: string): void;
}
/**
 * Create the tool definition. Invocation tries the active credential first,
 * then at most one failover account on a retryable upstream error.
 */
declare function createDoubaoImageTool(deps: DoubaoImageToolDeps): DoubaoImageToolDefinition;
/** CDP connection a test can supply without a real browser. */
interface CdpConnection {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, handler: (params: Record<string, unknown>) => void): void;
  close(): void | Promise<void>;
}
interface BrowserLaunchResult {
  process?: ChildProcess | {
    kill(): void;
  };
  cdp: CdpConnection;
}
interface OAuthDependencies {
  /** Create the isolated temp profile dir; defaults to os.tmpdir(). */
  makeTempDir?: (prefix: string) => Promise<string>;
  /** Pick an available localhost debugging port; tests can pin one. */
  freePort?: () => Promise<number>;
  /** Launch the browser with the given args; returns a CDP connection. */
  launchBrowser?: (args: {
    port: number;
    userDataDir: string;
    url: string;
  }) => Promise<BrowserLaunchResult>;
  /** Poll interval for Storage.getCookies. */
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}
interface LoginSession {
  loginId: string;
  userDataDir?: string;
  deadlineMs: number;
  done: boolean;
  cancelled: boolean;
  credential?: DoubaoCredential;
  error?: string;
  process?: BrowserLaunchResult['process'];
  cdp?: CdpConnection;
}
interface OAuthStartOptions extends OAuthDependencies {
  launchBrowser?: OAuthDependencies['launchBrowser'];
  timeoutMs?: number;
}
type OAuthPollResult = {
  done: false;
  status: 'pending';
} | {
  done: true;
  credential: DoubaoCredential;
} | {
  done: true;
  error: string;
};
/** In-process only: a restart discards every pending login. */
declare const sessions: Map<string, LoginSession>;
/**
 * Start a login. Returns immediately; the browser work runs detached and its
 * failures are collected into the session for the next poll.
 */
declare function oauthStart(options?: OAuthStartOptions): Promise<{
  loginId: string;
  status: 'pending';
  expiresIn: number;
  verificationUri: string;
  error?: string;
}>;
/** Keep an ordinary request as fallback, but lock only on a same-origin `aid` request. */
declare function createFingerprintCapture(now: () => number): {
  onRequest: (params: Record<string, unknown>) => void;
  current: () => DoubaoBrowserFingerprint | undefined;
};
/** Poll the outcome once. Never throws for an unknown id. */
declare function oauthPoll(loginId: string): OAuthPollResult;
/** Cancel a pending login and clean up its browser/temp profile. */
declare function cancelLogin(loginId: string): boolean;
/** Standard WHATWG WebSocket surface used by the CDP adapter. */
interface CdpWebSocket {
  addEventListener(type: string, handler: (event: any) => void, options?: {
    once?: boolean;
  }): void;
  removeEventListener?(type: string, handler: (event: any) => void): void;
  send(data: string): void;
  close(): void;
}
/** Bridge a WHATWG WebSocket (Node's built-in or a browser-compatible test double) to CDP. */
declare function connectCdp(ws: CdpWebSocket): Promise<CdpConnection>;
/** Browser executables in preference order, including per-user installs. */
declare function chromiumExecutableCandidates(env?: NodeJS.ProcessEnv): string[];
/** Fixed Chromium arguments for the isolated QR sign-in profile. */
declare function chromiumLaunchArgs(args: {
  port: number;
  userDataDir: string;
  url: string;
}): string[];
/** Default launcher: local Chrome/Edge with a dedicated debugging port. */
declare function launchLocalChromium(args: {
  port: number;
  userDataDir: string;
  url: string;
}): Promise<BrowserLaunchResult>;
/** Five-minute quota TTL, matching the refresh cadence of the account panel. */
declare const QUOTA_TTL_MS = 300000;
/** Map the upstream numeric/enum window type into the normalized vocabulary. */
declare function classifyWindowType(value: unknown): DoubaoQuotaWindowType;
/**
 * Flatten the raw quota response into a `DoubaoQuotaSummary`.
 *
 * `exhausted` is true only when every non-exempt, non-unlimited window is at
 * or over its total. An empty window list means "not exhausted" (unknown is
 * not exhausted). `nextResetAtMs` is the earliest future window end.
 */
declare function normalizeQuotaSummary(raw: unknown, nowMs?: number): DoubaoQuotaSummary;
/** Per-account quota cache with a five-minute TTL. */
declare class DoubaoQuotaCache {
  private readonly ttlMs;
  private readonly entries;
  constructor(ttlMs?: number);
  get(accountId: string, nowMs?: number): DoubaoQuotaSummary | undefined;
  set(accountId: string, summary: DoubaoQuotaSummary, nowMs?: number): void;
  /** Invalidate one account, or every cached account. */
  invalidate(accountId?: string): void;
  get size(): number;
}
/** Hours a user may select for the background multiplier refresh. */
declare const DOUBAO_MULTIPLIER_REFRESH_HOURS: readonly [1, 3, 6, 12, 24];
/** Default cycle when the stored value is absent or unrecognized. */
declare const DOUBAO_MULTIPLIER_REFRESH_DEFAULT_HOURS = 6;
/** Retry ladder after a failed attempt (5m, 15m, 60m). */
declare const MULTIPLIER_REFRESH_BACKOFF_MS: readonly [number, number, number];
interface MultiplierRefreshState {
  lastAttemptAtMs?: number;
  changed?: number;
  degraded?: boolean;
  lastError?: string;
  failures?: number;
  rateLimitedUntilMs?: number;
  paused?: 'signed-out';
}
/** Coerce a stored hour count onto the offered set; unknown values degrade to 6h. */
declare function multiplierRefreshHoursOf(value: unknown): number;
/** The interval in milliseconds for a given (coerced) hour count. */
declare function multiplierRefreshIntervalMs(value: unknown): number;
/** The state before anything has ever run. */
declare function emptyMultiplierRefreshState(): MultiplierRefreshState;
/** Parse an RFC-9110 `Retry-After` (delay-seconds or HTTP-date), else undefined. */
declare function parseRetryAfter(value: string | number | null | undefined, nowMs?: number): number | undefined;
/** Whether a refresh attempt is due now. Never-run is always due. */
declare function isMultiplierRefreshDue(state: MultiplierRefreshState, hours: unknown, nowMs?: number): boolean;
/** How long to wait before the next attempt, with additive jitter. */
declare function nextMultiplierRefreshDelayMs(state: MultiplierRefreshState, hours: unknown, nowMs?: number, random?: () => number): number;
/** Next state after a successful refresh: clears failures and any rate limit. */
declare function multiplierRefreshSucceeded(changed: number, degraded: boolean, nowMs?: number): MultiplierRefreshState;
/** Next state after a failed attempt: advances the backoff ladder. */
declare function multiplierRefreshFailed(state: MultiplierRefreshState, message: string, nowMs?: number, pauseMs?: number): MultiplierRefreshState;
/** Next state when a tick declines to run because nobody is signed in. */
declare function multiplierRefreshPaused(state: MultiplierRefreshState): MultiplierRefreshState;
/** Read the configured refresh hours from pool preferences, coerced safely. */
declare function refreshHoursOf(preferences: Partial<DoubaoPoolPreferences> | undefined): number;
/** Maximum accepted chat-completion request body (20 MiB, matches image budget). */
declare const DOUBAO_REQUEST_BODY_LIMIT: number;
/** Gap before a failover retry, so the upstream's window can breathe. */
declare const DOUBAO_FAILOVER_GAP_MS = 2000;
/** A failure returned by the injected upstream client. */
interface DoubaoChatFailure {
  ok: false;
  kind: UpstreamErrorKind;
  status: number;
  message: string;
}
/** A successful upstream chat call carrying a raw SSE body. */
interface DoubaoChatSuccess {
  ok: true;
  response: {
    body: ReadableStream<Uint8Array> | null;
  };
  usage?: Record<string, unknown>;
}
type DoubaoChatResult = DoubaoChatSuccess | DoubaoChatFailure;
/** Minimal credential store surface the shim needs. */
interface DoubaoShimStore {
  resolve(): Promise<DoubaoCredential>;
  /** The user-selected account, if any (pool preselection may override it at resolve time). */
  selectedAccountId?(): string | undefined;
  credentialForUse?(accountId: string): Promise<DoubaoCredential | undefined>;
}
/** Minimal upstream client surface the shim needs. */
interface DoubaoShimClient {
  chatStream(credential: DoubaoCredential, body: string, signal: AbortSignal): Promise<DoubaoChatResult>;
}
/** Minimal catalog surface the shim needs. */
interface DoubaoShimCatalog {
  current(): DoubaoModelInfo[];
}
/** Failure measurement reported back to the pool after a turn. */
interface DoubaoAccountFailure {
  status: number;
  kind: UpstreamErrorKind;
  message: string;
  modelId?: string;
}
interface DoubaoShimLogger {
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}
/** Everything the shim receives from the Stage-3 assembler. */
interface DoubaoShimDeps {
  store: DoubaoShimStore;
  client: DoubaoShimClient;
  catalog: DoubaoShimCatalog;
  /** Account-pool pre-selection, run before every request. */
  prepareAccount?: (signal: AbortSignal) => Promise<void>;
  /** Pick the next usable account that has not been tried yet. */
  failoverAccount?: (triedAccountIds: string[]) => Promise<DoubaoCredential | undefined>;
  /** Uniform failure measurement sink, called once per failed attempt. */
  onAccountFailure?: (accountId: string, failure: DoubaoAccountFailure) => void;
  /** Called with the credit correlation id and the settled charge. */
  onCredit?: (id: string, credit: number) => void;
  logger?: DoubaoShimLogger;
  /** Override the failover gap (tests set 0). */
  failoverGapMs?: number;
  /** Override the secret (tests inject a deterministic value). */
  secret?: string;
}
/** Handle exposed by the loopback shim. */
interface DoubaoShim {
  ready: Promise<void>;
  baseUrl(): string;
  token(): string;
  /** The core handler, reusable by an optional persistent local proxy. */
  handler(req: IncomingMessage, res: ServerResponse): void;
  close(): Promise<void>;
}
/** Error thrown when a request body exceeds the cap. */
declare class RequestBodyTooLargeError extends Error {
  readonly limitBytes: number;
  constructor(limitBytes: number);
}
/** Whether a Host header names the loopback interface. Absent Host is refused. */
declare function hostIsLoopback(host: string | undefined): boolean;
/** Process-local correlation id handed only to the authenticated shim. */
declare function doubaoCreditRequestId(): string | undefined;
/** Accept a charge only while the owning request is still live. */
declare function recordDoubaoTurnUsage(id: string | undefined, credit: number): void;
/**
 * Wrap an upstream event stream so a settled credit charge is attached to the
 * `usage` event just before the finish event, then the correlation is dropped.
 */
declare function captureDoubaoTurnUsage<T extends {
  type: string;
  usage?: Record<string, unknown>;
}>(stream: () => AsyncIterable<T>): AsyncGenerator<T>;
/**
 * True only for account-level faults. A malformed request (`client`), a
 * moderation refusal, or a model that does not exist is answered identically by
 * every account, so walking the pool would only burn requests.
 */
declare function isFailoverWorthy(kind: UpstreamErrorKind): boolean;
/** Chinese phrase for the in-reply failover notice. */
declare function failoverReasonText(kind: UpstreamErrorKind): string;
/**
 * Streams the upstream SSE body into a clean OpenAI stream: an assistant role
 * head, reasoning/content/tool deltas, a finish chunk, a standalone usage
 * chunk and a `[DONE]` terminator. A Chinese failover notice is injected at the
 * head when the winning account is not the one the request started on.
 */
declare class DoubaoSseWriter {
  private readonly res;
  private readonly id;
  private readonly model;
  private readonly notice?;
  private readonly onCredit?;
  private readonly creditId?;
  private sawToolCalls;
  private finishReason;
  private usage?;
  private wroteHead;
  private wroteContent;
  /** True when the request enabled tools or structured JSON output. */
  private readonly structured;
  /** True when the request declared OpenAI tools (not `tool_choice: 'none'`). */
  private readonly toolsEnabled;
  /** Optional allowlist of declared tool names for text-to-tool_calls recovery. */
  private readonly allowedToolNames?;
  /** Buffered content while deciding whether the reply opens a tool/JSON call. */
  private pending;
  /** State machine for content streaming vs. tool-JSON buffering. */
  private decided;
  /** Bounded tail of content already streamed, scanned again at finish() for trailing tool calls. */
  private streamedTail;
  constructor(options: {
    res: ServerResponse;
    model: string;
    notice?: string;
    onCredit?: (id: string, credit: number) => void;
    creditId?: string;
    /** Enable the first-token tool/JSON buffer. Default off (pure chat streams instantly). */
    structured?: boolean;
    /** Enable text-encoded tool_calls extraction (Doubao emits text, not native tool_calls). */
    toolsEnabled?: boolean;
    /** Declared tool names from the request body. */
    allowedToolNames?: readonly string[];
  });
  private emit;
  /** Emit the assistant role head and the optional failover notice. */
  writeHead(): void;
  /** Feed one upstream data line (with or without `data:` prefix). */
  pushLine(line: string): void;
  /** Set from the request body by the handler before consuming the stream. */
  toolChoiceRequired: boolean;
  /** True when a `required` tool choice produced only malformed calls. */
  private toolRequiredMissing;
  /** Accumulated tool-call fragments in structured mode, keyed by `index`. */
  private readonly toolCallFragments;
  private accumulateToolCalls;
  /** Flush validated tool calls (drop fragments that never gained a name). */
  private flushToolCalls;
  private handleContent;
  /** Keep only the most recent STREAMED_TAIL_LIMIT chars of streamed content. */
  private appendStreamedTail;
  /** Recover a tool-call block that arrived after prose already streamed. */
  private recoverStreamedTail;
  private flushPending;
  /** Consume a raw SSE byte stream, splitting on blank lines. */
  consume(body: ReadableStream<Uint8Array> | null): Promise<void>;
  /** Emit finish, usage and [DONE], then end the response. */
  finish(): void;
  get delivered(): boolean;
}
/** Model id from a chat-completion JSON body. */
declare function modelIdOfBody(raw: string): string;
interface HandlerOptions {
  deps: DoubaoShimDeps;
  secret: string;
}
/** Build the shared request handler used by the shim and the optional proxy. */
declare function createDoubaoShimHandler(options: HandlerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
/** Start the random-port loopback shim. */
declare function createDoubaoShim(deps: DoubaoShimDeps): DoubaoShim;
interface DoubaoLocalProxyOptions {
  enabled?: boolean;
  host?: string;
  port?: number;
}
interface DoubaoLocalProxy {
  ready: Promise<void>;
  baseUrl(): string;
  close(): Promise<void>;
}
/**
 * Expose the same handler on a persistent `host:port` when explicitly enabled.
 * Returns `undefined` when disabled, so a default install opens no extra port.
 */
declare function createOptionalLocalProxy(handler: (req: IncomingMessage, res: ServerResponse) => void, options?: DoubaoLocalProxyOptions): DoubaoLocalProxy | undefined;
interface CheckinDeps {
  /** Path to the plugin's private cache directory (receipts live here). */
  cacheDir: string;
  /** Read-only GET. Injectable for tests; must never POST a write endpoint. */
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  /** Fetch the launch document that carries `ug_campaign_info.campaign_group_code`. */
  fetchLaunch?: (accountKey: string, signal?: AbortSignal) => Promise<unknown>;
  /** Fetch the read-only campaign detail document for a group code. */
  fetchDetail: (groupCode: string, signal?: AbortSignal) => Promise<unknown>;
}
interface DesktopLaunchResult {
  launched: boolean;
  reason?: string;
  path?: string;
}
/**
 * Strictly read-only daily-checkin status. The client can render this badge
 * and ask the host to launch the desktop app; there is deliberately no field
 * for triggering a checkin/claim — that action stays in the user's hands.
 */
interface DoubaoCheckinView {
  outcome: 'done' | 'unclaimed' | 'inactive' | 'ineligible' | 'failed';
  points?: number;
  streak?: number;
  message?: string;
  cached?: boolean;
  desktopAvailable?: boolean;
}
/** Body cap for probe-style routes (model ids, never content). */
declare const DOUBAO_PROBE_BODY_LIMIT = 65536;
/** Body cap for transfer routes that carry a whole account-export file. */
declare const DOUBAO_TRANSFER_BODY_LIMIT = 67108864;
/** Default body cap. */
declare const DOUBAO_JSON_BODY_LIMIT = 65536;
/**
 * Config fields the `__save` route is allowed to write. A closed allow-list —
 * deriving it from the schema would let an unrelated future field quietly widen
 * what the browser can mutate.
 */
declare const WRITABLE_FIELDS: Set<string>;
/** Raised when a JSON body exceeds its route cap. */
declare class JsonBodyTooLargeError extends Error {
  readonly limitBytes: number;
  constructor(limitBytes: number);
}
/** Redact JWT / secret-bearing query strings and cap the length. */
declare function safeMessage(error: unknown): string;
/** A JSON response. */
declare function json(res: ServerResponse, status: number, body: unknown): void;
/** A JSON response that must never be cached (token-bearing exports). */
declare function jsonPrivate(res: ServerResponse, status: number, body: unknown): void;
/**
 * Whether the Host header names this listener. Loopback always passes; a
 * deployer-declared trusted authority passes; otherwise it must equal the
 * socket's local IP (blocks DNS rebinding).
 */
declare function hostMatchesListener(host: string | undefined, localAddress: string | undefined, trustedHosts?: string[] | (() => string[])): boolean;
/** Whether a browser Origin may drive the route. Absent Origin passes. */
declare function originIsLoopback(origin: string | undefined, localAddress?: string, trustedHosts?: string[] | (() => string[])): boolean;
/** Read a bounded JSON object body; over-limit pauses the stream, never destroys it. */
declare function readJsonBodyCapped(req: IncomingMessage, limit?: number): Promise<Record<string, unknown>>;
/** Minimal webServer surface (matches the Host's `webServer.register`). */
interface DoubaoWebServer {
  register(entry: {
    kind: 'exact';
    path: string;
    auth?: string;
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  }): () => void;
}
interface DoubaoStatusContext {
  webServer: DoubaoWebServer;
  effect?: (fn: () => (() => void) | void, label?: string) => () => void;
}
/** All business capabilities the 14 routes dispatch into. */
interface DoubaoStatusDeps {
  trustedHosts?: string[] | (() => string[]);
  /** Build the `/usage` document. `?detail=fast|full` and `?refresh=1` are passed through. */
  usage?: (detail: 'fast' | 'full', refresh?: boolean) => Promise<unknown>;
  /** Build the `/account-credits` document. */
  accountCredits?: () => Promise<unknown>;
  accountsRefresh?: () => Promise<unknown>;
  modelsRefresh?: () => Promise<unknown>;
  multipliersRefresh?: (body: Record<string, unknown>) => Promise<unknown>;
  probe?: (body: Record<string, unknown>) => Promise<unknown>;
  tps?: (body: Record<string, unknown>) => Promise<unknown>;
  /** GET state; POST test/remove/activate. */
  pool?: (action: string, body: Record<string, unknown>) => Promise<unknown>;
  /** Optional cooldown clearer for `POST /pool?action=clear-cooldown`. */
  clearCooldown?: (accountId?: string) => Promise<{
    ok: boolean;
    cleared: number;
  }>;
  /** Read current settings for `__save` GET. */
  readSettings?: () => Promise<unknown> | unknown;
  /** Write one allow-listed field for `__save` POST. */
  mutateSettings?: (field: string, value: unknown) => Promise<unknown> | unknown;
  /** `?action=start|poll|cancel`. */
  oauth?: (action: string, body: Record<string, unknown>) => Promise<unknown>;
  /** `?action=export|preview|import`. */
  transfer?: (action: string, body: Record<string, unknown>) => Promise<unknown>;
  /**
   * Optional paste-Cookie importer. Receives the pre-validated raw Cookie
   * header and must return only a sanitized summary (never echo secrets).
   */
  importCookie?: (rawCookie: string) => Promise<{
    ok: boolean;
    accountId?: string;
    nickname?: string;
    error?: string;
  }>;
  /** Strictly user-triggered verification window; undefined accountId = active account. */
  openVerify?: (accountId?: string) => Promise<{
    opened: boolean;
    reason?: string;
  }>;
  /** Optional read-only checkin state builder. Defaults to the local module. */
  checkin?: () => Promise<DoubaoCheckinView | undefined>;
  /** Optional desktop launcher. Defaults to `launchDoubaoDesktopForCheckin`. */
  launchDesktop?: () => DesktopLaunchResult;
  /** Cache directory for local checkin receipts. */
  checkinCacheDir?: string;
  /** Opaque account key source — MUST return a hash, never plaintext uid. */
  checkinAccountKey?: () => string | undefined;
  /** Read-only launch/detail fetchers, injected by the host for the default builder. */
  checkinFetchLaunch?: CheckinDeps['fetchLaunch'];
  checkinFetchDetail?: CheckinDeps['fetchDetail'];
}
/** Register every status route; returns a single disposer for all of them. */
declare function registerDoubaoStatusRoutes(ctx: DoubaoStatusContext, deps: DoubaoStatusDeps): () => void;
/** Maximum accepted transfer request body (64 MiB). */
declare const TRANSFER_BODY_LIMIT: number;
declare const TRANSFER_FORMAT = "dsh-connect-doubao-transfer";
declare const TRANSFER_VERSION = 1;
interface TransferRecord {
  accountId: string;
  uid: string;
  nickname?: string;
  source: DoubaoCredentialSource;
  cookies: Record<string, string>;
  fingerprint?: DoubaoBrowserFingerprint;
  issuedAtMs: number;
  expiresAtMs?: number;
  lastRefreshAtMs?: number;
  provenance?: string;
}
interface TransferBundle {
  format: typeof TRANSFER_FORMAT;
  version: typeof TRANSFER_VERSION;
  exportedAtMs: number;
  accounts: TransferRecord[];
}
interface TransferPreview {
  accountId: string;
  uid: string;
  nickname?: string;
  source: DoubaoCredentialSource;
  cookieCount: number;
  hasFingerprint: boolean;
  expiresAtMs?: number;
}
interface TransferMergeResult {
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}
/** Project credentials into an exportable, cookie-carrying bundle. */
declare function exportTransferBundle(credentials: DoubaoCredential[], exportedAtMs?: number): TransferBundle;
/** Extract the record array from a parsed value or JSON string. */
declare function parseTransferFile(raw: string | unknown): TransferBundle;
/** Strictly desensitized preview — never returns any cookie value. */
declare function previewTransferFile(raw: string | unknown): TransferPreview[];
/** Deduplicate records by accountId; later records overwrite earlier ones. */
declare function dedupeTransferRecords(records: TransferRecord[]): TransferRecord[];
/** Merge a transfer bundle into the vault, counting new vs overwritten accounts. */
declare function mergeTransferRecords(store: DoubaoCredentialStore, raw: string | unknown): Promise<TransferMergeResult>;
/** Re-export helper: parse a cookie header from an imported flat record. */
declare function cookiesFromHeader(header: string): Record<string, string>;
declare const DOUBAO_SEARCH_PROVIDER_ID = "dsh-connect-doubao-search";
declare const DOUBAO_SEARCH_PROVIDER_TITLE = "Doubao Search";
interface DoubaoSearchRequest {
  query: string;
  maxResults?: number;
  llmProvider?: string;
}
interface DoubaoSearchSource {
  url: string;
  title?: string;
  snippet?: string;
  publishedAt?: string;
}
interface DoubaoSearchResult {
  sources: DoubaoSearchSource[];
  answer?: string;
  truncated?: boolean;
}
interface DoubaoSearchProviderDeps {
  upstream: DoubaoUpstreamClient;
  credential: () => DoubaoCredential | Promise<DoubaoCredential>;
  /** Deep/synthesized search instead of fast snippets. */
  agentic?: () => boolean;
  maxContentChars?: () => number;
}
declare class DoubaoWebSearchError extends Error {
  readonly code: string;
  readonly status?: number | undefined;
  constructor(message: string, code: string, status?: number | undefined);
}
declare function createDoubaoSearchProvider(deps: DoubaoSearchProviderDeps): {
  id: string;
  title: string;
  description: string;
  available(): boolean;
  search(request: DoubaoSearchRequest, signal?: AbortSignal): Promise<DoubaoSearchResult>;
};
interface RestorePlan {
  kind: 'set' | 'unset';
  value?: string;
}
type TakeoverDecision = {
  kind: 'skip';
} | {
  kind: 'takeover';
  restore: RestorePlan;
};
interface SettingsEntryLike {
  user?: Record<string, unknown>;
  base?: Record<string, unknown>;
}
/**
 * Compute the exact value to restore after we stop owning the field. Our own
 * id in the snapshot is treated as ABSENT so a restart+disable unsets instead
 * of re-pinning a now-unregistered provider.
 */
declare function providerRestorePlan(snapshot: SettingsEntryLike | undefined, ownId?: string): RestorePlan;
/** Decide whether a takeover write is needed at all. */
declare function providerTakeoverDecision(entry: SettingsEntryLike | undefined, ownId?: string): TakeoverDecision;
/** Decide whether a persisted restore marker may be applied right now. */
declare function providerRestoreDecision(marker: RestorePlan | undefined, currentValue: string | undefined, ownId?: string): {
  kind: 'skip';
} | {
  kind: 'apply';
  plan: RestorePlan;
};
declare const name = "dsh-connect-doubao";
declare const inject: string[];
/**
 * Whether a request carries tool context that forbids incremental conversation
 * reuse: with tools/tool results the FULL system prompt + history must be sent
 * every turn, otherwise slicing at the last assistant drops the system section
 * and tool_loop loses its instructions mid-run.
 */
declare function hasToolCallContext(tools: unknown, messages: ReadonlyArray<{
  role?: unknown;
  tool_calls?: unknown;
} | null | undefined>): boolean;
/**
 * last_message_index for a reused upstream conversation, derived from the real
 * number of completed upstream turns (each turn = one user + one assistant =
 * 2 messages), never from the OpenAI-side settled prefixCount.
 */
declare function reuseLastMessageIndex(record: {
  upstreamTurnCount?: number;
}): number;
/** Minimal host context surface we consume; kept structural so tests can mock it. */
interface CordisContext {
  llm?: {
    registerAdapter(providers: string[], adapter: unknown): {
      replace(providers: string[]): void;
    } | (() => void);
    registerConfigurableProviders(entries: Array<Record<string, unknown>>): {
      replace(entries: Array<Record<string, unknown>>): void;
    } | (() => void);
    registerModelDiscovery(ns: string, discover: (request: {
      provider?: string;
    }, signal?: AbortSignal) => Promise<Array<Record<string, unknown>>>): unknown;
  };
  settings?: SettingsService;
  logger?: {
    warn?(...args: unknown[]): void;
    error?(...args: unknown[]): void;
    info?(...args: unknown[]): void;
  };
  fiber?: unknown;
  effect?: (fn: () => (() => void) | void) => () => void;
  inject?: (deps: string[], fn: (child: Record<string, any>) => void) => void;
  on?: (event: string, fn: (...args: unknown[]) => void) => void;
  get?: (name: string) => any;
}
interface SettingsDescriptorLike {
  ns: string;
  revision?: number;
  value?: unknown;
  user?: unknown;
  base?: unknown;
}
interface SettingsService {
  configure?(presentation: {
    auto?: boolean;
  }, owner?: unknown): () => void;
  describe?(options?: {
    redactSecrets?: boolean;
  }): SettingsDescriptorLike[];
  update?(ns: string, patch: object, expectedRevision?: number): Promise<void>;
  mutate?(ns: string, ops: ReadonlyArray<Record<string, unknown>>, expectedRevision?: number): Promise<void>;
}
declare function apply(ctx: CordisContext, config: any): void;
declare const _default: {
  name: string;
  inject: string[];
  apply: typeof apply;
  Config: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
    enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    accountId: import("@deepseek-ai/schemastery").default<string, string, "defined">;
    lastCatalog: import("@deepseek-ai/schemastery").default<({
      id?: string | null | undefined;
      name?: string | null | undefined;
      modelItemKey?: string | null | undefined;
      contextWindow?: number | null | undefined;
      maxTokens?: number | null | undefined;
      creditMultiplier?: number | null | undefined;
    } & Dict)[], Schemastery.ObjectT<NoInfer<{
      id: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      name: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      modelItemKey: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      contextWindow: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      maxTokens: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      creditMultiplier: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    }>>[], "defined">;
    enabledModelIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
    imageModelIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
    imageSelectionExplicit: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    offModelIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
    contextBudgets: import("@deepseek-ai/schemastery").default<Dict<number, string>, Dict<number, string>, "defined">;
    defaultThinkingEfforts: import("@deepseek-ai/schemastery").default<Dict<string, string>, Dict<string, string>, "defined">;
    pool: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      memberAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      orderAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      targetModelId: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      creditFloor: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      probeInputTokens: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      autoRefreshMultipliers: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      multiplierRefreshHours: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      memberAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      orderAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      targetModelId: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      creditFloor: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      probeInputTokens: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      autoRefreshMultipliers: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      multiplierRefreshHours: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, "defined">;
    imageToolEnabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    webSearch: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      agentic: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      maxContentChars: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      agentic: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      maxContentChars: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, "defined">;
    sidebarPanel: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    creditPosition: import("@deepseek-ai/schemastery").default<"composer" | "stats", "composer" | "stats", "defined">;
    showCreditsInMainUi: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    pollIntervalMs: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    autoRefreshMultipliers: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    multiplierRefreshHours: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    dropForeignThinking: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    dropAllThinking: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    sessionConversationId: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    localProxy: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      host: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      port: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      allowLan: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      host: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      port: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      allowLan: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    }>>, "defined">;
    trustedHosts: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    accountId: import("@deepseek-ai/schemastery").default<string, string, "defined">;
    lastCatalog: import("@deepseek-ai/schemastery").default<({
      id?: string | null | undefined;
      name?: string | null | undefined;
      modelItemKey?: string | null | undefined;
      contextWindow?: number | null | undefined;
      maxTokens?: number | null | undefined;
      creditMultiplier?: number | null | undefined;
    } & Dict)[], Schemastery.ObjectT<NoInfer<{
      id: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      name: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      modelItemKey: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      contextWindow: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      maxTokens: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      creditMultiplier: import("@deepseek-ai/schemastery").default<number, number, "plain">;
    }>>[], "defined">;
    enabledModelIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
    imageModelIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
    imageSelectionExplicit: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    offModelIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
    contextBudgets: import("@deepseek-ai/schemastery").default<Dict<number, string>, Dict<number, string>, "defined">;
    defaultThinkingEfforts: import("@deepseek-ai/schemastery").default<Dict<string, string>, Dict<string, string>, "defined">;
    pool: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      memberAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      orderAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      targetModelId: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      creditFloor: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      probeInputTokens: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      autoRefreshMultipliers: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      multiplierRefreshHours: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      memberAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      orderAccountIds: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
      targetModelId: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      creditFloor: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      probeInputTokens: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      autoRefreshMultipliers: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      multiplierRefreshHours: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, "defined">;
    imageToolEnabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    webSearch: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      agentic: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      maxContentChars: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      agentic: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      maxContentChars: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    }>>, "defined">;
    sidebarPanel: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    creditPosition: import("@deepseek-ai/schemastery").default<"composer" | "stats", "composer" | "stats", "defined">;
    showCreditsInMainUi: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    pollIntervalMs: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    autoRefreshMultipliers: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    multiplierRefreshHours: import("@deepseek-ai/schemastery").default<number, number, "defined">;
    dropForeignThinking: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    dropAllThinking: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    sessionConversationId: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    localProxy: import("@deepseek-ai/schemastery").default<Schemastery.ObjectS<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      host: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      port: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      allowLan: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    }>>, Schemastery.ObjectT<NoInfer<{
      enabled: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
      host: import("@deepseek-ai/schemastery").default<string, string, "defined">;
      port: import("@deepseek-ai/schemastery").default<number, number, "defined">;
      allowLan: import("@deepseek-ai/schemastery").default<boolean, boolean, "defined">;
    }>>, "defined">;
    trustedHosts: import("@deepseek-ai/schemastery").default<string[], string[], "defined">;
  }>>, "plain">;
  asVolatile: typeof asVolatile;
};
export { ACCOUNT_ENDPOINT, AccountPoolStore, AccountPoolStoreOptions, BRIEF_LIST_ENDPOINT, BrowserLaunchResult, CATALOG_FAILURE_TTL_MS, CATALOG_SUCCESS_TTL_MS, CHAT_ENDPOINT, CORE_AUTH_COOKIES, CatalogOrigin, CatalogSingleFlight, CdpConnection, CdpWebSocket, Config, CooldownInput, CredentialCipher, DESKTOP_CLIENT_PARAMS, DESKTOP_REFERER, DESKTOP_USER_AGENT, DETAIL_ENDPOINT, DOUBAO_ACCOUNTS_REFRESH_PATH, DOUBAO_ACCOUNT_CREDITS_PATH, DOUBAO_BOT_ID, DOUBAO_CHAT_BODY_LIMIT_BYTES, DOUBAO_CONNECT_TIMEOUT_MS, DOUBAO_CONVERSATION_MODE, DOUBAO_CREDIT_HEADER, DOUBAO_DEFAULT_EFFORT, DOUBAO_EFFORT_LEVEL, DOUBAO_FAILOVER_GAP_MS, DOUBAO_FALLBACK_SYSTEM_PROMPT, DOUBAO_IMAGE_COOLDOWN_MS, DOUBAO_IMAGE_TOOL_NAME, DOUBAO_JSON_BODY_LIMIT, DOUBAO_MAX_CHARS, DOUBAO_MODELS_REFRESH_PATH, DOUBAO_MODEL_IDENTITY, DOUBAO_MULTIPLIERS_REFRESH_PATH, DOUBAO_MULTIPLIER_REFRESH_DEFAULT_HOURS, DOUBAO_MULTIPLIER_REFRESH_HOURS, DOUBAO_OAUTH_PATH, DOUBAO_OWNED_ROUTES, DOUBAO_POOL_PATH, DOUBAO_PROBE_BODY_LIMIT, DOUBAO_PROBE_PATH, DOUBAO_PROVIDER, DOUBAO_PROVIDER_DISPLAY_NAME, DOUBAO_REQUEST_BODY_LIMIT, DOUBAO_SAFE_CHARS, DOUBAO_SAVE_PATH, DOUBAO_SEARCH_PROVIDER_ID, DOUBAO_SEARCH_PROVIDER_TITLE, DOUBAO_SETTINGS_NS, DOUBAO_STREAM_IDLE_TIMEOUT_MS, DOUBAO_STREAM_READ_IDLE_MS, DOUBAO_TPS_PATH, DOUBAO_TRANSFER_BODY_LIMIT, DOUBAO_TRANSFER_PATH, DOUBAO_UPSTREAM_ORIGIN, DOUBAO_USAGE_PATH, DOUBAO_WRITE_HEADER, DoubaoAccountFailure, DoubaoAccountSummary, DoubaoAdapterCatalog, DoubaoAdapterDeps, DoubaoAdapterHandle, DoubaoAdapterRuntime, DoubaoAdapterShim, DoubaoBrowserFingerprint, DoubaoCatalog, DoubaoChatFailure, DoubaoChatMessage, DoubaoChatRequest, DoubaoChatResult, DoubaoChatSuccess, DoubaoCredential, DoubaoCredentialSource, DoubaoCredentialStore, DoubaoCredentialStoreOptions, DoubaoFrameStream, DoubaoImageCooldown, DoubaoImageToolDefinition, DoubaoImageToolDeps, DoubaoImageToolResult, DoubaoLaunchContext, DoubaoLocalProxy, DoubaoLocalProxyOptions, DoubaoModelBadge, DoubaoModelInfo, DoubaoNotSignedInError, DoubaoPoolPreferences, DoubaoPoolProbeRecord, DoubaoQuotaCache, DoubaoQuotaSummary, DoubaoQuotaWindow, DoubaoQuotaWindowType, DoubaoRawFrame, DoubaoReasoning, DoubaoRequestIdentity, DoubaoSearchProviderDeps, DoubaoSearchRequest, DoubaoSearchResult, DoubaoSearchSource, DoubaoShim, DoubaoShimCatalog, DoubaoShimClient, DoubaoShimDeps, DoubaoShimLogger, DoubaoShimStore, DoubaoSseWriter, type DoubaoStatusContext, type DoubaoStatusDeps, DoubaoStreamChunk, DoubaoStreamEvent, DoubaoTokenUsage, DoubaoUpstreamClient, DoubaoUpstreamClientOptions, DoubaoUsageView, DoubaoVaultError, DoubaoVaultErrorCode, DoubaoWebSearchError, type DoubaoWebServer, DoubaoWebStatus, ExtractedToolResponse, FALLBACK_DOUBAO_MODELS, HOST_FOREIGN_API, INERT_AUTH, IgnoredSpan, JsonBodyTooLargeError, LAUNCH_CONTEXT_TTL_MS, LAUNCH_ENDPOINT, MULTIPLIER_REFRESH_BACKOFF_MS, MultiplierRefreshState, NO_COST, OAuthDependencies, OAuthPollResult, OAuthStartOptions, PLUGIN_ID, PoolMember, ProbeDeps, ProbeTarget, QUOTA_ENDPOINT, QUOTA_TTL_MS, REFUSES_OFF_MODEL_IDS, REQUEST_IMAGE_BUDGETS, REQUIRED_COOKIES, RankPoolInput, RankedMember, RequestBodyTooLargeError, RestorePlan, SettingsEntryLike, SettingsHostContext, THINKING_LEVELS, TOOL_CALL_CLOSE, TOOL_CALL_OPEN, TOOL_PROMPT_BUDGET, TRANSFER_BODY_LIMIT, TRANSFER_FORMAT, TRANSFER_VERSION, TakeoverDecision, ThinkingRepairOptions, ToolCall, ToolDefinitionLike, ToolPromptOptions, ToolRecoveryChunk, ToolRecoveryStream, TransferBundle, TransferMergeResult, TransferPreview, TransferRecord, UpstreamErrorKind, VAULT_ERROR_MESSAGES, WEB_FALLBACK_PARAMS, WRITABLE_FIELDS, adaptLegacyPiAiContext, alignAssistantIdentities, apply, applyTranscriptRepair, asVolatile, buildQueryUrl, buildRequestIdentity, buildToolSystemPrompt, cancelLogin, captureDoubaoTurnUsage, catalogFingerprint, chromiumExecutableCandidates, chromiumLaunchArgs, classifyUpstreamError, classifyWindowType, connectCdp, cookiesFromHeader, cooldownOf, createDoubaoAdapter, createDoubaoImageTool, createDoubaoSearchProvider, createDoubaoShim, createDoubaoShimHandler, createDpapiCipher, createFingerprintCapture, createInMemoryCipher, createOptionalLocalProxy, dedupeOverlap, dedupeTransferRecords, _default as default, defaultEffortFor, defaultPoolProbesPath, defaultVaultDir, deriveCatalog, doubaoAccountId, doubaoCreditRequestId, doubaoDisplayName, doubaoImageToolSchema, doubaoModelInput, doubaoThinkingLevelMap, effectiveImageIds, emptyMultiplierRefreshState, exportTransferBundle, extractToolCallsFromText, extractToolResponseFromText, failoverReasonText, fallbackModelsFor, foldModernContext, formatCookieHeader, hasCoreAuthCookies, hasLoginCookies, hasToolCallContext, hostIsLoopback, hostMatchesListener, ignoredSpans, inject, isChallengeError, isFailoverWorthy, isMultiplierRefreshDue, json, jsonPrivate, launchLocalChromium, mergePoolProbe, mergeRoster, mergeTransferRecords, modelIdOfBody, multiplierRefreshFailed, multiplierRefreshHoursOf, multiplierRefreshIntervalMs, multiplierRefreshPaused, multiplierRefreshSucceeded, name, nearMissNameFor, nextMultiplierRefreshDelayMs, normalizeDoubaoMessages, normalizeQuotaSummary, oauthPoll, oauthStart, originIsLoopback, parseContextWindowUsage, parseCookieHeader, parseCookiePairs, parseDoubaoFrames, parseModelMenu, parseRawDoubaoFrames, parseRetryAfter, parseRouterData, parseRouterModels, parseSidGuardExpiry, parseTransferFile, pickFromRanked, prepareContext, previewTransferFile, providerRestoreDecision, providerRestorePlan, providerTakeoverDecision, rankPool, readJsonBodyCapped, readPoolProbes, recordDoubaoTurnUsage, recoverTools, refreshHoursOf, registerDoubaoStatusRoutes, repairedCatalog, resolveDoubaoEffort, resolveDoubaoModelBadge, resolveRoster, reuseLastMessageIndex, safeMessage, sanitizeFingerprintQuery, sessions, settingsNamespaceOf, testAllAccounts, toPiModel, unwrapVolatile, upstreamErrorKindOf, withCreditHeader, withEffectiveOff, withImageSelection, withLegacyContext, withLiveMultipliers, withinOneEdit, writePoolProbes };