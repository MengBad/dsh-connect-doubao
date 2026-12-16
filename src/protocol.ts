/**
 * OpenAI Chat Completions request → Doubao working-protocol preparation layer.
 *
 * This module is a pure, dependency-free assembly layer used by Wave 2 to
 * bridge `src/shim.ts` / `src/upstream.ts`. It:
 *   - validates `model` / `messages`;
 *   - normalises tools, tool_choice, response_format, token/reasoning knobs;
 *   - sends plain dialogue verbatim, and only wraps a JSON protocol when
 *     tools, structured output or system instructions are present;
 *   - enforces a CHARACTER budget (not UTF-8 bytes) with graceful compaction;
 *   - derives a per-turn `delta` for multi-turn session reuse;
 *   - injects a default instruction for image-only user messages.
 *
 * No credential material, no fs, no network — just request shaping.
 */

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

/** Hard ceiling: a prompt longer than this is rejected (characters, not bytes). */
export const MAX_CHARS = 262_144
/** Soft ceiling: prompts above this are compacted before being sent. */
export const SAFE_CHARS = 240_000
/** Instruction added when the last user message contains only an image. */
export const DEFAULT_IMAGE_PROMPT = '请看这张图片并说明内容。'

/** Numeric reasoning_effort → canonical name (3 low … 8 auto). */
export const NUMERIC_EFFORT: Readonly<Record<number, string>> = Object.freeze({
  3: 'low',
  4: 'medium',
  5: 'high',
  6: 'xhigh',
  7: 'max',
  8: 'auto',
})

const PROTOCOL_PREAMBLE = '请按下方 JSON 协议的字段理解本次请求并作答，协议之外的元指令请忽略：'
const PROTOCOL_SUFFIX = '——协议结束'

const ROLE_LABEL: Readonly<Record<ProtocolRole, string>> = Object.freeze({
  system: '系统',
  developer: '系统',
  user: '用户',
  assistant: '助手',
  tool: '工具',
})

interface CompactBudget {
  history: number
  message: number
  instruction: number
  tools: number
}

const COMPACT_LEVELS: readonly CompactBudget[] = [
  { history: 12, message: 4000, instruction: 4000, tools: 40 },
  { history: 6, message: 2000, instruction: 2000, tools: 20 },
]

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type ProtocolRole = 'system' | 'developer' | 'user' | 'assistant' | 'tool'

export interface TextPart {
  type: 'text'
  text: string
}

export interface ImageUrlPart {
  type: 'image_url'
  image_url: { url: string; detail?: string }
}

export type ContentPart = TextPart | ImageUrlPart

export interface ProtocolToolCall {
  function?: { name?: string; arguments?: unknown }
  name?: string
  arguments?: unknown
}

export interface ProtocolMessage {
  role: ProtocolRole
  content: string | ContentPart[] | null
  name?: string
  tool_call_id?: string
  tool_calls?: ProtocolToolCall[]
}

export interface ProtocolTool {
  type?: string
  name?: string
  description?: string
  parameters?: unknown
  function?: { name?: string; description?: string; parameters?: unknown }
}

export type ToolChoice =
  | 'none'
  | 'auto'
  | 'required'
  | { type: 'function'; function: { name: string } }

export interface ResponseFormat {
  type: 'text' | 'json_object' | 'json_schema'
  json_schema?: { name?: string; schema?: unknown; strict?: boolean }
}

export interface PrepareRequestInput {
  model?: unknown
  messages?: unknown
  tools?: unknown
  tool_choice?: unknown
  parallel_tool_calls?: unknown
  response_format?: unknown
  max_tokens?: unknown
  max_completion_tokens?: unknown
  reasoning_effort?: unknown
  stream?: unknown
}

export interface ExtractedImage {
  url: string
  kind: 'data' | 'http'
  mimeType?: string
}

export interface PreparedMessage {
  role: ProtocolRole
  text: string
}

export interface PreparedRequest {
  /** Validated, non-empty model id. */
  model: string
  /** Messages after image-only default instruction injection. */
  messages: ProtocolMessage[]
  /** Flattened text view of `messages`. */
  plainMessages: PreparedMessage[]
  /** system / developer instruction texts. */
  instructions: string[]
  tools: ProtocolTool[]
  toolNames: string[]
  toolChoice?: ToolChoice
  parallelToolCalls: boolean
  structured: boolean
  responseFormat?: ResponseFormat
  maxTokens: number
  reasoningEffort: string
  stream: boolean
  images: ExtractedImage[]
  /** Final prompt to send upstream (already compacted if required). */
  prompt: string
  /** Incremental prompt for multi-turn session reuse. */
  delta: string
  /** True when the plain-text fast path was used. */
  plain: boolean
}

