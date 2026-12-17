import { describe, expect, it } from 'vitest'
import {
  TOOL_CALL_CLOSE,
  TOOL_CALL_OPEN,
  TOOL_PROMPT_BUDGET,
  ToolRecoveryStream,
  buildToolSystemPrompt,
  extractToolCallsFromText,
  extractToolResponseFromText,
  ignoredSpans,
  nearMissNameFor,
  recoverTools,
  withinOneEdit,
} from '../src/tool-recovery'

const DECLARED = ['get_weather', 'read_file', 'mcp__huge__tool']

function block(name: string, args: unknown): string {
  return `${TOOL_CALL_OPEN}${JSON.stringify({ name, arguments: args })}${TOOL_CALL_CLOSE}`
}

describe('buildToolSystemPrompt', () => {
  it('renders a clear contract with declared tool names', () => {
    const prompt = buildToolSystemPrompt([
      {
        type: 'function',
        name: 'get_weather',
        description: 'Get weather',
        parameters: { type: 'object', properties: { city: { type: 'string' } } },
      },
    ])
    expect(prompt).toContain(TOOL_CALL_OPEN)
    expect(prompt).toContain(TOOL_CALL_CLOSE)
    expect(prompt).toContain('get_weather')
    expect(prompt).toContain('city')
  })

  it('compacts oversized MCP schemas', () => {
    const hugeProperties: Record<string, unknown> = {}
    for (let i = 0; i < 200; i++) hugeProperties[`field_${i}`] = { type: 'string', description: 'x'.repeat(500) }
    const prompt = buildToolSystemPrompt([
      {
        type: 'function',
        name: 'mcp__huge__tool',
        description: 'Huge tool',
        parameters: { type: 'object', properties: hugeProperties },
      },
    ])
    // Compact form lists argument names but not the giant per-field descriptions.
    expect(prompt).toContain('field_0')
    expect(prompt.length).toBeLessThan(80_000)
    expect(prompt).not.toContain('x'.repeat(500))
  })

  it('never drops a late tool under budget pressure (60 huge schemas + purge_status)', () => {
    const tools: Array<Record<string, unknown>> = []
    for (let i = 0; i < 60; i += 1) {
      const properties: Record<string, unknown> = {}
      for (let j = 0; j < 150; j++) properties[`field_${i}_${j}`] = { type: 'string', description: 'x'.repeat(400) }
      tools.push({
        type: 'function',
        function: {
          name: `bulk_tool_${i}`,
          description: `Bulk tool ${i} with a fairly long description repeated to consume budget `.repeat(4),
          parameters: { type: 'object', properties },
        },
      })
    }
    tools.push({
      type: 'function',
      function: { name: 'purge_status', description: 'Check purge status', parameters: { type: 'object', properties: { id: { type: 'string' } } } },
    })
    const prompt = buildToolSystemPrompt(tools)
    expect(prompt.length).toBeLessThanOrEqual(TOOL_PROMPT_BUDGET)
    expect(prompt).toContain('purge_status')
    // Every tool survives, including the very last one.
    for (const tool of tools) expect(prompt).toContain(String((tool.function as any).name))
  })

  it('states the local-runtime contract and multi-step continuation', () => {
    const prompt = buildToolSystemPrompt([
      { type: 'function', name: 'purge_status', description: 'status', parameters: {} },
    ])
    expect(prompt).toContain('用户本机真实执行')
    expect(prompt).toContain('禁止尝试云端沙箱')
    expect(prompt).toContain('禁止编造执行结果')
    expect(prompt).toContain('nextOffset')
    expect(prompt).toContain('不要中途停下来反问用户')
  })
})

describe('ignoredSpans', () => {
  it('marks fenced code blocks', () => {
    const text = 'before\n```js\n' + block('get_weather', { city: 'x' }) + '\n```\nafter'
    const spans = ignoredSpans(text)
    const markerIndex = text.indexOf(TOOL_CALL_OPEN)
    expect(spans.some((s) => markerIndex >= s.start && markerIndex < s.end)).toBe(true)
  })

  it('marks tilde fences and inline code', () => {
    expect(ignoredSpans('~~~\ncode\n~~~').some((s) => s.open === false)).toBe(true)
    const inline = ignoredSpans('use `read_file` here')
    expect(inline.some((s) => s.start > 0 && s.end > s.start)).toBe(true)
  })

  it('handles an unclosed fence as an open span to end of text', () => {
    const spans = ignoredSpans('```\nunclosed code')
    expect(spans.some((s) => s.open === true && s.end > s.start)).toBe(true)
  })

  it('does NOT mistake fence opening ticks for inline spans', () => {
    const spans = ignoredSpans('```\ntext\n```')
    // exactly one fence span covering the whole block
    expect(spans).toHaveLength(1)
  })
})

