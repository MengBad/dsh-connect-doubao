import { describe, expect, it, vi } from 'vitest'
import type { DoubaoCredential } from '../src/types'
import {
  DOUBAO_BOT_ID,
  DOUBAO_CHAT_BODY_LIMIT_BYTES,
  DOUBAO_CONVERSATION_MODE,
  DOUBAO_MAX_CHARS,
  buildQueryUrl,
  buildRequestIdentity,
  classifyUpstreamError,
  dedupeOverlap,
  DoubaoUpstreamClient,
  parseDoubaoFrames,
  parseModelMenu,
} from '../src/upstream'

function webCredential(): DoubaoCredential {
  return {
    accountId: 'acc-web',
    uid: 'uid-web',
    source: 'web',
    cookies: { sessionid: 's', device_id: 'WEB_DEVICE', s_v_web_id: 'REAL_SV_WEB_ID', ttwid: 'REAL_TTWID' },
    cookieHeader: 'sessionid=s',
    issuedAtMs: 0,
    provenance: 'test',
    fingerprint: {
      userAgent: 'Mozilla/5.0 Chrome/159 web',
      referer: 'https://www.doubao.com/chat/',
      secChUa: '"Chrome";v="159"',
      query: {
        aid: '497858',
        real_aid: '497858',
        device_platform: 'web',
        web_platform: 'browser',
        pc_version: '3.49.10',
        device_id: '7718592048153085480',
        mstoken: 'volatile',
      },
    },
  }
}

function desktopCredential(): DoubaoCredential {
  return {
    accountId: 'acc-desk',
    uid: 'uid-desk',
    source: 'desktop',
    cookies: { sessionid: 'd', device_id: 'DESK_DEVICE', web_id: 'DESK_WEB', tea_uuid: 'DESK_TEA' },
    cookieHeader: 'sessionid=d',
    issuedAtMs: 0,
    provenance: 'test',
  }
}

describe('buildRequestIdentity — full desktop identity for every credential (710022004 regression)', () => {
  it('web credentials use the complete desktop query, never the captured browser values', () => {
    const identity = buildRequestIdentity(webCredential())
    // Complete desktop param set, including the fields added by the live fix.
    expect(identity.query.aid).toBe('582478')
    expect(identity.query.real_aid).toBe('582478')
    expect(identity.query.device_platform).toBe('web')
    expect(identity.query.doubao_device_platform).toBe('desktop')
    expect(identity.query.web_platform).toBe('desktop')
    expect(identity.query.runtime).toBe('web')
    expect(identity.query.runtime_version).toBe('3.44.9')
    expect(identity.query.client_platform).toBe('pc_client')
    expect(identity.query.samantha_web).toBe('1')
    expect(identity.query.pc_version).toBe('2.38.14')
    // device_id is derived from cookies; web_id/tea_uuid are OMITTED when the
    // cookies carry no such value (no hardcoded fallback / fabrication).
    expect(identity.query.device_id).toBe('WEB_DEVICE')
    expect(identity.query).not.toHaveProperty('web_id')
    expect(identity.query).not.toHaveProperty('tea_uuid')
    expect(identity.query.fp).toBe('REAL_SV_WEB_ID')
    expect(identity.query.ttwid).toBe('REAL_TTWID')
    // Desktop UA / referer pair — browser values trigger the risk challenge.
    expect(identity.userAgent).toContain('SamanthaDoubao/2.38.14')
    expect(identity.referer).toBe('chrome://doubao-chat/')
    // Captured browser values must NOT leak into the desktop request.
    expect(identity.query.aid).not.toBe('497858')
    expect(identity.query.web_platform).not.toBe('browser')
    expect(identity.query.pc_version).not.toBe('3.49.10')
    expect(identity.userAgent).not.toContain('Chrome/159')
    expect(JSON.stringify(identity)).not.toContain('7718592048153085480')
    // Volatile signature fields are never replayed.
    expect(identity.query).not.toHaveProperty('mstoken')
  })

  it('a carried web fingerprint does not downgrade a desktop credential', () => {
    const credential = desktopCredential()
    credential.fingerprint = webCredential().fingerprint!
    const identity = buildRequestIdentity(credential)
    expect(identity.query.aid).toBe('582478')
    expect(identity.query.web_platform).toBe('desktop')
    expect(identity.userAgent).toContain('SamanthaDoubao/2.38.14')
    expect(identity.query.device_id).toBe('DESK_DEVICE')
  })

  it('uses per-account device values from cookies for desktop credentials', () => {
    const identity = buildRequestIdentity(desktopCredential())
    expect(identity.query.aid).toBe('582478')
    expect(identity.query.real_aid).toBe('582478')
    expect(identity.query.version_code).toBe('20800')
    expect(identity.query.device_id).toBe('DESK_DEVICE')
    expect(identity.query.web_id).toBe('DESK_WEB')
    expect(identity.query.tea_uuid).toBe('DESK_TEA')
    expect(identity.query).not.toHaveProperty('fp')
    expect(identity.userAgent).toContain('SamanthaDoubao/2.38.14')
    expect(identity.referer).toBe('chrome://doubao-chat/')
    const url = buildQueryUrl(identity)
    expect(url).toContain('aid=582478')
    expect(url).not.toContain('aid=497858')
  })

  it('never shares device constants between two credentials', () => {
    const a = webCredential()
    const b = webCredential()
    b.cookies = { ...a.cookies!, device_id: 'OTHER_DEVICE' }
    expect(buildRequestIdentity(a).query.device_id).toBe('WEB_DEVICE')
    expect(buildRequestIdentity(b).query.device_id).toBe('OTHER_DEVICE')
    // Stable fallback when no device cookie is present.
    const bare = desktopCredential()
    bare.cookies = { sessionid: 'd' }
    expect(buildRequestIdentity(bare).query).not.toHaveProperty('device_id')
    expect(buildRequestIdentity(bare).query).not.toHaveProperty('web_id')
    expect(buildRequestIdentity(bare).query).not.toHaveProperty('tea_uuid')
  })
})

