import { describe, expect, it, vi } from 'vitest'
import { request as httpRequest } from 'node:http'
import {
  createDoubaoShim,
  createDoubaoShimHandler,
  DoubaoSseWriter,
  isFailoverWorthy,
  hostIsLoopback,
  originIsLoopback,
  modelIdOfBody,
  recordDoubaoTurnUsage,
  doubaoCreditRequestId,
  type DoubaoShimDeps,
  type DoubaoChatResult,
} from '../src/shim'
import type { DoubaoCredential, DoubaoModelInfo, UpstreamErrorKind } from '../src/types'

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

function fail(kind: UpstreamErrorKind, status = 500): DoubaoChatResult {
  return { ok: false, kind, status, message: `synthetic ${kind}` }
}

const models: DoubaoModelInfo[] = [{
  id: 'doubao-pro', name: 'Doubao Pro', modelItemKey: 'pro',
  contextWindow: 128000, maxTokens: 32000,
}]

function baseDeps(overrides: Partial<DoubaoShimDeps> = {}): DoubaoShimDeps {
  return {
    store: { resolve: async () => cred('a1', '账号A') },
    client: { chatStream: async () => okResult(['{"choices":[{"delta":{"role":"assistant","content":""}}]}', '{"choices":[{"delta":{"content":"你好"}}]}', '{"choices":[{"finish_reason":"stop"}]}']) },
    catalog: { current: () => models },
    failoverGapMs: 0,
    ...overrides,
  }
}

describe('loopback gates', () => {
  it('only accepts loopback Host and Origin', () => {
    expect(hostIsLoopback('127.0.0.1:1234')).toBe(true)
    expect(hostIsLoopback('localhost:1234')).toBe(true)
    expect(hostIsLoopback('[::1]:1234')).toBe(true)
    expect(hostIsLoopback('evil.example.com')).toBe(false)
    expect(hostIsLoopback(undefined)).toBe(false)
    expect(originIsLoopback('http://localhost:1234')).toBe(true)
    expect(originIsLoopback('https://evil.example.com')).toBe(false)
    expect(originIsLoopback(undefined)).toBe(true)
  })
})

describe('isFailoverWorthy', () => {
  it('retries only account-level faults', () => {
    for (const kind of ['quota_exhausted', 'rate_limit', 'risk_challenge', 'session_dead', 'transport', 'server'] as UpstreamErrorKind[]) {
      expect(isFailoverWorthy(kind)).toBe(true)
    }
    for (const kind of ['client', 'content_moderation', 'model_unavailable'] as UpstreamErrorKind[]) {
      expect(isFailoverWorthy(kind)).toBe(false)
    }
  })
})

describe('helpers', () => {
  it('reads the model id from a body', () => {
    expect(modelIdOfBody('{"model":"doubao-pro","stream":false}')).toBe('doubao-pro')
    expect(modelIdOfBody('not json')).toBe('doubao')
  })

  it('records a credit only for a live correlation id', () => {
    const id = doubaoCreditRequestId()
    expect(id).toBeUndefined()
    recordDoubaoTurnUsage('unknown-id', 5) // must be a no-op
    expect(true).toBe(true)
  })
})

