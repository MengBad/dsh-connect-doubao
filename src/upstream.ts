/**
 * Stateless Doubao upstream protocol client.
 *
 * Design rules (mirrored from the WorkBuddy bundle's upstream module):
 *   - NO module-level credential / fingerprint state. Every method takes an
 *     explicit credential, so two concurrent accounts can never cross wires.
 *   - Identity is one atomic thing: a web credential uses its captured web
 *     fingerprint wholesale; a desktop credential uses the desktop parameter
 *     set wholesale. The two halves must never be mixed (the classic
 *     `710022004` shark_admin slide is caused by mixing them).
 *   - The upstream wire is a ByteDance three-line frame stream (`id:` /
 *     `event:` / `data:` + blank line), not standards-compliant SSE. Both the
 *     three-line form and bare `data:` SSE are accepted here.
 *
 * Pure protocol code only: no fs, no profile paths, no module-level secrets.
 */

import type {
  DoubaoCredential,
  DoubaoModelInfo,
  DoubaoReasoning,
  UpstreamErrorKind,
} from './types'
import { randomUUID } from 'node:crypto'
import { buildToolSystemPrompt, TOOL_CALL_CLOSE, TOOL_CALL_OPEN, type ToolDefinitionLike, type ToolPromptOptions } from './tool-recovery'
import {
  classifyDoubaoError,
  DoubaoProviderError,
  quotaWallError,
  redactSensitiveText,
} from './errors'
import { probeQuotaWall } from './quota-wall'
import type { DoubaoImageAttachment } from './image-upload'

/** Doubao's chat assistant id; required in `client_meta.bot_id` on every turn. */
export const DOUBAO_BOT_ID = '7338286299411103781'

/** Upstream conversation_mode enum (numbers, not the catalog's words). */
export const DOUBAO_CONVERSATION_MODE: Readonly<Record<string, number>> = Object.freeze({
  chat: 1,
  office: 2,
  creation: 3,
})

/** Reasoning effort names → Doubao's numeric levels (3 low … 7 max). */
export const DOUBAO_EFFORT_LEVEL: Readonly<Record<string, number>> = Object.freeze({
  minimal: 3, low: 3, medium: 4, high: 5, xhigh: 6, max: 7,
})

/** Safe upper bound for one `/chat/completion` JSON body (UTF-8 bytes). */
export const DOUBAO_CHAT_BODY_LIMIT_BYTES = 240 * 1024
/** Soft character threshold: older history turns are dropped above this. */
export const DOUBAO_SAFE_CHARS = 240_000
/** Hard character ceiling: one turn above this is a clear 400 prompt_too_long. */
export const DOUBAO_MAX_CHARS = 262_144

/** Connect / response-header timeout: fail fast when the server never answers. */
export const DOUBAO_CONNECT_TIMEOUT_MS = 60_000
/** Idle timeout while reading the stream: reset on every received chunk. */
export const DOUBAO_STREAM_READ_IDLE_MS = 90_000

/** Upstream endpoints (verbatim, no trailing slash surprises). */
export const CHAT_ENDPOINT = 'https://www.doubao.com/chat/completion'
export const QUOTA_ENDPOINT = 'https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/'
export const ACCOUNT_ENDPOINT = 'https://www.doubao.com/passport/account/info/v2/'
export const BRIEF_LIST_ENDPOINT = 'https://www.doubao.com/alice/slot/action_bar_v3/brief_list'
/** Per-account launch handshake: authoritative source of the real device triple. */
export const LAUNCH_ENDPOINT = '/alice/user/launch'
/** Read-only check-in campaign detail endpoint (appended to DOUBAO_UPSTREAM_ORIGIN). */
export const DETAIL_ENDPOINT = '/alice/ug/campaign/v3/detail/'

export const DOUBAO_UPSTREAM_ORIGIN = 'https://www.doubao.com'

/** Launch context is cached per account for 10 minutes. */
export const LAUNCH_CONTEXT_TTL_MS = 10 * 60_000

/**
 * Desktop identity. `SamanthaDoubao/2.38.14` + `chrome://doubao-chat/` and
 * `aid=582478` belong together; none of these fields may leak into a web
 * request. `device_id` / `web_id` / `tea_uuid` are filled from the credential
 * cookies at request time.
 */
export const DESKTOP_CLIENT_PARAMS: Readonly<Record<string, string>> = Object.freeze({
  aid: '582478',
  real_aid: '582478',
  version_code: '20800',
  pc_version: '2.38.14',
  doubao_pc_version: '2.38.14',
  chromium_version: '147.0.7727.149',
  client_platform: 'pc_client',
  device_platform: 'web',
  doubao_device_platform: 'desktop',
  web_platform: 'desktop',
  samantha_web: '1',
  'use-olympus-account': '1',
  pkg_type: 'release_version',
  runtime: 'web',
  runtime_version: '3.44.9',
  region: 'CN',
  sys_region: 'CN',
  language: 'zh',
  channel: 'win',
})

/** Web-only defaults used when a web credential somehow has no fingerprint. */
export const WEB_FALLBACK_PARAMS: Readonly<Record<string, string>> = Object.freeze({
  aid: '497858',
  real_aid: '497858',
  device_platform: 'web',
  doubao_device_platform: 'web',
  web_platform: 'browser',
})

export const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 SamanthaDoubao/2.38.14'
export const DESKTOP_REFERER = 'chrome://doubao-chat/'

/** Volatile signature params captured fingerprints must drop. */
const VOLATILE_QUERY_KEYS = new Set(['mstoken', 'a_bogus', 'web_tab_id', 'msToken', '_signature'])

export interface DoubaoRequestIdentity {
  /** Complete query parameter set — never merge the other identity's fields. */
  query: Record<string, string>
  userAgent: string
  referer: string
  origin: string
  secChUa?: string
  /** Ready-to-spread upstream headers (excluding cookie, added by the caller). */
  headers: Record<string, string>
}

/**
 * Strip volatile signature fields from a captured web query. The upstream
 * signs them itself in the browser; replaying stale values is harmful.
 */
export function sanitizeFingerprintQuery(query: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(query)) {
    if (VOLATILE_QUERY_KEYS.has(key) || VOLATILE_QUERY_KEYS.has(key.toLowerCase())) continue
    if (typeof value !== 'string' || value === '') continue
    out[key] = value
  }
  return out
}

function identityHeaders(userAgent: string, referer: string, secChUa?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    'agw-js-conv': 'str',
    accept: 'text/event-stream, application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'user-agent': userAgent,
    referer,
    origin: DOUBAO_UPSTREAM_ORIGIN,
    ...(secChUa ? { 'sec-ch-ua': secChUa } : {}),
  }
}

/**
 * Snapshot from `POST /alice/user/launch`. Web QR-scanned accounts carry only
 * `s_v_web_id`/`ttwid` in their cookie jar (no `device_id`/`web_id`); this is
 * the authoritative source for a REAL device triple. Fetched once per account,
 * cached 10 minutes, single-flight; a failure degrades silently.
 */
export interface DoubaoLaunchContext {
  webId?: string
  ttwid?: string
  assistantBotId?: string
  country?: string
  campaignGroupCode?: string
}

/** First non-empty string (or finite number stringified); no fabrication. */
function firstNonEmpty(...values: Array<unknown>): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

/**
 * Build the complete request identity for one credential — WITHOUT fabricating
 * any device fingerprint. `fp` comes only from the real `s_v_web_id` cookie or
 * the captured browser fingerprint; the device triple comes from cookies, then
 * the fingerprint query, then a fresh launch context. Missing values are
 * OMITTED, never replaced with a hardcoded id: a fake `verify_<id>` paired with
 * a real `s_v_web_id` is exactly what trips the `710022004` risk challenge.
 */