function frame(event: string, data: unknown, id?: string): string {
  return [
    id ? `id: ${id}` : '',
    `event: ${event}`,
    `data: ${JSON.stringify(data)}`,
    '',
  ]
    .filter(Boolean)
    .join('\n') + '\n\n'
}

async function collect(stream: AsyncGenerator<unknown>): Promise<any[]> {
  const out: any[] = []
  for await (const value of stream) out.push(value)
  return out
}

describe('parseDoubaoFrames — three-line frames', () => {
  it('parses ack, text (block_type 10000), reasoning (10040), image and end_type=3', async () => {
    const raw =
      frame('SSE_ACK', { ack_client_meta: { conversation_id: 'conv-1' } }) +
      frame('SSE_HEARTBEAT', {}) +
      frame('STREAM_MSG_NOTIFY', {
        content: {
          content_block: [
            { block_type: 10040, text_block: { text: 'thinking...' } },
            { block_type: 10000, text_block: { text: 'hello' } },
            { creation_block: { image_url: 'https://img/pic.png' } },
          ],
        },
      }) +
      frame('SSE_REPLY_END', { end_type: 1, msg_finish_attr: { brief: 'brief-placeholder' } }) +
      frame('SSE_REPLY_END', { end_type: 3 })

    const events = await collect(parseDoubaoFrames([raw]))
    expect(events.find((e) => e.type === 'ack')?.conversationId).toBe('conv-1')
    expect(events.find((e) => e.type === 'reasoning')?.text).toBe('thinking...')
    expect(events.find((e) => e.type === 'text')?.text).toBe('hello')
    expect(events.find((e) => e.type === 'image')?.url).toBe('https://img/pic.png')
    const done = events.find((e) => e.type === 'done')
    expect(done).toBeDefined()
    expect(done.brief).toBe('brief-placeholder')
    expect(done.conversationId).toBe('conv-1')
  })

  it('does NOT emit done for end_type=1 alone', async () => {
    const events = await collect(parseDoubaoFrames(frame('SSE_REPLY_END', { end_type: 1, msg_finish_attr: { brief: 'x' } })))
    expect(events.some((e) => e.type === 'done')).toBe(false)
  })

  it('drops announcement broadcasts (Agent-TaskHead / disable_action_view / content_type 9999)', async () => {
    const raw =
      frame('STREAM_MSG_NOTIFY', {
        ext: { llm_intention_detail: 'Agent-TaskHead' },
        content: { content_block: [{ block_type: 10000, text_block: { text: 'announce-1' } }] },
      }) +
      frame('STREAM_MSG_NOTIFY', {
        ext: { disable_action_view: '1' },
        content: { content_block: [{ block_type: 10000, text_block: { text: 'announce-2' } }] },
      }) +
      frame('STREAM_MSG_NOTIFY', {
        content: { content_block: [{ block_type: 10000, content_type: 9999, text_block: { text: 'announce-3' } }] },
      }) +
      frame('STREAM_MSG_NOTIFY', {
        content: { content_block: [{ block_type: 10000, text_block: { text: 'real-answer' } }] },
      })
    const events = await collect(parseDoubaoFrames([raw]))
    const texts = events.filter((e) => e.type === 'text').map((e) => e.text)
    expect(texts).not.toContain('announce-1')
    expect(texts).not.toContain('announce-2')
    expect(texts).not.toContain('announce-3')
    expect(texts).toContain('real-answer')
  })

  it('accepts bare data: SSE and CHUNK_DELTA channel', async () => {
    const raw =
      'data: ' + JSON.stringify({ event: 'STREAM_CHUNK', ext: { finish_reason_chat: 'tool_calls', context_window_usage: { input: 10 } } }) + '\n\n' +
      'data: ' + JSON.stringify({ event: 'CHUNK_DELTA', text: 'delta-text' }) + '\n\n'
    const events = await collect(parseDoubaoFrames([raw]))
    expect(events.find((e) => e.type === 'usage')?.finishReason).toBe('tool_calls')
    expect(events.find((e) => e.type === 'text')?.text).toBe('delta-text')
  })

  it('classifies a streamed error event', async () => {
    const events = await collect(parseDoubaoFrames(frame('STREAM_ERROR', { error_code: 710022004, error_msg: 'rate limit' })))
    const error = events.find((e) => e.type === 'error')
    expect(error?.kind).toBe('risk_challenge')
  })

  it('dedupes tail overlap', () => {
    expect(dedupeOverlap('hello wor', 'world')).toBe('ld')
    expect(dedupeOverlap('abc', 'xyz')).toBe('xyz')
    expect(dedupeOverlap('', 'x')).toBe('x')
  })
})

