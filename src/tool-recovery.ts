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

export const TOOL_CALL_OPEN = '<<<DSH_TOOL_CALL>>>'
export const TOOL_CALL_CLOSE = '<<<END_DSH_TOOL_CALL>>>'
const TOOL_OPEN_PATTERN = /<{2,6}\s*DSH_TOOL_CALL\s*>{2,6}/i
const TOOL_CLOSE_PATTERN = /<{2,6}\s*END_DSH_TOOL_CALL\s*>{2,6}/i

/** Character budget for rendering tool schemas. */
export const TOOL_PROMPT_BUDGET = 80_000
const NEAR_NAME_MIN_LENGTH = 4

export interface ToolDefinitionLike {
  type?: string
  name?: string
  description?: string
  function?: { name?: string; description?: string; parameters?: unknown }
  parameters?: unknown
}

/** Options that tune the tool protocol rendered into the system prompt. */
export interface ToolPromptOptions {
  /** 'none' suppresses the tool-call instruction entirely. */
  toolChoice?: unknown
  /** When true, the model may emit more than one call in a single response. */
  parallelToolCalls?: boolean
}

/** Whether a tool id looks like a bulky MCP tool (its schema needs pruning). */
function isMcpTool(name: string): boolean {
  return /^mcp__/i.test(name)
}

function toolName(tool: ToolDefinitionLike): string {
  return tool.function?.name ?? tool.name ?? ''
}

function toolDescription(tool: ToolDefinitionLike): string {
  return tool.function?.description ?? tool.description ?? ''
}

function toolParameters(tool: ToolDefinitionLike): unknown {
  return tool.function?.parameters ?? tool.parameters
}

/**
 * Render OpenAI-style tool definitions into a compact, explicit contract for
 * the system prompt. Built-in tools keep their full schema; oversized MCP
 * schemas are reduced to name + description + top-level parameter names under
 * the shared budget.
 */
export function buildToolSystemPrompt(
  tools: ToolDefinitionLike[],
  options?: ToolPromptOptions,
): string {
  if (options?.toolChoice === 'none') return ''
  const usable = tools.filter((tool) => tool.type === 'function' || toolName(tool))
  if (usable.length === 0) return ''

  const parallelNote = options?.parallelToolCalls === false
    ? '一次最多调用 1 个工具。'
    : '需要时可在 tool_calls 数组中一次提出多个调用。'
  const choiceNote = options?.toolChoice === 'required'
    ? '本轮必须调用至少一个工具，不要直接口头回复。'
    : '无需调用工具时，直接输出正常回复正文，不要包成 JSON。'

  const header =
    '你在一次本地 Agent API 调用中扮演助手。下方所有工具均由调用方在用户本机真实执行——你可以直接调用工具读写本机文件、查日志、执行命令，绝对不要声称「无法访问用户本机磁盘/文件」。\n' +
    '所有本地文件读写、命令执行与插件检查必须通过调用下方工具完成，禁止尝试云端沙箱、禁止编造执行结果；工具返回的结果就是唯一事实来源。\n' +
    '需要调用工具时，只输出一个完整 JSON 对象（不加 Markdown 围栏、不加前后解释）：\n' +
    '{"content":"","tool_calls":[{"name":"<tool_name>","arguments":{...}}]}\n' +
    `（也兼容 ${TOOL_CALL_OPEN}{"name":"<tool_name>","arguments":{...}}${TOOL_CALL_CLOSE} 块格式。）\n` +
    `工具名与参数必须严格匹配下方定义。多步续跑：收到【工具执行结果】后，如果任务尚未完成（例如结果含 nextOffset、未找到目标项、或仅完成第一步），请直接继续输出下一个 tool_calls JSON 推进下一步，不要中途停下来反问用户。${parallelNote}${choiceNote}\n` +
    'Available tools:\n'

  // Two-phase rendering. NEVER break mid-loop: a late tool (e.g. purge_status)
  // must always appear. Phase 1 renders a compact one-liner for EVERY usable
  // tool; phase 2 upgrades leading non-MCP tools back to full schema while the
  // remaining budget allows. If even compact entries overflow, fall back to a
  // minimal `<name>(arg1,arg2)` form — still one line per tool, no tool dropped.
  interface ToolRender { name: string; full: string; compact: string; minimal: string; isMcp: boolean }
  const renders: ToolRender[] = []
  for (const tool of usable) {
    const name = toolName(tool)
    if (!name) continue
    const rawDescription = toolDescription(tool) || '(no description)'
    const shortDescription = rawDescription.length > 60 ? `${rawDescription.slice(0, 60)}…` : rawDescription
    const params = toolParameters(tool)
    const argNames = compactParamNames(params).replace(/^\[|\]$/g, '')
    const full = `- ${name}: ${rawDescription}\n  parameters: ${JSON.stringify(params ?? {})}\n`
    const compact = `- ${name}: ${shortDescription}\n  arguments: [${argNames}]\n`
    const minimal = `- ${name}(${argNames}): ${shortDescription}\n`
    renders.push({ name, full, compact, minimal, isMcp: isMcpTool(name) })
  }

  const budget = TOOL_PROMPT_BUDGET - header.length
  const joined = (entries: string[]): string => entries.join('')

  // Phase 1a: prefer full schema for non-MCP / compact for MCP, but ONLY when
  // the entire set fits. Otherwise degrade uniformly so no late tool is lost.
  const preferred = renders.map((r) => (r.isMcp ? r.compact : r.full))
  if (joined(preferred).length <= budget) return header + joined(preferred)

  const compacts = renders.map((r) => r.compact)
  const base = joined(compacts).length <= budget
    ? compacts.slice()
    : renders.map((r) => r.minimal)
  // As a last resort (extreme tool counts), drop descriptions entirely but keep
  // every name+args line so the tool is still discoverable/callable.
  if (joined(base).length > budget) {
    // Cap the argument list per line so EVERY tool fits. Never slice the whole
    // joined string — that silently drops the last tools (e.g. purge_status).
    const namesOnly = renders.map((r) => {
      const args = compactParamNamesArg(r.minimal)
      const parts = args === '' ? [] : args.split(',').map((s) => s.trim()).filter(Boolean)
      const shown = parts.slice(0, 6).join(',')
      const tail = parts.length > 6 ? `,+${parts.length - 6}` : ''
      return `- ${r.name}${shown !== '' ? `(${shown}${tail})` : ''}\n`
    })
    const text = joined(namesOnly)
    if (text.length <= budget) return header + text
    // Even names-only overflowed (pathological tool count): keep every NAME in
    // one comma-separated list rather than truncating any tool away.
    return header + renders.map((r) => r.name).join(', ')
  }

  // Phase 2: spend leftover budget upgrading leading non-MCP tools to full.
  let used = joined(base).length
  const upgraded = base.slice()
  for (let i = 0; i < renders.length && used < budget; i += 1) {
    const r = renders[i]
    if (r.isMcp) continue
    const delta = r.full.length - upgraded[i].length
    if (delta <= 0 || used + delta > budget) continue
    upgraded[i] = r.full
    used += delta
  }
  return header + joined(upgraded)
}