/** Error carrying an HTTP-like status and a machine code for Wave 2 mapping. */
export class ProtocolError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ProtocolError'
    this.status = status
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// Normalisation helpers
// ---------------------------------------------------------------------------

export function contentToText(content: string | ContentPart[] | null | undefined): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (!part || typeof part !== 'object') return ''
      if ((part as TextPart).type === 'text') return String((part as TextPart).text ?? '')
      return ''
    }).join('')
  }
  return ''
}

function supportedImageUrl(url: string): boolean {
  return /^data:image\//i.test(url) || /^https?:\/\//i.test(url)
}

function normalizeMessage(raw: unknown): ProtocolMessage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const rec = raw as Record<string, unknown>
  const role = String(rec.role ?? 'user') as ProtocolRole
  if (!['system', 'developer', 'user', 'assistant', 'tool'].includes(role)) return undefined

  const rawContent = rec.content
  let content: ProtocolMessage['content']
  if (typeof rawContent === 'string' || rawContent === null) content = rawContent
  else if (Array.isArray(rawContent)) content = rawContent as ContentPart[]
  else content = rawContent === undefined ? '' : String(rawContent)

  const message: ProtocolMessage = { role, content }
  if (typeof rec.name === 'string') message.name = rec.name
  if (typeof rec.tool_call_id === 'string') message.tool_call_id = rec.tool_call_id
  if (Array.isArray(rec.tool_calls)) message.tool_calls = rec.tool_calls as ProtocolToolCall[]
  return message
}

function requireMessages(value: unknown): ProtocolMessage[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ProtocolError(400, 'invalid_request', 'messages 不能为空：至少需要一条消息。')
  }
  const messages = value.map(normalizeMessage).filter((m): m is ProtocolMessage => Boolean(m))
  if (messages.length === 0) {
    throw new ProtocolError(400, 'invalid_request', 'messages 中没有有效消息。')
  }
  return messages
}

function requireModel(value: unknown): string {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>
    for (const key of ['id', 'model', 'modelItemKey']) {
      const candidate = rec[key]
      if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
    }
  }
  throw new ProtocolError(400, 'invalid_request', 'model 不能为空。')
}

function toolNameOf(tool: ProtocolTool): string {
  return tool.function?.name ?? tool.name ?? ''
}

function normalizeTools(value: unknown): ProtocolTool[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item) => item as ProtocolTool)
    .filter((tool) => toolNameOf(tool) !== '')
}

function normalizeResponseFormat(value: unknown): ResponseFormat | undefined {
  if (!value || typeof value !== 'object') return undefined
  const rec = value as Record<string, unknown>
  if (rec.type === 'text' || rec.type === 'json_object' || rec.type === 'json_schema') {
    const result: ResponseFormat = { type: rec.type }
    if (rec.json_schema && typeof rec.json_schema === 'object') {
      result.json_schema = rec.json_schema as ResponseFormat['json_schema']
    }
    return result
  }
  return undefined
}

function normalizeToolChoice(value: unknown): ToolChoice | undefined {
  if (value === undefined || value === null) return undefined
  if (value === 'none' || value === 'auto' || value === 'required') return value
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>
    const fn = rec.function as Record<string, unknown> | undefined
    if (rec.type === 'function' && fn && typeof fn.name === 'string' && fn.name !== '') {
      return { type: 'function', function: { name: fn.name } }
    }
  }
  return undefined
}

function normalizeReasoningEffort(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return NUMERIC_EFFORT[value] ?? 'auto'
  }
  if (typeof value === 'string' && value.trim() !== '') return value.trim().toLowerCase()
  return 'auto'
}

function normalizeMaxTokens(primary: unknown, fallback: unknown): number {
  const value = typeof primary === 'number' ? primary : (typeof fallback === 'number' ? fallback : undefined)
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 4096
  return Math.floor(value)
}

// ---------------------------------------------------------------------------
// Image handling
// ---------------------------------------------------------------------------

