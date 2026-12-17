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

import { DOUBAO_PROVIDER, DOUBAO_PROVIDER_DISPLAY_NAME, DOUBAO_STREAM_IDLE_TIMEOUT_MS, DOUBAO_CREDIT_HEADER } from './constants'
import type { DoubaoModelInfo } from './types'
import { doubaoCreditRequestId } from './shim'

/** The identity stamped on every pi-ai model (distinct from the route id). */
export const DOUBAO_MODEL_IDENTITY = 'doubao'
/** Marker the host uses for assistant turns produced by a foreign provider. */
export const HOST_FOREIGN_API = 'dsh-foreign'
/** Provider ids whose assistant turns this bundle owns. */
export const DOUBAO_OWNED_ROUTES = [DOUBAO_PROVIDER]
/** Fallback prompt when no system message exists (a placeholder beats a 400). */
export const DOUBAO_FALLBACK_SYSTEM_PROMPT = 'You are a helpful assistant.'
/** Default reasoning tier for models with no declared tier. */
export const DOUBAO_DEFAULT_EFFORT = 'high'
/** No per-token pricing is knowable for a subscription quota. */
export const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * Image budgets that satisfy BOTH the DSH 0.2.x and 0.3.x field names at once.
 * The caps are intentionally high: their job is to keep image-heavy sessions
 * from being dropped before the host's own image offload policy applies.
 */
export const REQUEST_IMAGE_BUDGETS = {
  maxRequestImages: 1e6,
  imageOffloadCountQuantum: 1e6,
  maxRequestImageBytes: 20971520,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
  maxImageBytes: 1048576,
  requestImageBudgetCount: 14,
}

/**
 * Inert pi-ai auth plane. The Doubao route authenticates only through the shim
 * shared secret returned by `resolveApiKey`, so every ambient credential
 * question answers "nothing stored, nothing set".
 */
export const INERT_AUTH = {
  credentials: {
    async read() { return undefined },
    async list() { return [] },
    async modify() { throw new Error('dsh-connect-doubao: the doubao route has no pi-ai credential lifecycle') },
    async delete() { return undefined },
  },
  authContext: {
    async env() { return undefined },
    async fileExists() { return false },
  },
}

/** pi-ai input modalities: images only when the model advertises them. */
export function doubaoModelInput(info: DoubaoModelInfo): string[] {
  return info.multimodal === true || info.supportsImages === true ? ['text', 'image'] : ['text']
}

/** Display name with the upstream credit multiplier, as the selector renders it. */
export function doubaoDisplayName(info: DoubaoModelInfo): string {
  return info.creditMultiplier === undefined ? info.name : `${info.name} · x${info.creditMultiplier.toFixed(2)}`
}

/** Badge rendered next to a model in the host model selector. */
export interface DoubaoModelBadge {
  text: string | { en: string; zh: string }
  tone: 'free' | 'promo'
}

/** Resolve a selector badge for free or promotional models. */
export function resolveDoubaoModelBadge(info: DoubaoModelInfo): DoubaoModelBadge | undefined {
  const rateLabel = info.rateLabel?.trim() ?? ''
  if (info.creditMultiplier === 0 || rateLabel.includes('免费')) {
    return {
      text: { zh: rateLabel || '免费', en: 'Free' },
      tone: 'free',
    }
  }
  if (rateLabel.includes('限时') || rateLabel.includes('优惠') || rateLabel.includes('新上线')) {
    return {
      text: { zh: rateLabel, en: rateLabel },
      tone: 'promo',
    }
  }
  return undefined
}

/** Map only the thinking levels the model actually advertises. */
export function doubaoThinkingLevelMap(info: DoubaoModelInfo): Record<string, string | null> | undefined {
  const supported = info.reasoning?.supportedEfforts?.filter((effort) => THINKING_LEVELS.includes(effort))
  if (supported === undefined || supported.length === 0) return undefined
  const map: Record<string, string | null> = Object.fromEntries(
    THINKING_LEVELS.map((level) => [level, supported.includes(level) ? level : null]),
  )
  map.off = info.reasoning?.canDisableThinking === true && info.reasoning?.refusesOff !== true ? 'off' : null
  return map
}