export function buildRequestIdentity(
  credential: DoubaoCredential,
  launchCtx?: DoubaoLaunchContext,
): DoubaoRequestIdentity {
  const fingerprint = credential.fingerprint
  const cookies = credential.cookies ?? {}
  const fpQuery = fingerprint?.query ?? {}

  const query: Record<string, string> = { ...DESKTOP_CLIENT_PARAMS }

  // Real values only. No `verify_${deviceId}`, no hardcoded '8855...' fallback.
  const deviceId = firstNonEmpty(cookies.device_id, fpQuery.device_id, launchCtx?.webId)
  const webId = firstNonEmpty(cookies.web_id, fpQuery.web_id, launchCtx?.webId)
  const teaUuid = firstNonEmpty(cookies.tea_uuid, fpQuery.tea_uuid, launchCtx?.webId)
  if (deviceId !== undefined) query.device_id = deviceId
  if (webId !== undefined) query.web_id = webId
  if (teaUuid !== undefined) query.tea_uuid = teaUuid

  // fp = real s_v_web_id only; omit entirely when absent.
  const realFp = firstNonEmpty(cookies.s_v_web_id, fpQuery.fp)
  if (realFp !== undefined) query.fp = realFp

  // ttwid = launch value first, then the cookie; omit when absent.
  const realTtwid = firstNonEmpty(launchCtx?.ttwid, cookies.ttwid)
  if (realTtwid !== undefined) query.ttwid = realTtwid

  // SamanthaDoubao desktop UA/referer + the fixed desktop param set stay a
  // self-consistent combo; the single live probe decides if a browser combo
  // is required instead.
  const userAgent = DESKTOP_USER_AGENT
  const referer = DESKTOP_REFERER
  return {
    query,
    userAgent,
    referer,
    origin: DOUBAO_UPSTREAM_ORIGIN,
    ...(fingerprint?.secChUa ? { secChUa: fingerprint.secChUa } : {}),
    headers: identityHeaders(userAgent, referer, fingerprint?.secChUa),
  }
}

/** Encode a request identity's query into a URL suffix. */
export function buildQueryUrl(identity: DoubaoRequestIdentity): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(identity.query)) params.set(key, value)
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

// ---------------------------------------------------------------------------
// Frame transport + parsing
// ---------------------------------------------------------------------------

export type DoubaoStreamChunk = string | Uint8Array
export type DoubaoFrameStream =
  | AsyncIterable<DoubaoStreamChunk>
  | Iterable<DoubaoStreamChunk>
  | ReadableStream<DoubaoStreamChunk>

export interface DoubaoRawFrame {
  id?: string
  event?: string
  data?: unknown
  rawData?: string
}

export type DoubaoStreamEvent =
  | { type: 'ack'; conversationId?: string }
  | { type: 'text'; text: string; fallback?: boolean }
  | { type: 'reasoning'; text: string }
  | { type: 'image'; url: string }
  | {
      type: 'usage'
      finishReason?: string
      contextWindowUsage?: unknown
      promptTokens?: number
      completionTokens?: number
      totalTokens?: number
      cachedTokens?: number
      credit?: number
    }
  | { type: 'done'; brief?: string; conversationId?: string }
  | { type: 'error'; kind: UpstreamErrorKind; code?: string | number; message: string; raw?: unknown }

async function* iterateChunks(stream: DoubaoFrameStream): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8')
  const decode = (chunk: DoubaoStreamChunk): string =>
    typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })

  const anyStream = stream as AsyncIterable<DoubaoStreamChunk> &
    Iterable<DoubaoStreamChunk> & { getReader?: () => ReadableStreamDefaultReader<DoubaoStreamChunk> }

  if (typeof anyStream?.getReader === 'function') {
    const reader = anyStream.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value !== undefined) yield decode(value)
      }
    } finally {
      reader.releaseLock?.()
    }
    yield decoder.decode()
    return
  }

  if (typeof anyStream?.[Symbol.asyncIterator] === 'function') {
    for await (const chunk of anyStream) yield decode(chunk)
    yield decoder.decode()
    return
  }

  if (typeof anyStream?.[Symbol.iterator] === 'function') {
    for (const chunk of anyStream) yield decode(chunk)
    yield decoder.decode()
    return
  }

  yield decoder.decode()
}

/** Split a raw upstream byte stream into parsed `id/event/data` frames. */
export async function* parseRawDoubaoFrames(stream: DoubaoFrameStream): AsyncGenerator<DoubaoRawFrame> {
  let buffer = ''
  for await (const text of iterateChunks(stream)) {
    buffer += text
    let boundary = findFrameBoundary(buffer)
    while (boundary !== null) {
      const block = buffer.slice(0, boundary.offset)
      buffer = buffer.slice(boundary.offset + boundary.length)
      const frame = parseFrameBlock(block)
      if (frame) yield frame
      boundary = findFrameBoundary(buffer)
    }
  }
  const tail = parseFrameBlock(buffer)
  if (tail) yield tail
}

interface FrameBoundary {
  offset: number
  length: number
}

function findFrameBoundary(buffer: string): FrameBoundary | null {
  let index = buffer.indexOf('\n\n')
  let length = 2
  const crlf = buffer.indexOf('\r\n\r\n')
  if (crlf !== -1 && (index === -1 || crlf < index)) {
    index = crlf
    length = 4
  }
  // A lone `\n\n` may actually be the tail of `\r\n\r\n`; the checks above
  // already prefer the longer separator when it starts earlier.
  return index === -1 ? null : { offset: index, length }
}

function parseFrameBlock(block: string): DoubaoRawFrame | null {
  if (!block.trim()) return null
  const frame: DoubaoRawFrame = {}
  const dataLines: string[] = []
  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine) continue
    const match = /^(id|event|data):\s?(.*)$/.exec(rawLine)
    if (!match) continue
    const [, field, value] = match
    if (field === 'data') dataLines.push(value)
    else if (field === 'id') frame.id = value
    else if (field === 'event') frame.event = value
  }
  if (dataLines.length === 0 && frame.event === undefined && frame.id === undefined) return null
  if (dataLines.length > 0) {
    const raw = dataLines.join('\n')
    frame.rawData = raw
    try {
      frame.data = JSON.parse(raw)
    } catch {
      frame.data = raw
    }
  }
  return frame
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value
    if (typeof value === 'number') return String(value)
  }
  return undefined
}

/** Tail overlap de-duplication: strip the prefix of `incoming` already present at the end of `accumulated`. */
export function dedupeOverlap(accumulated: string, incoming: string): string {
  if (!accumulated || !incoming) return incoming
  const max = Math.min(accumulated.length, incoming.length)
  for (let size = max; size > 0; size -= 1) {
    if (accumulated.endsWith(incoming.slice(0, size))) return incoming.slice(size)
  }
  return incoming
}

/** A finite, non-negative token count, or undefined for anything else. */
function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export interface DoubaoTokenUsage {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  cachedTokens?: number
  credit?: number
}

/**
 * Parse token usage from Doubao's `context_window_usage` extension. The value
 * arrives either as an object or as a JSON string, and the gateway uses several
 * key spellings (`prompt_tokens`/`input_tokens`, `output_tokens`/`completion_tokens`,
 * an optional `prompt_tokens_details.cached_tokens`). Everything else is
 * ignored; a payload with no recognizable counters yields undefined.
 */
export function parseContextWindowUsage(raw: unknown): DoubaoTokenUsage | undefined {
  let record: Record<string, unknown> | undefined = asRecord(raw)
  if (!record && typeof raw === 'string' && raw.trim() !== '') {
    try { record = asRecord(JSON.parse(raw)) } catch { /* plain text, not usage */ }
  }
  if (!record) return undefined
  const details = asRecord(record.prompt_tokens_details)
  const promptTokens = tokenCount(record.prompt_tokens)
    ?? tokenCount(record.input_tokens)
    ?? tokenCount(record.prompt_token_count)
    ?? tokenCount(record.inputTokenCount)
  const completionTokens = tokenCount(record.completion_tokens)
    ?? tokenCount(record.output_tokens)
    ?? tokenCount(record.completion_token_count)
    ?? tokenCount(record.outputTokenCount)
  const totalTokens = tokenCount(record.total_tokens)
    ?? tokenCount(record.totalTokens)
    ?? (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined)
  const cachedTokens = tokenCount(details?.cached_tokens)
    ?? tokenCount(record.prompt_cache_hit_tokens)
    ?? tokenCount(record.cached_tokens)
  const credit = tokenCount(record.credit)
  if (
    promptTokens === undefined && completionTokens === undefined && totalTokens === undefined
    && cachedTokens === undefined && credit === undefined
  ) return undefined
  return {
    ...promptTokens === undefined ? {} : { promptTokens },
    ...completionTokens === undefined ? {} : { completionTokens },
    ...totalTokens === undefined ? {} : { totalTokens },
    ...cachedTokens === undefined ? {} : { cachedTokens },
    ...credit === undefined ? {} : { credit },
  }
}

