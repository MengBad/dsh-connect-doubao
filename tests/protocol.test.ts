import { describe, expect, it } from 'vitest'
import {
  DEFAULT_IMAGE_PROMPT,
  MAX_CHARS,
  NUMERIC_EFFORT,
  SAFE_CHARS,
  ProtocolError,
  extractImages,
  generateDelta,
  prepareRequest,
} from '../src/protocol'

function user(text: string) {
  return { role: 'user' as const, content: text }
}

describe('prepareRequest — validation', () => {
  it('rejects an empty model and empty messages with 400 / invalid_request', () => {
    expect(() => prepareRequest({ messages: [user('hi')] })).toThrow(ProtocolError)
    try {
      prepareRequest({ messages: [] })
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolError)
      expect((error as ProtocolError).status).toBe(400)
    }
  })

  it('accepts a model object by reading id / model / modelItemKey', () => {
    expect(prepareRequest({ model: { id: 'm1' }, messages: [user('hi')] }).model).toBe('m1')
  })
})

describe('prepareRequest — plain-text fast path vs protocol wrapper', () => {
  it('sends plain dialogue verbatim when no tools / structured / system instructions', () => {
    const result = prepareRequest({
      model: 'm',
      messages: [user('你好'), { role: 'assistant', content: '在的' }, user('再问一句')],
    })
    expect(result.plain).toBe(true)
    expect(result.prompt).not.toContain('JSON')
    expect(result.prompt).not.toContain('protocol')
    expect(result.prompt).toContain('用户：你好')
    expect(result.prompt).toContain('助手：在的')
  })

  it('sends a SINGLE plain user turn verbatim without the 用户： prefix', () => {
    const result = prepareRequest({ model: 'm', messages: [user('原文直发，不带前缀')] })
    expect(result.plain).toBe(true)
    expect(result.prompt).toBe('原文直发，不带前缀')
    expect(result.prompt).not.toContain('用户：')
  })

  it('wraps a JSON protocol when tools are present', () => {
    const result = prepareRequest({
      model: 'm',
      messages: [user('查天气')],
      tools: [{ type: 'function', function: { name: 'get_weather', description: 'weather' } }],
    })
    expect(result.plain).toBe(false)
    expect(result.prompt).toContain('protocol')
    expect(result.prompt).toContain('get_weather')
    expect(result.toolNames).toEqual(['get_weather'])
  })

  it('wraps a JSON protocol for system instructions and structured output', () => {
    const sys = prepareRequest({ model: 'm', messages: [{ role: 'system', content: 'Be terse.' }, user('hi')] })
    expect(sys.plain).toBe(false)
    expect(sys.instructions).toEqual(['Be terse.'])
    const structured = prepareRequest({
      model: 'm', messages: [user('hi')], response_format: { type: 'json_object' },
    })
    expect(structured.structured).toBe(true)
    expect(structured.prompt).toContain('response_format')
  })
})

describe('prepareRequest — character budget (not UTF-8 bytes)', () => {
  it('does NOT reject 258,000 Chinese chars (~774KB UTF-8) — length is counted in characters', () => {
    const prompt = '中'.repeat(258_000)
    expect(Buffer.byteLength(prompt, 'utf8')).toBeGreaterThan(700_000)
    const result = prepareRequest({ model: 'm', messages: [user(prompt)] })
    // A single plain turn is sent verbatim: no compaction truncation. It is
    // below the HARD ceiling, so it must not throw prompt_too_long.
    expect(result.prompt).toBe(prompt)
    expect(result.prompt.length).toBe(258_000)
  })

  it('throws prompt_too_long (400) for 265,000 characters', () => {
    try {
      prepareRequest({ model: 'm', messages: [user('中'.repeat(265_000))] })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolError)
      expect((error as ProtocolError).code).toBe('prompt_too_long')
      expect((error as ProtocolError).status).toBe(400)
    }
  })

  it('three-level compaction drops old turns while keeping the newest', () => {
    // 20 turns × 12,500 chars → ~250,000 chars, above SAFE_CHARS but below MAX_CHARS.
    const messages = Array.from({ length: 20 }, (_, i) => user(`MSG${i}-` + 'x'.repeat(12_500)))
    const result = prepareRequest({
      model: 'm',
      messages,
      tools: [{ type: 'function', function: { name: 'tool_x', description: 'x' } }],
    })
    expect(result.prompt.length).toBeLessThanOrEqual(SAFE_CHARS)
    // Old turns were dropped by the history cap; the newest survives.
    expect(result.prompt).not.toContain('MSG0-')
    expect(result.prompt).toContain('MSG19-')
  })

  it('compaction level 1 caps tools at 40 and truncates messages to 4000 chars', () => {
    const tools = Array.from({ length: 60 }, (_, i) => ({
      type: 'function', function: { name: `T${i}` },
    }))
    const result = prepareRequest({
      model: 'm',
      messages: [user('x'.repeat(250_000))],
      tools,
    })
    expect(result.prompt.length).toBeLessThanOrEqual(SAFE_CHARS)
    // Level 1 keeps only the first 40 tools.
    expect(result.prompt).toContain('T39')
    expect(result.prompt).not.toContain('T40')
    // Level 1 truncates the oversized single message to 4000 characters.
    const longestRun = result.prompt.match(/x{100,}/)?.[0].length ?? 0
    expect(longestRun).toBeLessThanOrEqual(4000)
  })
})