describe('withinOneEdit', () => {
  it('detects one substitution, insertion, deletion; rejects two edits', () => {
    expect(withinOneEdit('read_file', 'read_fil')).toBe(true) // deletion
    expect(withinOneEdit('bash', 'dash')).toBe(true) // substitution
    expect(withinOneEdit('pwd', 'pwdx')).toBe(true) // insertion
    expect(withinOneEdit('abc', 'xyz')).toBe(false)
    expect(nearMissNameFor('get_weathr', new Set(DECLARED))).toBe('get_weather')
    // ambiguous / too short → undefined
    expect(nearMissNameFor('abc', new Set(DECLARED))).toBeUndefined()
    expect(nearMissNameFor('get_weather', new Set(DECLARED))).toBeUndefined()
  })
})

describe('ToolRecoveryStream', () => {
  it('emits structured tool calls and passes through surrounding text', () => {
    const text = `Let me check. ${block('get_weather', { city: 'Beijing' })} Done.`
    const chunks = recoverTools(text, DECLARED)
    const calls = chunks.flatMap((c) => c.tool_calls ?? [])
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('get_weather')
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ city: 'Beijing' })
    const content = chunks.map((c) => c.content ?? '').join('')
    expect(content).toContain('Let me check.')
    expect(content).toContain('Done.')
    expect(content).not.toContain(TOOL_CALL_OPEN)
  })

  it('does NOT fire a tool call for a marker inside a code fence', () => {
    const text = 'Example:\n```\n' + block('get_weather', { city: 'demo' }) + '\n```\nReal answer.'
    const chunks = recoverTools(text, DECLARED)
    const calls = chunks.flatMap((c) => c.tool_calls ?? [])
    expect(calls).toHaveLength(0)
    const content = chunks.map((c) => c.content ?? '').join('')
    expect(content).toContain('Real answer.')
  })

  it('applies one-edit spelling correction', () => {
    const text = block('get_weathr', { city: 'Shanghai' })
    const calls = recoverTools(text, DECLARED).flatMap((c) => c.tool_calls ?? [])
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('get_weather')
  })

  it('drops undeclared tool names', () => {
    const text = block('not_declared_at_all', {})
    expect(recoverTools(text, DECLARED).flatMap((c) => c.tool_calls ?? [])).toHaveLength(0)
  })

  it('handles a marker split across streamed chunks', () => {
    const full = block('read_file', { path: 'a.txt' })
    const stream = new ToolRecoveryStream(DECLARED)
    const cut = full.indexOf(TOOL_CALL_CLOSE)
    stream.push(full.slice(0, cut + 2))
    stream.push(full.slice(cut + 2))
    const calls = stream.finish().flatMap((c) => c.tool_calls ?? [])
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('read_file')
  })

  it('supports multiple sequential tool calls', () => {
    const text = block('get_weather', { city: 'A' }) + block('read_file', { path: 'b' })
    const calls = recoverTools(text, DECLARED).flatMap((c) => c.tool_calls ?? [])
    expect(calls.map((c) => c.function.name)).toEqual(['get_weather', 'read_file'])
  })
})

describe('extractToolCallsFromText', () => {
  it('parses bare JSON wrapper with content and tool_calls', () => {
    const raw = '{"content":"checking","tool_calls":[{"name":"read_file","arguments":{"path":"a.log"}}]}'
    const res = extractToolResponseFromText(raw, DECLARED)
    expect(res.content).toBe('checking')
    expect(res.toolCalls).toHaveLength(1)
    expect(res.toolCalls[0]).toEqual({
      id: 'call_1',
      type: 'function',
      function: { name: 'read_file', arguments: '{"path":"a.log"}' },
    })
  })

  it('parses markdown-fenced JSON and ignores surrounding prose', () => {
    const raw = '我先读一下日志：\n```json\n{"content":"","tool_calls":[{"name":"get_weather","arguments":{"city":"Beijing"}}]}\n```\n请稍候。'
    const calls = extractToolCallsFromText(raw, DECLARED)
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('get_weather')
  })

  it('recovers complete inner calls from truncated JSON and drops calls missing name', () => {
    const raw = '{"content":"","tool_calls":[{"name":"","arguments":{}},{"name":"read_file","arguments":{"path":"ok.log"}},{"name":"get_weather","arguments":{"city":"Sh'
    const calls = extractToolCallsFromText(raw, DECLARED)
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('read_file')
    expect(calls[0].function.arguments).toBe('{"path":"ok.log"}')
  })

  it('remains compatible with <<<DSH_TOOL_CALL>>> marker format', () => {
    const raw = block('read_file', { path: 'x.ts' })
    const calls = extractToolCallsFromText(raw, DECLARED)
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('read_file')
  })
})