/** Extract the `(args)` portion from a minimal line, for the names-only fallback. */
function compactParamNamesArg(minimal: string): string {
  const match = /^\- [^(]+\(([^)]*)\)/.exec(minimal)
  return match ? match[1] : ''
}

function compactParamNames(params: unknown): string {
  const record = params !== null && typeof params === 'object' ? (params as Record<string, unknown>) : {}
  const properties = record.properties !== null && typeof record.properties === 'object'
    ? Object.keys(record.properties as Record<string, unknown>)
    : []
  return properties.length ? `[${properties.join(', ')}]` : '{}'
}

// ---------------------------------------------------------------------------
// Fenced-span scanning
// ---------------------------------------------------------------------------

export interface IgnoredSpan {
  start: number
  end: number
  open: boolean
}

const FENCE_MARKERS = ['```', '~~~']

/**
 * Single-pass scan of markdown code fences (```` ``` ```` / `~~~`) and inline
 * backtick spans. Open spans run to end-of-text (a closer may still be in
 * flight). Semantics mirror the reference: fences only count at line start.
 */
export function ignoredSpans(text: string): IgnoredSpan[] {
  const spans: IgnoredSpan[] = []
  let i = 0
  let fence: string | undefined
  let fenceStart = 0
  while (i < text.length) {
    const atLineStart = i === 0 || text.charAt(i - 1) === '\n'
    if (fence !== undefined) {
      if (atLineStart && text.startsWith(fence, i)) {
        const lineEnd = text.indexOf('\n', i)
        const end = lineEnd === -1 ? text.length : lineEnd + 1
        spans.push({ start: fenceStart, end, open: false })
        fence = undefined
        i = end
        continue
      }
      i += 1
      continue
    }
    if (atLineStart) {
      const marker = FENCE_MARKERS.find((candidate) => text.startsWith(candidate, i))
      if (marker !== undefined) {
        fence = marker
        fenceStart = i
        i += marker.length
        continue
      }
    }
    if (text.charAt(i) === '`') {
      const end = codeSpanEnd(text, i)
      if (end === -1) {
        spans.push({ start: i, end: text.length, open: true })
        break
      }
      spans.push({ start: i, end, open: false })
      i = end
      continue
    }
    i += 1
  }
  if (fence !== undefined) spans.push({ start: fenceStart, end: text.length, open: true })
  return spans
}