/** True when a notification is an action-bar announcement that must not be spoken. */
function isAnnouncement(payload: Record<string, unknown>, block: Record<string, unknown>): boolean {
  const ext = asRecord(payload.ext) ?? {}
  const blockExt = asRecord(block.ext) ?? {}
  const merged = { ...ext, ...blockExt }
  return (
    merged.llm_intention_detail === 'Agent-TaskHead' ||
    merged.disable_action_view === '1' ||
    block.content_type === 9999 ||
    payload.content_type === 9999
  )
}

function contentBlocks(payload: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const content = asRecord(payload.content)
  let parsedContentBlocks: unknown
  if (typeof payload.content === 'string' && payload.content.trimStart().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(payload.content)
      if (Array.isArray(parsed)) parsedContentBlocks = parsed
    } catch { /* ignore non-JSON content string */ }
  }
  const direct =
    payload.content_block ?? payload.content_blocks ?? content?.content_block ?? content?.content_blocks ?? parsedContentBlocks
  if (Array.isArray(direct)) {
    for (const item of direct) {
      const record = asRecord(item)
      if (record) out.push(record)
    }
  }
  if (Array.isArray(payload.patch_op)) {
    for (const op of payload.patch_op) {
      const opRecord = asRecord(op)
      const patch = asRecord(opRecord?.patch_value)
      const blocks = patch?.content_block ?? patch?.content_blocks ?? opRecord?.content_block
      if (!Array.isArray(blocks)) continue
      for (const item of blocks) {
        const record = asRecord(item)
        if (record) out.push(record)
      }
    }
  }
  return out
}

function blockText(block: Record<string, unknown>): string | undefined {
  const textBlock = asRecord(block.text_block)
  const content = asRecord(block.content)
  const nestedTextBlock = asRecord(content?.text_block)
  return firstString(nestedTextBlock?.text, textBlock?.text, block.text, content?.text)
}

function imageUrlOf(block: Record<string, unknown>): string | undefined {
  // Accept either a content block wrapping `creation_block`, or the
  // `creation_block` itself.
  const creation = asRecord(block.creation_block) ?? block
  return firstString(
    creation.image_url,
    creation.url,
    creation.image_uri,
    creation.uri,
    asRecord(creation.image)?.uri,
  )
}

function conversationIdOf(payload: Record<string, unknown>): string | undefined {
  const ack = asRecord(payload.ack_client_meta)
  return firstString(ack?.conversation_id, payload.conversation_id, ack?.conversationId)
}

/**
 * Error classification shared by the client and downstream account pool.
 * Specific business codes win over HTTP status; "rate limit" text alone is
 * NOT enough to outrank `shark_admin` (the two appear together on the slide).
 */
export function classifyUpstreamError(status: number, bodyOrCode: string | number): UpstreamErrorKind {
  const raw = String(bodyOrCode)
  const codeMatch = /(7100\d{5})/.exec(raw)
  const code = codeMatch ? codeMatch[1] : ''
  const text = typeof bodyOrCode === 'string' ? bodyOrCode : ''
  const combined = `${code} ${text}`.toLowerCase()

  if (code === '710022004' || /shark_admin|slide|captcha|\bverify\b|滑块/.test(combined)) return 'risk_challenge'
  if (code === '710022002' || status === 429) return 'rate_limit'
  if (code === '710012000' || code === '710012001' || status === 401) return 'session_dead'
  if (
    /(quota|额度|积分|credit|次数).*(exhaust|用尽|用完|不足|耗尽|超限)|exhausted|insufficient|out of credit|超出限额/.test(
      combined,
    )
  ) {
    return 'quota_exhausted'
  }
  if (/content.?moderation|内容审核|违规内容|敏感内容|命中审核|审核未通过/.test(combined)) return 'content_moderation'
  if (code === '710020202' || status === 400 || (status >= 400 && status < 500)) return 'client'
  if (status >= 500) return 'server'
  if (
    status === 0 ||
    /fetch failed|econnreset|enotfound|etimedout|network|socket hang up|aborted/.test(combined)
  ) {
    return 'transport'
  }
  return 'server'
}

interface FrameDispatchState {
  text: string
  reasoning: string
  brief?: string
  conversationId?: string
}

function dispatchFrame(frame: DoubaoRawFrame, state: FrameDispatchState): DoubaoStreamEvent[] {
  const payload = asRecord(frame.data) ?? {}
  // Three-line frames carry `event:` on its own line; bare SSE carries it
  // inside the JSON `data`. Both must dispatch identically.
  const eventName =
    typeof frame.event === 'string' ? frame.event : typeof payload.event === 'string' ? payload.event : ''
  const events: DoubaoStreamEvent[] = []

  if (!eventName) return events

  if (eventName === 'SSE_HEARTBEAT') return events

  if (eventName === 'SSE_ACK') {
    const conversationId = conversationIdOf(payload)
    if (conversationId) state.conversationId = conversationId
    events.push({ type: 'ack', conversationId })
    return events
  }

  if (eventName === 'SSE_ERROR' || eventName === 'STREAM_ERROR' || eventName === 'STREAM_MSG_ERROR') {
    const code = firstString(payload.error_code, payload.code)
    const message = firstString(payload.error_msg, payload.message, payload.msg) ?? 'upstream stream error'
    events.push({
      type: 'error',
      kind: classifyUpstreamError(0, code ?? message),
      ...(code ? { code } : {}),
      message,
      raw: frame.data,
    })
    return events
  }

  if (eventName === 'SSE_REPLY_END') {
    const endType = firstString(payload.end_type, asRecord(payload.data)?.end_type, payload.type)
    // `end_type === 1` is only a placeholder completion carrying `brief`;
    // it is a fallback, NOT the real end. Only `3` ends the stream.
    if (endType === '1') {
      const attrs = asRecord(payload.msg_finish_attr) ?? asRecord(payload.finish_attr) ?? {}
      const brief = firstString(attrs.brief, payload.brief)
      if (brief) state.brief = brief
      return events
    }
    if (endType === '3') {
      events.push({
        type: 'done',
        ...(state.brief ? { brief: state.brief } : {}),
        ...(state.conversationId ? { conversationId: state.conversationId } : {}),
      })
      return events
    }
    return events
  }

  if (eventName === 'STREAM_CHUNK') {
    const ext = asRecord(payload.ext)
    if (ext) {
      const finishReason = firstString(ext.finish_reason_chat, ext.finish_reason)
      const usage = ext.context_window_usage
      const parsedUsage = parseContextWindowUsage(usage)
      if (finishReason !== undefined || usage !== undefined) {
        events.push({
          type: 'usage',
          ...(finishReason ? { finishReason } : {}),
          ...(usage !== undefined ? { contextWindowUsage: usage } : {}),
          ...(parsedUsage ?? {}),
        })
      }
    }
    // Token counters can also arrive as a `patch_object: 50` patch operation,
    // carrying context_window_usage in the patch value.
    if (Array.isArray(payload.patch_op)) {
      for (const op of payload.patch_op) {
        const opRecord = asRecord(op)
        if (Number(opRecord?.patch_object) !== 50) continue
        const patch = asRecord(opRecord?.patch_value)
        const raw = patch?.context_window_usage ?? patch?.usage ?? opRecord?.context_window_usage
        const parsed = parseContextWindowUsage(raw)
        if (parsed) {
          events.push({
            type: 'usage',
            ...(raw !== undefined ? { contextWindowUsage: raw } : {}),
            ...parsed,
          })
        }
      }
    }
  }

  if (
    eventName === 'STREAM_MSG_NOTIFY' ||
    eventName === 'FULL_MSG_NOTIFY' ||
    eventName === 'STREAM_CHUNK'
  ) {
    for (const block of contentBlocks(payload)) {
      if (isAnnouncement(payload, block)) continue
      const blockType = firstString(block.block_type)
      const url = imageUrlOf(block)
      if (url) {
        events.push({ type: 'image', url })
        continue
      }
      const text = blockText(block)
      if (!text) continue
      if (blockType === '10040') {
        const fresh = dedupeOverlap(state.reasoning, text)
        if (fresh) {
          state.reasoning += fresh
          events.push({ type: 'reasoning', text: fresh })
        }
      } else if (blockType === '10000' || blockType === undefined) {
        const fresh = dedupeOverlap(state.text, text)
        if (fresh) {
          state.text += fresh
          events.push({ type: 'text', text: fresh })
        }
      }
    }
    return events
  }

  if (eventName === 'CHUNK_DELTA') {
    const delta = asRecord(payload.delta)
    const text = firstString(payload.text, delta?.text, payload.content)
    if (!text) return events
    if (isAnnouncement(payload, payload)) return events
    const fresh = dedupeOverlap(state.text, text)
    if (fresh) {
      state.text += fresh
      events.push({ type: 'text', text: fresh })
    }
  }

  return events
}