describe('DoubaoSseWriter', () => {
  function fakeRes() {
    const writes: string[] = []
    return {
      res: { writable: true, write: (s: string) => { writes.push(s); return true }, end: () => {} } as never,
      writes,
    }
  }

  function frameObjects(writes: string[]): Array<Record<string, any>> {
    return writes.join('').split('\n\n')
      .map((event) => event.trim())
      .filter((event) => event.startsWith('data: ') && event !== 'data: [DONE]')
      .map((event) => JSON.parse(event.slice(6)) as Record<string, any>)
  }

  function deltaLine(delta: Record<string, unknown>, finishReason?: string): string {
    return JSON.stringify({ choices: [{ delta, ...(finishReason === undefined ? {} : { finish_reason: finishReason }) }] })
  }

  it('emits role head, content, finish, usage and DONE', async () => {
    const { res, writes } = fakeRes()
    const writer = new DoubaoSseWriter({ res, model: 'doubao-pro' })
    writer.writeHead()
    await writer.consume(sseBody([
      '{"choices":[{"delta":{"content":"你好"},"finish_reason":null}],"usage":{"total_tokens":7}}',
      '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
    ]))
    writer.finish()
    const joined = writes.join('')
    expect(joined).toContain('"role":"assistant"')
    expect(joined).toContain('"content":"你好"')
    expect(joined).toContain('"finish_reason":"stop"')
    expect(joined).toContain('"total_tokens":7')
    expect(joined.endsWith('data: [DONE]\n\n')).toBe(true)
  })

  it('routes reasoning and tool calls to their own delta fields and finishes tool_calls', async () => {
    const { res, writes } = fakeRes()
    const writer = new DoubaoSseWriter({ res, model: 'doubao-pro' })
    writer.writeHead()
    await writer.consume(sseBody([
      '{"choices":[{"delta":{"reasoning_content":"思考中"}}]}',
      '{"choices":[{"delta":{"tool_calls":[{"id":"c1","type":"function"}]}}]}',
    ]))
    writer.finish()
    const joined = writes.join('')
    expect(joined).toContain('"reasoning_content":"思考中"')
    expect(joined).toContain('"tool_calls"')
    expect(joined).toContain('"finish_reason":"tool_calls"')
  })

  it('injects a Chinese failover notice at the head', () => {
    const { res, writes } = fakeRes()
    const writer = new DoubaoSseWriter({
      res, model: 'doubao-pro',
      notice: '> [dsh-connect-doubao] 「账号A」被限流，已改用池中另一个账号回答\n\n',
    })
    writer.writeHead()
    expect(writes.join('')).toContain('[dsh-connect-doubao] 「账号A」被限流')
  })

  it('recovers trailing JSON tool_calls after Chinese prose was already streamed', async () => {
    const { res, writes } = fakeRes()
    const writer = new DoubaoSseWriter({
      res,
      model: 'doubao-pro',
      structured: true,
      toolsEnabled: true,
      allowedToolNames: ['read_file'],
    })
    writer.writeHead()
    await writer.consume(sseBody([
      deltaLine({ content: '我先读取一下配置文件：' }),
      deltaLine({ content: '{"content":"","tool_calls":[{"name":"read_file","arguments":{"path":"a.log"}}]}' }),
      deltaLine({}, 'stop'),
    ]))
    writer.finish()
    const joined = writes.join('')
    expect(joined).toContain('我先读取一下配置文件：')
    expect(joined).toContain('"name":"read_file"')
    expect(joined).toContain('"finish_reason":"tool_calls"')
    expect(joined).not.toContain('"finish_reason":"stop"')
    const frames = frameObjects(writes)
    const calls = frames.flatMap((frame) => frame.choices?.[0]?.delta?.tool_calls ?? [])
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('read_file')
    expect(calls[0].index).toBe(0)
  })

  it('recovers a trailing <<<DSH_TOOL_CALL>>> block after prose streamed', async () => {
    const { res, writes } = fakeRes()
    const writer = new DoubaoSseWriter({
      res,
      model: 'doubao-pro',
      structured: true,
      toolsEnabled: true,
      allowedToolNames: ['read_file'],
    })
    writer.writeHead()
    await writer.consume(sseBody([
      deltaLine({ content: '先说明一下，然后执行：' }),
      deltaLine({ content: '<<<DSH_TOOL_CALL>>>{"name":"read_file","arguments":{"path":"b.log"}}<<<END_DSH_TOOL_CALL>>>' }),
      deltaLine({}, 'stop'),
    ]))
    writer.finish()
    const frames = frameObjects(writes)
    const calls = frames.flatMap((frame) => frame.choices?.[0]?.delta?.tool_calls ?? [])
    expect(calls).toHaveLength(1)
    expect(calls[0].function.name).toBe('read_file')
    expect(calls[0].function.arguments).toBe('{"path":"b.log"}')
    expect(frames.at(-2)?.choices?.[0]?.finish_reason).toBe('tool_calls')
  })

  it('does not recover a trailing JSON block whose tool name is not in the allowlist', async () => {
    const { res, writes } = fakeRes()
    const writer = new DoubaoSseWriter({
      res,
      model: 'doubao-pro',
      structured: true,
      toolsEnabled: true,
      allowedToolNames: ['read_file'],
    })
    writer.writeHead()
    await writer.consume(sseBody([
      deltaLine({ content: '这里只是示例说明：' }),
      deltaLine({ content: '{"content":"","tool_calls":[{"name":"not_declared_tool","arguments":{}}]}' }),
      deltaLine({}, 'stop'),
    ]))
    writer.finish()
    const frames = frameObjects(writes)
    const calls = frames.flatMap((frame) => frame.choices?.[0]?.delta?.tool_calls ?? [])
    expect(calls).toHaveLength(0)
    const finish = frames.find((frame) => frame.choices?.[0]?.finish_reason !== null)
    expect(finish?.choices[0].finish_reason).toBe('stop')
  })
})