/** Build one pi-ai model descriptor pointing at the loopback shim. */
export function toPiModel(
  info: DoubaoModelInfo,
  baseUrl: string,
  options: {
    identity?: string
    midConvoSystemMessages?: boolean
    sessionAffinity?: boolean
  } = {},
): Record<string, unknown> {
  const identity = options.identity ?? DOUBAO_MODEL_IDENTITY
  const thinkingLevelMap = doubaoThinkingLevelMap(info)
  const compat: Record<string, unknown> = {
    ...(options.midConvoSystemMessages === true
      ? { supportsReasoningEffort: thinkingLevelMap !== undefined, supportsMidConvoSystemMessages: true }
      : { supportsReasoningEffort: thinkingLevelMap !== undefined }),
    // Route B: pi-ai stamps the host session id; the shim maps it to a digest.
    ...(options.sessionAffinity === true ? {
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: 'openai',
    } : {}),
  }
  return {
    id: info.id,
    name: doubaoDisplayName(info),
    api: 'openai-completions',
    provider: identity,
    baseUrl,
    input: doubaoModelInput(info),
    cost: NO_COST,
    contextWindow: info.contextWindow,
    maxTokens: info.maxTokens,
    reasoning: thinkingLevelMap !== undefined,
    ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
    compat,
  }
}

// ---------------------------------------------------------------------------
// Transcript shape bridging (never imports pi-ai statically)
// ---------------------------------------------------------------------------

type AnyRecord = Record<string, unknown>

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The text of a system message, whether it is a string or text blocks. */
function systemTextOf(message: AnyRecord): string {
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const texts: string[] = []
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
  }
  return texts.join('\n\n')
}

/** Replay one 0.87 system message's tool deltas into `state`. */
function replayToolState(message: AnyRecord, state: Map<string, unknown>): void {
  if (Array.isArray(message.toolsRemoved)) {
    for (const tool of message.toolsRemoved) {
      if (isRecord(tool) && typeof tool.name === 'string') state.delete(tool.name)
    }
  }
  if (Array.isArray(message.toolsAdded)) {
    for (const tool of message.toolsAdded) {
      if (isRecord(tool) && typeof tool.name === 'string') state.set(tool.name, tool)
    }
  }
}

/**
 * Rewrite a 0.87-shaped transcript into the flat 0.85 shape. Idempotent: a
 * context that already has `systemPrompt` is returned byte-for-byte.
 */
export function adaptLegacyPiAiContext<T>(context: T): T {
  if (!isRecord(context)) return context
  if (context.systemPrompt) return context
  const messages = Array.isArray(context.messages) ? context.messages : undefined
  if (messages === undefined) return context
  const systemTexts: string[] = []
  const rest: unknown[] = []
  const toolState = new Map<string, unknown>()
  let sawSystem = false
  for (const message of messages) {
    if (!isRecord(message) || message.role !== 'system') {
      rest.push(message)
      continue
    }
    sawSystem = true
    const text = systemTextOf(message)
    if (text !== '') systemTexts.push(text)
    replayToolState(message, toolState)
  }
  const needsFallback = !sawSystem && rest.length > 0 && (!isRecord(rest[0]) || rest[0].role !== 'system')
  if (!sawSystem && !needsFallback) return context
  const systemPrompt = systemTexts.length > 0
    ? systemTexts.join('\n\n')
    : sawSystem ? undefined : DOUBAO_FALLBACK_SYSTEM_PROMPT
  const tools = Array.isArray(context.tools) ? undefined : [...toolState.values()]
  return {
    ...context,
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(tools !== undefined && tools.length > 0 ? { tools } : {}),
    messages: rest,
  } as T
}

/**
 * Fold a raw context into the normalized transcript pi-ai 1.x consumes: a
 * leading system message carrying both the prompt and `toolsAdded`. Idempotent.
 */
