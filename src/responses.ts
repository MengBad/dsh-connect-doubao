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

import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { extractToolResponseFromText } from './tool-recovery'

// ---------------------------------------------------------------------------
// Request translation: Responses -> Chat Completions
// ---------------------------------------------------------------------------

export interface ResponsesConversion {
  /** JSON string ready for the upstream chat client. */
  body: string
  /** Parsed chat request (for callers that need derived flags). */
  chat: Record<string, unknown>
  stream: boolean
  toolsEnabled: boolean
  allowedToolNames?: string[]
  toolChoiceRequired: boolean
  structured: boolean
}

type AnyRecord = Record<string, unknown>

const asRecord = (value: unknown): AnyRecord | undefined =>
  value !== null && typeof value === 'object' ? value as AnyRecord : undefined

function toolNameOf(tool: AnyRecord): string {
  const fn = asRecord(tool.function)
  return (typeof fn?.name === 'string' ? fn.name : typeof tool.name === 'string' ? tool.name : '')
}

/** Convert a Responses `tools` entry into the Chat Completions function shape. */
function toChatTool(tool: unknown): unknown {
  const rec = asRecord(tool)
  if (rec === undefined) return tool
  // Already a chat-style tool.
  if (asRecord(rec.function) !== undefined) return tool
  if (rec.type !== 'function') return tool
  const name = rec.name
  return {
    type: 'function',
    function: {
      ...(typeof name === 'string' ? { name } : {}),
      ...(typeof rec.description === 'string' ? { description: rec.description } : {}),
      ...(rec.parameters !== undefined ? { parameters: rec.parameters } : {}),
      ...(rec.strict !== undefined ? { strict: rec.strict } : {}),
    },
  }
}

/** Convert a Responses `tool_choice` into the Chat Completions shape. */
function toChatToolChoice(choice: unknown): unknown {
  const rec = asRecord(choice)
  if (rec === undefined) return choice
  if (typeof rec.type !== 'string') return choice
  if (rec.type === 'function') {
    const name = typeof rec.name === 'string' ? rec.name : undefined
    return { type: 'function', function: name === undefined ? {} : { name } }
  }
  return rec.type
}

/** Convert one Responses input content part into a Chat message content part. */
function toChatContentPart(part: unknown): unknown {
  const rec = asRecord(part)
  if (rec === undefined) return part
  switch (rec.type) {
    case 'input_text':
    case 'output_text':
    case 'text':
      return { type: 'text', text: typeof rec.text === 'string' ? rec.text : '' }
    case 'input_image': {
      const image = rec.image_url
      const url = typeof image === 'string'
        ? image
        : typeof rec.detail === 'string'
          ? { url: '', detail: rec.detail }
          : ''
      const imageUrl = typeof image === 'object' && image !== null
        ? image
        : url
      return { type: 'image_url', image_url: imageUrl }
    }
    default:
      return rec
  }
}

function toChatRole(role: unknown): string {
  return role === 'developer' ? 'system' : typeof role === 'string' ? role : 'user'
}

/**
 * Convert one Responses input item into zero or more Chat messages.
 * `function_call` becomes an assistant tool_calls message; `function_call_output`
 * becomes a tool result message; `message` becomes a normal Chat message.
 */
function inputItemToMessages(item: unknown): AnyRecord[] {
  const rec = asRecord(item)
  if (rec === undefined) return []
  const type = typeof rec.type === 'string' ? rec.type : 'message'

  if (type === 'function_call') {
    const callId = typeof rec.call_id === 'string' ? rec.call_id : `call_${randomUUID()}`
    const name = typeof rec.name === 'string' ? rec.name : ''
    const args = typeof rec.arguments === 'string' ? rec.arguments : JSON.stringify(rec.arguments ?? {})
    return [{
      role: 'assistant',
      content: null,
      tool_calls: [{ id: callId, type: 'function', function: { name, arguments: args } }],
    }]
  }
  if (type === 'function_call_output') {
    const callId = typeof rec.call_id === 'string' ? rec.call_id : ''
    const output = typeof rec.output === 'string' ? rec.output : JSON.stringify(rec.output ?? '')
    return [{ role: 'tool', tool_call_id: callId, content: output }]
  }
  if (type === 'message') {
    const role = toChatRole(rec.role)
    const content = rec.content
    if (typeof content === 'string') return [{ role, content }]
    if (Array.isArray(content)) return [{ role, content: content.map(toChatContentPart) }]
    return [{ role, content: '' }]
  }
  // Unknown item kinds are preserved as a best-effort user text note.
  return [{ role: 'user', content: typeof rec.content === 'string' ? rec.content : '' }]
}

