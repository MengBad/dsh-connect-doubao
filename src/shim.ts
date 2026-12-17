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

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { DOUBAO_CREDIT_HEADER, DOUBAO_STREAM_IDLE_TIMEOUT_MS, DOUBAO_PROVIDER } from './constants'
import { extractToolResponseFromText } from './tool-recovery'
import {
  responsesBodyToChatRequest,
  completionToResponsesObject,
  pipeChatSseToResponsesSse,
} from './responses'
import type { DoubaoCredential, DoubaoModelInfo, UpstreamErrorKind } from './types'

/** Maximum accepted chat-completion request body (20 MiB, matches image budget). */
export const DOUBAO_REQUEST_BODY_LIMIT = 20 * 1024 * 1024

/** Gap before a failover retry, so the upstream's window can breathe. */
export const DOUBAO_FAILOVER_GAP_MS = 2_000

/** A failure returned by the injected upstream client. */
export interface DoubaoChatFailure {
  ok: false
  kind: UpstreamErrorKind
  status: number
  message: string
}

/** A successful upstream chat call carrying a raw SSE body. */
export interface DoubaoChatSuccess {
  ok: true
  response: { body: ReadableStream<Uint8Array> | null }
  usage?: Record<string, unknown>
}

export type DoubaoChatResult = DoubaoChatSuccess | DoubaoChatFailure

/** Minimal credential store surface the shim needs. */
export interface DoubaoShimStore {
  resolve(): Promise<DoubaoCredential>
  /** The user-selected account, if any (pool preselection may override it at resolve time). */
  selectedAccountId?(): string | undefined
  credentialForUse?(accountId: string): Promise<DoubaoCredential | undefined>
}

/** Minimal upstream client surface the shim needs. */
export interface DoubaoShimClient {
  chatStream(
    credential: DoubaoCredential,
    body: string,
    signal: AbortSignal,
  ): Promise<DoubaoChatResult>
}

/** Minimal catalog surface the shim needs. */
export interface DoubaoShimCatalog {
  current(): DoubaoModelInfo[]
}

/** Failure measurement reported back to the pool after a turn. */
export interface DoubaoAccountFailure {
  status: number
  kind: UpstreamErrorKind
  message: string
  modelId?: string
}

export interface DoubaoShimLogger {
  warn?(...args: unknown[]): void
  error?(...args: unknown[]): void
}

/** Everything the shim receives from the Stage-3 assembler. */
export interface DoubaoShimDeps {
  store: DoubaoShimStore
  client: DoubaoShimClient
  catalog: DoubaoShimCatalog
  /** Account-pool pre-selection, run before every request. */
  prepareAccount?: (signal: AbortSignal) => Promise<void>
  /** Pick the next usable account that has not been tried yet. */
  failoverAccount?: (triedAccountIds: string[]) => Promise<DoubaoCredential | undefined>
  /** Uniform failure measurement sink, called once per failed attempt. */
  onAccountFailure?: (accountId: string, failure: DoubaoAccountFailure) => void
  /** Called with the credit correlation id and the settled charge. */
  onCredit?: (id: string, credit: number) => void
  logger?: DoubaoShimLogger
  /** Override the failover gap (tests set 0). */
  failoverGapMs?: number
  /** Override the secret (tests inject a deterministic value). */
  secret?: string
}

/** Handle exposed by the loopback shim. */
export interface DoubaoShim {
  ready: Promise<void>
  baseUrl(): string
  token(): string
  /** The core handler, reusable by an optional persistent local proxy. */
  handler(req: IncomingMessage, res: ServerResponse): void
  close(): Promise<void>
}

/** Error thrown when a request body exceeds the cap. */
export class RequestBodyTooLargeError extends Error {
  readonly limitBytes: number
  constructor(limitBytes: number) {
    super(`request body too large (limit ${limitBytes} bytes)`)
    this.name = 'RequestBodyTooLargeError'
    this.limitBytes = limitBytes
  }
}

// ---------------------------------------------------------------------------
// Loopback gates
// ---------------------------------------------------------------------------

/** Peel the port (and IPv6 brackets) off a Host header. */
function hostnameOfHost(host: string): string {
  const value = host.trim()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end === -1 ? value : value.slice(1, end)
  }
  const colon = value.lastIndexOf(':')
  return colon === -1 ? value : value.slice(0, colon)
}

function isIpv4Loopback(name: string): boolean {
  return /^127(?:\.\d{1,3}){3}$/.test(name)
}

/** Whether a Host header names the loopback interface. Absent Host is refused. */
export function hostIsLoopback(host: string | undefined): boolean {
  if (host === undefined || host.trim() === '') return false
  const value = hostnameOfHost(host).toLowerCase()
  return value === 'localhost' || value === '::1' || isIpv4Loopback(value)
}