describe('generateDelta — incremental multi-turn text', () => {
  it('keeps only messages after the last assistant turn plus headers', () => {
    const messages = [
      { role: 'system' as const, content: 'sys-instr' },
      user('old-user-turn'),
      { role: 'assistant' as const, content: 'old-assistant-turn' },
      user('new-user-turn'),
    ]
    const delta = generateDelta(
      messages,
      ['sys-instr'],
      [{ type: 'function', function: { name: 'tool_a' } }],
    )
    expect(delta).toContain('new-user-turn')
    expect(delta).not.toContain('old-user-turn')
    expect(delta).not.toContain('old-assistant-turn')
    expect(delta).toContain('sys-instr')
    expect(delta).toContain('tool_a')
  })

  it('keeps all messages when there is no assistant turn', () => {
    const delta = generateDelta([user('only-turn')], [], [])
    expect(delta).toContain('only-turn')
  })
})

describe('prepareRequest — image-only default instruction', () => {
  it('appends DEFAULT_IMAGE_PROMPT when the last user message has only an image', () => {
    const result = prepareRequest({
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://img/pic.png' } }] }],
    })
    const last = result.messages[result.messages.length - 1]
    expect(Array.isArray(last.content)).toBe(true)
    const texts = (last.content as Array<{ type: string; text?: string }>)
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
    expect(texts).toContain(DEFAULT_IMAGE_PROMPT)
  })

  it('does not add the default instruction when text already exists', () => {
    const result = prepareRequest({
      model: 'm',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      }],
    })
    const parts = result.messages[0].content as Array<{ type: string; text?: string }>
    expect(parts.filter((p) => p.type === 'text').map((p) => p.text)).toEqual(['what is this?'])
  })

  it('extracts data: and http(s): image URLs from the last user message', () => {
    const images = extractImages([{
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
        { type: 'image_url', image_url: { url: 'https://img/pic.webp' } },
        { type: 'image_url', image_url: { url: 'ftp://not-supported/pic.png' } },
      ],
    }])
    expect(images).toHaveLength(2)
    expect(images[0].kind).toBe('data')
    expect(images[0].mimeType).toBe('image/jpeg')
    expect(images[1].kind).toBe('http')
  })
})

describe('prepareRequest — numeric reasoning_effort', () => {
  it('maps 3/4/5/6/7/8 to low/medium/high/xhigh/max/auto', () => {
    expect(NUMERIC_EFFORT[3]).toBe('low')
    const cases: Array<[number, string]> = [[3, 'low'], [4, 'medium'], [5, 'high'], [6, 'xhigh'], [7, 'max'], [8, 'auto']]
    for (const [num, name] of cases) {
      expect(prepareRequest({ model: 'm', messages: [user('hi')], reasoning_effort: num }).reasoningEffort).toBe(name)
    }
  })

  it('passes through a string effort and defaults unknown numbers to auto', () => {
    expect(prepareRequest({ model: 'm', messages: [user('hi')], reasoning_effort: 'HIGH' }).reasoningEffort).toBe('high')
    expect(prepareRequest({ model: 'm', messages: [user('hi')], reasoning_effort: 99 }).reasoningEffort).toBe('auto')
  })
})

describe('prepareRequest — remaining knobs', () => {
  it('normalises max_tokens / max_completion_tokens / tool_choice / stream / parallel_tool_calls', () => {
    const result = prepareRequest({
      model: 'm',
      messages: [user('hi')],
      max_tokens: 1234,
      max_completion_tokens: 999,
      tool_choice: { type: 'function', function: { name: 'get_weather' } },
      parallel_tool_calls: false,
      stream: true,
    })
    expect(result.maxTokens).toBe(1234)
    expect(result.toolChoice).toEqual({ type: 'function', function: { name: 'get_weather' } })
    expect(result.parallelToolCalls).toBe(false)
    expect(result.stream).toBe(true)
  })

  it('MAX_CHARS constant is 262,144 and SAFE_CHARS is 240,000', () => {
    expect(MAX_CHARS).toBe(262_144)
    expect(SAFE_CHARS).toBe(240_000)
  })
})