/**
 * Convert a Responses API request body (raw JSON string) into a Chat
 * Completions request body, preserving every field that has a Chat equivalent.
 * Returns the serialised chat body plus the derived flags the shim needs.
 */
export function responsesBodyToChatRequest(raw: string): ResponsesConversion {
  const parsed: unknown = JSON.parse(raw)
  const src = asRecord(parsed)
  if (src === undefined) throw new TypeError('responses body must be a JSON object')

  const messages: AnyRecord[] = []

  // `instructions` is the Responses system prompt. Keep it as the leading
  // system message so it precedes every user message, matching Chat semantics.
  if (typeof src.instructions === 'string' && src.instructions !== '') {
    messages.push({ role: 'system', content: src.instructions })
  }

  const input = src.input
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input })
  } else if (Array.isArray(input)) {
    for (const item of input) messages.push(...inputItemToMessages(item))
  } else if (input !== undefined && input !== null) {
    // Some clients send a single object instead of an array.
    messages.push(...inputItemToMessages(input))
  }

  const chat: AnyRecord = { ...src }

  // Drop Responses-only keys; they have no Chat equivalent and must not leak
  // into the upstream body.
  for (const key of [
    'instructions', 'input', 'max_output_tokens', 'parallel_tool_calls',
    'reasoning', 'previous_response_id', 'store', 'truncation',
  ]) {
    delete chat[key]
  }

  chat.messages = messages

  if (Array.isArray(src.tools)) {
    const tools = src.tools.map(toChatTool)
    chat.tools = tools
  }
  if (src.tool_choice !== undefined) chat.tool_choice = toChatToolChoice(src.tool_choice)
  if (src.parallel_tool_calls !== undefined) chat.parallel_tool_calls = src.parallel_tool_calls
  if (typeof src.max_output_tokens === 'number') chat.max_tokens = src.max_output_tokens
  const reasoning = asRecord(src.reasoning)
  if (typeof reasoning?.effort === 'string') chat.reasoning_effort = reasoning.effort

  // Ensure a model is always present (the shim's modelIdOfBody fallback also
  // covers this, but keeping it in the converted body makes intent explicit).
  if (typeof chat.model !== 'string' || chat.model === '') chat.model = 'doubao'

  const toolsArray = Array.isArray(chat.tools) ? chat.tools : []
  const toolChoice = chat.tool_choice
  const toolsEnabled = toolsArray.length > 0 && toolChoice !== 'none'
  const allowedToolNames = toolsArray
    .map((t) => toolNameOf(asRecord(t) ?? {}))
    .filter((name) => name !== '')
  const toolChoiceRequired = toolChoice === 'required'
    || (asRecord(toolChoice)?.type === 'required')
    || (asRecord(toolChoice)?.type === 'function')
  const structured = toolsEnabled
    || (asRecord(chat.response_format)?.type === 'json_object')

  return {
    body: JSON.stringify(chat),
    chat,
    stream: chat.stream !== false,
    toolsEnabled,
    allowedToolNames: allowedToolNames.length > 0 ? allowedToolNames : undefined,
    toolChoiceRequired,
    structured,
  }
}

// ---------------------------------------------------------------------------
// Response translation: Chat Completion -> Responses object
// ---------------------------------------------------------------------------

function normalizeUsage(raw: AnyRecord | undefined): {
  input_tokens: number
  output_tokens: number
  total_tokens: number
  input_tokens_details: { cached_tokens: number }
} {
  const usage = raw ?? {}
  const promptDetails = asRecord(usage.prompt_tokens_details) ?? asRecord(usage.input_tokens_details) ?? {}
  const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) ? v : 0
  const input = num(usage.prompt_tokens ?? usage.input_tokens)
  const output = num(usage.completion_tokens ?? usage.output_tokens)
  const total = num(usage.total_tokens) || (input + output)
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    input_tokens_details: { cached_tokens: num(promptDetails.cached_tokens) },
  }
}

function usageOf(completion: AnyRecord) {
  return normalizeUsage(asRecord(completion.usage))
}

interface ExtractedMessage {
  content: string
  reasoning: string
  toolCalls: AnyRecord[]
  finishReason: string | null
}