function codeSpanEnd(text: string, start: number): number {
  let ticks = 0
  let i = start
  while (i < text.length && text.charAt(i) === '`') {
    ticks += 1
    i += 1
  }
  if (ticks === 0 || ticks >= 3) return -1
  let end = i
  while (end < text.length) {
    if (text.charAt(end) !== '`') {
      end += 1
      continue
    }
    let run = 0
    while (end + run < text.length && text.charAt(end + run) === '`') run += 1
    if (run === ticks) return end + run
    end += run
  }
  return -1
}

function positionIgnored(spans: IgnoredSpan[], position: number): boolean {
  return spans.some((span) => position >= span.start && position < span.end)
}

// ---------------------------------------------------------------------------
// Name correction
// ---------------------------------------------------------------------------

/** True when `a` and `b` differ by at most one edit (insert/delete/substitute). */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  if (long.length - short.length > 1) return false
  let i = 0
  while (i < short.length && short[i] === long[i]) i += 1
  if (short.length === long.length) return short.slice(i + 1) === long.slice(i + 1)
  return long.slice(i + 1) === short.slice(i)
}

export function nearMissNameFor(written: string, declaredNames: Set<string>): string | undefined {
  if (declaredNames.has(written) || written.length < NEAR_NAME_MIN_LENGTH) return undefined
  let fit: string | undefined
  for (const candidate of declaredNames) {
    if (candidate.length < NEAR_NAME_MIN_LENGTH) continue
    if (!withinOneEdit(written, candidate)) continue
    if (fit !== undefined) return undefined
    fit = candidate
  }
  return fit
}

// ---------------------------------------------------------------------------
// Streaming recovery
// ---------------------------------------------------------------------------

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ToolRecoveryChunk {
  /** Plain text to append to `delta.content`. */
  content?: string
  /** Structured calls to append to `delta.tool_calls`. */
  tool_calls?: ToolCall[]
  /** Set when at least one tool call was emitted; caller sets `finish_reason: 'tool_calls'`. */
  hasToolCalls?: boolean
}

/**
 * Incremental consumer for tool-marker text. Feed chunks with `push`, drain
 * emitted output with `drain`, then `finish`. Only fully closed, declared
 * tool blocks become calls; everything else is plain content.
 */
export class ToolRecoveryStream {
  private pending = ''
  private out: ToolRecoveryChunk[] = []
  private counter = 0

  constructor(private readonly declaredNames: Iterable<string>) {}

  private declared(): Set<string> {
    return new Set(this.declaredNames)
  }

  /** Feed a new text fragment. */
  push(fragment: string): void {
    if (!fragment) return
    this.pending += fragment
    this.consume(false)
  }

  /** Drain accumulated output chunks (idempotent between pushes). */
  drain(): ToolRecoveryChunk[] {
    const result = this.out
    this.out = []
    return result
  }

  /** Flush any remaining plain text at end of stream. */
  finish(): ToolRecoveryChunk[] {
    this.consume(true)
    if (this.pending) {
      this.out.push({ content: this.pending })
      this.pending = ''
    }
    return this.drain()
  }

  private consume(flush: boolean): void {
    // Repeatedly find the earliest marker opener outside an ignored span.
    for (;;) {
      const spans = ignoredSpans(this.pending)
      const open = findFirstOpener(this.pending, spans)
      if (!open) break

      // Pass text before the opener through as content. Marker offsets are
      // relative to the ORIGINAL pending, so shift them after slicing.
      const shift = open.start
      if (shift > 0) {
        this.out.push({ content: this.pending.slice(0, shift) })
        this.pending = this.pending.slice(shift)
      }

      const afterOpen = this.pending.slice(open.end - shift)
      const close = findCloseOutsideSpans(afterOpen)
      if (!close) {
        // An abandoned opener (never closed) is plain text at finish.
        if (flush) {
          this.out.push({ content: this.pending })
          this.pending = ''
        }
        return
      }

      const body = afterOpen.slice(0, close.index)
      this.pending = afterOpen.slice(close.index + close.length)
      const call = parseToolBody(body, this.declared())
      if (call) {
        this.counter += 1
        this.out.push({ tool_calls: [call], hasToolCalls: true })
      }
      // Malformed / undeclared blocks are silently dropped, not echoed.
    }
  }
}

function findFirstOpener(text: string, spans: IgnoredSpan[]): { start: number; end: number } | undefined {
  TOOL_OPEN_PATTERN.lastIndex = 0
  const match = TOOL_OPEN_PATTERN.exec(text)
  if (!match) return undefined
  if (positionIgnored(spans, match.index)) return undefined
  return { start: match.index, end: match.index + match[0].length }
}

