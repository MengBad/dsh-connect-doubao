import { describe, expect, it } from 'vitest'
import {
  completionToResponsesObject,
  responsesBodyToChatRequest,
} from '../src/responses'
import {
  createDoubaoShim,
  type DoubaoChatResult,
  type DoubaoShimDeps,
} from '../src/shim'
import type { DoubaoCredential, DoubaoModelInfo } from '../src/types'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function cred(accountId: string, nickname?: string): DoubaoCredential {
  return {
    accountId,
    uid: `uid-${accountId}`,
    nickname,
    source: 'web',
    cookies: {},
    cookieHeader: '',
    issuedAtMs: Date.now(),
    provenance: 'test',
  }
}

function sseBody(lines: string[]): ReadableStream<Uint8Array> {
  const payload = lines.map((line) => `data: ${line}\n\n`).join('') + 'data: [DONE]\n\n'
  const bytes = new TextEncoder().encode(payload)
  return new ReadableStream({
    start(controller) { controller.enqueue(bytes); controller.close() },
  })
}

function okResult(lines: string[]): DoubaoChatResult {
  return { ok: true, response: { body: sseBody(lines) } }
}

function deltaChunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })
}

function usageChunk(usage: Record<string, unknown>): string {
  return JSON.stringify({ choices: [], usage })
}

const models: DoubaoModelInfo[] = [{
  id: 'doubao-pro', name: 'Doubao Pro', modelItemKey: 'pro',
  contextWindow: 128000, maxTokens: 32000,
}]

function baseDeps(overrides: Partial<DoubaoShimDeps> = {}): DoubaoShimDeps {
  return {
    store: { resolve: async () => cred('a1', '账号A') },
    client: {
      chatStream: async () => okResult([
        deltaChunk({ role: 'assistant', content: '你好' }),
        deltaChunk({}, 'stop'),
      ]),
    },
    catalog: { current: () => models },
    failoverGapMs: 0,
    ...overrides,
  }
}