/** Whether a browser Origin may drive the route. Absent Origin passes. */
export function originIsLoopback(origin: string | undefined): boolean {
  if (origin === undefined || origin.trim() === '') return true
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    return hostIsLoopback(parsed.hostname)
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Turn-credit capture (AsyncLocalStorage correlation, WorkBuddy parity)
// ---------------------------------------------------------------------------

interface DoubaoTurnCapture {
  id: string
  credits?: number
}

const turnStore = new AsyncLocalStorage<DoubaoTurnCapture>()
const pendingCaptures = new Map<string, DoubaoTurnCapture>()

/** Process-local correlation id handed only to the authenticated shim. */
export function doubaoCreditRequestId(): string | undefined {
  return turnStore.getStore()?.id
}

/** Accept a charge only while the owning request is still live. */
export function recordDoubaoTurnUsage(id: string | undefined, credit: number): void {
  const capture = typeof id === 'string' ? pendingCaptures.get(id) : undefined
  if (capture === undefined || !Number.isFinite(credit) || credit < 0) return
  const total = (capture.credits ?? 0) + credit
  if (Number.isFinite(total)) capture.credits = total
}

/**
 * Wrap an upstream event stream so a settled credit charge is attached to the
 * `usage` event just before the finish event, then the correlation is dropped.
 */
export async function* captureDoubaoTurnUsage<T extends { type: string; usage?: Record<string, unknown> }>(
  stream: () => AsyncIterable<T>,
): AsyncGenerator<T> {
  const capture: DoubaoTurnCapture = { id: randomUUID() }
  const iterator = turnStore.run(capture, () => stream()[Symbol.asyncIterator]())
  pendingCaptures.set(capture.id, capture)
  let heldUsage: T | undefined
  try {
    for (;;) {
      const result = await turnStore.run(capture, () => iterator.next())
      if (result.done === true) {
        if (heldUsage !== undefined) {
          yield {
            ...heldUsage,
            usage: { ...heldUsage.usage, doubaoCredits: capture.credits ?? null },
          }
        }
        break
      }
      const event = result.value
      if (event.type === 'usage') {
        heldUsage = event
        continue
      }
      if (event.type === 'finish' && heldUsage !== undefined) {
        yield {
          ...heldUsage,
          usage: { ...heldUsage.usage, doubaoCredits: capture.credits ?? null },
        }
        heldUsage = undefined
      }
      yield event
    }
  } finally {
    pendingCaptures.delete(capture.id)
  }
}

// ---------------------------------------------------------------------------
// Failover classification
// ---------------------------------------------------------------------------

/**
 * True only for account-level faults. A malformed request (`client`), a
 * moderation refusal, or a model that does not exist is answered identically by
 * every account, so walking the pool would only burn requests.
 */
export function isFailoverWorthy(kind: UpstreamErrorKind): boolean {
  return kind === 'quota_exhausted'
    || kind === 'rate_limit'
    || kind === 'risk_challenge'
    || kind === 'session_dead'
    || kind === 'transport'
    || kind === 'server'
}

/** Chinese phrase for the in-reply failover notice. */
export function failoverReasonText(kind: UpstreamErrorKind): string {
  switch (kind) {
    case 'quota_exhausted': return '额度已用尽'
    case 'rate_limit': return '被限流'
    case 'risk_challenge': return '触发风控校验'
    case 'session_dead': return '登录已失效'
    case 'transport': return '网络连接失败'
    case 'server': return '上游服务异常'
    default: return '暂时不可用'
  }
}

/** A readable, token-free account name. */
function describeAccount(credential: DoubaoCredential): string {
  if (credential.nickname !== undefined && credential.nickname !== '') return credential.nickname
  if (credential.uid !== '') return credential.uid
  return credential.accountId
}

function failoverNoticeText(from: string, reason: string): string {
  return `> [dsh-connect-doubao] 「${from}」${reason}，已改用池中另一个账号回答\n\n`
}

/**拒答类错误映射到宿主能理解的 OpenAI 风格 type。 */
function hostErrorType(kind: UpstreamErrorKind): string {
  switch (kind) {
    case 'quota_exhausted': return 'quota_exhausted'
    case 'rate_limit': return 'rate_limit'
    case 'risk_challenge': return 'risk_challenge'
    case 'session_dead': return 'session_dead'
    case 'client': return 'client'
    case 'content_moderation': return 'content_moderation'
    case 'model_unavailable': return 'model_unavailable'
    case 'transport': return 'transport'
    case 'server': return 'server'
  }
}

function kindStatus(kind: UpstreamErrorKind): number {
  switch (kind) {
    case 'quota_exhausted': return 402
    case 'rate_limit': return 429
    // DSH treats upstream 401/403 as an invalid API key (AUTH overlay) and
    // suppresses the real message. 400 keeps our actionable Chinese guidance
    // visible and does not trigger a provider retry, so account-level
    // failover below still decides what to do next.
    case 'risk_challenge': return 400
    case 'session_dead': return 400
    case 'client': return 400
    case 'content_moderation': return 403
    case 'model_unavailable': return 502
    case 'transport': return 502
    case 'server': return 502
  }
}

/** Operational guidance surfaced verbatim instead of being swallowed as AUTH. */
function kindGuidance(kind: UpstreamErrorKind): string | undefined {
  switch (kind) {
    case 'risk_challenge':
      return '豆包触发风控校验：请点击 设置 → 豆包 账号行的「过验证」按钮，在弹出的对应会话窗口发一句话完成验证后再试'
    case 'session_dead':
      return '豆包登录态已失效：请在 设置 → 豆包 中重新扫码登录'
    default:
      return undefined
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
function sanitizeRiskDetail(message: string): string {
  const code = /\b(7\d{8})\b/u.exec(message)?.[1] ?? '710022004'
  return `风控拦截 ${code}`
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function writeJson(res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    ...headers,
  })
  res.end(payload)
}

function writeOpenAIError(
  res: ServerResponse,
  status: number,
  kind: string,
  message: string,
  code?: string,
): void {
  writeJson(res, status, { error: { message, type: kind, code: code ?? kind } })
}

function isJsonContentType(req: IncomingMessage): boolean {
  const type = req.headers['content-type']
  return typeof type === 'string' && type.trim().toLowerCase().startsWith('application/json')
}

/** Read a body with a size cap; an over-limit stream is paused, never destroyed. */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        settled = true
        chunks.length = 0
        req.removeAllListeners('data')
        req.removeAllListeners('end')
        req.pause()
        reject(new RequestBodyTooLargeError(limit))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      resolve(Buffer.concat(chunks))
    })
    req.on('error', reject)
  })
}