export function foldModernContext<T>(context: T): T {
  if (!isRecord(context)) return context
  const prompt = context.systemPrompt
  const tools = context.tools
  const hasPrompt = typeof prompt === 'string' && prompt !== ''
  const hasTools = Array.isArray(tools) && tools.length > 0
  if (!hasPrompt && !hasTools) return context
  const system: AnyRecord = {
    role: 'system',
    content: prompt ?? '',
    ...(hasTools ? { toolsAdded: tools } : {}),
    timestamp: 0,
  }
  const { systemPrompt: _prompt, tools: _tools, ...rest } = context
  return { ...rest, messages: [system, ...(Array.isArray(context.messages) ? context.messages : [])] } as T
}

/**
 * Rewrite historical assistant turns so their identity matches this adapter.
 * pi-ai only replays a `thinking` block when provider/api/model all match.
 */
export function alignAssistantIdentities<T>(
  context: T,
  identity = DOUBAO_MODEL_IDENTITY,
  ownedRoutes: string[] = DOUBAO_OWNED_ROUTES,
): T {
  if (!isRecord(context) || !Array.isArray(context.messages)) return context
  const owned = new Set(ownedRoutes)
  let changed = false
  const next = context.messages.map((message) => {
    if (!isRecord(message) || message.role !== 'assistant') return message
    const provider = message.provider
    if (typeof provider !== 'string' || (!owned.has(provider) && provider !== identity)) return message
    const providerAligned = provider === identity
    const apiAligned = message.api !== HOST_FOREIGN_API
    if (providerAligned && apiAligned) return message
    changed = true
    const aligned: AnyRecord = { ...message }
    if (!providerAligned) aligned.provider = identity
    if (!apiAligned) aligned.api = 'openai-completions'
    return aligned
  })
  return changed ? { ...context, messages: next } as T : context
}

interface BlockHit { messageIndex: number; blockIndex: number }

function blocksOf(message: unknown): unknown[] {
  if (!isRecord(message) || !Array.isArray(message.content)) return []
  return message.content
}

function foreignThinkingOf(context: AnyRecord, identity: string, requestModelId?: string): BlockHit[] {
  const messages = context.messages
  if (!Array.isArray(messages)) return []
  const found: BlockHit[] = []
  messages.forEach((message, messageIndex) => {
    if (!isRecord(message) || message.role !== 'assistant') return
    blocksOf(message).forEach((block, blockIndex) => {
      if (!isRecord(block) || block.type !== 'thinking') return
      if (isForeignAssistant(message, identity, requestModelId)) found.push({ messageIndex, blockIndex })
    })
  })
  return found
}

function isForeignAssistant(message: AnyRecord, identity: string, requestModelId?: string): boolean {
  if (message.api === HOST_FOREIGN_API) return true
  const provider = message.provider
  if (typeof provider !== 'string' || (provider !== identity && !DOUBAO_OWNED_ROUTES.includes(provider))) return true
  return requestModelId !== undefined && typeof message.model === 'string' && message.model !== requestModelId
}

function isCrossProviderAssistant(message: unknown, identity: string): boolean {
  if (!isRecord(message) || message.role !== 'assistant') return false
  if (message.api === HOST_FOREIGN_API) return true
  const provider = message.provider
  if (typeof provider !== 'string') return true
  return provider !== identity && !DOUBAO_OWNED_ROUTES.includes(provider)
}

function allThinkingOf(context: AnyRecord): BlockHit[] {
  const messages = context.messages
  if (!Array.isArray(messages)) return []
  const found: BlockHit[] = []
  messages.forEach((message, messageIndex) => {
    blocksOf(message).forEach((block, blockIndex) => {
      if (isRecord(block) && block.type === 'thinking') found.push({ messageIndex, blockIndex })
    })
  })
  return found
}

function dropThinkingBlocks<T>(context: T, affected: BlockHit[]): T {
  if (!isRecord(context) || !Array.isArray(context.messages) || affected.length === 0) return context
  const byMessage = new Map<number, Set<number>>()
  for (const hit of affected) {
    const set = byMessage.get(hit.messageIndex) ?? new Set<number>()
    set.add(hit.blockIndex)
    byMessage.set(hit.messageIndex, set)
  }
  const messages = context.messages.map((message, index) => {
    const remove = byMessage.get(index)
    if (remove === undefined) return message
    return { ...(message as AnyRecord), content: blocksOf(message).filter((_, i) => !remove.has(i)) }
  })
  return { ...context, messages } as T
}