/**
 * Parse the upstream frame stream into semantic events. Handles three-line
 * frames, bare SSE, announcements, dual text channels, tail de-duplication,
 * and the `end_type === 3` final-end rule.
 */
export async function* parseDoubaoFrames(stream: DoubaoFrameStream): AsyncGenerator<DoubaoStreamEvent> {
  const state: FrameDispatchState = { text: '', reasoning: '' }
  for await (const frame of parseRawDoubaoFrames(stream)) {
    for (const event of dispatchFrame(frame, state)) yield event
  }
  // A stream that ends without a proper `SSE_REPLY_END` still yields its
  // brief as a text fallback, but never fabricates a `done`.
  if (state.brief && !state.text) yield { type: 'text', text: state.brief, fallback: true }
}

// ---------------------------------------------------------------------------
// Model menu decoding (BRIEF_LIST_ENDPOINT)
// ---------------------------------------------------------------------------

const DEFAULT_EFFORTS: DoubaoReasoning = {
  supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultEffort: 'high',
  canDisableThinking: true,
}

function parseNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return fallback
}

function parseCreditMultiplier(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value !== 'string') return undefined
  if (/免费|free/i.test(value)) return 0
  const match = /([0-9]+(?:\.[0-9]+)?)\s*x/.exec(value)
  return match ? Number(match[1]) : undefined
}

const EFFORT_LEVELS: Record<number, string> = { 3: 'low', 4: 'medium', 5: 'high', 6: 'xhigh', 7: 'max' }

function reasoningOf(raw: Record<string, unknown>): DoubaoReasoning | undefined {
  // Real upstream shape: `reasoning_effort_config: { default_level, option_list: [{ level, name }] }`.
  const effortConfig = asRecord(raw.reasoning_effort_config)
  if (effortConfig) {
    const options = Array.isArray(effortConfig.option_list) ? effortConfig.option_list : []
    const supported: string[] = []
    for (const option of options) {
      const level = Number(asRecord(option)?.level)
      const mapped = EFFORT_LEVELS[level]
      if (mapped && !supported.includes(mapped)) supported.push(mapped)
    }
    const defaultLevel = Number(effortConfig.default_level)
    const defaultEffort = EFFORT_LEVELS[defaultLevel]
    if (supported.length === 0) return undefined
    return {
      supportedEfforts: supported,
      ...(defaultEffort ? { defaultEffort } : {}),
      canDisableThinking: true,
    }
  }
  const reasoning = asRecord(raw.reasoning) ?? asRecord(raw.reasoning_config)
  const supported = Array.isArray(reasoning?.supportedEfforts)
    ? (reasoning.supportedEfforts as unknown[]).filter((v): v is string => typeof v === 'string')
    : undefined
  if (!reasoning && !supported) return undefined
  return {
    supportedEfforts: supported?.length ? supported : [...DEFAULT_EFFORTS.supportedEfforts],
    ...(firstString(reasoning?.defaultEffort) ? { defaultEffort: firstString(reasoning?.defaultEffort) } : {}),
    ...(reasoning?.canDisableThinking !== undefined
      ? { canDisableThinking: Boolean(reasoning.canDisableThinking) }
      : {}),
  }
}

/** Locate the `menuConfV2` document inside any of the shapes the upstream returns. */
function menuConfOf(payload: unknown): Record<string, unknown> | undefined {
  const root = asRecord(payload)
  if (!root) return undefined
  const direct = asRecord(root.menuConfV2) ?? asRecord(root.menu_conf_v2)
  if (direct) return direct
  const modeSelect = asRecord(root.modeSelectData) ?? asRecord(root.mode_select_data)
  const fromModeSelect = asRecord(modeSelect?.menuConfV2) ?? asRecord(modeSelect?.menu_conf_v2)
  if (fromModeSelect) return fromModeSelect
  const data = asRecord(root.data) ?? root
  const entries = Array.isArray(data.entry_list) ? data.entry_list : Array.isArray(data.entryList) ? data.entryList : []
  for (const entry of entries) {
    const active = asRecord(asRecord(entry)?.active_switch_conf) ?? asRecord(asRecord(entry)?.activeSwitchConf)
    const v2 = asRecord(active?.menu_conf_v2) ?? asRecord(active?.menuConfV2) ?? asRecord(active?.menu_conf) ?? asRecord(active?.menuConf)
    if (v2) return v2
  }
  return asRecord(root.model_list) ?? asRecord(root.modelList) ? root : undefined
}

/** Extract `window._ROUTER_DATA = {...}` JSON from the chat HTML page. */
export function parseRouterData(html: string): Record<string, unknown> | undefined {
  if (typeof html !== 'string') return undefined
  const match = /window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/.exec(html)
  if (!match) return undefined
  try {
    const parsed = JSON.parse(match[1]) as unknown
    return asRecord(parsed)
  } catch {
    return undefined
  }
}

/** Decode the model menu from a router-data payload (GET /chat/ page). */
export function parseRouterModels(payload: unknown): DoubaoModelInfo[] {
  const root = asRecord(payload)
  if (!root) return []
  const layouts = asRecord(root.loaderData) ?? root
  const found: DoubaoModelInfo[] = []
  const seen = new Set<string>()
  const visit = (node: unknown, depth: number): void => {
    if (depth > 8 || node === null || typeof node !== 'object') return
    const record = asRecord(node)
    if (record) {
      const brief = asRecord(record.actionBarBriefList) ?? asRecord(record.action_bar_brief_list)
      if (brief) {
        for (const model of parseModelMenu(brief.rawResponse ?? brief.raw_response ?? brief)) {
          if (!seen.has(model.id)) { seen.add(model.id); found.push(model) }
        }
      }
      if (found.length > 0) return
      for (const value of Object.values(record)) visit(value, depth + 1)
    } else if (Array.isArray(node)) {
      for (const value of node) visit(value, depth + 1)
    }
  }
  visit(layouts, 0)
  return found
}

/** Decode `menuConfV2.model_list.item_list` into catalog entries. */
export function parseModelMenu(payload: unknown): DoubaoModelInfo[] {
  const root = asRecord(payload)
  if (!root) return []
  const menu = menuConfOf(root) ?? root
  const modelList = asRecord(menu.model_list) ?? asRecord(menu.modelList)
  const items = modelList?.item_list ?? modelList?.itemList ?? menu.item_list
  if (!Array.isArray(items)) return []

  const models: DoubaoModelInfo[] = []
  const seen = new Set<string>()
  for (const entry of items) {
    const raw = asRecord(entry)
    if (!raw) continue
    const modelItemKey = firstString(raw.model_item_key, raw.modelItemKey, raw.key, raw.id)
    if (!modelItemKey || seen.has(modelItemKey)) continue
    seen.add(modelItemKey)
    const id = firstString(raw.id, raw.model_id, raw.modelId, modelItemKey)!
    const name = firstString(raw.name, raw.display_name, raw.model_name, id)!
    const tagList = Array.isArray(raw.tag_list) ? raw.tag_list : Array.isArray(raw.tagList) ? raw.tagList : []
    const firstTag = asRecord(tagList[0])
    const rateLabel = firstString(raw.credits, raw.rate_label, raw.tag, raw.price_label, firstTag?.text)
    const multiplier = parseCreditMultiplier(rateLabel ?? raw.creditMultiplier)
    const supportsImages =
      typeof raw.supportsImages === 'boolean'
        ? raw.supportsImages
        : typeof raw.vision === 'boolean'
          ? raw.vision
          : Array.isArray(raw.inputModalities)
            ? (raw.inputModalities as unknown[]).includes('image')
            : undefined
    const reasoning = reasoningOf(raw)
    const extra = asRecord(raw.model_extra_params) ?? asRecord(raw.modelExtraParams)
    const conversationModes = Array.isArray(raw.conversation_mode_list)
      ? (raw.conversation_mode_list as unknown[]).filter((v): v is string => typeof v === 'string')
      : []
    const modeId = firstString(raw.mode_id, raw.default_mode, raw.defaultMode)
    const conversationMode = firstString(raw.conversation_mode, conversationModes[0])
    models.push({
      id,
      name,
      modelItemKey,
      ...(modeId ? { modeId } : {}),
      ...(firstString(raw.agent_mode) ? { agentMode: firstString(raw.agent_mode) } : {}),
      ...(conversationMode ? { conversationMode } : {}),
      contextWindow: parseNumber(raw.context_window ?? raw.contextWindow ?? extra?.total_window_size, 128000),
      maxTokens: parseNumber(raw.max_tokens ?? raw.maxTokens, 32768),
      ...(multiplier !== undefined ? { creditMultiplier: multiplier } : {}),
      ...(rateLabel ? { rateLabel } : {}),
      ...(supportsImages !== undefined ? { supportsImages, multimodal: supportsImages } : {}),
      ...(reasoning ? { reasoning } : {}),
    })
  }
  return models
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface DoubaoChatMessage {
  role: 'user' | 'assistant' | 'system' | 'tool' | 'developer'
  content: string
  /** Tool result name (role === 'tool'), folded into the user text. */
  name?: string
  tool_call_id?: string
  /** Legacy assistant tool calls, re-rendered with the text protocol. */
  tool_calls?: Array<{ function?: { name?: string; arguments?: unknown }; name?: string; arguments?: unknown }>
}

interface NormalizedDoubaoMessage {
  role: 'user' | 'assistant'
  text: string
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object') {
        const record = part as Record<string, unknown>
        if (typeof record.text === 'string') return record.text
        if (typeof record.content === 'string') return record.content
      }
      return ''
    }).join('')
  }
  if (content && typeof content === 'object' && typeof (content as Record<string, unknown>).text === 'string') {
    return String((content as Record<string, unknown>).text)
  }
  return content === undefined || content === null ? '' : JSON.stringify(content)
}

