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

import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DOUBAO_PROVIDER,
  DOUBAO_PROVIDER_DISPLAY_NAME,
  DOUBAO_USAGE_PATH,
  PLUGIN_ID,
} from './constants'
import { Config, asVolatile, settingsNamespaceOf, unwrapVolatile } from './config'
import {
  DoubaoCredentialStore, CORE_AUTH_COOKIES, doubaoAccountId,
  parseCookieHeader, parseSidGuardExpiry, formatCookieHeader,
} from './auth'
import { DoubaoUpstreamClient, classifyUpstreamError, type DoubaoChatRequest, type DoubaoStreamEvent } from './upstream'
import { DoubaoCatalog, CatalogSingleFlight } from './catalog-sync'
import { DoubaoQuotaCache, normalizeQuotaSummary } from './quota'
import { AccountPoolStore } from './account-pool-store'
import { pickFromRanked, rankPool, cooldownOf, upstreamErrorKindOf, isChallengeError } from './account-pool'
import {
  ConversationRegistry, conversationKey, estimateCachedTokens,
  type ConversationRecord,
} from './conversation-reuse'
import {
  ConversationLease, deleteConversation,
  type ImRequest, type ConversationAck, type ConversationLeaseRecord,
} from './conversation-lease'
import { uploadDoubaoImage, type DoubaoImageAttachment } from './image-upload'
import { redactSensitiveText } from './errors'
import { dumpRedactedDiagnostic, formatSlowSummary, TurnTimingTracker } from './diagnostics'
import { fetchReadOnlyCheckin } from './checkin'
import { openVerifyWindow } from './verify'
import {
  createDoubaoShim,
  createOptionalLocalProxy,
  recordDoubaoTurnUsage,
  type DoubaoShim,
  type DoubaoLocalProxy,
  type DoubaoAccountFailure,
} from './shim'
import {
  createDoubaoAdapter,
  doubaoDisplayName,
  doubaoModelInput,
  type DoubaoAdapterRuntime,
} from './adapter'
import { deriveCatalog, effectiveImageIds, mergeRoster, withImageSelection } from './catalog'
import { registerDoubaoStatusRoutes, type DoubaoStatusDeps } from './status-routes'
import { createDoubaoImageTool } from './image-tool'
import {
  createDoubaoSearchProvider,
  providerRestoreDecision,
  providerTakeoverDecision,
  DOUBAO_SEARCH_PROVIDER_ID,
  type RestorePlan,
} from './web-search'
import { oauthStart, oauthPoll, cancelLogin } from './oauth'
import { exportTransferBundle, previewTransferFile, mergeTransferRecords } from './transfer'
import { multiplierRefreshHoursOf, multiplierRefreshIntervalMs } from './schedule'
import type { DoubaoCredential, DoubaoModelInfo, DoubaoPoolPreferences } from './types'

// ---- module core re-exports (host consumers + tests import these by name) --
export * from './constants'
export * from './types'
export * from './config'
export * from './account-pool'
export * from './account-pool-store'
export * from './adapter'
export * from './auth'
// catalog.ts and adapter.ts both export doubaoDisplayName/doubaoModelInput/
// doubaoThinkingLevelMap; adapter.ts is the canonical host-facing one.
export {
  THINKING_LEVELS, REFUSES_OFF_MODEL_IDS, FALLBACK_DOUBAO_MODELS,
  fallbackModelsFor, mergeRoster, resolveRoster, catalogFingerprint,
  repairedCatalog, withLiveMultipliers, deriveCatalog, withImageSelection,
  effectiveImageIds, withEffectiveOff, defaultEffortFor,
} from './catalog'
export * from './catalog-sync'
export * from './image-tool'
export * from './oauth'
export * from './quota'
export * from './schedule'
export * from './shim'
// status-routes.ts re-exports DOUBAO_CREDIT_HEADER, already covered by shim/constants.
export {
  DOUBAO_PROBE_BODY_LIMIT, DOUBAO_TRANSFER_BODY_LIMIT, DOUBAO_JSON_BODY_LIMIT,
  WRITABLE_FIELDS, JsonBodyTooLargeError, safeMessage, json, jsonPrivate,
  hostMatchesListener, originIsLoopback, readJsonBodyCapped,
  registerDoubaoStatusRoutes,
} from './status-routes'
export type { DoubaoWebServer, DoubaoStatusContext, DoubaoStatusDeps } from './status-routes'
export * from './tool-recovery'
export * from './transfer'
export * from './upstream'
export * from './web-search'

export const name = PLUGIN_ID
export const inject = ['llm', 'settings']

/**
 * Whether a request carries tool context that forbids incremental conversation
 * reuse: with tools/tool results the FULL system prompt + history must be sent
 * every turn, otherwise slicing at the last assistant drops the system section
 * and tool_loop loses its instructions mid-run.
 */
export function hasToolCallContext(
  tools: unknown,
  messages: ReadonlyArray<{ role?: unknown; tool_calls?: unknown } | null | undefined>,
): boolean {
  if (Array.isArray(tools) && tools.length > 0) return true
  return messages.some((m) => m?.role === 'tool'
    || (Array.isArray(m?.tool_calls) && m.tool_calls.length > 0))
}

/**
 * last_message_index for a reused upstream conversation, derived from the real
 * number of completed upstream turns (each turn = one user + one assistant =
 * 2 messages), never from the OpenAI-side settled prefixCount.
 */
export function reuseLastMessageIndex(record: { upstreamTurnCount?: number }): number {
  // A reused record always has at least one completed upstream turn; each
  // turn contributes one user + one assistant message.
  return typeof record.upstreamTurnCount === 'number' ? record.upstreamTurnCount * 2 : 2
}

/** Minimal host context surface we consume; kept structural so tests can mock it. */
interface CordisContext {
  llm?: {
    registerAdapter(providers: string[], adapter: unknown): { replace(providers: string[]): void } | (() => void)
    registerConfigurableProviders(entries: Array<Record<string, unknown>>): { replace(entries: Array<Record<string, unknown>>): void } | (() => void)
    registerModelDiscovery(ns: string, discover: (request: { provider?: string }, signal?: AbortSignal) => Promise<Array<Record<string, unknown>>>): unknown
  }
  settings?: SettingsService
  logger?: { warn?(...args: unknown[]): void; error?(...args: unknown[]): void; info?(...args: unknown[]): void }
  fiber?: unknown
  effect?: (fn: () => (() => void) | void) => () => void
  inject?: (deps: string[], fn: (child: Record<string, any>) => void) => void
  on?: (event: string, fn: (...args: unknown[]) => void) => void
  get?: (name: string) => any
}

interface SettingsDescriptorLike {
  ns: string
  revision?: number
  value?: unknown
  user?: unknown
  base?: unknown
}

interface SettingsService {
  configure?(presentation: { auto?: boolean }, owner?: unknown): () => void
  describe?(options?: { redactSecrets?: boolean }): SettingsDescriptorLike[]
  update?(ns: string, patch: object, expectedRevision?: number): Promise<void>
  mutate?(ns: string, ops: ReadonlyArray<Record<string, unknown>>, expectedRevision?: number): Promise<void>
}

interface AdapterRegistration {
  release?: () => void
  replace?: (providers: string[]) => void
}
interface DirectoryRegistration {
  release?: () => void
  replace?: (entries: Array<Record<string, unknown>>) => void
}