// ---------------------------------------------------------------------------
// OpenAI SSE writer
// ---------------------------------------------------------------------------

interface SSEChunk {
  id: string
  object: 'chat.completion.chunk'
  created: number
  model: string
  choices: Array<{
    index: number
    delta: Record<string, unknown>
    finish_reason: string | null
  }>
  usage?: Record<string, unknown>
}

function makeChunk(
  id: string,
  model: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: Record<string, unknown>,
): SSEChunk {
  return {
    id,
    object: 'chat.completion.chunk',
    created: 0,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage }),
  }
}

function frame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

/** Cap on the trailing streamed content kept for post-body tool-call recovery. */
const STREAMED_TAIL_LIMIT = 64 * 1024

/** Parse one upstream SSE data line into a chunk object. */
function parseSseData(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return undefined
  const raw = trimmed.slice(5).trim()
  if (raw === '' || raw === '[DONE]') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** Extract the delta / finish / usage facts out of an upstream chunk. */
interface ChunkFacts {
  delta: Record<string, unknown>
  finishReason: string | null
  usage?: Record<string, unknown>
  model?: string
}

function chunkFacts(chunk: Record<string, unknown>): ChunkFacts {
  const choices = Array.isArray(chunk.choices) ? chunk.choices : []
  const first = choices.length > 0 && typeof choices[0] === 'object' && choices[0] !== null
    ? choices[0] as Record<string, unknown>
    : undefined
  const delta = first !== undefined && typeof first.delta === 'object' && first.delta !== null
    ? first.delta as Record<string, unknown>
    : {}
  const finish = first?.finish_reason
  return {
    delta,
    finishReason: typeof finish === 'string' && finish !== '' ? finish : null,
    ...(typeof chunk.usage === 'object' && chunk.usage !== null ? { usage: chunk.usage as Record<string, unknown> } : {}),
    ...(typeof chunk.model === 'string' ? { model: chunk.model } : {}),
  }
}

/**
 * Drop malformed tool calls (a `function` without a non-empty `name`) so one
 * bad frame cannot abort an otherwise valid turn. Calls missing an `id` get a
 * stable placeholder; `index` defaults to the array position.
 */
function sanitizeToolCalls(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  const out: unknown[] = []
  for (let index = 0; index < value.length; index += 1) {
    const call = value[index]
    if (call === null || typeof call !== 'object') continue
    const record = call as Record<string, unknown>
    const fn = record.function !== null && typeof record.function === 'object'
      ? record.function as Record<string, unknown>
      : undefined
    const name = fn !== undefined && typeof fn.name === 'string' ? fn.name : ''
    if (name.trim() === '') continue
    out.push({
      ...record,
      index: typeof record.index === 'number' ? record.index : index,
      id: typeof record.id === 'string' && record.id !== '' ? record.id : `call_${index}`,
      ...(fn === undefined ? {} : { function: { ...fn, name } }),
    })
  }
  return out
}

/**
 * Streams the upstream SSE body into a clean OpenAI stream: an assistant role
 * head, reasoning/content/tool deltas, a finish chunk, a standalone usage
 * chunk and a `[DONE]` terminator. A Chinese failover notice is injected at the
 * head when the winning account is not the one the request started on.
 */
export class DoubaoSseWriter {
  private readonly res: ServerResponse
  private readonly id = `chatcmpl-${randomUUID()}`
  private readonly model: string
  private readonly notice?: string
  private readonly onCredit?: (id: string, credit: number) => void
  private readonly creditId?: string
  private sawToolCalls = false
  private finishReason: string | null = null
  private usage?: Record<string, unknown>
  private wroteHead = false
  private wroteContent = false
  /** True when the request enabled tools or structured JSON output. */
  private readonly structured: boolean = false
  /** True when the request declared OpenAI tools (not `tool_choice: 'none'`). */
  private readonly toolsEnabled: boolean = false
  /** Optional allowlist of declared tool names for text-to-tool_calls recovery. */
  private readonly allowedToolNames?: readonly string[]
  /** Buffered content while deciding whether the reply opens a tool/JSON call. */
  private pending = ''
  /** State machine for content streaming vs. tool-JSON buffering. */
  private decided: 'pending' | 'stream' | 'buffer' | 'tool' = 'pending'
  /** Bounded tail of content already streamed, scanned again at finish() for trailing tool calls. */
  private streamedTail = ''

  constructor(options: {
    res: ServerResponse
    model: string
    notice?: string
    onCredit?: (id: string, credit: number) => void
    creditId?: string
    /** Enable the first-token tool/JSON buffer. Default off (pure chat streams instantly). */
    structured?: boolean
    /** Enable text-encoded tool_calls extraction (Doubao emits text, not native tool_calls). */
    toolsEnabled?: boolean
    /** Declared tool names from the request body. */
    allowedToolNames?: readonly string[]
  }) {
    this.res = options.res
    this.model = options.model
    this.notice = options.notice
    this.onCredit = options.onCredit
    this.creditId = options.creditId
    this.structured = options.structured === true
    this.toolsEnabled = options.toolsEnabled === true
    this.allowedToolNames = options.allowedToolNames
  }

  private emit(payload: unknown): void {
    if (this.res.writable) this.res.write(frame(payload))
  }

  /** Emit the assistant role head and the optional failover notice. */
  writeHead(): void {
    if (this.wroteHead) return
    this.wroteHead = true
    this.emit(makeChunk(this.id, this.model, { role: 'assistant', content: '' }))
    if (this.notice !== undefined) {
      this.emit(makeChunk(this.id, this.model, { content: this.notice }))
    }
  }

  /** Feed one upstream data line (with or without `data:` prefix). */
  pushLine(line: string): void {
    const chunk = parseSseData(line)
    if (chunk === undefined) return
    const facts = chunkFacts(chunk)
    if (facts.usage !== undefined) {
      this.usage = { ...this.usage, ...facts.usage }
      const credit = this.usage.doubaoCredits ?? this.usage.credit ?? this.usage.totalCredit
      if (typeof credit === 'number' && this.onCredit !== undefined) this.onCredit(this.creditId ?? '', credit)
    }
    const { delta } = facts
    const reasoning = delta.reasoning_content
    if (typeof reasoning === 'string' && reasoning !== '') {
      this.emit(makeChunk(this.id, this.model, { reasoning_content: reasoning }))
      this.wroteContent = true
    }
    const content = delta.content
    if (typeof content === 'string' && content !== '') {
      this.handleContent(content)
    }
    if (delta.tool_calls !== undefined) {
      if (!this.structured) {
        // Plain chat: preserve the original pass-through byte-for-byte.
        this.sawToolCalls = true
        this.emit(makeChunk(this.id, this.model, { tool_calls: delta.tool_calls }))
        this.wroteContent = true
      } else {
        // Tool/JSON mode: tool calls arrive in fragments, so accumulate by
        // index and only decide which ones are valid at finish time. A call
        // whose `function.name` never appears is malformed and gets dropped.
        this.accumulateToolCalls(delta.tool_calls)
      }
    }
    if (facts.finishReason !== null) this.finishReason = facts.finishReason
  }

  /** Set from the request body by the handler before consuming the stream. */
  toolChoiceRequired = false
  /** True when a `required` tool choice produced only malformed calls. */
  private toolRequiredMissing = false
  /** Accumulated tool-call fragments in structured mode, keyed by `index`. */
  private readonly toolCallFragments = new Map<number, Record<string, unknown>>()

  private accumulateToolCalls(value: unknown): void {
    if (!Array.isArray(value)) return
    this.decided = 'tool'
    for (let pos = 0; pos < value.length; pos += 1) {
      const call = value[pos]
      if (call === null || typeof call !== 'object') continue
      const record = call as Record<string, unknown>
      const index = typeof record.index === 'number' ? record.index : pos
      const prior = this.toolCallFragments.get(index) ?? { index, id: '' }
      const merged: Record<string, unknown> = { ...prior, ...record, index }
      if (typeof record.id === 'string' && record.id !== '') merged.id = record.id
      const priorFn = prior.function !== null && typeof prior.function === 'object'
        ? prior.function as Record<string, unknown> : undefined
      const newFn = record.function !== null && typeof record.function === 'object'
        ? record.function as Record<string, unknown> : undefined
      if (priorFn !== undefined || newFn !== undefined) {
        merged.function = { ...(priorFn ?? {}), ...(newFn ?? {}) }
      }
      this.toolCallFragments.set(index, merged)
    }
  }

  /** Flush validated tool calls (drop fragments that never gained a name). */
  private flushToolCalls(): void {
    if (this.toolCallFragments.size === 0) {
      if (this.toolChoiceRequired) this.toolRequiredMissing = true
      return
    }
    const calls = [...this.toolCallFragments.values()]
      .sort((a, b) => Number(a.index) - Number(b.index))
      .filter((call) => {
        const fn = call.function !== null && typeof call.function === 'object'
          ? call.function as Record<string, unknown> : undefined
        return fn !== undefined && typeof fn.name === 'string' && fn.name.trim() !== ''
      })
      .map((call, pos) => ({
        ...call,
        id: typeof call.id === 'string' && call.id !== '' ? call.id : `call_${pos}`,
      }))
    if (calls.length === 0) {
      if (this.toolChoiceRequired) this.toolRequiredMissing = true
      return
    }
    this.flushPending()
    this.sawToolCalls = true
    this.emit(makeChunk(this.id, this.model, { tool_calls: calls }))
    this.wroteContent = true
  }

  private handleContent(content: string): void {
    if (!this.structured && !this.toolsEnabled) {
      this.emit(makeChunk(this.id, this.model, { content }))
      this.wroteContent = true
      return
    }
    if (this.decided === 'buffer') {
      this.pending += content
      return
    }
    if (this.decided === 'tool') {
      this.emit(makeChunk(this.id, this.model, { content }))
      this.wroteContent = true
      return
    }
    if (this.decided === 'stream') {
      this.emit(makeChunk(this.id, this.model, { content }))
      this.wroteContent = true
      this.appendStreamedTail(content)
      return
    }
    // Still deciding: inspect the first non-whitespace character.
    this.pending += content
    const trimmed = this.pending.trimStart()
    if (trimmed === '') return
    const head = trimmed[0]
    if (this.toolsEnabled && (head === '{' || head === '`' || head === '<')) {
      this.decided = 'buffer'
      return
    }
    if (this.structured && (trimmed === '{' || trimmed === '`' || '```json'.startsWith(trimmed) || '```'.startsWith(trimmed))) {
      if (this.pending.length <= 8) return
    }
    this.decided = 'stream'
    this.emit(makeChunk(this.id, this.model, { content: this.pending }))
    this.wroteContent = true
    this.appendStreamedTail(this.pending)
    this.pending = ''
  }

  /** Keep only the most recent STREAMED_TAIL_LIMIT chars of streamed content. */
  private appendStreamedTail(content: string): void {
    if (!this.toolsEnabled || content === '') return
    this.streamedTail += content
    if (this.streamedTail.length > STREAMED_TAIL_LIMIT) {
      this.streamedTail = this.streamedTail.slice(-STREAMED_TAIL_LIMIT)
    }
  }

  /** Recover a tool-call block that arrived after prose already streamed. */
  private recoverStreamedTail(): void {
    if (this.sawToolCalls || !this.toolsEnabled || this.streamedTail === '') return
    const recovered = extractToolResponseFromText(this.streamedTail, this.allowedToolNames)
    if (recovered.toolCalls.length === 0) return
    const indexed = recovered.toolCalls.map((call, index) => ({ index, ...call }))
    this.sawToolCalls = true
    this.finishReason = 'tool_calls'
    this.emit(makeChunk(this.id, this.model, { tool_calls: indexed }))
    this.wroteContent = true
  }

  private flushPending(): void {
    if (this.pending === '') return
    if (this.toolsEnabled && this.decided === 'buffer') {
      const recovered = extractToolResponseFromText(this.pending, this.allowedToolNames)
      if (recovered.toolCalls.length > 0) {
        this.pending = ''
        if (recovered.content !== '') {
          this.emit(makeChunk(this.id, this.model, { content: recovered.content }))
        }
        const indexed = recovered.toolCalls.map((call, index) => ({ index, ...call }))
        this.sawToolCalls = true
        this.finishReason = 'tool_calls'
        this.emit(makeChunk(this.id, this.model, { tool_calls: indexed }))
        this.wroteContent = true
        return
      }
      if (this.toolChoiceRequired) this.toolRequiredMissing = true
    }
    this.emit(makeChunk(this.id, this.model, { content: this.pending }))
    this.wroteContent = true
    this.pending = ''
  }

  /** Consume a raw SSE byte stream, splitting on blank lines. */
  async consume(body: ReadableStream<Uint8Array> | null): Promise<void> {
    if (body === null) return
    const decoder = new TextDecoder('utf-8')
    let carry = ''
    const reader = body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        carry += decoder.decode(value, { stream: true })
        let boundary = carry.indexOf('\n\n')
        while (boundary !== -1) {
          const event = carry.slice(0, boundary)
          carry = carry.slice(boundary + 2)
          for (const line of event.split('\n')) this.pushLine(line)
          boundary = carry.indexOf('\n\n')
        }
      }
      carry += decoder.decode()
      if (carry.trim() !== '') {
        for (const line of carry.split('\n')) this.pushLine(line)
      }
    } finally {
      reader.releaseLock()
    }
  }

  /** Emit finish, usage and [DONE], then end the response. */
  finish(): void {
    this.flushPending()
    if (this.structured) this.flushToolCalls()
    this.recoverStreamedTail()
    if (this.toolChoiceRequired && !this.sawToolCalls && this.toolRequiredMissing) {
      this.finishReason = 'tool_calls'
    }
    const finish = this.finishReason ?? (this.sawToolCalls ? 'tool_calls' : 'stop')
    this.emit(makeChunk(this.id, this.model, {}, finish))
    this.emit({
      id: this.id,
      object: 'chat.completion.chunk',
      created: 0,
      model: this.model,
      choices: [],
      usage: this.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    })
    if (this.res.writable) this.res.write('data: [DONE]\n\n')
    this.res.end()
  }

  get delivered(): boolean {
    return this.wroteContent
  }
}