export interface ThinkingRepairOptions {
  dropForeignThinking?: boolean
  dropAllThinking?: boolean
  onForeignThinking?: (blocks: BlockHit[]) => void
}

/** Pick and apply the transcript repair. `dropAll` takes precedence. */
export function applyTranscriptRepair<T>(
  context: T,
  repair: ThinkingRepairOptions | undefined,
  identity = DOUBAO_MODEL_IDENTITY,
  requestModelId?: string,
): T {
  if (!isRecord(context)) return context
  const affected = repair?.dropAllThinking === true
    ? allThinkingOf(context)
    : repair?.dropForeignThinking === true
      ? foreignThinkingOf(context, identity, requestModelId)
      : (() => {
        const messages =Array.isArray(context.messages) ? context.messages : []
        return foreignThinkingOf(context, identity).filter((hit) => isCrossProviderAssistant(messages[hit.messageIndex], identity))
      })()
  if (affected.length === 0) return context
  try { repair?.onForeignThinking?.(affected) } catch { /* diagnostics must never break a turn */ }
  return dropThinkingBlocks(context, affected)
}

/** The full prepare pipeline used by the api wrapper. */
export function prepareContext<T>(
  context: T,
  generation: 'legacy' | 'modern',
  repair: ThinkingRepairOptions | undefined,
  options: { identity?: string; requestModelId?: string } = {},
): T {
  const identity = options.identity ?? DOUBAO_MODEL_IDENTITY
  const shaped = generation === 'modern' ? foldModernContext(context) : adaptLegacyPiAiContext(context)
  const aligned = alignAssistantIdentities(shaped, identity, DOUBAO_OWNED_ROUTES)
  return applyTranscriptRepair(aligned, repair, identity, options.requestModelId)
}

// ---------------------------------------------------------------------------
// Credit header
// ---------------------------------------------------------------------------

type StreamFn = (model: AnyRecord, context: unknown, options: unknown) => unknown

function streamFn(api: AnyRecord, name: 'stream' | 'streamSimple'): StreamFn {
  const fn = api[name]
  if (typeof fn !== 'function') return () => undefined
  return fn as StreamFn
}

/** Stamp the process-local correlation id on the loopback request. */
export function withCreditHeader(api: AnyRecord): AnyRecord {
  const withHeader = (model: AnyRecord): AnyRecord => {
    const id = doubaoCreditRequestId()
    return id === undefined ? model : {
      ...model,
      headers: { ...(model.headers as AnyRecord | undefined), [DOUBAO_CREDIT_HEADER]: id },
    }
  }
  const originalStream = streamFn(api, 'stream')
  const originalSimple = streamFn(api, 'streamSimple')
  return {
    ...api,
    stream: (model: AnyRecord, context: unknown, options: unknown) => originalStream(withHeader(model), context, options),
    streamSimple: (model: AnyRecord, context: unknown, options: unknown) => originalSimple(withHeader(model), context, options),
  }
}

/** Wrap an api so both stream entry points receive a generation-compatible context. */
export function withLegacyContext(
  api: AnyRecord,
  generation: 'legacy' | 'modern',
  repair: ThinkingRepairOptions | undefined,
): AnyRecord {
  const originalStream = streamFn(api, 'stream')
  const originalSimple = streamFn(api, 'streamSimple')
  const prepare = (context: unknown, modelId?: string) => prepareContext(context, generation, repair, { requestModelId: modelId })
  return {
    ...api,
    stream: (model: AnyRecord, context: unknown, options: unknown) => originalStream(model, prepare(context, model.id as string | undefined), options),
    streamSimple: (model: AnyRecord, context: unknown, options: unknown) => originalSimple(model, prepare(context, model.id as string | undefined), options),
  }
}

// ---------------------------------------------------------------------------
// Adapter assembly
// ---------------------------------------------------------------------------

/** Minimal shim surface the adapter needs. */
export interface DoubaoAdapterShim {
  baseUrl(): string
  token(): string
}