async function postResponses(
  shim: ReturnType<typeof createDoubaoShim>,
  body: unknown,
): Promise<Response> {
  return fetch(`${shim.baseUrl()}/v1/responses`, {
    method: 'POST',
    headers: {
      Host: '127.0.0.1',
      authorization: `Bearer ${shim.token()}`,
      'content-type': 'application/json',
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

interface SseFrame { event: string; data: any }

function parseSse(text: string): SseFrame[] {
  return text.split('\n\n').filter((frame) => frame.trim() !== '').map((frame) => {
    let event = ''
    let data: any
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data = JSON.parse(line.slice(5).trim())
    }
    return { event, data }
  })
}

// ---------------------------------------------------------------------------
// Request translation: Responses body -> Chat Completions body
// ---------------------------------------------------------------------------

describe('responsesBodyToChatRequest', () => {
  it('maps instructions, string input and chat-equivalent knobs', () => {
    const conv = responsesBodyToChatRequest(JSON.stringify({
      model: 'doubao-pro',
      instructions: '你是简洁的助手',
      input: '你好',
      stream: false,
      temperature: 0.2,
      max_output_tokens: 128,
      reasoning: { effort: 'high' },
      previous_response_id: 'resp_prev',
      store: false,
      truncation: 'auto',
      parallel_tool_calls: false,
    }))
    expect(conv.stream).toBe(false)
    expect(conv.toolsEnabled).toBe(false)
    expect(conv.structured).toBe(false)
    expect(conv.toolChoiceRequired).toBe(false)
    expect(conv.allowedToolNames).toBeUndefined()
    expect(conv.chat.model).toBe('doubao-pro')
    expect(conv.chat.messages).toEqual([
      { role: 'system', content: '你是简洁的助手' },
      { role: 'user', content: '你好' },
    ])
    expect(conv.chat.max_tokens).toBe(128)
    expect(conv.chat.temperature).toBe(0.2)
    expect(conv.chat.reasoning_effort).toBe('high')
    expect(conv.chat.parallel_tool_calls).toBe(false)
    expect(conv.chat.stream).toBe(false)
    for (const key of [
      'instructions', 'input', 'max_output_tokens', 'reasoning',
      'previous_response_id', 'store', 'truncation',
    ]) {
      expect(conv.chat[key]).toBeUndefined()
    }
    expect(JSON.parse(conv.body)).toEqual(conv.chat)
  })

  it('defaults model to doubao and stream to true when omitted', () => {
    const conv = responsesBodyToChatRequest(JSON.stringify({ input: 'hi' }))
    expect(conv.chat.model).toBe('doubao')
    expect(conv.stream).toBe(true)
    expect(conv.chat.messages).toEqual([{ role: 'user', content: 'hi' }])
  })

  it('converts array input items, content parts and roles', () => {
    const conv = responsesBodyToChatRequest(JSON.stringify({
      model: 'doubao-pro',
      input: [
        { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '规则一' }] },
        {
          type: 'message', role: 'user', content: [
            { type: 'input_text', text: '看图' },
            { type: 'input_image', image_url: 'https://example.com/a.png' },
          ],
        },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的' }] },
        { role: 'user', content: '省略 type 的消息' },
      ],
    }))
    expect(conv.chat.messages).toEqual([
      { role: 'system', content: [{ type: 'text', text: '规则一' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: '看图' },
          { type: 'image_url', image_url: 'https://example.com/a.png' },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
      { role: 'user', content: '省略 type 的消息' },
    ])
  })

  it('maps function_call and function_call_output items into assistant/tool messages', () => {
    const conv = responsesBodyToChatRequest(JSON.stringify({
      model: 'doubao-pro',
      input: [
        { type: 'message', role: 'user', content: '北京天气？' },
        { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"北京"}' },
        { type: 'function_call_output', call_id: 'call_1', output: '{"temp":26}' },
        { type: 'function_call', call_id: 'call_2', name: 'get_time', arguments: { tz: 'UTC+8' } },
        { type: 'function_call_output', call_id: 'call_2', output: { tz: 'UTC+8', time: '14:00' } },
      ],
    }))
    expect(conv.chat.messages).toEqual([
      { role: 'user', content: '北京天气？' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_1', type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"北京"}' },
        }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"temp":26}' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_2', type: 'function',
          function: { name: 'get_time', arguments: '{"tz":"UTC+8"}' },
        }],
      },
      { role: 'tool', tool_call_id: 'call_2', content: '{"tz":"UTC+8","time":"14:00"}' },
    ])
  })

  it('converts Responses-style tools and tool_choice and derives tool flags', () => {
    const parameters = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
    const conv = responsesBodyToChatRequest(JSON.stringify({
      model: 'doubao-pro',
      input: '北京天气',
      tools: [{ type: 'function', name: 'get_weather', description: '查天气', parameters, strict: true }],
      tool_choice: { type: 'function', name: 'get_weather' },
    }))
    expect(conv.chat.tools).toEqual([{
      type: 'function',
      function: { name: 'get_weather', description: '查天气', parameters, strict: true },
    }])
    expect(conv.chat.tool_choice).toEqual({ type: 'function', function: { name: 'get_weather' } })
    expect(conv.toolsEnabled).toBe(true)
    expect(conv.allowedToolNames).toEqual(['get_weather'])
    expect(conv.toolChoiceRequired).toBe(true)
    expect(conv.structured).toBe(true)
  })

  it('disables tools for tool_choice none, accepts chat-style tools and json_object', () => {
    const chatStyle = { type: 'function', function: { name: 'ping', parameters: { type: 'object' } } }
    const disabled = responsesBodyToChatRequest(JSON.stringify({
      tools: [chatStyle], tool_choice: 'none', input: 'hi',
    }))
    expect(disabled.chat.tools).toEqual([chatStyle])
    expect(disabled.toolsEnabled).toBe(false)
    expect(disabled.structured).toBe(false)
    expect(disabled.toolChoiceRequired).toBe(false)

    const required = responsesBodyToChatRequest(JSON.stringify({
      tools: [chatStyle], tool_choice: 'required', input: 'hi',
    }))
    expect(required.toolsEnabled).toBe(true)
    expect(required.toolChoiceRequired).toBe(true)
    expect(required.allowedToolNames).toEqual(['ping'])

    const json = responsesBodyToChatRequest(JSON.stringify({
      input: 'hi', response_format: { type: 'json_object' },
    }))
    expect(json.toolsEnabled).toBe(false)
    expect(json.structured).toBe(true)
  })

  it('rejects malformed JSON and non-object bodies', () => {
    expect(() => responsesBodyToChatRequest('not-json')).toThrow()
    expect(() => responsesBodyToChatRequest('null')).toThrow(/responses body must be a JSON object/)
    expect(() => responsesBodyToChatRequest('"hello"')).toThrow(TypeError)
  })
})