/** Accumulate a whole upstream stream into a non-streaming completion body. */
async function collectCompletion(
  body: ReadableStream<Uint8Array> | null,
  model: string,
  options: { toolsEnabled?: boolean; allowedToolNames?: readonly string[] } = {},
): Promise<Record<string, unknown>> {
  let content = ''
  let reasoning = ''
  const toolCalls: unknown[] = []
  const toolCallByKey = new Map<string, { id: string; type: string; function: { name: string; arguments: string } }>()
  let usage: Record<string, unknown> | undefined
  let finish: string | null = null
  if (body !== null) {
    const decoder = new TextDecoder('utf-8')
    const reader = body.getReader()
    try {
      let carry = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        carry += decoder.decode(value, { stream: true })
        let boundary = carry.indexOf('\n\n')
        while (boundary !== -1) {
          const event = carry.slice(0, boundary)
          carry = carry.slice(boundary + 2)
          for (const line of event.split('\n')) {
            const chunk = parseSseData(line)
            if (chunk === undefined) continue
            const facts = chunkFacts(chunk)
            if (facts.usage !== undefined) usage = { ...usage, ...facts.usage }
            if (typeof facts.delta.content === 'string') content += facts.delta.content
            if (typeof facts.delta.reasoning_content === 'string') reasoning += facts.delta.reasoning_content
            if (Array.isArray(facts.delta.tool_calls)) {
              // Streamed deltas are fragments keyed by `index`; merge them into
              // one complete call per key instead of pushing every fragment as
              // a separate (nameless, argument-less) call.
              for (const rawCall of facts.delta.tool_calls) {
                if (rawCall === null || typeof rawCall !== 'object') continue
                const call = rawCall as Record<string, unknown>
                const fn = call.function !== null && typeof call.function === 'object'
                  ? call.function as Record<string, unknown>
                  : undefined
                const key = typeof call.index === 'number'
                  ? `i${call.index}`
                  : typeof call.id === 'string' && call.id !== ''
                    ? `id:${call.id}`
                    : `anon:${toolCallByKey.size}`
                let entry = toolCallByKey.get(key)
                if (entry === undefined) {
                  entry = {
                    id: typeof call.id === 'string' && call.id !== '' ? call.id : `call_${toolCallByKey.size}`,
                    type: 'function',
                    function: { name: '', arguments: '' },
                  }
                  toolCallByKey.set(key, entry)
                  toolCalls.push(entry)
                }
                if (typeof call.id === 'string' && call.id !== '') entry.id = call.id
                if (fn !== undefined) {
                  if (typeof fn.name === 'string' && fn.name !== '') entry.function.name += fn.name
                  if (typeof fn.arguments === 'string' && fn.arguments !== '') entry.function.arguments += fn.arguments
                }
              }
            }
            if (facts.finishReason !== null) finish = facts.finishReason
          }
          boundary = carry.indexOf('\n\n')
        }
      }
    } finally {
      reader.releaseLock()
    }
  }
  if (options.toolsEnabled === true && toolCalls.length === 0 && content.trim() !== '') {
    const recovered = extractToolResponseFromText(content, options.allowedToolNames)
    if (recovered.toolCalls.length > 0) {
      content = recovered.content
      toolCalls.push(...recovered.toolCalls)
      finish = 'tool_calls'
    }
  }
  const message: Record<string, unknown> = { role: 'assistant', content }
  if (reasoning !== '') message.reasoning_content = reasoning
  if (toolCalls.length > 0) message.tool_calls = toolCalls
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: 0,
    model,
    choices: [{
      index: 0,
      message,
      finish_reason: finish ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
    }],
    usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