describe('classifyUpstreamError', () => {
  it('maps the documented codes and HTTP statuses', () => {
    expect(classifyUpstreamError(200, 710022004)).toBe('risk_challenge')
    expect(classifyUpstreamError(200, 'shark_admin slide verify')).toBe('risk_challenge')
    expect(classifyUpstreamError(200, 710022002)).toBe('rate_limit')
    expect(classifyUpstreamError(429, 'rate limit')).toBe('rate_limit')
    expect(classifyUpstreamError(200, 710012000)).toBe('session_dead')
    expect(classifyUpstreamError(401, 'unauthorized')).toBe('session_dead')
    expect(classifyUpstreamError(200, 710020202)).toBe('client')
    expect(classifyUpstreamError(400, 'bad')).toBe('client')
    expect(classifyUpstreamError(503, 'oops')).toBe('server')
    expect(classifyUpstreamError(0, 'fetch failed')).toBe('transport')
    expect(classifyUpstreamError(200, '额度已用尽')).toBe('quota_exhausted')
    expect(classifyUpstreamError(200, 'content moderation blocked')).toBe('content_moderation')
  })
})

describe('parseModelMenu', () => {
  it('decodes menuConfV2.model_list.item_list with rates and capabilities', () => {
    const models = parseModelMenu({
      menuConfV2: {
        model_list: {
          item_list: [
            { id: 'pro', model_item_key: 'pro-key', name: 'Pro', credits: '0.65x', vision: true, context_window: 128000 },
            { id: 'auto', model_item_key: 'auto', name: 'Auto', credits: '免费' },
          ],
        },
      },
    })
    expect(models).toHaveLength(2)
    expect(models[0].creditMultiplier).toBe(0.65)
    expect(models[0].rateLabel).toBe('0.65x')
    expect(models[0].supportsImages).toBe(true)
    expect(models[1].creditMultiplier).toBe(0)
  })
})