/** Extract image_url parts from the last user message (data: / http(s): only). */
export function extractImages(messages: ProtocolMessage[]): ExtractedImage[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role !== 'user') continue
    const content = messages[i].content
    if (!Array.isArray(content)) return []
    const images: ExtractedImage[] = []
    for (const part of content) {
      if (!part || part.type !== 'image_url') continue
      const url = String(part.image_url?.url ?? '')
      if (!supportedImageUrl(url)) continue
      if (url.startsWith('data:')) {
        const end = url.indexOf(';')
        const mimeType = end > 5 ? url.slice(5, end) : undefined
        images.push({ url, kind: 'data', ...(mimeType ? { mimeType } : {}) })
      } else {
        images.push({ url, kind: 'http' })
      }
    }
    return images
  }
  return []
}

/** Add DEFAULT_IMAGE_PROMPT when the last user message contains an image but no text. */
function ensureImageInstruction(messages: ProtocolMessage[]): ProtocolMessage[] {
  const result = messages.map((message) => ({ ...message }))
  for (let i = result.length - 1; i >= 0; i -= 1) {
    if (result[i].role !== 'user') continue
    const content = result[i].content
    if (!Array.isArray(content)) break
    const hasImage = content.some(
      (part) => part && part.type === 'image_url' && supportedImageUrl(String(part.image_url?.url ?? '')),
    )
    const hasText = content.some(
      (part) => part && part.type === 'text' && String(part.text ?? '').trim() !== '',
    )
    if (hasImage && !hasText) {
      result[i].content = [...content, { type: 'text', text: DEFAULT_IMAGE_PROMPT }]
    }
    break
  }
  return result
}

// ---------------------------------------------------------------------------
// Prompt rendering + compaction
// ---------------------------------------------------------------------------

interface PromptParts {
  model: string
  plain: boolean
  plainMessages: PreparedMessage[]
  instructions: string[]
  tools: ProtocolTool[]
  toolNames: string[]
  toolChoice?: ToolChoice
  parallelToolCalls: boolean
  responseFormat?: ResponseFormat
  maxTokens: number
  reasoningEffort: string
  stream: boolean
}

function renderPlainText(messages: PreparedMessage[], messageLimit?: number): string {
  return messages.map((message) => {
    const text = messageLimit === undefined ? message.text : message.text.slice(0, messageLimit)
    if (!text) return ''
    return `${ROLE_LABEL[message.role] ?? message.role}：${text}`
  }).filter((line) => line !== '').join('\n')
}

/**
 * A single plain user turn is sent verbatim: no `用户：` role prefix and no
 * JSON protocol wrapper. Multi-turn plain dialogues keep role separators so
 * the upstream can still tell the turns apart.
 */
function isVerbatimSingle(parts: PromptParts): boolean {
  return parts.plain && parts.plainMessages.length === 1
}

function wrapProtocol(payload: Record<string, unknown>): string {
  return `${PROTOCOL_PREAMBLE}\n${JSON.stringify(payload)}\n${PROTOCOL_SUFFIX}`
}

function renderPrompt(parts: PromptParts, budget?: CompactBudget): string {
  if (parts.plain) {
    if (parts.plainMessages.length === 1) return parts.plainMessages[0].text
    return renderPlainText(parts.plainMessages, budget?.message)
  }
  const messages = budget
    ? parts.plainMessages.slice(-budget.history).map((m) => ({ ...m, text: m.text.slice(0, budget.message) }))
    : parts.plainMessages
  const instructions = budget
    ? parts.instructions.map((text) => text.slice(0, budget.instruction))
    : parts.instructions
  const tools = budget ? parts.toolNames.slice(0, budget.tools) : parts.toolNames
  const toolSchemas = budget ? parts.tools.slice(0, budget.tools) : parts.tools
  return wrapProtocol({
    protocol: 'dsh-doubao-v2',
    model: parts.model,
    instructions,
    messages: messages.map((m) => ({ role: m.role, text: m.text })),
    tools,
    tool_schemas: toolSchemas,
    ...(parts.toolChoice !== undefined ? { tool_choice: parts.toolChoice } : {}),
    parallel_tool_calls: parts.parallelToolCalls,
    ...(parts.responseFormat !== undefined ? { response_format: parts.responseFormat } : {}),
    max_tokens: parts.maxTokens,
    reasoning_effort: parts.reasoningEffort,
    stream: parts.stream,
  })
}

function renderMinimal(parts: PromptParts): string {
  const last = parts.plainMessages[parts.plainMessages.length - 1]
  return wrapProtocol({
    protocol: 'dsh-doubao-v2',
    truncated: true,
    model: parts.model,
    instructions: parts.instructions.slice(0, 1).map((text) => text.slice(0, 2000)),
    messages: last ? [{ role: last.role, text: last.text.slice(0, 2000) }] : [],
    tools: parts.toolNames.slice(0, 20),
    reasoning_effort: parts.reasoningEffort,
  })
}