// ---------------------------------------------------------------------------
// Core handler
// ---------------------------------------------------------------------------

/** Model id from a chat-completion JSON body. */
export function modelIdOfBody(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      const model = (parsed as Record<string, unknown>).model
      if (typeof model === 'string' && model !== '') return model
    }
  } catch { /* fall through */ }
  return 'doubao'
}

interface HandlerOptions {
  deps: DoubaoShimDeps
  secret: string
}

/** Build the shared request handler used by the shim and the optional proxy. */
export function createDoubaoShimHandler(options: HandlerOptions) {
  const { deps, secret } = options
  const { store, client, catalog, logger } = deps

  const bearerOk = (req: IncomingMessage): boolean => {
    const header = req.headers.authorization
    if (typeof header !== 'string') return false
    const match = /^Bearer\s+(.+)$/i.exec(header.trim())
    if (match === null) return false
    const presented = Buffer.from(match[1])
    const expected = Buffer.from(secret)
    if (presented.length !== expected.length) return false
    return timingSafeEqual(presented, expected)
  }

  const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })

  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!hostIsLoopback(req.headers.host)) {
        writeOpenAIError(res, 403, 'host_not_allowed', 'Host header must name the loopback interface')
        return
      }
      if (!originIsLoopback(req.headers.origin)) {
        writeOpenAIError(res, 403, 'origin_not_allowed', 'Origin must be a loopback origin')
        return
      }
      if (!bearerOk(req)) {
        writeOpenAIError(res, 401, 'unauthorized', 'missing or invalid Authorization bearer')
        return
      }
      const url = req.url ?? '/'
      if (req.method === 'GET' && (url === '/healthz' || url === '/healthz/')) {
        writeJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'GET' && (url === '/v1/models' || url === '/v1/models/')) {
        writeJson(res, 200, {
          object: 'list',
          data: catalog.current().map((model) => ({
            id: model.id,
            object: 'model',
            created: 0,
            owned_by: DOUBAO_PROVIDER,
          })),
        })
        return
      }
      if (req.method === 'POST' && (url === '/v1/chat/completions' || url === '/v1/chat/completions/')) {
        await runCompletion(req, res, 'chat')
        return
      }
      if (req.method === 'POST' && (url === '/v1/responses' || url === '/v1/responses/')) {
        await runCompletion(req, res, 'responses')
        return
      }
      writeOpenAIError(res, 404, 'not_found', `no such route: ${req.method} ${url}`)
    } catch (error) {
      if (!res.headersSent) {
        if (error instanceof RequestBodyTooLargeError) {
          writeOpenAIError(res, 413, 'request_too_large', error.message, 'request_too_large')
        } else {
          writeOpenAIError(res, 500, 'internal', String(error))
        }
      } else {
        res.end()
      }
    }
  }

  async function runCompletion(
    req: IncomingMessage,
    res: ServerResponse,
    format: 'chat' | 'responses' = 'chat',
  ): Promise<void> {
    if (!isJsonContentType(req)) {
      writeOpenAIError(res, 415, 'unsupported_media_type', 'Content-Type must be application/json')
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    if (deps.prepareAccount !== undefined) {
      await deps.prepareAccount(controller.signal).catch((error) => {
        logger?.warn?.('dsh-connect-doubao: pool account selection failed', error)
      })
    }
    if (controller.signal.aborted) return

    let credential: DoubaoCredential
    try {
      credential = await store.resolve()
    } catch (error) {
      writeOpenAIError(
        res,
        400,
        'not_signed_in',
        `豆包尚未登录：请在 设置 → 豆包 中扫码添加账号（${error instanceof Error ? error.name : 'resolve failed'}）`,
      )
      return
    }

    const rawBody = (await readBody(req, DOUBAO_REQUEST_BODY_LIMIT)).toString('utf8')
    // Responses API requests are translated into the chat shape the upstream
    // and this handler already understand. Auth, account-pool failover and
    // error mapping below stay identical; only the wire response differs.
    let raw = rawBody
    if (format === 'responses') {
      try {
        raw = responsesBodyToChatRequest(rawBody).body
      } catch (error) {
        writeOpenAIError(res, 400, 'invalid_request_error', `invalid responses body: ${String(error)}`)
        return
      }
    }
    const model = modelIdOfBody(raw)
    let stream = true
    let structured = false
    let toolsEnabled = false
    let allowedToolNames: string[] | undefined
    let toolChoiceRequired = false
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'object' && parsed !== null) {
        const body = parsed as Record<string, unknown>
        if (body.stream === false) stream = false
        const hasTools = Array.isArray(body.tools) && body.tools.length > 0
        toolsEnabled = hasTools && body.tool_choice !== 'none'
        if (toolsEnabled) {
          const names = (body.tools as unknown[])
            .map((t) => {
              if (!t || typeof t !== 'object') return ''
              const rec = t as Record<string, unknown>
              const fn = rec.function && typeof rec.function === 'object' ? rec.function as Record<string, unknown> : undefined
              return typeof fn?.name === 'string' ? fn.name : typeof rec.name === 'string' ? rec.name : ''
            })
            .filter((name) => name !== '')
          if (names.length > 0) allowedToolNames = names
        }
        structured = toolsEnabled
          || (typeof body.response_format === 'object' && body.response_format !== null
            && (body.response_format as Record<string, unknown>).type === 'json_object')
        const choice = body.tool_choice
        toolChoiceRequired = choice === 'required'
          || (typeof choice === 'object' && choice !== null
            && (choice as Record<string, unknown>).type === 'required')
      }
    } catch { /* malformed bodies are passed to upstream as-is */ }

    const creditHeader = req.headers[DOUBAO_CREDIT_HEADER]
    const creditId = typeof creditHeader === 'string' ? creditHeader : undefined

    let result = await client.chatStream(credential, raw, controller.signal)
    const triedAccountIds: string[] = []
    const failures: Array<{ accountId: string; failure: DoubaoChatFailure }> = []
    const recordAttempt = (who: DoubaoCredential, failure: DoubaoChatResult): void => {
      if (failure.ok) return
      failures.push({ accountId: who.accountId, failure })
    }
    const reportFailures = (): void => {
      if (deps.onAccountFailure === undefined || controller.signal.aborted) return
      const batch = failures.splice(0, failures.length)
      for (const entry of batch) {
        try {
          deps.onAccountFailure(entry.accountId, {
            status: entry.failure.status,
            kind: entry.failure.kind,
            message: entry.failure.message,
            modelId: model,
          })
        } catch (error) {
          logger?.warn?.('dsh-connect-doubao: recording an account failure failed', error)
        }
      }
    }

    let switchedFrom: string | undefined
    let switchedBecause: string | undefined
    const gap = deps.failoverGapMs ?? DOUBAO_FAILOVER_GAP_MS

    while (!result.ok && isFailoverWorthy(result.kind) && deps.failoverAccount !== undefined) {
      if (controller.signal.aborted) break
      recordAttempt(credential, result)
      triedAccountIds.push(credential.accountId)
      const next = await deps.failoverAccount(triedAccountIds).catch(() => undefined)
      if (next === undefined || triedAccountIds.includes(next.accountId)) break
      await wait(gap, controller.signal)
      if (controller.signal.aborted) break
      switchedFrom ??= describeAccount(credential)
      switchedBecause ??= failoverReasonText(result.kind)
      logger?.warn?.(`dsh-connect-doubao: retrying chat on another pool account after ${result.kind}`)
      credential = next
      result = await client.chatStream(credential, raw, controller.signal)
    }

    if (!result.ok && (failures.length === 0 || failures[failures.length - 1]?.accountId !== credential.accountId)) {
      recordAttempt(credential, result)
    }
    reportFailures()

    if (!result.ok) {
      const guidance = kindGuidance(result.kind)
      const detail = result.kind === 'risk_challenge'
        ? sanitizeRiskDetail(result.message)
        : result.message
      writeOpenAIError(
        res,
        kindStatus(result.kind),
        hostErrorType(result.kind),
        guidance
          ? `${guidance}（${detail}）`
          : `doubao 上游失败：${failoverReasonText(result.kind)}（http ${result.status}）：${detail}`,
      )
      return
    }

    const notice = switchedFrom === undefined || switchedBecause === undefined
      ? undefined
      : failoverNoticeText(switchedFrom, switchedBecause)
    const onCredit = creditId === undefined ? undefined : (id: string, credit: number) => {
      deps.onCredit?.(id, credit)
      recordDoubaoTurnUsage(id, credit)
    }

    if (!stream) {
      const completion = await collectCompletion(result.response.body, model, { toolsEnabled, allowedToolNames })
      writeJson(res, 200, format === 'responses'
        ? completionToResponsesObject(completion, model)
        : completion)
      return
    }

    if (format === 'responses') {
      await pipeChatSseToResponsesSse(result.response.body, res, model, {
        signal: controller.signal,
        notice,
        toolsEnabled,
        allowedToolNames,
        onCredit,
        creditId,
      })
      return
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    const writer = new DoubaoSseWriter({
      res,
      model,
      notice,
      onCredit,
      creditId,
      structured,
      toolsEnabled,
      allowedToolNames,
    })
    writer.toolChoiceRequired = toolChoiceRequired
    writer.writeHead()
    await writer.consume(result.response.body)
    writer.finish()
  }
}