function extractMessage(completion: AnyRecord): ExtractedMessage {
  const choices = Array.isArray(completion.choices) ? completion.choices : []
  const first = asRecord(choices[0]) ?? {}
  const message = asRecord(first.message) ?? {}
  const toolCalls: AnyRecord[] = Array.isArray(message.tool_calls)
    ? (message.tool_calls as unknown[]).map(asRecord).filter((c): c is AnyRecord => c !== undefined)
    : []
  const finish = typeof first.finish_reason === 'string' ? first.finish_reason : null
  return {
    content: typeof message.content === 'string' ? message.content : '',
    reasoning: typeof message.reasoning_content === 'string' ? message.reasoning_content : '',
    toolCalls,
    finishReason: finish,
  }
}

function functionCallItem(call: AnyRecord): AnyRecord {
  const fn = asRecord(call.function) ?? {}
  const callId = typeof call.id === 'string' && call.id !== ''
    ? call.id
    : `call_${randomUUID()}`
  const name = typeof fn.name === 'string' ? fn.name : ''
  const rawArgs = fn.arguments
  const args = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {})
  return {
    type: 'function_call',
    id: `fc_${randomUUID()}`,
    call_id: callId,
    name,
    arguments: args,
    status: 'completed',
  }
}

/** Convert a non-streaming Chat Completion into a Responses API object. */
export function completionToResponsesObject(
  completion: Record<string, unknown> | AnyRecord,
  model: string,
): Record<string, unknown> {
  const rec = completion as AnyRecord
  const msg = extractMessage(rec)
  let contentText = msg.content
  let recoveredCalls: AnyRecord[] = []

  // Doubao emits text-encoded tool calls; recover them exactly as the chat
  // path does so both wire formats expose the same function_call items.
  if (msg.toolCalls.length === 0 && contentText.trim() !== '') {
    const recovered = extractToolResponseFromText(contentText)
    if (recovered.toolCalls.length > 0) {
      contentText = recovered.content
      recoveredCalls = recovered.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.function.name, arguments: call.function.arguments },
      }))
    }
  }

  const output: AnyRecord[] = []
  if (msg.reasoning !== '') {
    output.push({
      type: 'reasoning',
      id: `rs_${randomUUID()}`,
      summary: [{ type: 'summary_text', text: msg.reasoning }],
      status: 'completed',
    })
  }
  output.push({
    type: 'message',
    id: `msg_${randomUUID()}`,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: contentText, annotations: [] }],
  })
  for (const call of [...msg.toolCalls, ...recoveredCalls]) {
    output.push(functionCallItem(call))
  }

  return {
    id: `resp_${randomUUID()}`,
    object: 'response',
    created: 0,
    status: 'completed',
    model: typeof rec.model === 'string' && rec.model !== '' ? rec.model : model,
    output,
    output_text: contentText,
    usage: usageOf(rec),
  }
}

// ---------------------------------------------------------------------------
// Streaming translation: Chat SSE -> Responses SSE
// ---------------------------------------------------------------------------

export interface ResponsesPipeOptions {
  /** Abort signal from the owning request; cancels the upstream stream on close. */
  signal?: AbortSignal
  /** In-reply failover notice, appended to the first text delta. */
  notice?: string
  toolsEnabled?: boolean
  allowedToolNames?: readonly string[]
  onCredit?: (id: string, credit: number) => void
  creditId?: string
}

function responseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function baseResponse(id: string, model: string): AnyRecord {
  return {
    id,
    object: 'response',
    created: 0,
    status: 'in_progress',
    model,
    output: [],
    output_text: '',
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 } },
  }
}

function parseSseChunk(line: string): AnyRecord | undefined {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return undefined
  const raw = trimmed.slice(5).trim()
  if (raw === '' || raw === '[DONE]') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return asRecord(parsed)
  } catch {
    return undefined
  }
}

function chunkMessage(chunk: AnyRecord): {
  delta: AnyRecord
  finish: string | null
  usage?: AnyRecord
} {
  const choices = Array.isArray(chunk.choices) ? chunk.choices : []
  const first = asRecord(choices[0]) ?? {}
  const delta = asRecord(first.delta) ?? {}
  const finish = typeof first.finish_reason === 'string' && first.finish_reason !== ''
    ? first.finish_reason
    : null
  const usage = asRecord(chunk.usage)
  return { delta, finish, usage: usage ?? undefined }
}