/** Resolve the pi-ai constructors from peer packages; fail-soft when absent. */
async function loadAdapterRuntime(): Promise<DoubaoAdapterRuntime | undefined> {
  try {
    // Variable specifiers keep TypeScript from threading these optional peers'
    // nested schemastery/cosmokit copies into the emitted .d.ts (TS2742).
    const piSpec = '@earendil-works/pi-ai'
    const lazySpec = '@earendil-works/pi-ai/api/openai-completions.lazy'
    const dshSpec = '@deepseek-ai/dsh-llm-pi-ai'
    const [pi, lazy, dsh] = await Promise.all([
      import(/* @vite-ignore */ piSpec),
      import(/* @vite-ignore */ lazySpec),
      import(/* @vite-ignore */ dshSpec),
    ])
    return {
      createProvider: pi.createProvider,
      openAICompletionsApi: lazy.openAICompletionsApi,
      PiAiAdapter: dsh.PiAiAdapter,
    } as unknown as DoubaoAdapterRuntime
  } catch {
    return undefined
  }
}

/** Peel the volatile live reference the loader commits in place. */
function live<T>(value: T | { get: () => T }): T {
  return unwrapVolatile(value)
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** profile entry id that actually owns this plugin's Config (WorkBuddy parity). */
function entryNs(ctx: CordisContext, fallback: string): string {
  try {
    const fiber = ctx.fiber as { entry?: { options?: { id?: string } } } | undefined
    const id = fiber?.entry?.options?.id
    if (typeof id === 'string' && id !== '') return id
  } catch { /* structured mock without fiber */ }
  return settingsNamespaceOf(undefined)
}

export function apply(ctx: CordisContext, config: any): void {
  const logger = ctx.logger ?? {}
  const warn = (message: string, error?: unknown): void => {
    if (error === undefined) logger.warn?.(message)
    else logger.warn?.(message, error)
  }

  // --- 1. core instances ----------------------------------------------------
  const settingsNs = entryNs(ctx, PLUGIN_ID)
  let stopped = false
  /** current() always returns the SAME live object; the loader mutates volatile
   * fields in place, so every reader observes hot changes without a reload. */
  const current = (): any => config

  const store = new DoubaoCredentialStore({ activeAccountId: live(config.accountId) || undefined })
  let syncedAccountId = live(config.accountId) || ''
  // Test seam: lets a host-level test inject a non-DPAPI cipher so the OAuth
  // route can be exercised end-to-end without spawning powershell.
  ;(ctx as { __doubaoStore?: DoubaoCredentialStore }).__doubaoStore = store
  const syncSelected = (): void => {
    const accountId = live(config.accountId)
    const next = typeof accountId === 'string' ? accountId : ''
    if (next !== syncedAccountId) {
      store.selectAccount(next || undefined)
      store.setActiveOverride(undefined)
      syncedAccountId = next
    }
  }
  const resolveActive = async (): Promise<DoubaoCredential> => {
    syncSelected()
    return store.resolve()
  }
  const client = new DoubaoUpstreamClient({
    onSetCookies: (accountId, cookies) => {
      void store.applySetCookies(accountId, cookies.split('\n')).catch((error) => {
        warn('dsh-connect-doubao: could not persist rotated cookies', error)
      })
    },
  })
  const catalog = new DoubaoCatalog()
  const quota = new DoubaoQuotaCache()
  const poolStore = new AccountPoolStore()

  // Conversation reuse infrastructure. All state lives under a private cache
  // directory keyed by an opaque hash of the active account; no credential
  // material is ever written to disk here.
  const conversationCacheDir = process.env.DSH_HOME && process.env.DSH_HOME !== ''
    ? join(process.env.DSH_HOME, '.doubao-conversations')
    : join(tmpdir(), 'dsh-connect-doubao', 'conversations')
  const diagnosticDir = process.env.DSH_HOME && process.env.DSH_HOME !== ''
    ? join(process.env.DSH_HOME, '.doubao-diagnostics')
    : join(tmpdir(), 'dsh-connect-doubao', 'diagnostics')
  /** Best-effort redacted diagnostic dump; a slow turn or a 400 class error. */
  const emitDiagnostic = (entry: Record<string, unknown>): void => {
    void dumpRedactedDiagnostic(diagnosticDir, entry).catch(() => undefined)
  }
  const imRequest: ImRequest = async (path, body, timeoutMs) => {
    const credential = await store.resolve()
    const cmd = typeof body.cmd === 'number' ? body.cmd : 0
    return client.imRequest(credential, path, cmd, '', body, timeoutMs)
  }
  const registryOf = (accountKey: string) => new ConversationRegistry({
    cacheDir: conversationCacheDir, accountKey,
    randomBytes: (size) => randomBytes(size),
  })
  const leaseOf = (accountKey: string) => new ConversationLease({
    cacheDir: conversationCacheDir, accountKey, imRequest,
    randomBytes: (size) => randomBytes(size),
  })

  // Pool measurement helpers shared by shim routing and the status routes.
  const poolPrefs = (value: any): DoubaoPoolPreferences => ({
    enabled: live(value.pool)?.enabled === true,
    memberAccountIds: live(value.pool)?.memberAccountIds ?? [],
    orderAccountIds: live(value.pool)?.orderAccountIds ?? [],
    targetModelId: live(value.pool)?.targetModelId ?? '',
    creditFloor: live(value.pool)?.creditFloor ?? 0,
    probeInputTokens: live(value.pool)?.probeInputTokens ?? 0,
    autoRefreshMultipliers: live(value.autoRefreshMultipliers) !== false,
    multiplierRefreshHours: live(value.multiplierRefreshHours) ?? 6,
  })

  const rankedMembers = async (value: any) => {
    syncSelected()
    const prefs = poolPrefs(value)
    if (!prefs.enabled || prefs.memberAccountIds.length === 0) return []
    const accounts = await store.accounts()
    const probes = await poolStore.readAll()
    const members = accounts
      .filter((a) => prefs.memberAccountIds.includes(a.accountId))
      .map((summary) => ({ accountId: summary.accountId }))
    const credentials = await Promise.all(
      members.map((m) => store.credentialForUse(m.accountId).catch(() => undefined)),
    )
    return rankPool({
      members: credentials
        .filter((c): c is DoubaoCredential => c !== undefined)
        .map((credential) => ({ account: credential, probe: probes[credential.accountId] })),
      preferences: prefs,
    })
  }

  // --- 2. loopback shim -----------------------------------------------------
  // The shim speaks the OpenAI wire protocol (raw body in, OpenAI SSE bytes
  // out) while upstream.ts speaks structured DoubaoChatRequest → DoubaoStreamEvent.
  // This bridge is the only seam between them; the four feature modules stay
  // untouched and their unit tests keep their own contracts.
  // The shim's DoubaoAccountFailure contract carries only {status,kind,message,modelId}.
  // Preserve the richer upstream failure metadata here so onAccountFailure can
  // compute an accurate cooldown (quota reset instant / risk challenge code).
  let lastFailureMeta:
    | { code?: string | number; resetsAt?: number; isChallenge?: boolean }
    | undefined

  // Decode an OpenAI image_url into bytes uploadDoubaoImage can consume.
  // Data URLs are decoded locally; remote URLs are fetched read-only.
  const imageUrlToBytes = async (url: string): Promise<Uint8Array | undefined> => {
    try {
      if (url.startsWith('data:')) {
        const comma = url.indexOf(',')
        if (comma < 0) return undefined
        const meta = url.slice(0, comma)
        if (meta.includes(';base64')) return new Uint8Array(Buffer.from(url.slice(comma + 1), 'base64'))
        return new Uint8Array(Buffer.from(decodeURIComponent(url.slice(comma + 1)), 'utf8'))
      }
      if (/^https?:\/\//u.test(url)) {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
        if (!response.ok) return undefined
        return new Uint8Array(await response.arrayBuffer())
      }
    } catch { /* unreadable image is skipped */ }
    return undefined
  }

  const bridgeClient = {
    async chatStream(credential: DoubaoCredential, raw: string, signal: AbortSignal) {
      const tracker = new TurnTimingTracker()
      let request: DoubaoChatRequest
      const imageUrls: string[] = []
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        const messages = Array.isArray(parsed.messages)
          ? parsed.messages
              .filter((m): m is Record<string, unknown> => m !== null && typeof m === 'object')
              .map((m) => {
                const role: 'user' | 'assistant' | 'system' | 'tool' = m.role === 'assistant' ? 'assistant'
                  : m.role === 'system' || m.role === 'developer' ? 'system'
                    : m.role === 'tool' ? 'tool' : 'user'
                const textOf = (content: unknown): string => {
                  if (typeof content === 'string') return content
                  if (Array.isArray(content)) {
                    return content.map((part) => {
                      if (typeof part === 'string') return part
                      if (part && typeof part === 'object') {
                        const record = part as Record<string, unknown>
                        if (record.type === 'image_url') {
                          const imageUrl = (record.image_url as Record<string, unknown> | undefined)?.url
                          if (typeof imageUrl === 'string' && imageUrl !== '') imageUrls.push(imageUrl)
                          return ''
                        }
                        if (typeof record.text === 'string') return record.text
                        if (typeof record.content === 'string') return record.content
                      }
                      return ''
                    }).join('')
                  }
                  return content === undefined || content === null ? '' : JSON.stringify(content)
                }
                return {
                  role,
                  content: textOf(m.content),
                  ...(typeof m.name === 'string' ? { name: m.name } : {}),
                  ...(typeof m.tool_call_id === 'string' ? { tool_call_id: m.tool_call_id } : {}),
                  ...(Array.isArray(m.tool_calls) ? { tool_calls: m.tool_calls } : {}),
                }
              })
          : []
        const modelInfo = catalog.current().find((m) =>
          m.id === (parsed.model as string) || m.modelItemKey === (parsed.model as string))
        const effort = parsed.reasoning_effort ?? parsed.reasoningEffort ?? parsed.thinking_effort
        request = {
          messages: messages.length ? messages : [{ role: 'user', content: '' }],
          ...(modelInfo ? { model: modelInfo } : {}),
          ...(typeof parsed.max_tokens === 'number' ? { maxTokens: parsed.max_tokens } : {}),
          ...(typeof effort === 'string' && effort !== '' ? { reasoningEffort: effort } : {}),
        ...(Array.isArray(parsed.tools) ? { tools: parsed.tools } : {}),
          ...(typeof parsed.tool_choice !== 'undefined' ? { toolChoice: parsed.tool_choice } : {}),
          ...(typeof parsed.parallel_tool_calls === 'boolean' ? { parallelToolCalls: parsed.parallel_tool_calls } : {}),
        }
      } catch {
        // 400-class client error: persist a redacted diagnostic asynchronously.
        emitDiagnostic({ event: 'request-error', status: 400, kind: 'client', message: 'malformed request body' })
        return { ok: false as const, kind: 'client' as const, status: 400, message: 'malformed request body' }
      }

      // --- image attachments ------------------------------------------------
      if (imageUrls.length > 0) {
        const attachments: DoubaoImageAttachment[] = []
        for (const url of imageUrls) {
          const bytes = await imageUrlToBytes(url)
          if (bytes === undefined) continue
          try {
            attachments.push(await uploadDoubaoImage({
              headers: { cookie: credential.cookieHeader },
            }, bytes, signal))
          } catch (error) {
            warn('dsh-connect-doubao: image upload failed', redactSensitiveText(
              error instanceof Error ? error.message : String(error)))
          }
        }
        if (attachments.length > 0) request.attachments = attachments
      }

      // --- conversation reuse ----------------------------------------------
      const accountKey = createHash('sha256').update(credential.accountId).digest('hex')
      const registry = registryOf(accountKey)
      const lease = leaseOf(accountKey)
      await lease.begin().catch(() => undefined)
      const fingerprint = request.model?.modelItemKey ?? request.model?.id ?? 'default'
      const toolNames = Array.isArray(request.tools)
        ? (request.tools as any[])
          .map((tool) => String(tool?.function?.name ?? tool?.name ?? '').trim())
          .filter(Boolean)
          .sort()
        : []
      const systemTexts = (request.messages as any[])
        .filter((m) => m?.role === 'system' || m?.role === 'developer')
        .map((m) => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '')))
      const systemDigest = systemTexts.length > 0
        ? createHash('sha256').update(systemTexts.join('\n')).digest('hex').slice(0, 16)
        : ''
      const contextFingerprint = toolNames.length > 0 || systemDigest
        ? `tools:${toolNames.join(',')}|sys:${systemDigest}`
        : undefined
      // Query key: derived from the settled prefix of THIS turn's messages.
      const { key: queryKeyHex } = conversationKey(request.messages as any, fingerprint, contextFingerprint)
      // Persist key: the key the NEXT turn will query. Settle this turn by
      // appending the assistant reply as a placeholder, so the stored key
      // equals conversationKey([..history, A, U]) on the following turn. Without
      // this, turn 1 stores under `empty` (skipped) and every follow-up misses.
      const settleKey = conversationKey(
        [...(request.messages as any[]), { role: 'assistant', content: '' }],
        fingerprint,
        contextFingerprint,
      )
      // Tool-bearing conversations MUST carry the full system prompt, tool
      // definitions and tool_result history on every turn. Incremental reuse
      // slices them away (system lives before the last assistant) and miscounts
      // last_message_index mid tool-loop. So skip reuse entirely when tools or
      // tool messages are present; the 262K window carries everything instead.
      const hasToolContext = hasToolCallContext(request.tools, request.messages)
      const reused = !hasToolContext && queryKeyHex !== 'empty'
        ? await registry.get(queryKeyHex).catch(() => undefined)
        : undefined
      let localId = `local_${Date.now()}_${Math.random().toString(16).slice(2)}`
      let reusedConversationId: string | undefined
      const deltaChars = request.messages.length > 0
        ? String(request.messages[request.messages.length - 1]?.content ?? '').length
        : 0
      const fullPromptChars = request.messages.reduce(
        (total, m) => total + String(m?.content ?? '').length, 0)
      if (reused) {
        reusedConversationId = reused.conversationId
        request.conversationId = reusedConversationId
        // Position the new turn by UPSTREAM turn count (each turn adds one user
        // + one assistant message = 2), never by the OpenAI-side prefixCount.
        request.lastMessageIndex = reuseLastMessageIndex(reused)
        // True delta: the upstream conversation already holds the settled
        // prefix, so resend ONLY the messages after the last assistant reply.
        let lastAssistantIndex = -1
        for (let i = request.messages.length - 1; i >= 0; i -= 1) {
          if (request.messages[i]?.role === 'assistant') { lastAssistantIndex = i; break }
        }
        if (lastAssistantIndex >= 0) {
          const deltaMessages = request.messages.slice(lastAssistantIndex + 1)
          if (deltaMessages.length > 0) request.messages = deltaMessages
        }
      }

      // Track the upstream ack/done conversation id and persist the settled
      // prefix so the NEXT turn's query key hits this conversation.
      let settledConversationId: string | undefined
      let upstreamAckLocalId: string | undefined
      const settleConversation = (conversationId: string | undefined): void => {
        if (!conversationId) return
        settledConversationId = conversationId
        const ack: ConversationAck = {
          conversation_id: conversationId,
          local_conversation_id: upstreamAckLocalId,
          reused: reused !== undefined,
        }
        const record = lease.observeAck(ack, localId)
        if (record) void lease.track({ ...record, pid: process.pid }).catch(() => undefined)
        if (settleKey.key !== 'empty') {
          const stored: ConversationRecord = {
            conversationId,
            localConversationId: upstreamAckLocalId ?? localId,
            modelFingerprint: fingerprint,
            prefixCount: settleKey.prefixCount,
            // Store completed upstream turns: a fresh conversation has one;
            // each reuse adds one. last_message_index = count * 2 on next turn.
            upstreamTurnCount: reused
              ? (typeof reused.upstreamTurnCount === 'number' ? reused.upstreamTurnCount : 1) + 1
              : 1,
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
          }
          void registry.put(settleKey.key, stored).catch(() => undefined)
          // Release the local placeholder for a reused session; the server
          // conversation is owned by the registry now.
          if (reused) void lease.release(localId).catch(() => undefined)
        }
      }

      // A fresh (non-reused) turn is a one-shot temporary conversation; failures
      // finish it (server delete + local cleanup) and prune stale registry entries.
      const failAndCleanup = (): void => {
        void lease.finish(localId, settledConversationId).catch(() => undefined)
        void registry.prune(async (record) => {
          await deleteConversation(imRequest, record.conversationId)
        }).catch(() => undefined)
      }

      // Prefetch the first event synchronously so a pure error can be returned
      // as { ok:false } (the shim needs this for failover). On success, stream
      // the remaining events lazily as OpenAI SSE frames.
      tracker.mark('sessionReadyMs')
      const iterator = client.chatStream(credential, request, signal)[Symbol.asyncIterator]()
      let first: IteratorResult<DoubaoStreamEvent>
      try {
        first = await iterator.next()
      } catch (error) {
        tracker.mark('upstreamHeadersMs')
        failAndCleanup()
        return {
          ok: false as const,
          kind: classifyUpstreamError(0, error instanceof Error ? error.message : String(error)),
          status: 0,
          message: error instanceof Error ? error.message : String(error),
        }
      }
      tracker.mark('upstreamHeadersMs')
      if (!first.done && first.value.type === 'error') {
        const e = first.value
        const raw = e.raw as { resetsAt?: number; isChallenge?: boolean; code?: string | number; status?: number } | undefined
        const status = typeof e.code === 'number'
          ? e.code
          : (typeof raw?.status === 'number' ? raw.status : 0)
        lastFailureMeta = {
          code: e.code ?? raw?.code,
          resetsAt: raw?.resetsAt,
          isChallenge: raw?.isChallenge,
        }
        failAndCleanup()
        if (status === 400) {
          // 400-class upstream rejection (e.g. the OpenAI client sent an
          // invalid request, such as a prompt that is too long): dump a
          // fully-redacted diagnostic asynchronously; never blocks the reply.
          emitDiagnostic({
            event: 'upstream-error', status, kind: e.kind, code: e.code,
            message: e.message, model: request.model?.id ?? 'doubao',
            messageCount: request.messages.length,
            reused: reused !== undefined,
          })
        }
        return {
          ok: false as const,
          kind: e.kind,
          status,
          message: e.message,
        }
      }

      // Only a cache hit carries reusable prompt characters.
      const cachedTokens = reused
        ? estimateCachedTokens(fullPromptChars, deltaChars)
        : 0
      const toFrame = (event: DoubaoStreamEvent): string | undefined => {
        const chunk = (
          delta: Record<string, unknown>,
          finishReason: string | null = null,
          usage?: Record<string, unknown>,
        ) =>
          `data: ${JSON.stringify({
            id: 'chatcmpl-doubao', object: 'chat.completion.chunk', created: 0,
            model: request.model?.id ?? 'doubao',
            choices: [{ index: 0, delta, finish_reason: finishReason }],
            ...(usage ? { usage } : {}),
          })}\n\n`
        switch (event.type) {
          case 'text': return chunk({ content: event.text })
          case 'reasoning': return chunk({ reasoning_content: event.text })
          case 'usage': {
            // Pass the upstream's real token counts through to the OpenAI
            // client, alongside the cached_tokens figure (upstream-reported
            // when present, otherwise our reuse estimate).
            const usage: Record<string, unknown> = {}
            if (typeof event.promptTokens === 'number') usage.prompt_tokens = event.promptTokens
            if (typeof event.completionTokens === 'number') usage.completion_tokens = event.completionTokens
            if (typeof event.totalTokens === 'number') usage.total_tokens = event.totalTokens
            const cached = typeof event.cachedTokens === 'number' ? event.cachedTokens : cachedTokens
            // An upstream-reported value (including an explicit 0) is always
            // forwarded so OpenAI clients see prompt_tokens_details.cached_tokens.
            if (typeof event.cachedTokens === 'number' || cached > 0) {
              usage.prompt_tokens_details = { cached_tokens: cached }
            }
            return chunk({}, event.finishReason ?? 'stop',
              Object.keys(usage).length > 0 ? usage : undefined)
          }
          case 'done': return chunk({}, 'stop')
          case 'ack': case 'image': return undefined
          case 'error': return chunk({}, 'stop')
        }
      }

      const encoder = new TextEncoder()
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (value: DoubaoStreamEvent): void => {
            if ((value.type === 'text' || value.type === 'reasoning') && value.text) {
              tracker.mark('upstreamFirstDeltaMs')
            }
            const frame = toFrame(value)
            if (frame !== undefined) controller.enqueue(encoder.encode(frame))
          }
          try {
            const observe = (value: DoubaoStreamEvent): void => {
              if (value.type === 'ack' && value.conversationId) {
                upstreamAckLocalId = value.conversationId
                settleConversation(value.conversationId)
              } else if (value.type === 'done' && value.conversationId) {
                settleConversation(value.conversationId)
              } else if (value.type === 'error') {
                failAndCleanup()
                const raw = value.raw as { status?: number } | undefined
                const status = typeof value.code === 'number'
                  ? value.code
                  : (typeof raw?.status === 'number' ? raw.status : 0)
                if (status === 400) {
                  emitDiagnostic({
                    event: 'upstream-error', status, kind: value.kind, code: value.code,
                    message: value.message, model: request.model?.id ?? 'doubao',
                    messageCount: request.messages.length,
                    reused: reused !== undefined,
                  })
                }
              }
            }
            if (!first.done) { observe(first.value); emit(first.value) }
            for (;;) {
              const next = await iterator.next()
              if (next.done) break
              observe(next.value)
              emit(next.value)
            }
            // A fresh one-shot conversation that produced no reusable prefix
            // must be deleted on the server once the stream completes.
            if (!reused && settledConversationId === undefined) {
              void lease.finish(localId, undefined).catch(() => undefined)
            }
          } catch (error) {
            failAndCleanup()
            const message = redactSensitiveText(error instanceof Error ? error.message : String(error))
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({
              id: 'chatcmpl-doubao', object: 'chat.completion.chunk', created: 0,
              model: request.model?.id ?? 'doubao',
              choices: [{ index: 0, delta: { content: `\n[upstream error: ${message}]` }, finish_reason: 'stop' }],
            })}\n\n`))
          } finally {
            const summary = formatSlowSummary(tracker.finish())
            if (summary) warn(`dsh-connect-doubao: ${summary}`)
            controller.close()
          }
        },
        cancel() { void iterator.return?.(undefined) },
      })
      return { ok: true as const, response: { body } }
    },
  }

  let lastRequestModel: string | undefined
  // Model selection: the catalog holder stores the FULL roster; enabled ids are
  // applied only where the provider lists models (adapter/shim/discovery).
  const selectedModels = (): DoubaoModelInfo[] => {
    const state = current()
    return deriveCatalog(catalog.current(), new Set(live(state.enabledModelIds) ?? []), live(state.contextBudgets) ?? {})
  }
  const shim: DoubaoShim = createDoubaoShim({
    store,
    client: bridgeClient,
    catalog: { current: selectedModels },
    logger: { warn: (...a) => warn('dsh-connect-doubao:', ...a), error: (...a) => logger.error?.(...a) },
    prepareAccount: async (signal) => {
      const prefs = poolPrefs(current())
      if (!prefs.enabled || signal.aborted) return
      const rows = await rankedMembers(current())
      const picked = pickFromRanked(rows)
      if (picked) store.setActiveOverride(picked.accountId)
    },
    failoverAccount: async (tried) => {
      const rows = await rankedMembers(current())
      for (const row of rows) {
        if (row.excludedBy !== undefined) continue
        if (tried.includes(row.account.accountId)) continue
        return row.account
      }
      return undefined
    },
    onAccountFailure: (accountId, failure: DoubaoAccountFailure) => {
      const prefs = poolPrefs(current())
      if (!prefs.enabled) return
      const meta = lastFailureMeta
      lastFailureMeta = undefined
      const code = meta?.code
      const isChallenge = meta?.isChallenge === true
        || isChallengeError(code)
        || isChallengeError(undefined, failure.message)
      const delay = cooldownOf({
        kind: failure.kind,
        nowMs: Date.now(),
        ...(meta?.resetsAt !== undefined ? { resetsAt: meta.resetsAt } : {}),
        ...(code !== undefined ? { code } : {}),
        ...(isChallenge ? { isChallenge: true } : {}),
      })
      void poolStore.mergeProbe({
        accountId,
        modelId: failure.modelId ?? lastRequestModel ?? '',
        usable: false,
        status: failure.status,
        kind: failure.kind,
        message: failure.message,
        checkedAtMs: Date.now(),
        ...(delay > 0 ? { cooldownUntilMs: Date.now() + delay } : {}),
      }).catch((error) => warn('dsh-connect-doubao: could not record account failure', error))
    },
    onCredit: (id, credit) => {
      // Correlation id is emitted by the shim's usage span; persist the settled
      // charge into the in-process ledger used by /usage.
      recordDoubaoTurnUsage(id, credit)
    },
  })
  // Test seam: host-level live probes can drive the fully wired loopback shim
  // (registry reuse / lease cleanup / cached_tokens) over real HTTP. Mirrors
  // the existing __doubaoStore seam and changes no production behavior.
  ;(ctx as { __doubaoShim?: DoubaoShim }).__doubaoShim = shim

  // Optional persistent local gateway, hot-enabled/disabled via config.localProxy.
  let localProxy: DoubaoLocalProxy | undefined
  const syncLocalProxy = () => {
    const raw = live(config.localProxy)
    const enabled = raw?.enabled === true
    if (enabled && localProxy === undefined) {
      localProxy = createOptionalLocalProxy((req, res) => shim.handler(req, res), {
        enabled: true,
        host: raw.host ?? '127.0.0.1',
        port: raw.port ?? 18765,
      })
      void localProxy?.ready.catch((error) => warn('dsh-connect-doubao: local proxy failed to start', error))
    } else if (!enabled && localProxy !== undefined) {
      void localProxy.close().catch((error) => warn('dsh-connect-doubao: local proxy failed to stop', error))
      localProxy = undefined
    }
  }
  syncLocalProxy()

  // --- 3. settings page policy ---------------------------------------------
  const effect = (fn: () => (() => void) | void): () => void => {
    if (typeof ctx.effect === 'function') return ctx.effect(fn)
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  }
  const inject = (deps: string[], fn: (child: Record<string, any>) => void): void => {
    if (typeof ctx.inject === 'function') ctx.inject(deps, fn)
  }

  inject(['settings'], (sctx) => {
    const settings = sctx.settings as SettingsService | undefined
    if (!settings) return
    if (typeof settings.configure === 'function') {
      effect(() => settings.configure!({ auto: true }, ctx.fiber))
    }
  })

  // --- 4. adapter / provider / discovery, gated by shim readiness -----------
  let adapterRegistration: AdapterRegistration | undefined
  let directoryRegistration: DirectoryRegistration | undefined
  let invalidateCatalog = (): void => {}
  let registeredAdapter: { invalidate(): void } | undefined

  const directoryEntry = () => ({
    provider: DOUBAO_PROVIDER,
    displayName: DOUBAO_PROVIDER_DISPLAY_NAME,
    settingsNs,
    settingsPath: [],
    declared: false,
  })

  void shim.ready.then(async () => {
    if (stopped) return
    // Optional injection seam: hosts/tests can supply an already-resolved
    // runtime when the pi-ai peers cannot be dynamically imported (e.g. a
    // test workspace without the host's dsh-launch-environment). Production
    // falls back to resolving the real peer packages below.
    const runtime = (ctx as { __piAiRuntime?: DoubaoAdapterRuntime }).__piAiRuntime
      ?? await loadAdapterRuntime()
    if (stopped) return
    if (!runtime) {
      warn('dsh-connect-doubao: pi-ai peer unavailable; provider not registered')
      return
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
        dropAllThinking: () => live(config.dropAllThinking) === true,
      })
      registeredAdapter = handle
      invalidateCatalog = () => handle.invalidate()

      if (ctx.llm) {
        const adapterHandle = ctx.llm.registerAdapter([DOUBAO_PROVIDER], handle.adapter)
        adapterRegistration = normalizeRegistration(adapterHandle)
        const dirHandle = ctx.llm.registerConfigurableProviders([directoryEntry()])
        directoryRegistration = normalizeRegistration(dirHandle) as DirectoryRegistration
        effect(() => () => {
          adapterRegistration?.release?.()
          directoryRegistration?.release?.()
        })
        syncProviderRegistration()
        ctx.llm.registerModelDiscovery(settingsNs, async (request, signal) => {
          if (request.provider !== DOUBAO_PROVIDER) return []
          if (live(config.enabled) === false) return []
          const credential = await resolveActive().catch(() => undefined)
          if (!credential) return []
          const read = await client.fetchModels(credential, signal)
          const liveIds = new Set(read.models.map((model) => model.id))
          const saved = (live(config.lastCatalog) ?? []).filter((model: DoubaoModelInfo) => read.models.length === 0 || liveIds.has(model.id))
          const roster = read.models.length ? mergeRoster(saved, read.models) : mergeRoster(saved.length ? saved : [], catalog.current())
          const state = current()
          const models = deriveCatalog(roster, new Set(live(state.enabledModelIds) ?? []), live(state.contextBudgets) ?? {})
          const imaged = withImageSelection(models, effectiveImageIds(live(state.imageModelIds) ?? [], live(state.imageSelectionExplicit) === true, roster))
          return imaged.map((m) => ({
            id: m.id,
            name: doubaoDisplayName(m),
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
            inputModalities: doubaoModelInput(m),
          }))
        })
      }
    } catch (error) {
      logger.error?.('dsh-connect-doubao: provider registration failed', error)
      return
    }

    // Startup catalog refresh: fail-soft, silent when there is no credential.
    void refreshCatalogOnce()
  }).catch((error) => {
    logger.error?.('dsh-connect-doubao: loopback endpoint failed to start', error)
  })

  function normalizeRegistration(handle: unknown): AdapterRegistration {
    if (typeof handle === 'function') return { release: handle as () => void }
    if (handle && typeof handle === 'object') {
      const h = handle as AdapterRegistration & (() => void)
      return { release: typeof h === 'function' ? h : undefined, replace: h.replace }
    }
    return {}
  }

  function syncProviderRegistration(): void {
    const enabled = live(config.enabled) !== false
    adapterRegistration?.replace?.(enabled ? [DOUBAO_PROVIDER] : [])
    directoryRegistration?.replace?.(enabled ? [directoryEntry()] : [])
  }

  // Single-flight catalog fetch: success is cached 60s, failure 10min. This
  // prevents repeated refresh triggers (settings save, OAuth, discovery) from
  // hammering the upstream model endpoint in a burst.
  const catalogFlight = new CatalogSingleFlight(async () => {
    const credential = await resolveActive()
    const read = await client.fetchModels(credential)
    return read.models
  })

  async function refreshCatalogOnce(): Promise<void> {
    try {
      const models = await catalogFlight.run()
      if (stopped || models === undefined || models.length === 0) return
      const state = current()
      // A live roster replaces any saved rows that are not part of it (e.g. the
      // old static placeholder table), while keeping still-valid saved rows.
      const liveIds = new Set(models.map((model) => model.id))
      const saved = (live(state.lastCatalog) ?? []).filter((model: DoubaoModelInfo) => liveIds.has(model.id))
      const roster = mergeRoster(saved, models)
      // Keep the catalog holder on the FULL roster; selection is applied when the
      // adapter/shim/discovery lists are produced. This way the settings page's
      // "target model" dropdown still offers every upstream model even when the
      // user enabled only a subset in the main model picker.
      catalog.unionBaseline(roster, 'upstream')
      const accounts = await store.accounts()
      catalog.setUsable(accounts.length > 0)
      registeredAdapter?.invalidate()
      invalidateCatalog()
      try { await mutateSettings('lastCatalog', roster) } catch { /* settings service optional in tests */ }
    } catch {
      // No credential / upstream down: keep the static fallback catalog silently.
    }
  }

  // --- 5. all 13 status routes ---------------------------------------------
  const settingsSvc = (): SettingsService | undefined => {
    const found = ctx.get?.('settings') as SettingsService | undefined
    return found && typeof found.describe === 'function' ? found : undefined
  }

  const trustedHosts = (): string[] => {
    const value = live(config.trustedHosts) ?? []
    return Array.isArray(value) ? value.filter((h): h is string => typeof h === 'string') : []
  }

  const readSettings = async (): Promise<unknown> => {
    const svc = settingsSvc()
    if (!svc) return { ns: settingsNs, note: 'settings service unavailable' }
    const entry = svc.describe?.().find((r) => r.ns === settingsNs)
    return entry ? { ns: settingsNs, value: entry.value ?? entry.user ?? {}, revision: entry.revision } : { ns: settingsNs, value: {} }
  }

  const mutateSettings = async (field: string, value: unknown): Promise<unknown> => {
    const svc = settingsSvc()
    if (!svc?.update) throw new Error('settings service unavailable')
    const entry = svc.describe?.().find((r) => r.ns === settingsNs)
    await svc.update(settingsNs, { [field]: value }, entry?.revision)
    if (field === 'accountId' && typeof value === 'string') {
      store.selectAccount(value)
      store.setActiveOverride(undefined)
      // Remember what the LIVE config reports right now. If the host has not
      // committed the new value yet, the next syncSelected() must not treat the
      // still-old live value as an external change and revert this selection.
      const committed = live(config.accountId)
      syncedAccountId = typeof committed === 'string' ? committed : ''
    }
    return { ok: true, field }
  }

  const publicProbes = async () => Object.fromEntries(Object.entries(await poolStore.readAll()).map(
    ([id, { usable, modelId, checkedAtMs, cooldownUntilMs }]) => [id, { usable, modelId, checkedAtMs, cooldownUntilMs }],
  ))
  const usage = async (detail: 'fast' | 'full', refresh = false) => {
    const accounts = await store.accounts()
    const activeId = accounts.find((a) => a.active)?.accountId
    let summary = refresh ? undefined : quota.get(activeId ?? '')
    if (refresh) quota.invalidate(activeId ?? undefined)
    if (activeId && !summary) {
      const credential = await store.credentialFor(activeId).catch(() => undefined)
      if (credential) {
        const raw = await client.fetchQuota(credential).catch(() => undefined)
        if (raw !== undefined) {
          summary = normalizeQuotaSummary(raw)
          quota.set(activeId, summary)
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
      ...activeId ? { activeAccountId: activeId } : {},
    }
  }

  const accountCredits = async () => {
    const accounts = await store.accounts()
    return Promise.all(accounts.map(async (a) => {
      const credential = await store.credentialFor(a.accountId).catch(() => undefined)
      if (!credential) return { accountId: a.accountId, loading: false }
      const raw = await client.fetchQuota(credential).catch(() => undefined)
      if (raw === undefined) return { accountId: a.accountId, loading: false }
      const summary = normalizeQuotaSummary(raw)
      quota.set(a.accountId, summary)
      return {
        accountId: a.accountId,
        remainingPercent: summary.windows.find((w) => !w.unlimited)?.remainingPercent,
        windows: summary.windows,
      }
    }))
  }

  const statusDeps: DoubaoStatusDeps = {
    trustedHosts,
    usage,
    accountCredits,
    accountsRefresh: async () => {
      // Refresh live profile data (nickname / uid) and expiry for every account.
      const accounts = await store.accounts()
      await Promise.all(accounts.map(async (summary) => {
        const credential = await store.credentialFor(summary.accountId).catch(() => undefined)
        if (!credential) return
        const profile = await client.fetchAccountProfile(credential).catch(() => undefined)
        const expiresAtMs = parseSidGuardExpiry(credential.cookies.sid_guard)
        if (!profile && expiresAtMs === undefined) return
        await store.updateProfile(summary.accountId, {
          ...(profile?.uid ? { uid: profile.uid } : {}),
          ...(profile?.nickname ? { nickname: profile.nickname } : {}),
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        }).catch(() => undefined)
      }))
      const probes = await publicProbes()
      return { accounts: await store.accounts(), probes }
    },
    modelsRefresh: async () => {
      await refreshCatalogOnce()
      return { models: catalog.current(), origin: catalog.origin, degraded: catalog.degraded }
    },
    multipliersRefresh: async () => {
      const changed = await refreshMultipliers()
      return { changed, models: catalog.current() }
    },
    probe: async (body) => {
      const modelId = typeof body.modelId === 'string' ? body.modelId : live(config.pool)?.targetModelId ?? ''
      const credential = await resolveActive().catch(() => undefined)
      if (!credential || modelId === '') return { results: [] }
      const started = Date.now()
      let status = 0
      try {
        for await (const event of client.chatStream(credential, {
          model: catalog.current().find((m) => m.id === modelId),
          messages: [{ role: 'user', content: 'ping' }],
          maxTokens: 1,
        } as any, new AbortController().signal)) {
          if (event.type === 'error') status = typeof event.code === 'number' ? event.code : status
        }
      } catch (error) {
        status = upstreamErrorKindOf(0, error) === 'client' ? 400 : 500
      }
      const usable = status === 0
      const record = {
        accountId: credential.accountId, modelId, usable, status,
        checkedAtMs: Date.now(), ttftMs: Date.now() - started,
      }
      if (poolPrefs(current()).enabled) await poolStore.mergeProbe(record)
      return { results: [record] }
    },
    tps: async (body) => {
      const modelId = typeof body.modelId === 'string' ? body.modelId : ''
      const credential = await resolveActive().catch(() => undefined)
      if (!credential || modelId === '') return { results: [] }
      const started = Date.now()
      let chars = 0
      try {
        for await (const event of client.chatStream(credential, {
          model: catalog.current().find((m) => m.id === modelId),
          messages: [{ role: 'user', content: 'Write a short sentence.' }],
          maxTokens: 32,
        } as any, new AbortController().signal)) {
          if (event.type === 'text') chars += event.text.length
        }
      } catch { /* reported as a zero sample below */ }
      const elapsed = Math.max(1, Date.now() - started) / 1000
      return { results: [{ modelId, tokensPerSecond: chars > 0 ? Math.round(chars / 4 / elapsed) : undefined, samples: 1 }] }
    },
    pool: async (action, body) => {
      syncSelected()
      const accountId = typeof body.accountId === 'string' ? body.accountId : ''
      const accounts = await store.accounts()
      if (action === 'state') return {
        ok: true, accounts, activeAccountId: accounts.find(a => a.active)?.accountId ?? '',
        probes: await publicProbes(), pool: poolPrefs(current()),
      }
      if (action === 'activate') {
        if (!accounts.some(a => a.accountId === accountId)) throw new Error('unknown account')
        await mutateSettings('accountId', accountId)
        if (live(config.accountId) !== accountId || store.selectedAccountId() !== accountId) throw new Error('active account did not persist')
        store.setActiveOverride(undefined)
        return { ok: true, activeAccountId: accountId }
      }
      if (action === 'remove') {
        if (!accountId || !accounts.some(a => a.accountId === accountId)) throw new Error('unknown account')
        const wasActive = accounts.find(a => a.accountId === accountId)?.active === true
        const removed = await store.removeAccount(accountId)
        if (!removed) throw new Error('account removal failed')
        await poolStore.remove(accountId)
        const prefs = poolPrefs(current())
        const memberAccountIds = prefs.memberAccountIds.filter(id => id !== accountId)
        const orderAccountIds = prefs.orderAccountIds.filter(id => id !== accountId)
        await mutateSettings('pool', { ...(live(config.pool) ?? {}), memberAccountIds, orderAccountIds })
        if (wasActive) await mutateSettings('accountId', (await store.accounts())[0]?.accountId ?? '')
        return { ok: true, removed: accountId }
      }
      const ids = Array.isArray(body.accountIds) ? body.accountIds : accountId ? [accountId] : undefined
      const rows = (await rankedMembers(current())).filter(r => !ids || ids.includes(r.account.accountId))
      return { members: rows.map((r) => ({ accountId: r.account.accountId, excludedBy: r.excludedBy })) }
    },
    clearCooldown: async (accountId) => {
      const cleared = await poolStore.clearCooldown(accountId)
      return { ok: true, cleared }
    },
    readSettings,
    mutateSettings,
    oauth: async (action, body) => {
      if (action === 'start') return oauthStart()
      syncSelected()
      const loginId = typeof body.loginId === 'string' ? body.loginId : ''
      if (action === 'cancel') return { cancelled: cancelLogin(loginId) }
      const answer = oauthPoll(loginId)
      if (answer.done && 'credential' in answer) {
        await store.saveCredential(answer.credential)
        await mutateSettings('accountId', answer.credential.accountId)
        store.setActiveOverride(undefined)
        // Pull the live profile (nickname) + sid_guard expiry right after sign-in.
        // Use the uid the OAuth browser actually signed in with, not a fallback
        // answer from a possibly-unauthenticated profile endpoint.
        const profile = await client.fetchAccountProfile(answer.credential).catch(() => undefined)
        const expiresAtMs = parseSidGuardExpiry(answer.credential.cookies.sid_guard)
        if (profile?.nickname || expiresAtMs !== undefined) {
          await store.updateProfile(answer.credential.accountId, {
            ...(profile?.nickname ? { nickname: profile.nickname } : {}),
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
          }).catch(() => undefined)
        }
        // Make the live model catalog available without a host restart.
        // A fresh credential invalidates any failure cached before sign-in.
        try {
          catalogFlight.invalidate()
          catalog.setUsable(true)
          await refreshCatalogOnce()
          registeredAdapter?.invalidate()
        } catch { /* catalog refresh is best-effort */ }
        // Return only the sanitized summary: cookies / tokens never cross the HTTP boundary.
        const account = (await store.accounts()).find(a => a.accountId === answer.credential.accountId)
        return { done: true, status: 'done', accountId: answer.credential.accountId, account }
      }
      return answer
    },
    transfer: async (action, body) => {
      if (action === 'preview') return previewTransferFile(body)
      if (action === 'import') return mergeTransferRecords(store, body)
      const accountIds = Array.isArray(body.accountIds) ? body.accountIds.filter((id): id is string => typeof id === 'string') : []
      const all = await Promise.all(accountIds.map((id) => store.credentialForUse(id)))
      return exportTransferBundle(all.filter((c): c is DoubaoCredential => c !== undefined))
    },
    // Read-only checkin: accountId is already an opaque sha256(uid) key;
    // status-routes hashes it once more for the receipt filename. No plaintext
    // uid ever crosses this boundary. fetchDetail is a pure GET — no writes.
    checkinAccountKey: () => {
      const accountId = live(config.accountId)
      return typeof accountId === 'string' && accountId !== '' ? accountId : undefined
    },
    checkinFetchDetail: async (groupCode, signal) => {
      const credential = await resolveActive().catch(() => undefined)
      if (!credential) return undefined
      return client.fetchCheckinDetail(credential, groupCode, signal).catch(() => undefined)
    },
    // Strictly user-triggered: only the POST /verify/open route reaches here,
    // and only the account-row「过验证」button calls that route. An explicit
    // accountId selects that vault credential; otherwise use the active one.
    openVerify: async (accountId) => {
      const credential = accountId
        ? await store.credentialForUse(accountId).catch(() => undefined)
        : await resolveActive().catch(() => undefined)
      if (!credential) return { opened: false, reason: '未找到该账号凭据，请先扫码登录' }
      return openVerifyWindow(credential)
    },
    // Import a login from a pasted browser Cookie header. Validates the cookie
    // against the passport profile, seals it into the vault, switches the
    // active account and refreshes the catalog. Only a sanitized summary is
    // ever returned; raw cookie material stays inside this closure.
    importCookie: async (rawCookie) => {
      let cookies: Record<string, string>
      try {
        cookies = parseCookieHeader(rawCookie)
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      const usable = formatCookieHeader(cookies)
      if (usable === '') return { ok: false, error: '未识别到有效的登录 Cookie' }
      const seed = cookies.uid_tt || cookies.uid || cookies.sessionid || cookies.sid_tt || usable
      const provisional: DoubaoCredential = {
        accountId: doubaoAccountId(seed),
        uid: '',
        source: 'import',
        cookies,
        cookieHeader: usable,
        issuedAtMs: Date.now(),
        provenance: 'cookie-import',
      }
      // 验活必须成功：只有 passport profile 明确返回 uid 才落库。网络错误、
      // 过期 Cookie 或空 profile 一律拒绝，绝不拿粘贴的 uid 字段冒充已验证身份。
      const invalidCookie = { ok: false, error: 'Cookie 无效或已过期：无法获取账号信息，请重新复制登录 Cookie' } as const
      let profile: { uid: string; nickname?: string }
      try {
        profile = await client.fetchAccountProfile(provisional)
      } catch {
        return invalidCookie
      }
      const uid = (profile.uid ?? '').trim()
      if (uid === '') return invalidCookie
      const accountId = doubaoAccountId(uid)
      const expiresAtMs = parseSidGuardExpiry(cookies.sid_guard)
      const credential: DoubaoCredential = {
        accountId,
        uid,
        ...(profile?.nickname ? { nickname: profile.nickname } : {}),
        source: 'import',
        cookies,
        cookieHeader: usable,
        issuedAtMs: Date.now(),
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        provenance: 'cookie-import',
      }
      await store.saveCredential(credential)
      await mutateSettings('accountId', accountId)
      store.setActiveOverride(undefined)
      try {
        catalogFlight.invalidate()
        catalog.setUsable(true)
        await refreshCatalogOnce()
        registeredAdapter?.invalidate()
      } catch { /* catalog refresh is best-effort */ }
      return {
        ok: true,
        accountId,
        ...(profile?.nickname ? { nickname: profile.nickname } : {}),
      }
    },
  }

  inject(['webServer'], (wctx) => {
    const webServer = wctx.webServer as { register(entry: unknown): () => void } | undefined
    if (!webServer) return
    const dispose = registerDoubaoStatusRoutes(
      { webServer: webServer as any, effect: ctx.effect as any },
      statusDeps,
    )
    effect(() => dispose)
  })

  // --- 6. optional image tool ----------------------------------------------
  let disposeImageTool: (() => void) | undefined
  const syncImageTool = (value: any): void => {
    const wanted = live(value.imageToolEnabled) === true
    if (wanted && disposeImageTool === undefined && toolSurface) {
      try {
        const tool = createDoubaoImageTool({
          upstream: client,
          credential: async () => resolveActive(),
          failover: async () => {
            const rows = await rankedMembers(current())
            return pickFromRanked(rows)
          },
        })
        disposeImageTool = toolSurface.register({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          output: {
            schema: {
              type: 'object',
              properties: {
                images: { type: 'array', items: { type: 'string' } },
                accountId: { type: 'string' },
              },
            },
            render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }],
          },
          execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) =>
            tool.invoke(args, exec?.signal),
        })
      } catch (error) {
        warn('dsh-connect-doubao: could not register the image tool', error)
      }
    } else if (!wanted && disposeImageTool !== undefined) {
      disposeImageTool()
      disposeImageTool = undefined
    }
  }
  let toolSurface: { register(tool: unknown): () => void } | undefined
  inject(['tools'], (tctx) => {
    toolSurface = tctx.tools as { register(tool: unknown): () => void } | undefined
    if (!toolSurface) return
    syncImageTool(current())
    tctx.effect?.(() => () => {
      disposeImageTool?.()
      disposeImageTool = undefined
      toolSurface = undefined
    })
  })

  // --- 7. optional web search provider with takeover / restore -------------
  let webSurface: { registerSearchProvider(provider: unknown): () => void } | undefined
  let disposeSearch: (() => void) | undefined
  let webEntrySnapshot: SettingsDescriptorLike | undefined
  let restorePlan: RestorePlan | undefined
  let searchGeneration = 0
  let takeoverInFlight = false

  const webSettings = (): SettingsService | undefined => settingsSvc()

  const webDescriptor = (): SettingsDescriptorLike | undefined =>
    webSettings()?.describe?.().find((r) => r.ns === 'web')

  const applySearchProviderSetting = async (plan: RestorePlan): Promise<boolean> => {
    const svc = webSettings()
    if (!svc?.mutate) return false
    const entry = webDescriptor()
    const ops = plan.kind === 'set'
      ? [{ op: 'set', path: ['searchProvider'], value: plan.value }]
      : [{ op: 'unset', path: ['searchProvider'] }]
    try {
      await svc.mutate('web', ops, entry?.revision)
      return true
    } catch (error) {
      warn('dsh-connect-doubao: could not update web.searchProvider', error)
      return false
    }
  }

  const takeOver = async (generation: number): Promise<void> => {
    if (disposeSearch === undefined || takeoverInFlight) return
    const svc = webSettings()
    if (!svc) return
    takeoverInFlight = true
    try {
      const entry = webDescriptor()
      const user = asRecord(entry?.user)
      const decision = providerTakeoverDecision(entry ? { user } : undefined, DOUBAO_SEARCH_PROVIDER_ID)
      if (decision.kind === 'skip') return
      webEntrySnapshot = entry
      restorePlan = decision.restore
      const applied = await applySearchProviderSetting({ kind: 'set', value: DOUBAO_SEARCH_PROVIDER_ID })
      if (generation !== searchGeneration) {
        if (applied && restorePlan) await applySearchProviderSetting(restorePlan)
        return
      }
    } finally {
      takeoverInFlight = false
    }
  }

  const restore = async (): Promise<void> => {
    const svc = webSettings()
    if (!svc || restorePlan === undefined) return
    const entry = webDescriptor()
    const currentValue = asRecord(entry?.user).searchProvider
    const decision = providerRestoreDecision(
      restorePlan,
      typeof currentValue === 'string' ? currentValue : undefined,
      DOUBAO_SEARCH_PROVIDER_ID,
    )
    if (decision.kind === 'apply') await applySearchProviderSetting(decision.plan)
    restorePlan = undefined
    webEntrySnapshot = undefined
  }

  const syncSearch = (value: any): void => {
    searchGeneration += 1
    const generation = searchGeneration
    const enabled = live(value.webSearch)?.enabled === true
    if (enabled) {
      if (disposeSearch === undefined && webSurface) {
        const provider = createDoubaoSearchProvider({
          upstream: client,
          credential: () => resolveActive(),
          agentic: () => live(current().webSearch)?.agentic === true,
          maxContentChars: () => live(current().webSearch)?.maxContentChars ?? 30000,
        })
        try {
          disposeSearch = webSurface.registerSearchProvider(provider)
        } catch (error) {
          warn('dsh-connect-doubao: could not register the search provider', error)
        }
      }
      void takeOver(generation)
    } else {
      disposeSearch?.()
      disposeSearch = undefined
      void restore()
    }
  }

  inject(['web'], (wctx) => {
    webSurface = wctx.web as { registerSearchProvider(provider: unknown): () => void } | undefined
    if (!webSurface) return
    syncSearch(current())
    wctx.effect?.(() => () => {
      disposeSearch?.()
      disposeSearch = undefined
      webSurface = undefined
      void restore()
    })
  })

  // --- 8. 6h multiplier refresh timer (reprices rows only) ------------------
  let multiplierTimer: ReturnType<typeof setTimeout> | undefined
  async function refreshMultipliers(): Promise<number> {
    try {
      const credential = await resolveActive()
      const read = await client.fetchModels(credential)
      if (read.models.length === 0) return 0
      const before = catalog.current()
      const changed = catalog.applyLiveMultipliers(read.models)
      if (changed) {
        registeredAdapter?.invalidate()
        invalidateCatalog()
      }
      return changed ? read.models.length : 0
    } catch {
      return 0
    }
  }
  const armMultiplierTimer = (): void => {
    if (multiplierTimer !== undefined) clearTimeout(multiplierTimer)
    const hours = multiplierRefreshHoursOf(poolPrefs(current()))
    const delay = multiplierRefreshIntervalMs(hours)
    multiplierTimer = setTimeout(() => {
      multiplierTimer = undefined
      void refreshMultipliers().finally(() => {
        if (!stopped && live(config.autoRefreshMultipliers) !== false) armMultiplierTimer()
      })
    }, delay)
    // A long refresh cadence must not keep the process alive on its own.
    multiplierTimer.unref?.()
  }
  const syncMultiplierTimer = (): void => {
    if (live(config.autoRefreshMultipliers) !== false) armMultiplierTimer()
    else if (multiplierTimer !== undefined) {
      clearTimeout(multiplierTimer)
      multiplierTimer = undefined
    }
  }
  syncMultiplierTimer()
  effect(() => () => {
    if (multiplierTimer !== undefined) clearTimeout(multiplierTimer)
    multiplierTimer = undefined
  })

  // --- 9. volatile hot update ----------------------------------------------
  ctx.on?.('loader/volatile-update', () => {
    if (stopped) return
    try {
      syncProviderRegistration()
      syncImageTool(current())
      syncSearch(current())
      syncMultiplierTimer()
      syncLocalProxy()
      const accounts = store.accounts().catch(() => [])
      void accounts.then((list) => catalog.setUsable(list.length > 0))
      registeredAdapter?.invalidate()
      invalidateCatalog()
    } catch (error) {
      logger.error?.('dsh-connect-doubao: volatile update failed', error)
    }
  })

  // --- 10. clean dispose ----------------------------------------------------
  effect(() => async () => {
    stopped = true
    if (multiplierTimer !== undefined) clearTimeout(multiplierTimer)
    disposeImageTool?.()
    disposeSearch?.()
    if (restorePlan) void restore()
    if (localProxy) void localProxy.close()
    adapterRegistration?.release?.()
    directoryRegistration?.release?.()
    await shim.close()
  })
}

export default { name, inject, apply, Config, asVolatile }