/** Start the random-port loopback shim. */
export function createDoubaoShim(deps: DoubaoShimDeps): DoubaoShim {
  const secret = deps.secret ?? randomBytes(32).toString('hex')
  const handler = createDoubaoShimHandler({ deps, secret })
  const server: Server = createServer((req, res) => { void handler(req, res) })
  let disposed = false
  server.on('error', (error) => {
    if (server.listening) deps.logger?.error?.('dsh-connect-doubao: loopback listener error', error)
  })
  const ready = new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    ready,
    baseUrl: () => {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('doubao shim has no listening address')
      return `http://127.0.0.1:${address.port}`
    },
    token: () => secret,
    handler: (req, res) => { void handler(req, res) },
    close: () => new Promise((resolve) => {
      disposed = true
      if (!server.listening) return resolve()
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}

// ---------------------------------------------------------------------------
// Optional persistent local proxy (off by default, reuses the core handler)
// ---------------------------------------------------------------------------

export interface DoubaoLocalProxyOptions {
  enabled?: boolean
  host?: string
  port?: number
}

export interface DoubaoLocalProxy {
  ready: Promise<void>
  baseUrl(): string
  close(): Promise<void>
}

/**
 * Expose the same handler on a persistent `host:port` when explicitly enabled.
 * Returns `undefined` when disabled, so a default install opens no extra port.
 */
export function createOptionalLocalProxy(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  options: DoubaoLocalProxyOptions = {},
): DoubaoLocalProxy | undefined {
  if (options.enabled !== true) return undefined
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 18765
  const server = createServer(handler)
  const ready = new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    ready,
    baseUrl: () => {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('doubao local proxy has no listening address')
      return `http://${host}:${address.port}`
    },
    close: () => new Promise((resolve) => {
      if (!server.listening) return resolve()
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}

/** Re-exported for consumers that want the idle timeout with the shim. */
export { DOUBAO_STREAM_IDLE_TIMEOUT_MS }