function findCloseOutsideSpans(afterOpen: string): { index: number; length: number } | undefined {
  const spans = ignoredSpans(afterOpen)
  TOOL_CLOSE_PATTERN.lastIndex = 0
  const match = TOOL_CLOSE_PATTERN.exec(afterOpen)
  if (!match) return undefined
  if (positionIgnored(spans, match.index)) return undefined
  return { index: match.index, length: match[0].length }
}

function parseToolBody(body: string, declaredNames: Set<string>): ToolCall | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(body.trim())
  } catch {
    return undefined
  }
  const record = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  if (!record) return undefined
  const written = typeof record.name === 'string' ? record.name : ''
  if (!written) return undefined
  const name = declaredNames.has(written) ? written : nearMissNameFor(written, declaredNames)
  if (!name) return undefined
  const args = record.arguments !== undefined ? record.arguments : record.args
  const argumentsText = typeof args === 'string' ? args : JSON.stringify(args ?? {})
  return {
    id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'function',
    function: { name, arguments: argumentsText },
  }
}

/** Convenience: recover all tool calls and plain text from a complete string. */
export function recoverTools(text: string, declaredNames: Iterable<string>): ToolRecoveryChunk[] {
  const stream = new ToolRecoveryStream(declaredNames)
  stream.push(text)
  return stream.finish()
}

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
export interface ExtractedToolResponse {
  content: string
  toolCalls: ToolCall[]
}

/**
 * Extract both optional companion `content` and OpenAI-style `toolCalls` from
 * model text (JSON `{"content":"...","tool_calls":[...]}`, fenced JSON,
 * truncated JSON, bare `{"name":...,"arguments":...}`, or `<<<DSH_TOOL_CALL>>>`).
 */
export function extractToolResponseFromText(
  text: string,
  allowedToolNames?: Iterable<string>,
): ExtractedToolResponse {
  const calls: ToolCall[] = []
  let extractedContent = ''
  let idx = 1
  const allowed = allowedToolNames === undefined ? undefined : new Set(allowedToolNames)

  const addCall = (name: unknown, args: unknown): void => {
    if (typeof name !== 'string' || name.trim() === '') return
    if (allowed !== undefined && !allowed.has(name)) return
    const argumentsText = typeof args === 'string' ? args : JSON.stringify(args ?? {})
    calls.push({ id: `call_${idx}`, type: 'function', function: { name, arguments: argumentsText } })
    idx += 1
  }

  const recordOf = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined

  /** Find the next balanced `{...}` after `from` (string/escape aware). */
  const nextObject = (source: string, from: number): { open: number; json: unknown; end: number } | undefined => {
    const open = source.indexOf('{', from)
    if (open === -1) return undefined
    let depth = 0
    let inString = false
    let escape = false
    for (let p = open; p < source.length; p += 1) {
      const ch = source[p]
      if (escape) { escape = false; continue }
      if (inString) {
        if (ch === '\\') { escape = true; continue }
        if (ch === '"') { inString = false }
        continue
      }
      if (ch === '"') { inString = true; continue }
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          try { return { open, json: JSON.parse(source.slice(open, p + 1)), end: p + 1 } }
          catch { return { open, json: undefined, end: p + 1 } }
        }
      }
    }
    return { open, json: undefined, end: -1 } // unbalanced (truncated)
  }

  // Strip markdown fences so fenced JSON is scanned like bare JSON.
  const source = text.replace(/```(?:json)?\s*/gi, '').replace(/```\s*/gi, '')
  let pos = 0
  while (pos < source.length) {
    const found = nextObject(source, pos)
    if (found === undefined) break
    if (found.end === -1) {
      // Unbalanced outer object (truncated stream): advance past its `{` so
      // complete inner call objects inside it can still be recovered.
      pos = found.open + 1
      continue
    }
    const record = recordOf(found.json)
    if (record !== undefined) {
      if (Array.isArray(record.tool_calls)) {
        if (typeof record.content === 'string' && record.content.trim() !== '' && extractedContent === '') {
          extractedContent = record.content
        }
        for (const item of record.tool_calls) {
          const call = recordOf(item)
          if (call === undefined) continue
          const fn = recordOf(call.function)
          addCall(call.name ?? fn?.name, call.arguments ?? fn?.arguments ?? call.args)
        }
      } else if (typeof record.name === 'string') {
        addCall(record.name, record.arguments ?? record.args)
      }
      pos = found.end
    } else {
      pos = found.open + 1
    }
  }

  return { content: extractedContent, toolCalls: calls }
}

export function extractToolCallsFromText(
  text: string,
  allowedToolNames?: Iterable<string>,
): ToolCall[] {
  return extractToolResponseFromText(text, allowedToolNames).toolCalls
}