describe('DoubaoUpstreamClient', () => {
  describe('ensureLaunchContext — per-account launch handshake', () => {
    function launchPayload(): Record<string, unknown> {
      return {
        data: {
          assistant_bot_id: 'LAUNCH_BOT',
          country: 'CN',
          config: {
            web_id: 'LAUNCH_WEB_ID',
            ttwid: 'LAUNCH_TTWID',
            ug_campaign_info: { campaign_group_code: 'LAUNCH_GROUP' },
          },
        },
      }
    }

    function launchResponse(payload: unknown): Response {
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    it('POSTs the launch handshake once and parses web_id/ttwid/assistant_bot_id/country/campaign_group_code', async () => {
      const fakeFetch = vi.fn(async () => launchResponse(launchPayload())) as unknown as typeof fetch
      const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
      const ctx = await client.ensureLaunchContext(webCredential())
      expect(ctx).toEqual({
        webId: 'LAUNCH_WEB_ID',
        ttwid: 'LAUNCH_TTWID',
        assistantBotId: 'LAUNCH_BOT',
        country: 'CN',
        campaignGroupCode: 'LAUNCH_GROUP',
      })
      expect(fakeFetch).toHaveBeenCalledTimes(1)
      const [url, init] = (fakeFetch as any).mock.calls[0]
      expect(String(url)).toContain('/alice/user/launch')
      expect(init.method).toBe('POST')
      expect(init.body).toBe('{}')
    })

    it('reuses the cached launch context for the same account within 10 minutes', async () => {
      const fakeFetch = vi.fn(async () => launchResponse(launchPayload())) as unknown as typeof fetch
      const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
      const first = webCredential()
      const second = { ...webCredential(), cookies: { ...first.cookies } }
      await client.ensureLaunchContext(first)
      await client.ensureLaunchContext(second)
      await client.ensureLaunchContext(first)
      expect(fakeFetch).toHaveBeenCalledTimes(1)
    })

    it('single-flights concurrent launches for the same account (3 calls → 1 POST)', async () => {
      const fakeFetch = vi.fn(async () => launchResponse(launchPayload())) as unknown as typeof fetch
      const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
      const results = await Promise.all([
        client.ensureLaunchContext(webCredential()),
        client.ensureLaunchContext(webCredential()),
        client.ensureLaunchContext(webCredential()),
      ])
      expect(fakeFetch).toHaveBeenCalledTimes(1)
      expect(results[0]).toEqual(results[1])
      expect(results[1]).toEqual(results[2])
    })

    it('degrades silently to {} when fetch throws or returns a non-2xx status', async () => {
      const throwing = new DoubaoUpstreamClient({
        fetchImpl: vi.fn(async () => { throw new Error('network down') }) as unknown as typeof fetch,
      })
      await expect(throwing.ensureLaunchContext(webCredential())).resolves.toEqual({})

      const failing = new DoubaoUpstreamClient({
        fetchImpl: vi.fn(async () => new Response('nope', { status: 500 })) as unknown as typeof fetch,
      })
      await expect(failing.ensureLaunchContext(desktopCredential())).resolves.toEqual({})
    })

    it('feeds launch values into buildRequestIdentity without fabricating fp', () => {
      const launchCtx = {
        webId: 'LAUNCH_WEB_ID',
        ttwid: 'LAUNCH_TTWID',
        assistantBotId: 'LAUNCH_BOT',
        country: 'CN',
        campaignGroupCode: 'LAUNCH_GROUP',
      }
      // A launch context only supplies the device triple when cookies/fingerprint
      // have none — cookies always win (spec §1 priority order).
      const bare = desktopCredential()
      bare.cookies = { sessionid: 'd', s_v_web_id: 'REAL_SV_WEB_ID' }
      const identity = buildRequestIdentity(bare, launchCtx)
      // fp stays the REAL cookie value — never fabricated from the launch id.
      expect(identity.query.fp).toBe('REAL_SV_WEB_ID')
      // Device triple + ttwid come from the fresh launch context.
      expect(identity.query.device_id).toBe('LAUNCH_WEB_ID')
      expect(identity.query.web_id).toBe('LAUNCH_WEB_ID')
      expect(identity.query.tea_uuid).toBe('LAUNCH_WEB_ID')
      expect(identity.query.ttwid).toBe('LAUNCH_TTWID')

      // A web credential with real cookies keeps its device_id over the launch.
      const withCookies = buildRequestIdentity(webCredential(), launchCtx)
      expect(withCookies.query.device_id).toBe('WEB_DEVICE')
      expect(withCookies.query.web_id).toBe('LAUNCH_WEB_ID')
      expect(withCookies.query.fp).toBe('REAL_SV_WEB_ID')
    })
  })

  it('fires Set-Cookie callback and streams events from an injected fetch', async () => {
    let seenUrl = ''
    const setCookies = vi.fn()
    const body =
      frame('STREAM_MSG_NOTIFY', { content: { content_block: [{ block_type: 10000, text_block: { text: 'ok' } }] } }) +
      frame('SSE_REPLY_END', { end_type: 3 })
    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      seenUrl = String(url)
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'set-cookie': 'sessionid=rotated' },
      })
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch, onSetCookies: setCookies })
    const events = await collect(
      client.chatStream(desktopCredential(), { messages: [{ role: 'user', content: 'hi' }] }),
    ) as any[]
    expect(seenUrl).toContain('aid=582478')
    expect(events.find((e) => e.type === 'text')?.text).toBe('ok')
    expect(events.some((e) => e.type === 'done')).toBe(true)
    expect(setCookies).toHaveBeenCalledWith('acc-desk', 'sessionid=rotated')
  })

  it('uses the full desktop identity URL even for a web credential (710022004 regression)', async () => {
    let seenUrl = ''
    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      seenUrl = String(url)
      return new Response(frame('SSE_REPLY_END', { end_type: 3 }), { status: 200 })
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    await collect(client.chatStream(webCredential(), { messages: [{ role: 'user', content: 'hi' }] }))
    expect(seenUrl).toContain('aid=582478')
    expect(seenUrl).toContain('device_id=WEB_DEVICE')
    expect(seenUrl).toContain('fp=REAL_SV_WEB_ID')
    expect(seenUrl).not.toContain('aid=497858')
  })

  it('fetchModels degrades instead of throwing on upstream failure', async () => {
    const fakeFetch = vi.fn(async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    const result = await client.fetchModels(desktopCredential())
    expect(result.models).toEqual([])
    expect(result.degraded).toContain('network down')
  })

  it('fetchCheckinDetail issues a read-only GET with group_code and cookie via injected fetch', async () => {
    const detailPayload = { data: { checked_in: true } }
    const fakeFetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      return new Response(JSON.stringify(detailPayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    const credential = desktopCredential()
    const result = await client.fetchCheckinDetail(credential, 'GROUP-42')

    expect(fakeFetch).toHaveBeenCalledTimes(1)
    const [url, init] = (fakeFetch as any).mock.calls[0]
    expect(String(url)).toContain('/alice/ug/campaign/v3/detail/')
    expect(String(url)).toContain('group_code=GROUP-42')
    expect(String(url)).toContain('aid=582478')
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    const headers = init.headers as Record<string, string>
    expect(headers.cookie).toBe(credential.cookieHeader)
    expect(result).toEqual(detailPayload)
  })
})

// ---------------------------------------------------------------------------
// buildChatBody — 710020202 / common invalid param regression
// ---------------------------------------------------------------------------

describe('DoubaoUpstreamClient.buildChatBody — required fields, folding, truncation, model key', () => {
  const client = new DoubaoUpstreamClient()
  const textOf = (index: number, body: Record<string, any>): string =>
    body.messages[index].content_block[0].content.text_block.text

  it('lets a launch context override client_meta.bot_id, defaulting to DOUBAO_BOT_ID', () => {
    const request = { messages: [{ role: 'user' as const, content: 'hi' }] }
    const overridden = client.buildChatBody(request, { assistantBotId: 'LAUNCH_BOT' }) as Record<string, any>
    expect(overridden.client_meta.bot_id).toBe('LAUNCH_BOT')
    const fallback = client.buildChatBody(request) as Record<string, any>
    expect(fallback.client_meta.bot_id).toBe(DOUBAO_BOT_ID)
  })

  it('emits every required field with safe placeholders (no conversation_id "0", valid last index)', () => {
    const body = client.buildChatBody({ messages: [{ role: 'user', content: 'hi' }] }) as Record<string, any>
    expect(body.client_meta.bot_id).toBe(DOUBAO_BOT_ID)
    expect(body.client_meta.conversation_id).toBe('')
    expect(body.client_meta.last_section_id).toBe('')
    expect(body.client_meta.last_message_index).toBe(null)
    expect(body.client_meta.local_conversation_id).toMatch(/^local_\d+$/)
    expect(body.option.need_create_conversation).toBe(true)
    expect(body.option.conversation_init_option).toEqual({ need_ack_conversation: true })
    expect(body.option.sse_recv_event_options).toEqual({ support_chunk_delta: true })
    expect(body.option.support_lazy_fetch_stream).toBe(true)
    expect(body.option.recovery_option).toEqual({
      is_recovery: false,
      req_create_time_sec: Math.floor(body.option.create_time_ms / 1000),
    })
    expect(body.option.scene_type).toBe(0)
    expect(body.user_context).toEqual([])
    expect(body.ext.is_finish).toBe('1')
    // Exactly one user turn, with the section index on the final user message.
    expect(body.messages).toHaveLength(1)
    expect(body.messages[0].message_status).toBe(0)
    expect(body.messages[0].index_in_section).toBe(0)
    expect(textOf(0, body)).toBe('hi')
  })

  it('folds system, tools and tool results into user turns; renders assistant tool calls', () => {
    const body = client.buildChatBody({
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'what is 2+2?' },
        { role: 'tool', content: '4', name: 'calc' },
        { role: 'assistant', content: '', tool_calls: [{ function: { name: 'calc', arguments: '{"x":1}' } }] },
      ],
      tools: [{ type: 'function', function: { name: 'calc', description: 'math' } }],
    }) as Record<string, any>
    // No native system/tool roles reach the wire — only user(0)/assistant(1).
    expect(body.messages.every((m: any) => m.message_status === 0 || m.message_status === 1)).toBe(true)
    const flattened = body.messages.map((_: any, i: number) => textOf(i, body)).join('\n')
    expect(flattened).toContain('【系统设定】')
    expect(flattened).toContain('Be terse.')
    expect(flattened).toContain('calc')
    expect(flattened).toContain('【工具执行结果】')
    expect(flattened).toContain('[calc] 4')
    expect(flattened).toContain('<<<DSH_TOOL_CALL>>>')
    // A/B verified: agent_mode 2 is the channel that actually emits tool_calls
    // JSON; agent_mode 1 degrades Doubao into a plain web-chat persona.
    expect(body.option.agent_mode).toBe(2)
    expect(body.ext.agent_mode).toBe('2')
    expect(body.option.need_deep_think).toBe(0)
    expect(flattened).toContain('nextOffset')
    expect(flattened).toContain('不要中途停下来反问用户')
  })

  it('pins a full tool-name catalogue at the end of the last user message', () => {
    const tools = [
      { type: 'function', function: { name: 'read_file', description: 'read' } },
      { type: 'function', function: { name: 'write_file', description: 'write' } },
      { type: 'function', name: 'purge_status', description: 'late tool' },
    ]
    const body = client.buildChatBody({
      messages: [
        { role: 'system', content: 'rules' },
        { role: 'user', content: 'do the task' },
      ],
      tools,
    }) as Record<string, any>
    const text = textOf(0, body)
    const anchorAt = text.lastIndexOf('[提示：')
    const catalogueAt = text.lastIndexOf('当前可用工具名：')
    expect(anchorAt).toBeGreaterThan(-1)
    expect(catalogueAt).toBeGreaterThan(anchorAt)
    expect(text).toContain('[read_file, write_file, purge_status]')
    // The catalogue sits at the very tail, right before the closing bracket.
    expect(text.slice(catalogueAt)).toContain('purge_status]')
  })

  it('honors an explicit agentMode: 2 override even with tools', () => {
    const body = client.buildChatBody({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'calc', description: 'math' } }],
      agentMode: 2,
    }) as Record<string, any>
    expect(body.option.agent_mode).toBe(2)
    expect(body.ext.agent_mode).toBe('2')
  })

  it('maps a concrete model item key, conversation mode and window into every key slot', () => {
    const body = client.buildChatBody({
      messages: [{ role: 'user', content: 'hi' }],
      model: {
        id: 'seed-2-2-preview',
        modelItemKey: 'seed-2-2-preview-key',
        conversationMode: 'chat',
        modeId: '7',
        contextWindow: 300000,
      },
      reasoningEffort: 'low',
      maxTokens: 999999,
    }) as Record<string, any>
    expect(body.option.conversation_init_ext.model_item_key).toBe('seed-2-2-preview-key')
    expect(body.option.model_config.model_item_key).toBe('seed-2-2-preview-key')
    expect(body.option.aggregate_params.model_item_key).toBe('seed-2-2-preview-key')
    expect(body.option.conversation_init_ext.mode_id).toBe('7')
    expect(body.option.aggregate_params.mode_id).toBe('7')
    expect(body.option.conversation_mode).toBe(DOUBAO_CONVERSATION_MODE.chat)
    expect(body.option.model_config.model_extra_params.memory_profile).toBe('300k_230')
    expect(body.option.model_config.model_extra_params.total_window_size).toBe('300000')
    expect(body.option.max_tokens).toBe(32768)
  })

  it('keeps the JSON body under 256 KiB by dropping old turns', () => {
    const history = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `turn-${i}-`.repeat(4000),
    })) as any
    const body = client.buildChatBody({
      messages: [{ role: 'system', content: 'S'.repeat(20000) }, ...history],
    }) as Record<string, any>
    const bytes = new TextEncoder().encode(JSON.stringify(body)).length
    expect(bytes).toBeLessThanOrEqual(DOUBAO_CHAT_BODY_LIMIT_BYTES)
    // Newest turn survives; older turns were dropped.
    expect(JSON.stringify(body)).toContain('turn-39-')
  })

  it('extracts leading chunk from nested block.content.text_block.text before CHUNK_DELTA', async () => {
    const raw = [
      'id: 1',
      'event: STREAM_CHUNK',
      'data: {"patch_op":[{"patch_object":1,"patch_type":2,"patch_value":{"content_block":[{"block_id":"b1","block_type":10000,"content":{"text_block":{"text":"{\\"content\\"","icon_url":""}}}]}}]}',
      '',
      'id: 2',
      'event: CHUNK_DELTA',
      'data: {"text":":\\"\\",\\"tool_calls\\":[{\\"name\\":\\"glob\\",\\"arguments\\":{\\"pattern\\":\\"*\\"}}]}"}',
      '',
      'id: 3',
      'event: SSE_REPLY_END',
      'data: {"end_type":3}',
      '',
    ].join('\n')
    const stream = {
      async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode(raw)
      },
    }
    let out = ''
    for await (const ev of parseDoubaoFrames(stream)) {
      if (ev.type === 'text') out += ev.text
    }
    expect(out).toBe('{"content":"","tool_calls":[{"name":"glob","arguments":{"pattern":"*"}}]}')
  })

  it('folds a multi-turn history into ONE messages[0] that still contains the latest question', () => {
    const body = client.buildChatBody({
      messages: [
        { role: 'system', content: 'sys-rules' },
        { role: 'user', content: 'first-question' },
        { role: 'assistant', content: 'first-answer' },
        { role: 'user', content: 'latest-question' },
      ],
    }) as Record<string, any>
    expect(body.messages).toHaveLength(1)
    const text = textOf(0, body)
    expect(text).toContain('sys-rules')
    expect(text).toContain('first-question')
    expect(text).toContain('first-answer')
    expect(text).toContain('latest-question')
    expect(text.indexOf('latest-question')).toBeGreaterThan(text.indexOf('first-answer'))
  })

  it('keeps a 200,000-Chinese-character prompt intact instead of trimming it', () => {
    const huge = '中'.repeat(200_000)
    const body = client.buildChatBody({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: huge },
      ],
    }) as Record<string, any>
    expect(body.messages).toHaveLength(1)
    expect(textOf(0, body)).toContain(huge)
  })

  it('allows exactly 262,144 characters and rejects anything longer with 400 prompt_too_long', () => {
    const atLimit = 'a'.repeat(DOUBAO_MAX_CHARS)
    expect(() => client.buildChatBody({
      messages: [{ role: 'user', content: atLimit }],
    })).not.toThrow()

    let thrown: unknown
    try {
      client.buildChatBody({
        messages: [{ role: 'user', content: `${atLimit}超` }],
      })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({ status: 400, code: 'prompt_too_long' })
    expect((thrown as Error).message).toContain('262144')
  })
})