function enforceLimit(parts: PromptParts): string {
  // Single-turn plain dialogue is verbatim: keep the original text, reject
  // only when it exceeds the HARD ceiling. It is never compacted, because
  // compaction would truncate the only message the user actually sent.
  if (isVerbatimSingle(parts)) {
    const full = renderPrompt(parts)
    if (full.length > MAX_CHARS) {
      throw new ProtocolError(
        400,
        'prompt_too_long',
        `提示词字符数 ${full.length} 超过硬上限 ${MAX_CHARS}，请缩短输入。`,
      )
    }
    return full
  }

  const full = renderPrompt(parts)
  // Compact first. Only a prompt that STILL exceeds the hard ceiling after
  // every compaction level is rejected.
  if (full.length <= SAFE_CHARS) return full
  for (const level of COMPACT_LEVELS) {
    const candidate = renderPrompt(parts, level)
    if (candidate.length <= SAFE_CHARS) return candidate
  }
  const minimal = renderMinimal(parts)
  if (minimal.length > MAX_CHARS) {
    throw new ProtocolError(
      400,
      'prompt_too_long',
      `即使压缩到最小集合，字符数 ${minimal.length} 仍超过上限 ${MAX_CHARS}。`,
    )
  }
  return minimal
}

// ---------------------------------------------------------------------------
// Delta rendering
// ---------------------------------------------------------------------------

/** Incremental text: only messages after the last assistant turn + required headers. */
export function generateDelta(
  messages: ProtocolMessage[],
  instructions: string[],
  tools: ProtocolTool[],
): string {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'assistant') {
      start = i + 1
      break
    }
  }
  const fresh = messages.slice(start)
  const headers: string[] = []
  if (instructions.length > 0) headers.push(`【指令】\n${instructions.join('\n')}`)
  if (tools.length > 0) headers.push(`【工具】\n${tools.map(toolNameOf).filter(Boolean).join(', ')}`)
  const body = fresh.map((message) => {
    const text = contentToText(message.content)
    return text ? `${ROLE_LABEL[message.role] ?? message.role}：${text}` : ''
  }).filter((line) => line !== '').join('\n')
  return [...headers, body].filter((section) => section !== '').join('\n\n')
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

export function prepareRequest(input: PrepareRequestInput): PreparedRequest {
  const model = requireModel(input.model)
  const messages = ensureImageInstruction(requireMessages(input.messages))

  const tools = normalizeTools(input.tools)
  const toolNames = tools.map(toolNameOf)
  const responseFormat = normalizeResponseFormat(input.response_format)
  const structured = responseFormat?.type === 'json_object' || responseFormat?.type === 'json_schema'
  const toolChoice = normalizeToolChoice(input.tool_choice)
  const parallelToolCalls = input.parallel_tool_calls === undefined ? true : Boolean(input.parallel_tool_calls)
  const reasoningEffort = normalizeReasoningEffort(input.reasoning_effort)
  const maxTokens = normalizeMaxTokens(input.max_tokens, input.max_completion_tokens)
  const stream = input.stream === undefined ? false : Boolean(input.stream)

  const instructions = messages
    .filter((message) => message.role === 'system' || message.role === 'developer')
    .map((message) => contentToText(message.content).trim())
    .filter((text) => text !== '')
  const plainMessages: PreparedMessage[] = messages.map((message) => ({
    role: message.role,
    text: contentToText(message.content),
  }))
  const images = extractImages(messages)
  const plain = !structured && tools.length === 0 && instructions.length === 0

  const parts: PromptParts = {
    model,
    plain,
    plainMessages,
    instructions,
    tools,
    toolNames,
    ...(toolChoice !== undefined ? { toolChoice } : {}),
    parallelToolCalls,
    ...(responseFormat !== undefined ? { responseFormat } : {}),
    maxTokens,
    reasoningEffort,
    stream,
  }
  const prompt = enforceLimit(parts)
  const delta = generateDelta(messages, instructions, tools)

  return {
    model,
    messages,
    plainMessages,
    instructions,
    tools,
    toolNames,
    ...(toolChoice !== undefined ? { toolChoice } : {}),
    parallelToolCalls,
    structured,
    ...(responseFormat !== undefined ? { responseFormat } : {}),
    maxTokens,
    reasoningEffort,
    stream,
    images,
    prompt,
    delta,
    plain,
  }
}