/**
 * Stream an upstream Chat Completions SSE body as OpenAI Responses API events:
 * created -> output_item.added -> text / reasoning / function_call deltas ->
 * output_item.done -> completed. Disconnecting the client cancels the upstream
 * reader, so no billing continues after the caller walks away.
 */
export async function pipeChatSseToResponsesSse(
  chatBody: ReadableStream<Uint8Array> | null,
  res: ServerResponse,
  model: string,
  options: ResponsesPipeOptions = {},
): Promise<void> {
  const id = `resp_${randomUUID()}`
  const write = (event: string, data: unknown): void => {
    if (res.writable) res.write(responseFrame(event, data))
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  write('response.created', { type: 'response.created', response: baseResponse(id, model) })

  if (chatBody === null) {
    write('response.completed', {
      type: 'response.completed',
      response: { ...baseResponse(id, model), status: 'completed', output_text: '' },
    })
    res.end()
    return
  }

  const reader = chatBody.getReader()
  let cancelled = false
  const onClose = (): void => {
    if (res.writableEnded) return
    cancelled = true
    void reader.cancel().catch(() => undefined)
  }
  res.once('close', onClose)
  const onAbort = (): void => {
    cancelled = true
    void reader.cancel().catch(() => undefined)
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })

  let contentAdded = false
  let contentText = ''
  let reasoning = ''
  let finishReason: string | null = null
  let usage: AnyRecord | undefined
  const calls = new Map<string, { item: AnyRecord; delta: string; added?: boolean }>()
  const callOrder: string[] = []
  const textItemId = `msg_${randomUUID()}`
  const reasoningItemId = `rs_${randomUUID()}`
  let reasoningAdded = false

  const emitReasoningAdded = (): void => {
    if (reasoningAdded) return
    reasoningAdded = true
    write('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: 0,
      item: { type: 'reasoning', id: reasoningItemId, summary: [], status: 'in_progress' },
    })
  }

  const emitTextAdded = (): void => {
    if (contentAdded) return
    contentAdded = true
    write('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: reasoningAdded ? 1 : 0,
      item: {
        type: 'message', id: textItemId, role: 'assistant', status: 'in_progress',
        content: [{ type: 'output_text', text: '', annotations: [] }],
      },
    })
  }

  const callOutputIndex = (key: string): number =>
    (reasoningAdded ? 1 : 0) + (contentAdded ? 1 : 0) + callOrder.indexOf(key)

  const ensureCall = (key: string, name: string, callId: string): { item: AnyRecord; delta: string; added?: boolean } => {
    let entry = calls.get(key)
    if (entry === undefined) {
      entry = {
        item: {
          type: 'function_call', id: `fc_${randomUUID()}`, call_id: callId,
          name, arguments: '', status: 'in_progress',
        },
        delta: '',
      }
      calls.set(key, entry)
      callOrder.push(key)
    }
    return entry
  }

  try {
    const decoder = new TextDecoder('utf-8')
    let carry = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (cancelled) break
      carry += decoder.decode(value, { stream: true })
      let boundary = carry.indexOf('\n\n')
      while (boundary !== -1) {
        const event = carry.slice(0, boundary)
        carry = carry.slice(boundary + 2)
        for (const line of event.split('\n')) {
          const chunk = parseSseChunk(line)
          if (chunk === undefined) continue
          const { delta, finish, usage: chunkUsage } = chunkMessage(chunk)
          if (chunkUsage !== undefined) {
            usage = { ...usage, ...chunkUsage }
            const credit = usage?.doubaoCredits ?? usage?.credit ?? usage?.totalCredit
            if (typeof credit === 'number' && options.onCredit !== undefined) {
              options.onCredit(options.creditId ?? '', credit)
            }
          }
          if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') {
            reasoning += delta.reasoning_content
            emitReasoningAdded()
            write('response.reasoning_summary_text.delta', {
              type: 'response.reasoning_summary_text.delta',
              output_index: 0, item_id: reasoningItemId, summary_index: 0,
              delta: delta.reasoning_content,
            })
          }
          if (typeof delta.content === 'string' && delta.content !== '') {
            const notice = options.notice !== undefined && !contentAdded
              ? options.notice + delta.content
              : delta.content
            contentText += notice
            emitTextAdded()
            write('response.output_text.delta', {
              type: 'response.output_text.delta',
              output_index: reasoningAdded ? 1 : 0, item_id: textItemId, content_index: 0, delta: notice,
            })
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const rawCall of delta.tool_calls) {
              const call = asRecord(rawCall)
              if (call === undefined) continue
              const fn = asRecord(call.function) ?? {}
              const key = typeof call.index === 'number'
                ? String(call.index)
                : typeof call.id === 'string' && call.id !== ''
                  ? call.id
                  : `idx_${callOrder.length}`
              const callId = typeof call.id === 'string' && call.id !== '' ? call.id : `call_${key}`
              const entry = ensureCall(key, typeof fn.name === 'string' ? fn.name : '', callId)
              if (typeof fn.name === 'string' && fn.name !== '') entry.item.name = fn.name
              if (entry.added !== true) {
                entry.added = true
                write('response.output_item.added', {
                  type: 'response.output_item.added',
                  output_index: callOutputIndex(key),
                  item: { ...entry.item, arguments: '' },
                })
              }
              if (typeof fn.arguments === 'string') {
                entry.delta += fn.arguments
                entry.item.arguments += fn.arguments
              }
              if (typeof fn.arguments === 'string' && fn.arguments !== '') {
                write('response.function_call_arguments.delta', {
                  type: 'response.function_call_arguments.delta',
                  output_index: callOutputIndex(key),
                  item_id: entry.item.id,
                  delta: fn.arguments,
                })
              }
            }
          }
          if (finish !== null) finishReason = finish
        }
        boundary = carry.indexOf('\n\n')
      }
    }
    carry += decoder.decode()
    if (!cancelled && carry.trim() !== '') {
      const chunk = parseSseChunk(carry)
      if (chunk !== undefined) {
        const { delta, finish } = chunkMessage(chunk)
        if (typeof delta.content === 'string' && delta.content !== '') {
          contentText += delta.content
          emitTextAdded()
          write('response.output_text.delta', {
            type: 'response.output_text.delta',
            output_index: reasoningAdded ? 1 : 0, item_id: textItemId, content_index: 0, delta: delta.content,
          })
        }
        if (finish !== null) finishReason = finish
      }
    }
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
    res.off('close', onClose)
    try { reader.releaseLock() } catch { /* already released by cancel */ }
  }

  if (cancelled) {
    if (res.writable) res.end()
    return
  }

  // Recover text-encoded tool calls at end of stream, exactly like the chat path.
  if (options.toolsEnabled !== true && finishReason === 'tool_calls' && contentText.trim() !== '') {
    options.toolsEnabled = true
  }
  if (options.toolsEnabled === true && contentText.trim() !== '') {
    const recovered = extractToolResponseFromText(contentText, options.allowedToolNames)
    if (recovered.toolCalls.length > 0) {
      contentText = recovered.content
      for (const call of recovered.toolCalls) {
        const key = `rec_${callOrder.length}`
        const entry = ensureCall(key, call.function.name, call.id)
        entry.item.name = call.function.name
        entry.item.arguments = call.function.arguments
        entry.delta = call.function.arguments
        write('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: callOutputIndex(key),
          item: { ...entry.item },
        })
        write('response.function_call_arguments.delta', {
          type: 'response.function_call_arguments.delta',
          output_index: callOutputIndex(key),
          item_id: entry.item.id,
          delta: call.function.arguments,
        })
      }
    }
  }

  const output: AnyRecord[] = []
  let outputIndex = 0
  if (reasoning !== '') {
    const item: AnyRecord = {
      type: 'reasoning', id: reasoningItemId,
      summary: [{ type: 'summary_text', text: reasoning }], status: 'completed',
    }
    output.push(item)
    write('response.output_item.done', { type: 'response.output_item.done', output_index: outputIndex, item })
    outputIndex += 1
  }
  if (contentAdded || contentText !== '') {
    const item: AnyRecord = {
      type: 'message', id: textItemId, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: contentText, annotations: [] }],
    }
    output.push(item)
    write('response.output_item.done', { type: 'response.output_item.done', output_index: outputIndex, item })
    outputIndex += 1
  }
  for (const key of callOrder) {
    const entry = calls.get(key)
    if (entry === undefined) continue
    entry.item.status = 'completed'
    output.push(entry.item)
    write('response.output_item.done', {
      type: 'response.output_item.done', output_index: outputIndex, item: entry.item,
    })
    outputIndex += 1
  }

  const final = {
    ...baseResponse(id, model),
    status: 'completed',
    output,
    output_text: contentText,
    usage: normalizeUsage(usage),
  }
  write('response.completed', { type: 'response.completed', response: final })
  res.end()
}
