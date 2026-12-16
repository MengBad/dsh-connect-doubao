/**
 * Host-level regression for `POST /auth/cookie`: the production `importCookie`
 * wiring must verify the pasted cookie against the passport profile, seal the
 * verified identity, switch the active account, and return only sanitized data.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { apply, createInMemoryCipher, doubaoAccountId } from '../src/index'
import { DOUBAO_WRITE_HEADER } from '../src/constants'
import { DOUBAO_AUTH_COOKIE_PATH } from '../src/client/contract'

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
  const liveConfig: Record<string, any> = {
    enabled: true, accountId: '', lastCatalog: [], enabledModelIds: [], imageModelIds: [],
    imageSelectionExplicit: false, offModelIds: [], contextBudgets: {}, defaultThinkingEfforts: {},
    pool: { enabled: false, memberAccountIds: [] }, imageToolEnabled: false,
    webSearch: { enabled: false }, trustedHosts: [], localProxy: { enabled: false },
    autoRefreshMultipliers: false, ...settingsDoc,
  }
  apply(ctx, liveConfig)
  injectors.settings?.({ settings: settingsService })
  injectors.webServer?.({
    webServer: { register: (entry: RouteEntry) => { routes.push(entry); return () => {} } },
    effect: ctx.effect,
  })
  const store = ctx.__doubaoStore
  store.cipher = createInMemoryCipher()
  return { routes, settingsService, store, liveConfig }
}

async function postCookie(routes: RouteEntry[], body: Record<string, unknown>) {
  const route = routes.find((r) => r.path === DOUBAO_AUTH_COOKIE_PATH)
  if (!route) throw new Error('auth/cookie route not registered')
  const payload = Buffer.from(JSON.stringify(body))
  let sent = false
  const req: any = {
    method: 'POST', url: DOUBAO_AUTH_COOKIE_PATH,
    headers: {
      host: '127.0.0.1:53763', 'content-type': 'application/json',
      [DOUBAO_WRITE_HEADER]: '1',
    },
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

const homes: string[] = []
async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'doubao-cookie-route-'))
  homes.push(home)
  process.env.DSH_HOME = home
  return home
}

afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.DSH_HOME
  for (const dir of homes.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('POST /auth/cookie — production importCookie wiring', () => {
  it('verifies via passport, saves the profile identity, activates it and leaks no cookie', async () => {
    await tempHome()
    const profileCookies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? input)
      if (url.includes('/passport/account/info/v2/')) {
        profileCookies.push(String(init?.headers?.cookie ?? ''))
        return new Response(JSON.stringify({ data: { user_id_str: 'uid-imported', name: '导入昵称' } }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })

    const h = harness({})
    const raw = 'Cookie: sessionid=SECRET-SID-VALUE; uid_tt=stale-copied-uid; sid_guard=guard%7C1700000000%7C86400\r\n'
    const answer = await postCookie(h.routes, { cookie: raw })
    const accountId = doubaoAccountId('uid-imported')

    expect(answer.status, answer.text).toBe(200)
    expect(answer.body).toEqual({ ok: true, accountId, nickname: '导入昵称' })
    for (const forbidden of ['SECRET-SID-VALUE', 'stale-copied-uid', 'cookieHeader', 'sessionid', 'sid_guard']) {
      expect(answer.text, forbidden).not.toContain(forbidden)
    }
    // The pasted cookie really reached the profile endpoint; uid comes from
    // the verified server response, not from the untrusted uid_tt field.
    expect(profileCookies).toHaveLength(1)
    expect(profileCookies[0]).toContain('sessionid=SECRET-SID-VALUE')
    const saved = await h.store.resolve()
    expect(saved.uid).toBe('uid-imported')
    expect(saved.accountId).toBe(accountId)
    expect(saved.cookieHeader).toContain('sessionid=SECRET-SID-VALUE')
    expect(h.settingsService.update).toHaveBeenCalledWith('dsh-connect-doubao', { accountId }, 1)
    const accounts = await h.store.accounts()
    expect(accounts).toEqual([expect.objectContaining({
      accountId, uid: 'uid-imported', nickname: '导入昵称', active: true, expiresAtMs: (1700000000 + 86400) * 1000,
    })])
  })

  it('rejects an expired cookie instead of falling back to its pasted uid_tt', async () => {
    await tempHome()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? input)
      if (url.includes('/passport/account/info/v2/')) return new Response('expired', { status: 401 })
      return new Response('{}', { status: 404 })
    })

    const h = harness({})
    const answer = await postCookie(h.routes, { cookie: 'sessionid=SECRET-SID-VALUE; uid_tt=stale-copied-uid' })

    expect(answer.status).toBe(400)
    expect(answer.body.ok).toBe(false)
    expect(answer.body.error).toContain('Cookie 无效或已过期')
    expect(answer.text).not.toContain('SECRET-SID-VALUE')
    expect(answer.text).not.toContain('stale-copied-uid')
    expect(h.settingsService.update).not.toHaveBeenCalled()
    expect(await h.store.accounts()).toEqual([])
  })

  it('rejects a 200 profile without uid instead of trusting the pasted uid_tt', async () => {
    await tempHome()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? input)
      if (url.includes('/passport/account/info/v2/')) {
        return new Response(JSON.stringify({ data: { name: 'no uid here' } }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    })

    const h = harness({})
    const answer = await postCookie(h.routes, { cookie: 'sessionid=SECRET-SID-VALUE; uid_tt=stale-copied-uid' })

    expect(answer.status).toBe(400)
    expect(answer.body.ok).toBe(false)
    expect(h.settingsService.update).not.toHaveBeenCalled()
    expect(await h.store.accounts()).toEqual([])
  })
})