// ---------------------------------------------------------------------------
// Response translation: Chat Completion -> Responses object
// ---------------------------------------------------------------------------

describe('completionToResponsesObject', () => {
  it('maps reasoning, message, native function_call and usage into output items', () => {
    const out = completionToResponsesObject({
      id: 'chatcmpl-1',
      model: 'doubao-pro',
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: '',
          reasoning_content: '先查天气',
          tool_calls: [{
            id: 'call_abc', type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"北京"}' },
          }],
        },
      }],
      usage: {
        prompt_tokens: 12, completion_tokens: 8, total_tokens: 20,
        prompt_tokens_details: { cached_tokens: 4 },
      },
    }, 'fallback-model')
    expect(out.object).toBe('response')
    expect(out.status).toBe('completed')
    expect(out.model).toBe('doubao-pro')
    expect(out.id).toMatch(/^resp_/)
    expect(out.usage).toEqual({
      input_tokens: 12, output_tokens: 8, total_tokens: 20,
      input_tokens_details: { cached_tokens: 4 },
    })
    const output = out.output as Array<Record<string, any>>
    expect(output.map((item) => item.type)).toEqual(['reasoning', 'message', 'function_call'])
    expect(output[0].id).toMatch(/^rs_/)
    expect(output[0].summary).toEqual([{ type: 'summary_text', text: '先查天气' }])
    expect(output[1].id).toMatch(/^msg_/)
    expect(output[1].content).toEqual([{ type: 'output_text', text: '', annotations: [] }])
    expect(output[2]).toMatchObject({
      type: 'function_call', call_id: 'call_abc', name: 'get_weather',
      arguments: '{"city":"北京"}', status: 'completed',
    })
    expect(output[2].id).toMatch(/^fc_/)
    expect(out.output_text).toBe('')
  })

  it('recovers Doubao text-encoded tool calls into function_call items', () => {
    const marker = '<<<DSH_TOOL_CALL>>>{"name":"get_weather","arguments":{"city":"北京"}}<<<END_DSH_TOOL_CALL>>>'
    const out = completionToResponsesObject({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: { role: 'assistant', content: marker },
      }],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    }, 'doubao-pro')
    const output = out.output as Array<Record<string, any>>
    expect(output.some((item) => item.type === 'message')).toBe(true)
    const calls = output.filter((item) => item.type === 'function_call')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      call_id: 'call_1', name: 'get_weather',
      arguments: '{"city":"北京"}', status: 'completed',
    })
    expect(out.output_text).toBe('')
  })
})

// ---------------------------------------------------------------------------
// HTTP: POST /v1/responses through the shim
// ---------------------------------------------------------------------------