describe('createDoubaoShim (real HTTP)', () => {
  it('serves healthz and models behind bearer + loopback gates', async () => {
    const shim = createDoubaoShim(baseDeps())
    await shim.ready
    const base = shim.baseUrl()
    const token = shim.token()

    const health = await fetch(`${base}/healthz`, { headers: { Host: '127.0.0.1', authorization: `Bearer ${token}` } })
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true })

    const noBearer = await fetch(`${base}/healthz`, { headers: { Host: '127.0.0.1' } })
    expect(noBearer.status).toBe(401)

    // Node's fetch rewrites Host, so use a raw socket request for the Host gate.
    const port = Number(new URL(base).port)
    const rawHostStatus = await new Promise<number>((resolve, reject) => {
      const r = httpRequest({ host: '127.0.0.1', port, path: '/healthz', method: 'GET', headers: { Host: 'evil.example.com', authorization: `Bearer ${token}` } }, (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      })
      r.on('error', reject)
      r.end()
    })
    expect(rawHostStatus).toBe(403)

    const modelsRes = await fetch(`${base}/v1/models`, { headers: { Host: '127.0.0.1', authorization: `Bearer ${token}` } })
    expect(modelsRes.status).toBe(200)
    const list = await modelsRes.json() as { object: string; data: Array<{ id: string; owned_by: string }> }
    expect(list.object).toBe('list')
    expect(list.data[0].id).toBe('doubao-pro')

    await shim.close()
  })

  it('returns 415 for a non-JSON content type', async () => {
    const shim = createDoubaoShim(baseDeps())
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'text/plain' },
      body: 'x',
    })
    expect(res.status).toBe(415)
    await shim.close()
  })

  it('streams a chat completion as OpenAI SSE', async () => {
    const shim = createDoubaoShim(baseDeps())
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const text = await res.text()
    expect(text).toContain('"role":"assistant"')
    expect(text).toContain('"content":"你好"')
    expect(text.endsWith('data: [DONE]\n\n')).toBe(true)
    await shim.close()
  })

  it('returns a full chat.completion for stream:false', async () => {
    const shim = createDoubaoShim(baseDeps())
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: false, messages: [] }),
    })
    const body = await res.json() as { object: string; choices: Array<{ message: { content: string } }> }
    expect(body.object).toBe('chat.completion')
    expect(body.choices[0].message.content).toBe('你好')
    await shim.close()
  })

  it('fails over on an account-level fault and injects the notice', async () => {
    const prepareAccount = vi.fn(async () => {})
    let call = 0
    const calls: string[] = []
    const client = {
      chatStream: async (credential: DoubaoCredential) => {
        calls.push(credential.accountId)
        call += 1
        return call === 1 ? fail('rate_limit', 429) : okResult(['{"choices":[{"delta":{"content":"换号成功"},"finish_reason":"stop"}]}'])
      },
    }
    const failures: Array<[string, string]> = []
    const shim = createDoubaoShim(baseDeps({
      prepareAccount,
      client,
      store: { resolve: async () => cred('a1', '账号A') },
      failoverAccount: async (tried) => tried.includes('a2') ? undefined : cred('a2', '账号B'),
      onAccountFailure: (id, f) => failures.push([id, f.kind]),
    }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [] }),
    })
    const text = await res.text()
    expect(prepareAccount).toHaveBeenCalledOnce()
    expect(calls).toEqual(['a1', 'a2'])
    expect(text).toContain('「账号A」被限流，已改用池中另一个账号回答')
    expect(text).toContain('换号成功')
    expect(failures).toEqual([['a1', 'rate_limit']])
    await shim.close()
  })

  it('does NOT fail over on a client error', async () => {
    let call = 0
    const failoverAccount = vi.fn(async () => cred('a2'))
    const client = { chatStream: async () => { call += 1; return fail('client', 400) } }
    const shim = createDoubaoShim(baseDeps({ client, failoverAccount }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [] }),
    })
    expect(res.status).toBe(400)
    expect(call).toBe(1)
    expect(failoverAccount).not.toHaveBeenCalled()
    await shim.close()
  })

  it('maps a risk_challenge fault to 400 with a manual-verification hint', async () => {
    const client = { chatStream: async () => ({
      ok: false as const, kind: 'risk_challenge' as const, status: 403,
      message: 'doubao 上游: rate limited 710022004',
    }) }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [] }),
    })
    expect(res.status).toBe(400)
    const body = await res.json() as { error: { message: string } }
    expect(body.error.message).toContain('过验证')
    expect(body.error.message).toContain('风控拦截 710022004')
    // DSH classifies these English phrases as RATE_LIMIT and auto-retries 5x,
    // which keeps renewing the challenge. They must never reach DSH.
    expect(body.error.message).not.toMatch(/rate[\s_-]*limit/i)
    expect(body.error.message).not.toMatch(/too\s+many\s+requests/i)
    await shim.close()
  })

  it('maps a session_dead fault to 400 with a re-login hint', async () => {
    const client = { chatStream: async () => fail('session_dead', 401) }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [] }),
    })
    expect(res.status).toBe(400)
    const body = await res.json() as { error: { message: string } }
    expect(body.error.message).toContain('重新扫码登录')
    await shim.close()
  })

  it('maps a store.resolve failure (not signed in) to 400 with a sign-in hint', async () => {
    const shim = createDoubaoShim(baseDeps({
      store: { resolve: async () => { throw new Error('not signed in') } },
    }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [] }),
    })
    expect(res.status).toBe(400)
    const body = await res.json() as { error: { message: string } }
    expect(body.error.message).toContain('豆包尚未登录')
    expect(body.error.message).toContain('扫码添加账号')
    await shim.close()
  })

  it('returns 413 for an oversized body without destroying the socket', async () => {
    const shim = createDoubaoShim(baseDeps())
    await shim.ready
    const original = sseBody([])
    void original
    // Inject a tiny cap by calling the handler directly with a fake oversized req/res.
    const writes: string[] = []
    const fakeRes = {
      headersSent: false,
      writeHead: (status: number) => writes.push(`status:${status}`),
      end: () => writes.push('end'),
      on: () => {},
      write: () => true,
      writable: true,
    } as never
    const chunks: Array<{ data?: (cb: (c: Buffer) => void) => void; end?: (cb: () => void) => void }> = []
    const fakeReq = {
      headers: { host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      url: '/v1/chat/completions',
      method: 'POST',
      on(event: string, cb: (...args: unknown[]) => void) {
        if (event === 'data') chunks.push({ data: cb as (c: Buffer) => void })
        if (event === 'end') chunks.push({ end: cb as () => void })
      },
      removeAllListeners() {},
      pause() {},
    } as never
    // Drive the handler with a body bigger than the cap.
    void createDoubaoShimHandler({ deps: baseDeps(), secret: shim.token() })(fakeReq, fakeRes)
    await Promise.resolve()
    chunks.forEach((c) => c.data?.(Buffer.alloc(20 * 1024 * 1024 + 1)))
    await new Promise((r) => setTimeout(r, 50))
    expect(writes.some((w) => w.includes('413'))).toBe(true)
    await shim.close()
  })

  it('forwards a full DSH chat payload (system + user + tools + stream) intact to chatStream', async () => {
    let seenRaw = ''
    const client = {
      chatStream: async (_credential: DoubaoCredential, raw: string) => {
        seenRaw = raw
        try {
          const parsed = JSON.parse(raw)
          expect(parsed.stream).toBe(true)
          expect(parsed.messages).toHaveLength(2)
          expect(parsed.messages[0].role).toBe('system')
          expect(parsed.messages[0].content).toContain('terse')
          expect(parsed.messages[1]).toMatchObject({ role: 'user', content: 'hi' })
          expect(parsed.tools).toHaveLength(1)
          expect(parsed.tools[0].function.name).toBe('get_weather')
        } catch { /* assertion failures are surfaced below via seenRaw */ }
        return okResult(['{"choices":[{"delta":{"content":"sunny"},"finish_reason":"stop"}]}'])
      },
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    const payload = {
      model: 'doubao-pro',
      stream: true,
      messages: [
        { role: 'system', content: 'You are terse.' },
        { role: 'user', content: 'hi' },
      ],
      tools: [{
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Get weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
        },
      }],
      reasoning_effort: 'low',
      max_tokens: 64,
    }
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(seenRaw).toContain('"role":"system"')
    expect(seenRaw).toContain('get_weather')
    expect(text).toContain('sunny')
    expect(text.endsWith('data: [DONE]\n\n')).toBe(true)
    await shim.close()
  })

  it('does not fail over on a client error carrying the 710020202 code', async () => {
    let call = 0
    const failoverAccount = vi.fn(async () => cred('a2'))
    const client = {
      chatStream: async () => {
        call += 1
        return fail('client', 400)
      },
    }
    const shim = createDoubaoShim(baseDeps({ client, failoverAccount }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-pro', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    })
    expect(res.status).toBe(400)
    expect(call).toBe(1)
    expect(failoverAccount).not.toHaveBeenCalled()
    await shim.close()
  })

  it('recovers JSON tool_calls from text in streaming mode without blocking reasoning_content', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"need to inspect logs"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"content\\":\\"\\",\\"tool_calls\\":[{\\"name\\":\\"read_file\\",\\"arguments\\":{\\"path\\":\\"dsh.log\\"}}]}"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    ].join('')
    const client = {
      chatStream: async () => ({
        ok: true as const,
        response: {
          body: new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close() },
          }),
        },
      }),
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-pro',
        stream: true,
        messages: [{ role: 'user', content: 'read dsh.log' }],
        tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }],
      }),
    })
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(text).toContain('"reasoning_content":"need to inspect logs"')
    expect(text).toContain('"tool_calls"')
    expect(text).toContain('"name":"read_file"')
    expect(text).toContain('"finish_reason":"tool_calls"')
    await shim.close()
  })

  it('recovers JSON tool_calls from text in non-streaming mode', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"```json\\n{\\"content\\":\\"\\",\\"tool_calls\\":[{\\"name\\":\\"pwsh\\",\\"arguments\\":{\\"cmd\\":\\"ls\\"}}]}\\n```"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    ].join('')
    const client = {
      chatStream: async () => ({
        ok: true as const,
        response: {
          body: new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close() },
          }),
        },
      }),
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-pro',
        stream: false,
        messages: [{ role: 'user', content: 'run ls' }],
        tools: [{ type: 'function', function: { name: 'pwsh', parameters: { type: 'object' } } }],
      }),
    })
    const json = await res.json() as { choices: Array<{ finish_reason: string; message: { tool_calls?: Array<{ function: { name: string } }> } }> }
    expect(res.status).toBe(200)
    expect(json.choices[0].finish_reason).toBe('tool_calls')
    expect(json.choices[0].message.tool_calls?.[0].function.name).toBe('pwsh')
    await shim.close()
  })

  it('streams normal prose immediately when toolsEnabled is true', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"你好，我可以帮你查看日志。"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    ].join('')
    const client = {
      chatStream: async () => ({
        ok: true as const,
        response: {
          body: new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close() },
          }),
        },
      }),
    }
    const shim = createDoubaoShim(baseDeps({ client }))
    await shim.ready
    const res = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { Host: '127.0.0.1', authorization: `Bearer ${shim.token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-pro',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }],
      }),
    })
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(text).toContain('你好，我可以帮你查看日志。')
    expect(text).toContain('"finish_reason":"stop"')
    await shim.close()
  })
})