describe('parseDoubaoFrames — token usage', () => {
  it('parses promptTokens/completionTokens/totalTokens from ext.context_window_usage', async () => {
    const raw = frame('STREAM_CHUNK', {
      ext: {
        finish_reason_chat: 'stop',
        context_window_usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      },
    })
    const events = await collect(parseDoubaoFrames([raw]))
    const usage = events.find((e) => e.type === 'usage')
    expect(usage).toBeDefined()
    expect(usage.promptTokens).toBe(100)
    expect(usage.completionTokens).toBe(20)
    expect(usage.totalTokens).toBe(120)
    expect(usage.finishReason).toBe('stop')
  })

  it('parses promptTokens from a patch_object=50 usage patch', async () => {
    const raw = frame('STREAM_CHUNK', {
      patch_op: [{
        patch_object: 50,
        patch_type: 2,
        patch_value: {
          context_window_usage: {
            prompt_tokens: 1234,
            completion_tokens: 56,
            total_tokens: 1290,
            prompt_tokens_details: { cached_tokens: 100 },
          },
        },
      }],
    })
    const events = await collect(parseDoubaoFrames([raw]))
    const usage = events.find((e) => e.type === 'usage')
    expect(usage).toBeDefined()
    expect(usage.promptTokens).toBe(1234)
    expect(usage.completionTokens).toBe(56)
    expect(usage.totalTokens).toBe(1290)
    expect(usage.cachedTokens).toBe(100)
  })
})