describe('POST /v1/responses via the shim', () => {
  it('returns a non-streaming response object for a plain reply with mapped usage', async () => {
    let seenRaw = ''
    const client = {
      chatStream: async (_credential: DoubaoCredential, raw: string): Promise<DoubaoChatResult> => {
        seenRaw = raw
        return okResult([
          deltaChunk({ role: 'assistant', content: '' }),
          deltaChunk({ content: '你好' }),
          deltaChunk({ content: '，世界' }),
          deltaChunk({}, 'stop'),
          usageChunk({
            prompt_tokens: 11, completion_tokens: 7, total_tokens: 18,
            prompt_tokens_details: { cached_tokens: 3 },
          }),
        ])
      },
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    try {
      const res = await postResponses(shim, {
        model: 'doubao-pro',
        instructions: '你是助手',
        input: '打个招呼',
        stream: false,
        max_output_tokens: 64,
      })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('application/json')
      const data = await res.json() as any
      expect(data.object).toBe('response')
      expect(data.status).toBe('completed')
      expect(data.model).toBe('doubao-pro')
      expect(data.id).toMatch(/^resp_/)
      expect(data.output_text).toBe('你好，世界')
      expect(data.output).toHaveLength(1)
      expect(data.output[0]).toMatchObject({ type: 'message', role: 'assistant', status: 'completed' })
      expect(data.output[0].id).toMatch(/^msg_/)
      expect(data.output[0].content).toEqual([{ type: 'output_text', text: '你好，世界', annotations: [] }])
      expect(data.output.some((item: any) => item.type === 'function_call')).toBe(false)
      expect(data.usage).toEqual({
        input_tokens: 11, output_tokens: 7, total_tokens: 18,
        input_tokens_details: { cached_tokens: 3 },
      })
      const upstream = JSON.parse(seenRaw) as Record<string, any>
      expect(upstream.model).toBe('doubao-pro')
      expect(upstream.stream).toBe(false)
      expect(upstream.max_tokens).toBe(64)
      expect(upstream.messages).toEqual([
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '打个招呼' },
      ])
      expect(upstream.input).toBeUndefined()
      expect(upstream.instructions).toBeUndefined()
    } finally {
      await shim.close()
    }
  })

  it('merges streamed tool_call fragments into one function_call for non-streaming replies', async () => {
    let seenRaw = ''
    const client = {
      chatStream: async (_credential: DoubaoCredential, raw: string): Promise<DoubaoChatResult> => {
        seenRaw = raw
        return okResult([
          deltaChunk({ role: 'assistant', content: '' }),
          deltaChunk({
            tool_calls: [{
              index: 0, id: 'call_weather_1', type: 'function',
              function: { name: 'get_weather', arguments: '' },
            }],
          }),
          deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }),
          deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '"北京"}' } }] }),
          deltaChunk({}, 'tool_calls'),
          usageChunk({ prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 }),
        ])
      },
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    try {
      const parameters = {
        type: 'object', properties: { city: { type: 'string' } }, required: ['city'],
      }
      const res = await postResponses(shim, {
        model: 'doubao-pro',
        input: '北京天气如何？',
        stream: false,
        tools: [{ type: 'function', name: 'get_weather', description: '查询天气', parameters }],
        tool_choice: { type: 'function', name: 'get_weather' },
      })
      expect(res.status).toBe(200)
      const data = await res.json() as any
      expect(data.object).toBe('response')
      expect(data.status).toBe('completed')
      expect(data.output_text).toBe('')
      const calls = data.output.filter((item: any) => item.type === 'function_call')
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({
        type: 'function_call', call_id: 'call_weather_1', name: 'get_weather',
        arguments: '{"city":"北京"}', status: 'completed',
      })
      expect(calls[0].id).toMatch(/^fc_/)
      expect(data.output.some((item: any) => item.type === 'message')).toBe(true)
      expect(data.usage).toEqual({
        input_tokens: 21, output_tokens: 9, total_tokens: 30,
        input_tokens_details: { cached_tokens: 0 },
      })
      const upstream = JSON.parse(seenRaw) as Record<string, any>
      expect(upstream.stream).toBe(false)
      expect(upstream.messages).toEqual([{ role: 'user', content: '北京天气如何？' }])
      expect(upstream.tools).toEqual([{
        type: 'function',
        function: { name: 'get_weather', description: '查询天气', parameters },
      }])
      expect(upstream.tool_choice).toEqual({ type: 'function', function: { name: 'get_weather' } })
    } finally {
      await shim.close()
    }
  })

  it('rejects a malformed responses body with 400 invalid_request_error', async () => {
    const shim = createDoubaoShim(baseDeps())
    await shim.ready
    try {
      const res = await postResponses(shim, 'not-json')
      expect(res.status).toBe(400)
      const data = await res.json() as any
      expect(data.error.type).toBe('invalid_request_error')
      expect(data.error.code).toBe('invalid_request_error')
      expect(data.error.message).toContain('invalid responses body')
    } finally {
      await shim.close()
    }
  })

  it('streams a plain reply as an ordered Responses SSE event sequence', async () => {
    const client = {
      chatStream: async (): Promise<DoubaoChatResult> => okResult([
        deltaChunk({ role: 'assistant', content: '' }),
        deltaChunk({ content: '你' }),
        deltaChunk({ content: '好' }),
        deltaChunk({}, 'stop'),
        usageChunk({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }),
      ]),
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    try {
      const res = await postResponses(shim, { model: 'doubao-pro', input: 'hi', stream: true })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      const text = await res.text()
      expect(text.endsWith('\n\n')).toBe(true)
      const frames = parseSse(text)
      for (const frame of frames) expect(frame.data.type).toBe(frame.event)
      expect(frames.map((frame) => frame.event)).toEqual([
        'response.created',
        'response.output_item.added',
        'response.output_text.delta',
        'response.output_text.delta',
        'response.output_item.done',
        'response.completed',
      ])
      const created = frames[0].data.response
      expect(created.object).toBe('response')
      expect(created.status).toBe('in_progress')
      expect(created.model).toBe('doubao-pro')
      expect(created.id).toMatch(/^resp_/)
      expect(created.output).toEqual([])

      const added = frames[1].data
      expect(added.output_index).toBe(0)
      expect(added.item).toMatchObject({
        type: 'message', role: 'assistant', status: 'in_progress',
      })
      expect(added.item.id).toMatch(/^msg_/)
      expect(added.item.content).toEqual([{ type: 'output_text', text: '', annotations: [] }])

      const delta1 = frames[2].data
      const delta2 = frames[3].data
      expect(delta1).toMatchObject({
        output_index: 0, item_id: added.item.id, content_index: 0, delta: '你',
      })
      expect(delta2).toMatchObject({
        output_index: 0, item_id: added.item.id, content_index: 0, delta: '好',
      })

      const done = frames[4].data
      expect(done.output_index).toBe(0)
      expect(done.item.id).toBe(added.item.id)
      expect(done.item).toMatchObject({ type: 'message', role: 'assistant', status: 'completed' })
      expect(done.item.content).toEqual([{ type: 'output_text', text: '你好', annotations: [] }])

      const completed = frames[5].data.response
      expect(completed.id).toBe(created.id)
      expect(completed.status).toBe('completed')
      expect(completed.output_text).toBe('你好')
      expect(completed.output).toHaveLength(1)
      expect(completed.output[0]).toEqual(done.item)
      expect(completed.usage).toEqual({
        input_tokens: 5, output_tokens: 2, total_tokens: 7,
        input_tokens_details: { cached_tokens: 0 },
      })
    } finally {
      await shim.close()
    }
  })

  it('streams tool calls with a single added event, argument deltas and completed item', async () => {
    const client = {
      chatStream: async (): Promise<DoubaoChatResult> => okResult([
        deltaChunk({ role: 'assistant', content: '' }),
        deltaChunk({
          tool_calls: [{
            index: 0, id: 'call_1', type: 'function',
            function: { name: 'get_weather', arguments: '' },
          }],
        }),
        deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }),
        deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '"上海"}' } }] }),
        deltaChunk({}, 'tool_calls'),
        usageChunk({ prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 }),
      ]),
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    try {
      const res = await postResponses(shim, {
        model: 'doubao-pro',
        input: '上海天气',
        stream: true,
        tools: [{
          type: 'function', name: 'get_weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
        }],
      })
      expect(res.status).toBe(200)
      const frames = parseSse(await res.text())
      for (const frame of frames) expect(frame.data.type).toBe(frame.event)
      expect(frames.map((frame) => frame.event)).toEqual([
        'response.created',
        'response.output_item.added',
        'response.function_call_arguments.delta',
        'response.function_call_arguments.delta',
        'response.output_item.done',
        'response.completed',
      ])
      const added = frames[1].data
      expect(added.output_index).toBe(0)
      expect(added.item).toMatchObject({
        type: 'function_call', call_id: 'call_1', name: 'get_weather',
        arguments: '', status: 'in_progress',
      })
      expect(added.item.id).toMatch(/^fc_/)
      expect(frames[2].data).toMatchObject({
        output_index: 0, item_id: added.item.id, delta: '{"city":',
      })
      expect(frames[3].data).toMatchObject({
        output_index: 0, item_id: added.item.id, delta: '"上海"}',
      })
      const done = frames[4].data
      expect(done.output_index).toBe(0)
      expect(done.item).toMatchObject({
        type: 'function_call', call_id: 'call_1', name: 'get_weather',
        arguments: '{"city":"上海"}', status: 'completed',
      })
      expect(done.item.id).toBe(added.item.id)
      const completed = frames[5].data.response
      expect(completed.output).toHaveLength(1)
      expect(completed.output[0]).toEqual(done.item)
      expect(completed.output_text).toBe('')
      expect(completed.usage).toEqual({
        input_tokens: 30, output_tokens: 12, total_tokens: 42,
        input_tokens_details: { cached_tokens: 0 },
      })
    } finally {
      await shim.close()
    }
  })

  it('streams a reasoning item before the message item with consistent output indexes', async () => {
    const client = {
      chatStream: async (): Promise<DoubaoChatResult> => okResult([
        deltaChunk({ role: 'assistant', content: '' }),
        deltaChunk({ reasoning_content: '思考' }),
        deltaChunk({ content: '答' }),
        deltaChunk({ content: '案' }),
        deltaChunk({}, 'stop'),
        usageChunk({ prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 }),
      ]),
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    try {
      const res = await postResponses(shim, { model: 'doubao-pro', input: '想一想', stream: true })
      expect(res.status).toBe(200)
      const frames = parseSse(await res.text())
      for (const frame of frames) expect(frame.data.type).toBe(frame.event)
      expect(frames.map((frame) => frame.event)).toEqual([
        'response.created',
        'response.output_item.added',
        'response.reasoning_summary_text.delta',
        'response.output_item.added',
        'response.output_text.delta',
        'response.output_text.delta',
        'response.output_item.done',
        'response.output_item.done',
        'response.completed',
      ])
      const reasoningAdded = frames[1].data
      expect(reasoningAdded.output_index).toBe(0)
      expect(reasoningAdded.item).toMatchObject({ type: 'reasoning', status: 'in_progress', summary: [] })
      expect(reasoningAdded.item.id).toMatch(/^rs_/)
      expect(frames[2].data).toMatchObject({
        output_index: 0, item_id: reasoningAdded.item.id, summary_index: 0, delta: '思考',
      })
      const messageAdded = frames[3].data
      expect(messageAdded.output_index).toBe(1)
      expect(messageAdded.item).toMatchObject({ type: 'message', role: 'assistant', status: 'in_progress' })
      expect(messageAdded.item.id).toMatch(/^msg_/)
      expect(frames[4].data).toMatchObject({
        output_index: 1, item_id: messageAdded.item.id, content_index: 0, delta: '答',
      })
      expect(frames[5].data).toMatchObject({
        output_index: 1, item_id: messageAdded.item.id, content_index: 0, delta: '案',
      })
      const reasoningDone = frames[6].data
      expect(reasoningDone.output_index).toBe(0)
      expect(reasoningDone.item).toMatchObject({
        type: 'reasoning', id: reasoningAdded.item.id, status: 'completed',
        summary: [{ type: 'summary_text', text: '思考' }],
      })
      const messageDone = frames[7].data
      expect(messageDone.output_index).toBe(1)
      expect(messageDone.item).toMatchObject({
        type: 'message', id: messageAdded.item.id, role: 'assistant', status: 'completed',
      })
      expect(messageDone.item.content).toEqual([{ type: 'output_text', text: '答案', annotations: [] }])
      const completed = frames[8].data.response
      expect(completed.object).toBe('response')
      expect(completed.status).toBe('completed')
      expect(completed.output_text).toBe('答案')
      expect(completed.output).toHaveLength(2)
      expect(completed.output[0]).toEqual(reasoningDone.item)
      expect(completed.output[1]).toEqual(messageDone.item)
      expect(completed.usage).toEqual({
        input_tokens: 9, output_tokens: 4, total_tokens: 13,
        input_tokens_details: { cached_tokens: 0 },
      })
    } finally {
      await shim.close()
    }
  })
})