function renderToolCallText(calls: DoubaoChatMessage['tool_calls']): string {
  if (!Array.isArray(calls) || calls.length === 0) return ''
  const parts: string[] = []
  for (const call of calls) {
    const fn = (call?.function ?? call) as { name?: string; arguments?: unknown }
    const name = typeof fn?.name === 'string' && fn.name !== '' ? fn.name : 'unknown'
    let args: unknown = fn?.arguments ?? {}
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch { args = { raw: args } }
    }
    parts.push(`${TOOL_CALL_OPEN}${JSON.stringify({ name, arguments: args })}${TOOL_CALL_CLOSE}`)
  }
  return parts.join('\n')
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
export function normalizeDoubaoMessages(
  messages: DoubaoChatMessage[],
  tools?: unknown[],
  toolOptions?: ToolPromptOptions,
): { items: NormalizedDoubaoMessage[]; system: string } {
  const systemParts: string[] = []
  const toolPrompt = Array.isArray(tools) && tools.length > 0
    ? buildToolSystemPrompt(tools as ToolDefinitionLike[], toolOptions)
    : ''
  if (toolPrompt) systemParts.push(toolPrompt)

  const items: NormalizedDoubaoMessage[] = []
  let pendingToolResults: string[] = []
  const flushToolResults = (): void => {
    if (pendingToolResults.length === 0) return
    const text = pendingToolResults.join('\n\n')
    pendingToolResults = []
    items.push({ role: 'user', text: `【工具执行结果】\n${text}` })
  }

  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue
    const role = String(message.role ?? 'user')
    if (role === 'system' || role === 'developer') {
      const text = contentToText(message.content).trim()
      if (text) systemParts.push(text)
      continue
    }
    if (role === 'tool') {
      const text = contentToText(message.content).trim()
      const name = message.name ?? message.tool_call_id ?? 'tool'
      pendingToolResults.push(`[${name}] ${text}`)
      continue
    }
    if (role === 'assistant') {
      flushToolResults()
      const text = contentToText(message.content)
      const calls = renderToolCallText(message.tool_calls)
      const merged = [text, calls].filter((part) => part && part.length > 0).join('\n')
      if (merged.trim()) items.push({ role: 'assistant', text: merged })
      continue
    }
    flushToolResults()
    const text = contentToText(message.content)
    if (text.trim()) items.push({ role: 'user', text })
  }
  flushToolResults()
  return { items, system: systemParts.join('\n\n') }
}

/** Map any effort spelling to Doubao's numeric level, honoring model support. */
export function resolveDoubaoEffort(raw: unknown, model?: DoubaoChatRequest['model']): number {
  const supported = (model?.reasoning?.supportedEfforts ?? [])
    .map((name) => DOUBAO_EFFORT_LEVEL[String(name).toLowerCase()])
    .filter((level): level is number => typeof level === 'number')
  const allowed = supported.length > 0 ? supported : [3, 4, 5]
  const pick = (level: number): number => allowed.includes(level) ? level : allowed[allowed.length - 1]
  if (raw === undefined || raw === null || raw === '') return 5
  const num = Number(raw)
  if (Number.isInteger(num) && num >= 3 && num <= 7) return pick(num)
  const byName = DOUBAO_EFFORT_LEVEL[String(raw).toLowerCase().trim()]
  if (byName !== undefined) return pick(byName)
  const parsed = Number.parseInt(String(raw), 10)
  if (Number.isInteger(parsed) && parsed >= 3 && parsed <= 7) return pick(parsed)
  return 5
}

export interface DoubaoChatRequest {
  messages: DoubaoChatMessage[]
  model?: Pick<DoubaoModelInfo, 'id' | 'modelItemKey'> & Partial<DoubaoModelInfo>
  reasoningEffort?: string
  maxTokens?: number
  conversationId?: string
  /** Nested image attachments produced by `uploadDoubaoImage`. */
  attachments?: DoubaoImageAttachment[]
  /** Attachments belong to an EXISTING conversation: reuse it instead of creating a new one. */
  lastMessageIndex?: number | null
  /** When tools are present the upstream expects `agent_mode = 2`. */
  tools?: unknown[]
  agentMode?: number
  /** Set true for deep-thinking requests. */
  deepThinking?: boolean
  /** Optional tool choice: 'none' | 'required' | 'auto' | any tool name */
  toolChoice?: unknown
  /** Whether to allow parallel tool calls. */
  parallelToolCalls?: boolean
  /** Optional skill/plugin overrides used by image and search tools. */
  mentionSkills?: string[]
  [key: string]: unknown
}

export interface DoubaoUpstreamClientOptions {
  /** Injectable fetch for unit tests; defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch
  /** Notified when an upstream response rotates the session cookies. */
  onSetCookies?: (accountId: string, cookies: string) => void
}

interface AccountHandshakeWaiter {
  resolve: () => void
  onAbort?: () => void
}

interface AccountHandshakeState {
  busy: boolean
  waiters: AccountHandshakeWaiter[]
}

function abortErrorOf(signal: AbortSignal): Error {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  if (typeof reason === 'string' && reason !== '') return new Error(reason)
  return new Error('请求已取消')
}