/** Minimal catalog surface the adapter needs. */
export interface DoubaoAdapterCatalog {
  current(): DoubaoModelInfo[]
}

/** Runtime-provided pi-ai constructors (never statically imported). */
export interface DoubaoAdapterRuntime {
  createProvider(input: AnyRecord): AnyRecord
  openAICompletionsApi(): AnyRecord
  PiAiAdapter: new (options: AnyRecord, ...rest: unknown[]) => AnyRecord
}

export interface DoubaoAdapterDeps {
  shim: DoubaoAdapterShim
  catalog: DoubaoAdapterCatalog
  /** Supplied by Stage 3, which resolves the optional pi-ai peer at runtime. */
  runtime: DoubaoAdapterRuntime
  provider?: string
  displayName?: string
  modelIdentity?: string
  generation?: 'legacy' | 'modern'
  sessionConversationId?: () => boolean
  dropForeignThinking?: () => boolean
  dropAllThinking?: () => boolean
  onForeignThinking?: (blocks: BlockHit[]) => void
}

export interface DoubaoAdapterHandle {
  adapter: AnyRecord
  invalidate(): void
  listModels(): AnyRecord[]
  resolveModelBadge(modelId: string): DoubaoModelBadge | undefined
}

/**
 * Assemble the adapter. Model descriptors are rebuilt on every read so the
 * shim's ephemeral port applies from the first snapshot after startup.
 */
export function createDoubaoAdapter(deps: DoubaoAdapterDeps): DoubaoAdapterHandle {
  const { shim, catalog, runtime } = deps
  const providerId = deps.provider ?? DOUBAO_PROVIDER
  const providerName = deps.displayName ?? DOUBAO_PROVIDER_DISPLAY_NAME
  const modelIdentity = deps.modelIdentity ?? DOUBAO_MODEL_IDENTITY
  const generation = deps.generation ?? 'modern'

  const buildModels = (): AnyRecord[] => {
    const baseUrl = `${shim.baseUrl()}/v1`
    return catalog.current().map((info) => toPiModel(info, baseUrl, {
      identity: modelIdentity,
      sessionAffinity: deps.sessionConversationId?.() === true,
    }))
  }

  const api = withLegacyContext(withCreditHeader(runtime.openAICompletionsApi()), generation, {
    get dropForeignThinking() { return deps.dropForeignThinking?.() === true },
    get dropAllThinking() { return deps.dropAllThinking?.() === true },
    ...(deps.onForeignThinking === undefined ? {} : { onForeignThinking: deps.onForeignThinking }),
  })

  const provider = {
    ...runtime.createProvider({
      id: providerId,
      name: providerName,
      auth: { apiKey: {
        name: 'Doubao shim bearer token',
        async resolve({ credential }: { credential?: { key?: string } }) {
          const apiKey = credential?.key
          return apiKey === undefined || apiKey.length === 0 ? undefined : {
            auth: { apiKey },
            source: 'Doubao',
          }
        },
      } },
      models: buildModels(),
      api,
    }),
    getModels: buildModels,
  }

  const profileFor = (key: string): AnyRecord => ({
    provider: key,
    displayName: providerName,
    streamIdleTimeoutMs: DOUBAO_STREAM_IDLE_TIMEOUT_MS,
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    reasoning: DOUBAO_DEFAULT_EFFORT,
    ...REQUEST_IMAGE_BUDGETS,
    piProvider: key === providerId ? provider : { ...provider, id: key },
  })

  let profiles = new Map<string, AnyRecord>([[providerId, profileFor(providerId)]])

  const resolveModelBadge = (modelId: string): DoubaoModelBadge | undefined => {
    const found = catalog.current().find((info) => info.id === modelId)
    return found === undefined ? undefined : resolveDoubaoModelBadge(found)
  }

  return {
    adapter: new runtime.PiAiAdapter({
      profiles: () => profiles,
      auth: INERT_AUTH,
      resolveApiKey: async () => shim.token(),
      resolveModelBadge,
    }),
    invalidate: () => { profiles = new Map([[providerId, profileFor(providerId)]]) },
    listModels: buildModels,
    resolveModelBadge,
  }
}
