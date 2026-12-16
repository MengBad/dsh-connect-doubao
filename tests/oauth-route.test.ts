/**
 * End-to-end check of the host's `POST /oauth?action=poll` branch: a completed
 * QR sign-in must be sealed into the vault, become the selected account, and
 * come back only as a sanitized summary — never as cookie material.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { apply, createInMemoryCipher, doubaoAccountId, sessions } from '../src/index'
import { DOUBAO_OAUTH_PATH, DOUBAO_POOL_PATH, DOUBAO_USAGE_PATH, DOUBAO_WRITE_HEADER } from '../src/constants'

interface RouteEntry {
  path: string
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

const fakeRuntime = {
  createProvider: (input: any) => ({ ...input, id: input.id, models: input.models ?? [] }),
  openAICompletionsApi: () => ({ stream: async function* () {} }),
  PiAiAdapter: class { constructor(_options: any) {} },
}

function harness(settingsDoc: Record<string, unknown>) {
  const routes: RouteEntry[] = []
  const injectors: Record<string, (child: any) => void> = {}
  const settingsService = {
    configure: vi.fn(() => () => {}),
    describe: vi.fn(() => [{ ns: 'dsh-connect-doubao', revision: 1, value: settingsDoc, user: settingsDoc }]),
    // Mirror the host settings service: persisted updates land in the live doc.
    update: vi.fn(async (_ns: string, patch: Record<string, unknown>) => { Object.assign(settingsDoc, patch) }),
  }
  const ctx: any = {
    __piAiRuntime: fakeRuntime,
    fiber: { entry: { options: { id: 'dsh-connect-doubao' } } },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    llm: {
      registerAdapter: vi.fn(() => ({ replace: vi.fn() })),
      registerConfigurableProviders: vi.fn(() => ({ replace: vi.fn() })),
      registerModelDiscovery: vi.fn(),
    },
    get: (svc: string) => svc === 'settings' ? settingsService : undefined,
    effect: (fn: () => any) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    inject: (deps: string[], fn: (child: any) => void) => { for (const dep of deps) injectors[dep] = fn },
    on: vi.fn(),
  }
  const liveConfig: Record<string, any> = { enabled: true, accountId: '', lastCatalog: [], enabledModelIds: [], imageModelIds: [], imageSelectionExplicit: false, offModelIds: [], contextBudgets: {}, defaultThinkingEfforts: {}, pool: { enabled: false, memberAccountIds: [] }, imageToolEnabled: false, webSearch: { enabled: false }, trustedHosts: [], localProxy: { enabled: false }, autoRefreshMultipliers: false, ...settingsDoc }
  apply(ctx, liveConfig)
  injectors.settings?.({ settings: settingsService })
  injectors.webServer?.({
    webServer: { register: (entry: RouteEntry) => { routes.push(entry); return () => {} } },
    effect: ctx.effect,
  })
  // The host exposes its credential store as a test seam; swap the Windows DPAPI
  // cipher for the reversible in-memory one so no powershell.exe is spawned.
  const store = ctx.__doubaoStore
  if (store) store.cipher = createInMemoryCipher()
  return { routes, settingsService, store, liveConfig }
}

async function post(routes: RouteEntry[], url: string, body: Record<string, unknown>): Promise<{ status: number; body: any; text: string }> {
  const route = routes.find((r) => r.path === url.split('?')[0])
  if (!route) throw new Error(`no route for ${url}`)
  const payload = Buffer.from(JSON.stringify(body))
  let sent = false
  const req: any = {
    method: 'POST', url,
    headers: { host: '127.0.0.1:53763', 'content-type': 'application/json', [DOUBAO_WRITE_HEADER]: '1' },
    socket: { localAddress: '127.0.0.1' },
    on(event: string, cb: (...a: any[]) => void) {
      if (event === 'data' && !sent) { sent = true; setTimeout(() => cb(payload), 0) }
      if (event === 'end') setTimeout(cb, 1)
    },
    removeAllListeners() {}, pause() {},
  }
  const state: { status?: number; text?: string } = {}
  const res: any = {
    writeHead: (status: number) => { state.status = status },
    end: (chunk: string) => { state.text = String(chunk ?? '') },
    writable: true,
  }
  await route.handler(req, res)
  let parsed: any
  try { parsed = JSON.parse(state.text ?? '') } catch { parsed = state.text }
  return { status: state.status ?? 0, body: parsed, text: state.text ?? '' }
}

async function get(routes: RouteEntry[], url: string): Promise<{ status: number; body: any; text: string }> {
  const route = routes.find((r) => r.path === url.split('?')[0])
  if (!route) throw new Error(`no route for ${url}`)
  const req: any = { method: 'GET', url, headers: { host: '127.0.0.1:53763' }, socket: { localAddress: '127.0.0.1' } }
  const state: { status?: number; text?: string } = {}
  const res: any = {
    writeHead: (status: number) => { state.status = status },
    end: (chunk: string) => { state.text = String(chunk ?? '') },
    writable: true,
  }
  await route.handler(req, res)
  return { status: state.status ?? 0, body: JSON.parse(state.text ?? 'null'), text: state.text ?? '' }
}

const homes: string[] = []
const logins: string[] = []
afterEach(async () => {
  for (const id of logins.splice(0)) sessions.delete(id)
  delete process.env.DSH_HOME
  for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('POST /oauth poll completion', () => {
  it('saves the credential, makes it active, and returns only a sanitized summary', async () => {
    // Stub only the read-only profile / catalog lookups this branch performs
    // after sign-in; no network is touched and no chat is sent.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? input)
      if (url.includes('/passport/account/info/v2/')) {
        return new Response(JSON.stringify({ data: { user_id_str: 'uid-new', screen_name: '测试昵称', name: '测试昵称' } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/alice/commerce/sale/subscription/quota/summary/')) {
        return new Response(JSON.stringify({ data: { current_subscription: { display: { product_name: '个人订阅', short_name: '免费体验' } }, member_info: { hasActiveSubscription: false }, incentive_quota_section: { window_limit_groups: [{ window_limits: [{ window_type: 3, total_amount: '1,200', used_amount: '0', end_time: 1799716354397 }] }] } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/alice/slot/action_bar_v3/brief_list')) {
        return new Response(JSON.stringify({ code: 710010202, msg: '系统错误', message: 'common invalid param', data: null }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('www.doubao.com/chat/')) {
        const leaf = [{ model_item_key: '9', name: '自动', default_mode: '3', conversation_mode_list: ['office'], model_extra_params: { total_window_size: '256000' }, tag_list: [{ text: '小额免费' }], reasoning_effort_config: { default_level: 5, option_list: [{ level: 3 }, { level: 4 }, { level: 5 }] } }]
        const v2 = { model_list: { item_list: leaf } }
        const conf = { menu_conf_v2: v2 }
        const entry = { active_switch_conf: conf }
        const raw = { code: 0, data: { entry_list: [entry] } }
        const brief = { rawResponse: raw }
        const menu = { loaderData: { chat_layout: { chat_layout: { actionBarBriefList: brief } } } }
        return new Response(`<script>window._ROUTER_DATA = ${JSON.stringify(menu)};</script>`, { status: 200, headers: { 'content-type': 'text/html' } })
      }
      return new Response('{}', { status: 404 })
    })
    try {
    const home = await mkdtemp(join(tmpdir(), 'doubao-oauth-route-'))
    homes.push(home)
    process.env.DSH_HOME = home
    const oldId = doubaoAccountId('old-uid')
    const settingsDoc: Record<string, unknown> = { accountId: oldId }
    const h = harness(settingsDoc)

    const uid = 'uid-new'
    const accountId = doubaoAccountId(uid)
    const loginId = 'dbo_route_test'
    logins.push(loginId)
    sessions.set(loginId, {
      loginId, deadlineMs: Date.now() + 60_000, done: true, cancelled: false,
      credential: {
        accountId, uid, source: 'web',
        cookies: { sessionid: 'SECRET-SID-VALUE', sessionid_ss: 'SECRET-SS', sid_tt: 'SECRET-TT', uid_tt: uid, sid_guard: 'guard%7C1700000000%7C86400' },
        cookieHeader: 'sessionid=SECRET-SID-VALUE; sessionid_ss=SECRET-SS; sid_tt=SECRET-TT; uid_tt=uid-new',
        issuedAtMs: Date.now(), provenance: 'oauth-qr-browser',
        fingerprint: { userAgent: 'UA-Real', referer: 'https://www.doubao.com/chat/', query: { aid: '497858' } },
      },
    })

    const answer = await post(h.routes, `${DOUBAO_OAUTH_PATH}?action=poll&loginId=${loginId}`, { loginId })
    expect(answer.status, answer.text).toBe(200)
    expect(answer.body).toMatchObject({ done: true, status: 'done', accountId })
    expect(answer.body.account).toMatchObject({ accountId, uid, source: 'web', active: true })
    // No cookie/token material may cross the HTTP boundary.
    for (const forbidden of ['SECRET-SID-VALUE', 'SECRET-SS', 'SECRET-TT', 'cookieHeader', 'cookies', 'fingerprint', 'sessionid']) {
      expect(answer.text, forbidden).not.toContain(forbidden)
    }

    // The account is now the selected/active one, and the choice was persisted.
    expect(h.settingsService.update).toHaveBeenCalledWith('dsh-connect-doubao', { accountId }, 1)
    // The host commits the persisted settings into the live volatile config.
    Object.assign(h.liveConfig, settingsDoc)
    const pool = await get(h.routes, `${DOUBAO_POOL_PATH}?action=state`)
    expect(pool.status).toBe(200)
    expect(pool.body.activeAccountId).toBe(accountId)
    expect(pool.body.accounts.find((a: any) => a.accountId === accountId)?.active).toBe(true)
    const usage = await get(h.routes, `${DOUBAO_USAGE_PATH}?detail=fast`)
    expect(usage.status).toBe(200)
    expect(usage.body.activeAccountId).toBe(accountId)
    expect(usage.text).not.toContain('SECRET-SID-VALUE')
    // Nickname + percent-encoded sid_guard expiry were pulled and persisted.
    expect(answer.body.account.nickname).toBe('测试昵称')
    expect(answer.body.account.expiresAtMs).toBe((1700000000 + 86400) * 1000)
    // The live catalog (from GET /chat/ _ROUTER_DATA) is usable immediately.
    // refreshCatalogOnce now uses unionBaseline: the live roster wins and the
    // static fallback baseline is retained rather than replaced wholesale.
    const liveModel = usage.body.models.find((m: any) => m.id === '9')
    expect(liveModel).toBeDefined()
    expect(liveModel).toMatchObject({ name: '自动', modelItemKey: '9', creditMultiplier: 0, contextWindow: 256000 })
    // Quota was normalized from the real payload shape.
    expect(usage.body.planName).toBe('个人订阅')
    expect(usage.body.windows[0]).toMatchObject({ windowType: 'monthly', total: 1200, used: 0, remainingPercent: 100, unlimited: false })
    // The refreshed roster was persisted as lastCatalog.
    expect(h.settingsService.update).toHaveBeenCalledWith('dsh-connect-doubao', expect.objectContaining({ lastCatalog: expect.any(Array) }), expect.anything())
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('serves quota on fast reads, caches it, and forces a refetch on refresh=1', async () => {
    const home = await mkdtemp(join(tmpdir(), 'doubao-usage-route-'))
    homes.push(home)
    process.env.DSH_HOME = home
    const calls: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? input)
      calls.push(url)
      if (url.includes('/alice/commerce/sale/subscription/quota/summary/')) {
        return new Response(JSON.stringify({ data: { current_subscription: { display: { product_name: '个人订阅' } }, member_info: { hasActiveSubscription: false }, incentive_quota_section: { window_limit_groups: [{ window_limits: [{ window_type: 3, total_amount: '1,200', used_amount: '300', end_time: 1799716354397 }] }] } } }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })
    try {
      const uid = 'uid-usage'
      const accountId = doubaoAccountId(uid)
      const settingsDoc: Record<string, unknown> = { accountId }
      const h = harness(settingsDoc)
      await h.store.saveCredential({
        accountId, uid, source: 'web',
        cookies: { sessionid: 's', sessionid_ss: 'ss', sid_tt: 'tt', uid_tt: uid, sid_guard: 'g%7C1700000000%7C86400' },
        cookieHeader: 'sessionid=s; sessionid_ss=ss; sid_tt=tt; uid_tt=uid',
        issuedAtMs: Date.now(), provenance: 'oauth-qr-browser',
      })
      const first = await get(h.routes, `${DOUBAO_USAGE_PATH}?detail=fast`)
      expect(first.status).toBe(200)
      expect(first.body.planName).toBe('个人订阅')
      expect(first.body.windows[0]).toMatchObject({ total: 1200, used: 300, remainingPercent: 75 })
      expect(calls.filter((u) => u.includes('/quota/summary/'))).toHaveLength(1)
      // Second fast read is served from the 5-minute cache.
      await get(h.routes, `${DOUBAO_USAGE_PATH}?detail=fast`)
      expect(calls.filter((u) => u.includes('/quota/summary/'))).toHaveLength(1)
      // refresh=1 forces a fresh upstream read even within the TTL.
      const forced = await get(h.routes, `${DOUBAO_USAGE_PATH}?detail=full&refresh=1`)
      expect(forced.status).toBe(200)
      expect(calls.filter((u) => u.includes('/quota/summary/'))).toHaveLength(2)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