function minHandshakeGapMs(): number {
  const raw = process.env.DOUBAO_MIN_GAP_MS
  if (raw === undefined || raw.trim() === '') return 0
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortErrorOf(signal!))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class DoubaoUpstreamClient {
  private readonly fetchImpl: typeof fetch
  private readonly onSetCookies?: (accountId: string, cookies: string) => void
  /** accountId -> { value, at, inflight } for the launch handshake. */
  private readonly launchCache = new Map<string, {
    value?: DoubaoLaunchContext
    at: number
    inflight?: Promise<DoubaoLaunchContext>
  }>()
  /** Per-account serial queue for connect + response headers. */
  private readonly handshakeStates = new Map<string, AccountHandshakeState>()
  /** Last `/chat/completion` connect start per account (for DOUBAO_MIN_GAP_MS). */
  private readonly lastChatConnectAt = new Map<string, number>()

  constructor(options: DoubaoUpstreamClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args))
    this.onSetCookies = options.onSetCookies
  }

  private acquireAccountHandshake(accountId: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    let state = this.handshakeStates.get(accountId)
    if (!state) {
      state = { busy: true, waiters: [] }
      this.handshakeStates.set(accountId, state)
      return Promise.resolve(() => this.releaseAccountHandshake(accountId, state!))
    }
    return new Promise<() => void>((resolve, reject) => {
      const stateRef = state!
      if (signal?.aborted) {
        reject(abortErrorOf(signal))
        return
      }
      const waiter: AccountHandshakeWaiter = {
        resolve: () => {
          if (waiter.onAbort) signal?.removeEventListener('abort', waiter.onAbort)
          resolve(() => this.releaseAccountHandshake(accountId, stateRef))
        },
      }
      const onAbort = (): void => {
        const index = stateRef.waiters.indexOf(waiter)
        if (index >= 0) stateRef.waiters.splice(index, 1)
        reject(abortErrorOf(signal!))
      }
      waiter.onAbort = onAbort
      stateRef.waiters.push(waiter)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  private releaseAccountHandshake(accountId: string, state: AccountHandshakeState): void {
    const next = state.waiters.shift()
    if (next) {
      next.resolve()
      return
    }
    state.busy = false
    if (this.handshakeStates.get(accountId) === state) this.handshakeStates.delete(accountId)
  }

  private async waitForHandshakeGap(accountId: string, signal?: AbortSignal): Promise<void> {
    const gap = minHandshakeGapMs()
    if (gap <= 0) return
    const last = this.lastChatConnectAt.get(accountId)
    if (last === undefined) return
    const wait = last + gap - Date.now()
    if (wait > 0) await delayWithAbort(wait, signal)
  }

  /**
   * Resolve (and cache for 10 minutes) the real device context from the
   * per-account `/alice/user/launch` handshake. Concurrent callers for the
   * same account share one in-flight POST; any failure degrades silently to an
   * empty context so chat is never blocked by this enrichment.
   */
  async ensureLaunchContext(
    credential: DoubaoCredential,
    signal?: AbortSignal,
  ): Promise<DoubaoLaunchContext> {
    const key = credential.accountId
    const cached = this.launchCache.get(key)
    const now = Date.now()
    if (cached?.value !== undefined && now - cached.at < LAUNCH_CONTEXT_TTL_MS) return cached.value
    if (cached?.inflight) return cached.inflight

    const identity = buildRequestIdentity(credential)
    const inflight = (async (): Promise<DoubaoLaunchContext> => {
      try {
        const response = await this.fetchImpl(`${DOUBAO_UPSTREAM_ORIGIN}${LAUNCH_ENDPOINT}${buildQueryUrl(identity)}`, {
          method: 'POST',
          headers: { ...this.headers(credential, identity), 'content-type': 'application/json' },
          body: JSON.stringify({}),
          ...(signal ? { signal } : {}),
        })
        if (!response.ok) return {}
        const payload = asRecord(await response.json()) ?? {}
        const data = asRecord(payload.data) ?? payload
        const config = asRecord(data.config) ?? {}
        const campaign = asRecord(data.ug_campaign_info) ?? asRecord(config.ug_campaign_info) ?? {}
        const webId = firstString(config.web_id, config.webId, data.web_id, data.webId)
        const ttwid = firstString(config.ttwid, data.ttwid)
        const assistantBotId = firstString(data.assistant_bot_id, data.assistantBotId)
        const country = firstString(data.country)
        const campaignGroupCode = firstString(campaign.campaign_group_code, campaign.campaignGroupCode)
        const value: DoubaoLaunchContext = {
          ...(webId ? { webId } : {}),
          ...(ttwid ? { ttwid } : {}),
          ...(assistantBotId ? { assistantBotId } : {}),
          ...(country ? { country } : {}),
          ...(campaignGroupCode ? { campaignGroupCode } : {}),
        }
        this.launchCache.set(key, { value, at: Date.now() })
        return value
      } catch {
        // Enrichment is best-effort: never block chat on a failed handshake.
        return {}
      }
    })()
    this.launchCache.set(key, { ...cached, at: cached?.at ?? 0, inflight })
    try {
      return await inflight
    } finally {
      const current = this.launchCache.get(key)
      if (current?.inflight === inflight && current.value === undefined) {
        this.launchCache.delete(key)
      }
    }
  }

  private headers(credential: DoubaoCredential, identity: DoubaoRequestIdentity): Record<string, string> {
    return { ...identity.headers, cookie: credential.cookieHeader }
  }

  /** Resolve `uid` (and optionally nickname) from the passport endpoint. */
  async fetchAccountProfile(
    credential: DoubaoCredential,
    signal?: AbortSignal,
  ): Promise<{ uid: string; nickname?: string }> {
    const identity = buildRequestIdentity(credential)
    const response = await this.fetchImpl(`${ACCOUNT_ENDPOINT}${buildQueryUrl(identity)}`, {
      method: 'GET',
      headers: this.headers(credential, identity),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`account profile failed: ${classifyUpstreamError(response.status, text || response.status)}`)
    }
    const payload = asRecord(await response.json()) ?? {}
    const data = asRecord(payload.data) ?? payload
    const uid = firstString(data.user_id_str, data.userIdStr, data.uid, data.user_id, data.id) ?? credential.uid
    const nickname = firstString(data.nickname, data.screen_name, data.name)
    return { uid, ...(nickname ? { nickname } : {}) }
  }

  /**
   * Read-only check-in detail query. Issues a pure GET + JSON request and never
   * sends any write request (no POST/PUT/DELETE, no mutation body).
   */
  async fetchCheckinDetail(
    credential: DoubaoCredential,
    groupCode: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const identity = buildRequestIdentity(credential)
    const querySuffix = buildQueryUrl(identity)
    const url =
      `${DOUBAO_UPSTREAM_ORIGIN}${DETAIL_ENDPOINT}${querySuffix}` +
      `${querySuffix ? '&' : '?'}group_code=${encodeURIComponent(groupCode)}`
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.headers(credential, identity),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`checkin detail failed: ${classifyUpstreamError(response.status, text || response.status)}`)
    }
    return response.json()
  }

  /** Raw quota response; normalization lives in `src/quota.ts`. */
  async fetchQuota(credential: DoubaoCredential, signal?: AbortSignal): Promise<unknown> {
    const identity = buildRequestIdentity(credential)
    // Measured upstream: GET answers 404; POST with a JSON body answers 200.
    const response = await this.fetchImpl(`${QUOTA_ENDPOINT}${buildQueryUrl(identity)}`, {
      method: 'POST',
      headers: this.headers(credential, identity),
      body: JSON.stringify({ product_line: 'membership' }),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`quota fetch failed: ${classifyUpstreamError(response.status, text || response.status)}`)
    }
    return response.json()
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
  async fetchModels(
    credential: DoubaoCredential,
    signal?: AbortSignal,
  ): Promise<{ models: DoubaoModelInfo[]; degraded?: string }> {
    const identity = buildRequestIdentity(credential)
    let degraded = ''
    try {
      const response = await this.fetchImpl(`${BRIEF_LIST_ENDPOINT}${buildQueryUrl(identity)}`, {
        method: 'POST',
        headers: this.headers(credential, identity),
        body: JSON.stringify({ bot_id: '7338286299411103781', language_code: 'zh' }),
        ...(signal ? { signal } : {}),
      })
      if (response.ok) {
        const payload = await response.json()
        const models = parseModelMenu(payload)
        if (models.length) return { models }
        degraded = 'brief_list returned no model items'
      } else {
        degraded = `brief_list HTTP ${response.status}`
      }
    } catch (error) {
      degraded = error instanceof Error ? error.message : String(error)
    }
    try {
      const page = await this.fetchImpl('https://www.doubao.com/chat/', {
        method: 'GET',
        headers: { ...identity.headers, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', cookie: credential.cookieHeader },
        ...(signal ? { signal } : {}),
      })
      if (page.ok) {
        const html = await page.text()
        const router = parseRouterData(html)
        const models = router ? parseRouterModels(router) : []
        if (models.length) return { models }
        degraded = `${degraded}; chat page carried no model menu`.replace(/^; /, '')
      } else {
        degraded = `${degraded}; chat page HTTP ${page.status}`.replace(/^; /, '')
      }
    } catch (error) {
      degraded = `${degraded}; chat page ${error instanceof Error ? error.message : String(error)}`.replace(/^; /, '')
    }
    return { models: [], degraded: degraded || 'model menu unavailable' }
  }

  /** Build the `/chat/completion` JSON body for one request. */
  buildChatBody(request: DoubaoChatRequest, launchCtx?: DoubaoLaunchContext): Record<string, unknown> {
    const nowMs = Date.now()
    const modelKey = request.model?.modelItemKey ?? request.model?.id ?? '9'
    const hasTools = Array.isArray(request.tools) && request.tools.length > 0
    const attachments = Array.isArray(request.attachments) ? request.attachments : []
    const hasAttachments = attachments.length > 0
    // A/B verified: agent_mode 2 (need_deep_think 0) is the channel that reliably
    // emits our tool_calls JSON; agent_mode 1 degrades Doubao into a plain web
    // chat persona that never calls tools. Only an explicit override changes it.
    const agentMode = request.agentMode ?? (hasTools ? 2 : 1)
    const convMode = DOUBAO_CONVERSATION_MODE[String(request.model?.conversationMode ?? '').toLowerCase()]
      ?? DOUBAO_CONVERSATION_MODE.office
    const modeId = String(request.model?.modeId ?? (convMode === DOUBAO_CONVERSATION_MODE.chat ? '1' : '3'))
    const effort = resolveDoubaoEffort(request.reasoningEffort, request.model)
    // Keep the reasoning tier; an explicit deepThinking:false disables it.
    const deepThink = request.deepThinking === false ? false : agentMode === 1
    const windowSize = request.model?.contextWindow ?? 128000
    const memoryProfile = windowSize >= 300000 ? '300k_230' : '256k'
    const agentTaskParam = JSON.stringify({ runtime_type: 2, agent_task_param: {}, project_id: '', server_do_compare: true })
    const generalTaskParam = { runtime_type: 0, agent_task_param: {}, project_id: '', server_do_compare: true }

    const toolsActive = hasTools && request.toolChoice !== 'none'
    const normalized = normalizeDoubaoMessages(request.messages ?? [], request.tools, {
      ...(request.toolChoice !== undefined ? { toolChoice: request.toolChoice } : {}),
      ...(request.parallelToolCalls !== undefined ? { parallelToolCalls: request.parallelToolCalls } : {}),
    })
    let items = normalized.items
    // Build a compact catalogue of every callable tool name and pin it to the
    // anchor at the very end of the last user/tool message. Even when the
    // system section sits tens of thousands of chars earlier, the model sees
    // all names (including late ones such as purge_status) before its first
    // generated token, so no tool is missed due to distance from the header.
    const toolNames: string[] = []
    if (Array.isArray(request.tools)) {
      const seen = new Set<string>()
      for (const tool of request.tools as Array<Record<string, unknown>>) {
        const name = String((tool?.function as Record<string, unknown> | undefined)?.name ?? tool?.name ?? '').trim()
        if (name !== '' && !seen.has(name)) { seen.add(name); toolNames.push(name) }
      }
    }
    const toolNameList = toolNames.length > 0 ? `；当前可用工具名：[${toolNames.join(', ')}]` : ''
    const TOOL_ANCHOR = `\n\n[提示：所有本地文件、命令与插件状态检查必须调用工具在用户本机执行，禁止口头让用户自己运行命令、禁止编造结果；如需调用工具，仅输出一个完整 JSON 对象 {"content":"","tool_calls":[{"name":"...","arguments":{}}]}；收到【工具执行结果】后若任务未完成（如含 nextOffset 分页或未定位目标），直接继续输出下一个 tool_calls JSON，不要中途反问用户${toolNameList}]`
    // Doubao processes ONLY messages[0]; fold system + full history + tool
    // anchor into one text block so no turn is silently ignored.
    const unifiedText = (current: NormalizedDoubaoMessage[], system: string): string => {
      const withSystem = system.trim() !== ''
      if (current.length === 1 && !withSystem) return current[0].text
      const parts: string[] = []
      if (withSystem) parts.push(`【系统设定】\n${system}`)
      let lastUserPart = -1
      for (const item of current) {
        parts.push(`${item.role === 'assistant' ? '助手' : '用户'}：${item.text}`)
        if (item.role === 'user') lastUserPart = parts.length - 1
      }
      if (toolsActive && lastUserPart >= 0) {
        parts[lastUserPart] = `${parts[lastUserPart]}${TOOL_ANCHOR}`
      }
      return parts.join('\n\n')
    }
    const assemble = (current: NormalizedDoubaoMessage[]): Record<string, unknown> => {
      const rawText = unifiedText(current, normalized.system)
      const text = hasAttachments && rawText.trim() === ''
        ? '请看这张图片并说明内容。'
        : rawText
      const contentBlock: Record<string, unknown>[] = []
      // 10052 must precede 10000 and nest attachments under `content`,
      // otherwise Doubao treats uploaded images as blank.
      if (hasAttachments) {
        contentBlock.push({
          block_type: 10052,
          block_id: randomUUID(),
          content: {
            attachment_block: { attachments },
            pc_event_block: '',
          },
          parent_id: '',
          meta_info: [],
          extra_info: {},
          append_fields: [],
        })
      }
      contentBlock.push({
        block_type: 10000,
        block_id: randomUUID(),
        content: {
          text_block: { text, icon_url: '', icon_url_dark: '', summary: '' },
          pc_event_block: '',
        },
        parent_id: '',
        meta_info: [],
        extra_info: {},
        append_fields: [],
      })
      const messages = [{
        local_message_id: randomUUID(),
        content_block: contentBlock,
        message_status: 0,
        index_in_section: 0,
      }]

      // Session reuse: a caller with a prior conversation sends the existing id,
      // asks upstream not to create a new conversation, and supplies the index
      // of the last message so the new turn is appended at the right position.
      const reuse = typeof request.conversationId === 'string' && request.conversationId !== ''
      const lastMessageIndex = request.lastMessageIndex === undefined
        ? null
        : request.lastMessageIndex
      return {
        client_meta: {
          local_conversation_id: `local_${nowMs}`,
          conversation_id: request.conversationId ?? '',
          bot_id: firstString(launchCtx?.assistantBotId) ?? DOUBAO_BOT_ID,
          last_section_id: '',
          last_message_index: reuse ? lastMessageIndex : null,
          local_permissions: [
            { permission_name: 'ACCESS_COARSE_LOCATION', status: 2 },
            { permission_name: 'ACCESS_FINE_LOCATION', status: 2 },
            { permission_name: 'ACCESS_BACKGROUND_LOCATION', status: 2 },
          ],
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
            agent_task_param: agentTaskParam,
          },
          sse_recv_event_options: { support_chunk_delta: true },
          support_lazy_fetch_stream: true,
          recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(nowMs / 1000) },
          model_config: {
            model_item_key: modelKey,
            model_extra_params: { memory_profile: memoryProfile, total_window_size: String(windowSize) },
            reasoning_effort: effort,
          },
          aggregate_params: {
            conversation_mode: String(convMode),
            mode_id: modeId,
            model_item_key: modelKey,
            agent_mode: String(agentMode),
            reasoning_effort: String(effort),
            mention_skill_list: JSON.stringify(request.mentionSkills ?? []),
            mention_plugin_list: '[]',
            mention_ext: '[{}]',
            provider_id: '',
          },
          conversation_mode: convMode,
          send_message_scene: '',
          collect_id: '',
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
          select_text_action: '',
          is_select_text: false,
          resend_for_regen: false,
          regen_query_id: [],
          edit_query_id: [],
          regen_instruction: '',
          no_replace_for_regen: false,
          message_from: 0,
          shared_app_name: '',
          shared_app_id: '',
          is_ai_playground: false,
          is_old_user: true,
          general_task_param: generalTaskParam,
          message_storage_type: 0,
          related_deleted_message_ids: {},
          connector_info_list: [],
          ...(typeof request.maxTokens === 'number' && request.maxTokens > 0
            ? { max_tokens: Math.min(Math.floor(request.maxTokens), 32768) }
            : {}),
        },
        user_context: [],
        ext: {
          agent_mode: String(agentMode),
          use_deep_think: deepThink ? '10001' : '0',
          is_finish: '1',
          general_task_param: JSON.stringify(generalTaskParam),
          collection_id: '',
          commerce_credit_config_enable: '0',
        },
      }
    }

    // Character-based cap: Doubao limits the single message by CHARACTERS, not
    // UTF-8 bytes, so 200k CJK chars (~600 KB) must pass untouched. Drop the
    // oldest history turns until the unified text fits the soft threshold.
    const combinedChars = (current: NormalizedDoubaoMessage[]): number =>
      unifiedText(current, normalized.system).length
    while (combinedChars(items) > DOUBAO_SAFE_CHARS && items.length > 1) {
      items = items.slice(1)
    }
    const finalChars = combinedChars(items)
    if (finalChars > DOUBAO_MAX_CHARS) {
      // One irreducible turn (or the system prompt) exceeds the hard ceiling.
      throw new DoubaoProviderError(
        `prompt too long: ${finalChars} characters exceed the ${DOUBAO_MAX_CHARS} limit`,
        { status: 400, code: 'prompt_too_long' },
      )
    }
    return assemble(items)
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
  async *chatStream(
    credential: DoubaoCredential,
    request: DoubaoChatRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<DoubaoStreamEvent> {
    const controller = new AbortController()
    const onAbort = (): void => controller.abort(signal?.reason)
    let connectTimer: ReturnType<typeof setTimeout> | undefined
    let releaseHandshake: (() => void) | undefined
    const releaseSlot = (): void => {
      const release = releaseHandshake
      releaseHandshake = undefined
      release?.()
    }
    let response: Response
    try {
      // Serialize connect + response headers per account so concurrent calls
      // cannot trip 710022004; release before any response body is read so
      // long streams never block later turns for the same account.
      releaseHandshake = await this.acquireAccountHandshake(credential.accountId, signal)
      // Best-effort launch handshake supplies the REAL device triple for web
      // accounts (which only carry s_v_web_id/ttwid). Never blocks the stream.
      const launchCtx = await this.ensureLaunchContext(credential, signal)
      const identity = buildRequestIdentity(credential, launchCtx)
      const url = `${CHAT_ENDPOINT}${buildQueryUrl(identity)}`
      const body = JSON.stringify(this.buildChatBody(request, launchCtx))
      await this.waitForHandshakeGap(credential.accountId, signal)
      if (signal?.aborted) throw abortErrorOf(signal)
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      // Deadline #1: connection + response headers. Cleared the moment headers
      // arrive; a stalled handshake therefore fails in 60s rather than hanging.
      connectTimer = setTimeout(
        () => controller.abort(new Error(`连接上游超时（${DOUBAO_CONNECT_TIMEOUT_MS}ms）`)),
        DOUBAO_CONNECT_TIMEOUT_MS,
      )
      this.lastChatConnectAt.set(credential.accountId, Date.now())
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: this.headers(credential, identity),
        body,
        signal: controller.signal,
      })
    } catch (error) {
      if (connectTimer !== undefined) clearTimeout(connectTimer)
      signal?.removeEventListener('abort', onAbort)
      releaseSlot()
      // A locally-raised provider error (e.g. prompt_too_long 400) must keep
      // its exact code/status for the shim's failover and diagnostics.
      if (error instanceof DoubaoProviderError) {
        yield {
          type: 'error',
          kind: classifyUpstreamError(error.status, error.code),
          code: error.code,
          message: redactSensitiveText(error.message),
          raw: error,
        }
        return
      }
      const provider = classifyDoubaoError(error instanceof Error ? error : new Error(String(error)), 502)
      const message = redactSensitiveText(provider.message)
      yield { type: 'error', kind: providerKindOf(provider), code: provider.code, message, raw: provider }
      return
    } finally {
      releaseSlot()
    }

    if (connectTimer !== undefined) clearTimeout(connectTimer)
    const setCookieHeader = readSetCookie(response.headers)
    if (setCookieHeader && this.onSetCookies) {
      this.onSetCookies(credential.accountId, setCookieHeader)
    }

    if (!response.ok || !response.body) {
      const text = response.body ? await response.text().catch(() => '') : ''
      signal?.removeEventListener('abort', onAbort)
      const provider = classifyDoubaoError(text || `HTTP ${response.status}`, response.status)
      const message = redactSensitiveText(provider.message || text)
      yield { type: 'error', kind: providerKindOf(provider), code: provider.code, message, raw: provider }
      return
    }

    // Deadline #2: read idle on the response stream, refreshed by every chunk
    // and cancelled as soon as the generator ends.
    const idleState: { timer?: ReturnType<typeof setTimeout> } = {}
    const armIdle = (): void => {
      if (idleState.timer !== undefined) clearTimeout(idleState.timer)
      idleState.timer = setTimeout(
        () => controller.abort(new Error(`读取上游流超时（${DOUBAO_STREAM_READ_IDLE_MS}ms 无数据）`)),
        DOUBAO_STREAM_READ_IDLE_MS,
      )
    }
    const streamWithIdle: DoubaoFrameStream = {
      async *[Symbol.asyncIterator]() {
        const reader = response.body!.getReader()
        try {
          armIdle()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            armIdle()
            if (value !== undefined) yield value
          }
        } finally {
          if (idleState.timer !== undefined) clearTimeout(idleState.timer)
          reader.releaseLock()
        }
      },
    }

    try {
      // HTTP 200 quota wall: hold only while the prefix could still be a wall.
      // The first ordinary event passes through immediately.
      let heldText = ''
      let buffering = true
      let released = false
      for await (const event of parseDoubaoFrames(streamWithIdle)) {
        if (event.type === 'reasoning') {
          yield event
          continue
        }
        if (buffering && !released && event.type === 'text') {
          heldText += event.text
          const probe = probeQuotaWall(heldText)
          if (probe.wall) {
            const wall = quotaWallError(heldText, probe.resetsAt)
            const message = redactSensitiveText(wall.message)
            yield { type: 'error', kind: 'quota_exhausted', code: wall.code, message, raw: wall }
            controller.abort()
            return
          }
          if (!probe.hold) {
            buffering = false
            released = true
            yield { type: 'text', text: heldText }
            heldText = ''
          }
          continue
        }
        if (buffering && !released && event.type !== 'ack') {
          // A non-text event (done/usage/image/error) settles the probe: flush
          // anything held so no ordinary content is swallowed.
          buffering = false
          if (heldText !== '') {
            yield { type: 'text', text: heldText }
            heldText = ''
          }
        }
        yield event
      }
      if (heldText !== '') yield { type: 'text', text: heldText }
    } catch (error) {
      const provider = classifyDoubaoError(error instanceof Error ? error : new Error(String(error)), 502)
      const message = redactSensitiveText(provider.message)
      yield { type: 'error', kind: providerKindOf(provider), code: provider.code, message, raw: provider }
    } finally {
      if (idleState.timer !== undefined) clearTimeout(idleState.timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Low-level IM call for conversation lease bookkeeping (find / delete).
   * Mirrors the desktop client's `request()` on the `/im/*` routes.
   */
  async imRequest(
    credential: DoubaoCredential,
    path: string,
    cmd: number,
    key: string,
    body: Record<string, unknown>,
    timeoutMs: number = DOUBAO_CONNECT_TIMEOUT_MS,
  ): Promise<unknown> {
    const identity = buildRequestIdentity(credential)
    const url = `${DOUBAO_UPSTREAM_ORIGIN}${path}${buildQueryUrl(identity)}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('IM 请求超时')), timeoutMs)
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          ...this.headers(credential, identity),
          'content-type': 'application/json',
          'x-dsh-im-cmd': String(cmd),
        },
        body: JSON.stringify({ cmd, ...body, ...(key ? { key } : {}) }),
        signal: controller.signal,
      })
      const text = await response.text().catch(() => '')
      if (!response.ok) {
        const provider = classifyDoubaoError(text || `HTTP ${response.status}`, response.status)
        throw new Error(redactSensitiveText(provider.message || text))
      }
      if (text === '') return undefined
      try {
        return JSON.parse(text) as unknown
      } catch {
        return text
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Map a unified provider error onto the shim's `UpstreamErrorKind` vocabulary. */
function providerKindOf(error: DoubaoProviderError): UpstreamErrorKind {
  switch (error.code) {
    case 'sign_in_required':
    case 'sign_in_expired': return 'session_dead'
    case 'invalid_param': return 'client'
    case 'captcha_required': return 'risk_challenge'
    case 'checkin_rejected': return 'risk_challenge'
    case 'rate_limited': return 'rate_limit'
    case 'quota_exhausted': return 'quota_exhausted'
    case 'upstream_error': return 'server'
    default: return 'transport'
  }
}

function readSetCookie(headers: Headers): string | undefined {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] }
  if (typeof withGetSetCookie.getSetCookie === 'function') {
    const values = withGetSetCookie.getSetCookie()
    if (values.length) return values.join('; ')
  }
  return headers.get('set-cookie') ?? undefined
}