describe('DoubaoUpstreamClient — 10052 vision block & per-account handshake queue (I1-A)', () => {
  const client = new DoubaoUpstreamClient()

  it('places block_type 10052 before 10000 with nested content.attachment_block.attachments', () => {
    const attachment = {
      type: 'image' as const,
      identifier: 'img-1',
      image: { uri: 'tos-cn-i-xxx/sample.png', width: 800, height: 600, format: 'png' },
      upload_status: 2 as const,
    }
    const body = client.buildChatBody({
      messages: [{ role: 'user', content: 'describe this image' }],
      attachments: [attachment],
    }) as Record<string, any>
    const blocks = body.messages[0].content_block
    expect(blocks).toHaveLength(2)
    expect(blocks[0].block_type).toBe(10052)
    expect(blocks[0].content).toEqual({
      attachment_block: { attachments: [attachment] },
      pc_event_block: '',
    })
    expect(blocks[0]).not.toHaveProperty('attachment_block')
    expect(blocks[0].parent_id).toBe('')
    expect(blocks[0].meta_info).toEqual([])
    expect(blocks[0].extra_info).toEqual({})
    expect(blocks[0].append_fields).toEqual([])
    expect(blocks[1].block_type).toBe(10000)
    expect(blocks[1].content.text_block.text).toBe('describe this image')
  })

  it('fills default vision instruction when attachments exist and text is blank', () => {
    const attachment = {
      type: 'image' as const,
      identifier: 'img-2',
      image: { uri: 'tos-cn-i-xxx/blank.jpg', width: 400, height: 300, format: 'jpeg' },
      upload_status: 2 as const,
    }
    const body = client.buildChatBody({
      messages: [{ role: 'user', content: '   ' }],
      attachments: [attachment],
    }) as Record<string, any>
    const blocks = body.messages[0].content_block
    expect(blocks).toHaveLength(2)
    expect(blocks[0].block_type).toBe(10052)
    expect(blocks[1].block_type).toBe(10000)
    expect(blocks[1].content.text_block.text).toBe('请看这张图片并说明内容。')
  })

  it('serializes same-account handshakes while allowing concurrent stream reading', async () => {
    const encoder = new TextEncoder()
    let activeHandshakes = 0
    let maxConcurrentHandshakes = 0
    let completionCalls = 0

    let resolveFirstHandshake!: () => void
    const firstHandshakeGate = new Promise<void>((r) => { resolveFirstHandshake = r })
    let notifyFirstEntered!: () => void
    const firstEntered = new Promise<void>((r) => { notifyFirstEntered = r })
    let notifySecondEntered!: () => void
    const secondEntered = new Promise<void>((r) => { notifySecondEntered = r })

    const controllers: ReadableStreamDefaultController<Uint8Array>[] = []

    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('/alice/user/launch')) {
        return new Response(JSON.stringify({ data: { config: {} } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      completionCalls += 1
      const callIndex = completionCalls
      activeHandshakes += 1
      maxConcurrentHandshakes = Math.max(maxConcurrentHandshakes, activeHandshakes)
      try {
        if (callIndex === 1) {
          notifyFirstEntered()
          await firstHandshakeGate
        } else if (callIndex === 2) {
          notifySecondEntered()
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller)
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      } finally {
        activeHandshakes -= 1
      }
    }) as unknown as typeof fetch

    const queuedClient = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    const cred = desktopCredential()

    const p1 = collect(queuedClient.chatStream(cred, { messages: [{ role: 'user', content: 'first' }] }))
    const p2 = collect(queuedClient.chatStream(cred, { messages: [{ role: 'user', content: 'second' }] }))

    await firstEntered
    await new Promise((r) => setTimeout(r, 20))
    // Second request must still be waiting on the handshake lock while first handshake is pending.
    expect(completionCalls).toBe(1)
    expect(maxConcurrentHandshakes).toBe(1)

    // Release first handshake headers; its stream stays open.
    resolveFirstHandshake()
    await secondEntered
    expect(completionCalls).toBe(2)
    expect(maxConcurrentHandshakes).toBe(1)

    // Stream 2 can finish completely while Stream 1 is still open (proving read phase is concurrent).
    controllers[1].enqueue(encoder.encode(
      frame('STREAM_MSG_NOTIFY', { content: { content_block: [{ block_type: 10000, text_block: { text: 'ans-2' } }] } }) +
      frame('SSE_REPLY_END', { end_type: 3 }),
    ))
    controllers[1].close()
    const events2 = await p2
    expect(events2.find((e) => e.type === 'text')?.text).toBe('ans-2')

    // Now finish Stream 1.
    controllers[0].enqueue(encoder.encode(
      frame('STREAM_MSG_NOTIFY', { content: { content_block: [{ block_type: 10000, text_block: { text: 'ans-1' } }] } }) +
      frame('SSE_REPLY_END', { end_type: 3 }),
    ))
    controllers[0].close()
    const events1 = await p1
    expect(events1.find((e) => e.type === 'text')?.text).toBe('ans-1')
  })

  it('does not wedge the per-account handshake queue when an earlier request fails', async () => {
    let completionCalls = 0
    const fakeFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url)
      if (u.includes('/alice/user/launch')) {
        return new Response(JSON.stringify({ data: { config: {} } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      completionCalls += 1
      if (completionCalls === 1) {
        throw new Error('simulated handshake failure')
      }
      return new Response(
        frame('STREAM_MSG_NOTIFY', { content: { content_block: [{ block_type: 10000, text_block: { text: 'recovered' } }] } }) +
        frame('SSE_REPLY_END', { end_type: 3 }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch

    const queuedClient = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    const cred = desktopCredential()

    const [firstEvents, secondEvents] = await Promise.all([
      collect(queuedClient.chatStream(cred, { messages: [{ role: 'user', content: 'fail' }] })),
      collect(queuedClient.chatStream(cred, { messages: [{ role: 'user', content: 'succeed' }] })),
    ])
    expect(firstEvents.some((e) => e.type === 'error')).toBe(true)
    expect(secondEvents.find((e) => e.type === 'text')?.text).toBe('recovered')
  })
})
