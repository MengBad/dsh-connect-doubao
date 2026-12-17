import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  registerDoubaoStatusRoutes,
  safeMessage,
  hostMatchesListener,
  originIsLoopback,
  readJsonBodyCapped,
  WRITABLE_FIELDS,
  JsonBodyTooLargeError,
  json,
  jsonPrivate,
  type DoubaoStatusContext,
  type DoubaoStatusDeps,
  type DoubaoWebServer,
} from '../src/status-routes'
import {
  DOUBAO_WRITE_HEADER,
  DOUBAO_USAGE_PATH,
  DOUBAO_ACCOUNT_CREDITS_PATH,
  DOUBAO_ACCOUNTS_REFRESH_PATH,
  DOUBAO_MODELS_REFRESH_PATH,
  DOUBAO_MULTIPLIERS_REFRESH_PATH,
  DOUBAO_PROBE_PATH,
  DOUBAO_TPS_PATH,
  DOUBAO_POOL_PATH,
  DOUBAO_SAVE_PATH,
  DOUBAO_OAUTH_PATH,
  DOUBAO_TRANSFER_PATH,
} from '../src/constants'
import { DOUBAO_CHECKIN_LAUNCH_PATH } from '../src/status-routes'
import { DOUBAO_AUTH_COOKIE_PATH, DOUBAO_VERIFY_OPEN_PATH } from '../src/client/contract'

interface Entry {
  path: string
  auth?: string
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

function harness() {
  const entries: Entry[] = []
  const dispose = vi.fn(() => {})
  const webServer: DoubaoWebServer = {
    register: vi.fn((entry) => { entries.push(entry as Entry); return dispose }),
  }
  const ctx: DoubaoStatusContext = { webServer }
  return { entries, dispose, webServer, ctx }
}

function req(overrides: Partial<Record<string, unknown>> = {}): IncomingMessage {
  return {
    method: 'GET',
    url: '/',
    headers: { host: '127.0.0.1:60648' },
    socket: { localAddress: '127.0.0.1' },
    ...overrides,
  } as unknown as IncomingMessage
}

function res() {
  const state: { status?: number; headers?: Record<string, unknown>; body?: unknown } = {}
  return {
    state,
    value: {
      writeHead(status: number, headers: Record<string, unknown>) { state.status = status; state.headers = headers },
      end(payload: string) { try { state.body = JSON.parse(payload) } catch { state.body = payload } },
    } as unknown as ServerResponse,
  }
}

function postReq(url: string, body: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}): IncomingMessage {
  const payload = Buffer.from(JSON.stringify(body))
  let sent = false
  return {
    method: 'POST',
    url,
    headers: { host: '127.0.0.1:60648', 'content-type': 'application/json', ...extraHeaders },
    socket: { localAddress: '127.0.0.1' },
    on(event: string, cb: (...args: unknown[]) => void) {
      if (event === 'data' && !sent) { sent = true; setTimeout(() => cb(payload), 0) }
      if (event === 'end') setTimeout(cb, 1)
    },
    removeAllListeners() {},
    pause() {},
  } as unknown as IncomingMessage
}

function fullDeps(): DoubaoStatusDeps {
  return {
    usage: async (detail) => ({ path: 'usage', detail }),
    accountCredits: async () => ({ ok: 'credits' }),
    accountsRefresh: async () => ({ ok: 'accountsRefresh' }),
    modelsRefresh: async () => ({ ok: 'modelsRefresh' }),
    multipliersRefresh: async () => ({ ok: 'multipliers' }),
    probe: async () => ({ ok: 'probe' }),
    tps: async () => ({ ok: 'tps' }),
    pool: async (action) => ({ action }),
    readSettings: () => ({ enabled: true }),
    mutateSettings: (field, value) => ({ field, value }),
    oauth: async (action) => ({ action }),
    transfer: async (action) => ({ action }),
    openVerify: async (accountId) => ({ opened: true, reason: accountId }),
  }
}

describe('safeMessage', () => {
  it('redacts JWTs and token query strings, and caps length', () => {
    const msg = 'failed token=abc123&code=xyz eyJhbGciOi.eyJzdWIiOi.J9dummy ' + 'x'.repeat(600)
    const safe = safeMessage(new Error(msg))
    expect(safe).not.toContain('abc123')
    expect(safe).not.toContain('xyz')
    expect(safe).not.toContain('eyJhbGciOi.eyJzdWIiOi')
    expect(safe).toContain('[redacted token]')
    expect(safe).toContain('token=[redacted]')
    expect(safe.length).toBe(500)
  })
})

describe('loopback gates with trustedHosts', () => {
  it('admits a deployer-declared authority behind a proxy', () => {
    const trusted = ['https://public.example.com']
    expect(hostMatchesListener('public.example.com', '127.0.0.1', trusted)).toBe(true)
    expect(originIsLoopback('https://public.example.com:8443', '127.0.0.1', trusted)).toBe(true)
    expect(hostMatchesListener('evil.example.com', '127.0.0.1', trusted)).toBe(false)
  })

  it('rejects wildcard bind and absent host', () => {
    expect(hostMatchesListener('0.0.0.0', '127.0.0.1')).toBe(false)
    expect(hostMatchesListener(undefined, '127.0.0.1')).toBe(false)
    expect(hostMatchesListener('127.0.0.1', undefined)).toBe(true)
  })
})

describe('json helpers', () => {
  it('marks private responses no-store', () => {
    const a = res(); json(a.value, 200, { a: 1 })
    expect(a.state.headers).not.toHaveProperty('Cache-Control')
    const b = res(); jsonPrivate(b.value, 200, { a: 1 })
    expect((b.state.headers as Record<string, string>)['Cache-Control']).toBe('no-store')
  })
})

describe('readJsonBodyCapped', () => {
  it('rejects an oversized body with JsonBodyTooLargeError', async () => {
    const huge = {
      on(event: string, cb: (...args: unknown[]) => void) {
        if (event === 'data') setTimeout(() => cb(Buffer.alloc(100)), 0)
      },
      removeAllListeners() {},
      pause() {},
    } as unknown as IncomingMessage
    await expect(readJsonBodyCapped(huge, 10)).rejects.toBeInstanceOf(JsonBodyTooLargeError)
  })
})

describe('registerDoubaoStatusRoutes', () => {
  it('registers all 14 paths and one disposer cleans them all', () => {
    const h = harness()
    const dispose = registerDoubaoStatusRoutes(h.ctx, fullDeps())
    // 14 registrations; __save is one registration handling both GET and POST.
    expect(h.entries).toHaveLength(14)
    expect(new Set(h.entries.map((e) => e.path)).size).toBe(14)
    for (const p of [
      DOUBAO_USAGE_PATH, DOUBAO_ACCOUNT_CREDITS_PATH, DOUBAO_ACCOUNTS_REFRESH_PATH,
      DOUBAO_MODELS_REFRESH_PATH, DOUBAO_MULTIPLIERS_REFRESH_PATH, DOUBAO_PROBE_PATH,
      DOUBAO_TPS_PATH, DOUBAO_POOL_PATH, DOUBAO_SAVE_PATH, DOUBAO_OAUTH_PATH,
      DOUBAO_TRANSFER_PATH, DOUBAO_CHECKIN_LAUNCH_PATH, DOUBAO_VERIFY_OPEN_PATH,
      DOUBAO_AUTH_COOKIE_PATH,
    ]) {
      expect(h.entries.some((e) => e.path === p)).toBe(true)
    }
    dispose()
    expect(h.dispose).toHaveBeenCalledTimes(14)
  })

  it('POST /verify/open enforces the write header and forwards accountId', async () => {
    const h = harness()
    const deps = fullDeps()
    const spy = vi.fn(deps.openVerify)
    deps.openVerify = spy
    registerDoubaoStatusRoutes(h.ctx, deps)
    const route = h.entries.find((e) => e.path === DOUBAO_VERIFY_OPEN_PATH)!
    // No write header → 403.
    const denied = res()
    await route.handler(postReq(DOUBAO_VERIFY_OPEN_PATH, { accountId: 'acct-1' }), denied.value)
    expect(denied.state.status).toBe(403)
    expect(spy).not.toHaveBeenCalled()
    // With write header → opened result forwarded.
    const ok = res()
    await route.handler(postReq(DOUBAO_VERIFY_OPEN_PATH, { accountId: 'acct-1' }, { [DOUBAO_WRITE_HEADER]: '1' }), ok.value)
    expect(ok.state.status).toBe(200)
    expect(ok.state.body).toEqual({ ok: true, opened: true, reason: 'acct-1' })
    expect(spy).toHaveBeenCalledWith('acct-1')
    // No accountId in body → undefined (active-account fallback).
    const active = res()
    await route.handler(postReq(DOUBAO_VERIFY_OPEN_PATH, {}, { [DOUBAO_WRITE_HEADER]: '1' }), active.value)
    expect(spy).toHaveBeenLastCalledWith(undefined)
  })

  it('returns 405 on a method mismatch', async () => {
    const h = harness()
    registerDoubaoStatusRoutes(h.ctx, fullDeps())
    const usage = h.entries.find((e) => e.path === DOUBAO_USAGE_PATH)!
    const output = res()
    await usage.handler(req({ method: 'POST' }), output.value)
    expect(output.state.status).toBe(405)
  })

  it('returns 403 on a hostile Host and a cross-site request', async () => {
    const h = harness()
    registerDoubaoStatusRoutes(h.ctx, fullDeps())
    const usage = h.entries.find((e) => e.path === DOUBAO_USAGE_PATH)!
    const hostile = res()
    await usage.handler(req({ headers: { host: 'evil.example.com' } }), hostile.value)
    expect(hostile.state.status).toBe(403)

    const crossSite = res()
    await usage.handler(req({ headers: { host: '127.0.0.1', 'sec-fetch-site': 'cross-site' } }), crossSite.value)
    expect(crossSite.state.status).toBe(403)
  })

  it('requires the write header on POST routes', async () => {
    const h = harness()
    registerDoubaoStatusRoutes(h.ctx, fullDeps())
    const refresh = h.entries.find((e) => e.path === DOUBAO_ACCOUNTS_REFRESH_PATH)!
    const denied = res()
    await refresh.handler(postReq(DOUBAO_ACCOUNTS_REFRESH_PATH), denied.value)
    expect(denied.state.status).toBe(403)

    const allowed = res()
    await refresh.handler(postReq(DOUBAO_ACCOUNTS_REFRESH_PATH, {}, { [DOUBAO_WRITE_HEADER]: '1' }), allowed.value)
    expect(allowed.state.status).toBe(200)
  })

  it('dispatches ?detail=fast to usage and passes JSON bodies to POST handlers', async () => {
    const h = harness()
    const deps = fullDeps()
    const usageSpy = vi.spyOn(deps, 'usage')
    const probeSpy = vi.spyOn(deps, 'probe')
    registerDoubaoStatusRoutes(h.ctx, deps)

    const usage = h.entries.find((e) => e.path === DOUBAO_USAGE_PATH)!
    const u = res()
    await usage.handler(req({ url: `${DOUBAO_USAGE_PATH}?detail=fast`, headers: { host: '127.0.0.1', authorization: 'x' } }), u.value)
    expect(usageSpy).toHaveBeenCalledWith('fast')
    expect(u.state.status).toBe(200)

    const probe = h.entries.find((e) => e.path === DOUBAO_PROBE_PATH)!
    const p = res()
    await probe.handler(postReq(`${DOUBAO_PROBE_PATH}`, { modelId: 'doubao-pro' }, { [DOUBAO_WRITE_HEADER]: '1' }), p.value)
    expect(probeSpy).toHaveBeenCalledWith({ modelId: 'doubao-pro' })
    expect(p.state.status).toBe(200)
  })

  it('enforces the closed WRITABLE_FIELDS allow-list on __save', async () => {
    const h = harness()
    registerDoubaoStatusRoutes(h.ctx, fullDeps())
    const save = h.entries.find((e) => e.path === DOUBAO_SAVE_PATH)!

    const bad = res()
    await save.handler(postReq(DOUBAO_SAVE_PATH, { evilField: 1 }, { [DOUBAO_WRITE_HEADER]: '1' }), bad.value)
    expect(bad.state.status).toBe(400)

    const good = res()
    await save.handler(postReq(DOUBAO_SAVE_PATH, { pollIntervalMs: 300000 }, { [DOUBAO_WRITE_HEADER]: '1' }), good.value)
    expect(good.state.status).toBe(200)
    expect(WRITABLE_FIELDS.has('pollIntervalMs')).toBe(true)
  })

  it('GET /pool?action=state → 200; POST /pool?action=activate requires write header', async () => {
    const h = harness()
    const pool = vi.fn(async (action: string, body: Record<string, unknown>) => ({ action, ...body }))
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), pool })
    const route = h.entries.find(e => e.path === DOUBAO_POOL_PATH)!
    for (const url of ['/pool', '/pool?action=state']) {
      const out = res()
      await route.handler(req({ url }), out.value)
      expect(out.state).toMatchObject({ status: 200, body: { action: 'state' } })
    }
    const url = '/pool?action=activate'
    const body = { accountId: 'a2' }
    const denied = res(), readonly = res(), out = res()
    await route.handler(req({ url }), readonly.value)
    await route.handler(postReq(url, body), denied.value)
    expect(readonly.state.status).toBe(400)
    expect(denied.state.status).toBe(403)
    expect(pool).toHaveBeenCalledTimes(2)
    await route.handler(postReq(url, body, { [DOUBAO_WRITE_HEADER]: '1' }), out.value)
    expect(out.state.status).toBe(200)
    expect(pool).toHaveBeenLastCalledWith('activate', body)
  })

  it('POST /pool?action=clear-cooldown enforces write guard, forwards to clearCooldown, and returns 503 when unavailable', async () => {
    const h = harness()
    const clearCooldown = vi.fn(async () => ({ ok: true, cleared: 2 }))
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), clearCooldown })
    expect(h.entries).toHaveLength(14)
    const route = h.entries.find((e) => e.path === DOUBAO_POOL_PATH)!

    const denied = res()
    await route.handler(postReq(`${DOUBAO_POOL_PATH}?action=clear-cooldown`, {}), denied.value)
    expect(denied.state.status).toBe(403)
    expect(clearCooldown).not.toHaveBeenCalled()

    const okAll = res()
    await route.handler(postReq(`${DOUBAO_POOL_PATH}?action=clear-cooldown`, {}, { [DOUBAO_WRITE_HEADER]: '1' }), okAll.value)
    expect(okAll.state.status).toBe(200)
    expect(okAll.state.body).toEqual({ ok: true, cleared: 2 })
    expect(clearCooldown).toHaveBeenCalledWith(undefined)

    const okOne = res()
    await route.handler(postReq(`${DOUBAO_POOL_PATH}?action=clear-cooldown`, { accountId: 'acct-1' }, { [DOUBAO_WRITE_HEADER]: '1' }), okOne.value)
    expect(okOne.state.status).toBe(200)
    expect(clearCooldown).toHaveBeenLastCalledWith('acct-1')

    const h2 = harness()
    registerDoubaoStatusRoutes(h2.ctx, fullDeps())
    const route2 = h2.entries.find((e) => e.path === DOUBAO_POOL_PATH)!
    const unavailableRes = res()
    await route2.handler(postReq(`${DOUBAO_POOL_PATH}?action=clear-cooldown`, {}, { [DOUBAO_WRITE_HEADER]: '1' }), unavailableRes.value)
    expect(unavailableRes.state.status).toBe(503)
    expect(unavailableRes.state.body).toEqual({ ok: false, error: 'clear-cooldown unavailable' })
  })

  it('accepts loginId and model selection from query or body', async () => {
    const h = harness()
    const echo = async (body: Record<string, unknown>) => body
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), oauth: (_, body) => echo(body), probe: echo, tps: echo })
    for (const path of [DOUBAO_OAUTH_PATH, DOUBAO_PROBE_PATH, DOUBAO_TPS_PATH]) {
      const route = h.entries.find(e => e.path === path)!
      const key = path === DOUBAO_OAUTH_PATH ? 'loginId' : 'modelId'
      for (const query of [true, false]) {
        const out = res()
        const url = `${path}?action=poll${query ? '&loginId=x&model=x' : ''}`
        await route.handler(postReq(url, query ? {} : { [key]: 'x' }, { [DOUBAO_WRITE_HEADER]: '1' }), out.value)
        expect(out.state).toMatchObject({ status: 200, body: { [key]: 'x' } })
      }
    }
  })

  it('validates action query params for pool / oauth / transfer', async () => {
    const h = harness()
    registerDoubaoStatusRoutes(h.ctx, fullDeps())
    for (const [path, query] of [
      [DOUBAO_POOL_PATH, 'action=bogus'],
      [DOUBAO_OAUTH_PATH, 'action=bogus'],
      [DOUBAO_TRANSFER_PATH, 'action=bogus'],
    ] as const) {
      const entry = h.entries.find((e) => e.path === path)!
      const output = res()
      await entry.handler(postReq(`${path}?${query}`, {}, { [DOUBAO_WRITE_HEADER]: '1' }), output.value)
      expect(output.state.status).toBe(400)
    }
  })

  it('answers transfer export with a no-store private response', async () => {
    const h = harness()
    registerDoubaoStatusRoutes(h.ctx, fullDeps())
    const transfer = h.entries.find((e) => e.path === DOUBAO_TRANSFER_PATH)!
    const output = res()
    await transfer.handler(
      postReq(`${DOUBAO_TRANSFER_PATH}?action=export`, { accountIds: ['a1'] }, { [DOUBAO_WRITE_HEADER]: '1' }),
      output.value,
    )
    expect(output.state.status).toBe(200)
    expect((output.state.headers as Record<string, string>)['Cache-Control']).toBe('no-store')
  })

  it('POST /auth/cookie enforces loopback and write-header guards before importing', async () => {
    const h = harness()
    const importCookie = vi.fn(async () => ({ ok: true, accountId: 'acct-1', nickname: '小明' }))
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), importCookie })
    const route = h.entries.find((e) => e.path === DOUBAO_AUTH_COOKIE_PATH)!
    const cookie = 'Cookie: sessionid=SECRET-SID; sid_guard=SECRET-GUARD; ttwid=t1'

    // Missing write header → 403.
    const noWrite = res()
    await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }), noWrite.value)
    expect(noWrite.state.status).toBe(403)
    // Hostile Host → 403.
    const badHost = res()
    await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }, { [DOUBAO_WRITE_HEADER]: '1', host: 'evil.example.com' }), badHost.value)
    expect(badHost.state.status).toBe(403)
    // Cross-site fetch metadata → 403.
    const crossSite = res()
    await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }, { [DOUBAO_WRITE_HEADER]: '1', 'sec-fetch-site': 'cross-site' }), crossSite.value)
    expect(crossSite.state.status).toBe(403)
    // Foreign Origin → 403.
    const badOrigin = res()
    await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }, { [DOUBAO_WRITE_HEADER]: '1', origin: 'http://evil.example.com' }), badOrigin.value)
    expect(badOrigin.state.status).toBe(403)
    // Wrong method → 405.
    const wrongMethod = res()
    await route.handler(req({ method: 'GET', url: DOUBAO_AUTH_COOKIE_PATH }), wrongMethod.value)
    expect(wrongMethod.state.status).toBe(405)
    expect(importCookie).not.toHaveBeenCalled()
  })

  it('POST /auth/cookie imports the pre-validated header and returns only a sanitized summary', async () => {
    const h = harness()
    const importCookie = vi.fn(async () => ({
      ok: true,
      accountId: 'acct-1',
      nickname: '小明',
      cookie: 'SECRET-EXTRA-FIELD',
      token: 'SECRET-TOKEN',
    })) as unknown as NonNullable<DoubaoStatusDeps['importCookie']>
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), importCookie })
    const route = h.entries.find((e) => e.path === DOUBAO_AUTH_COOKIE_PATH)!
    const cookie = 'Cookie: "sessionid=SECRET-SID; sid_guard=SECRET-GUARD; ttwid=t1"\r\n'
    const out = res()
    await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }, { [DOUBAO_WRITE_HEADER]: '1' }), out.value)
    expect(importCookie).toHaveBeenCalledTimes(1)
    expect(importCookie).toHaveBeenCalledWith(cookie)
    expect(out.state.status).toBe(200)
    expect(out.state.body).toEqual({ ok: true, accountId: 'acct-1', nickname: '小明' })
    const serialized = JSON.stringify(out.state.body)
    for (const forbidden of ['SECRET-SID', 'SECRET-GUARD', 'SECRET-TOKEN', 'SECRET-EXTRA-FIELD', 'sessionid', 'sid_guard', 'cookie', 'token']) {
      expect(serialized).not.toContain(forbidden)
    }
    expect((out.state.headers as Record<string, string>)['Cache-Control']).toBe('no-store')
  })

  it('POST /auth/cookie rejects illegal input with 400 and never echoes the pasted value', async () => {
    const h = harness()
    const importCookie = vi.fn(async () => ({ ok: true }))
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), importCookie })
    const route = h.entries.find((e) => e.path === DOUBAO_AUTH_COOKIE_PATH)!
    for (const body of [{}, { cookie: '' }, { cookie: 123 }, { cookie: ['sessionid=x'] }, { cookie: 'foo=SECRETVALUE; bar=1' }, { cookie: 'sessionid=; sid_guard=' }]) {
      const out = res()
      await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, body, { [DOUBAO_WRITE_HEADER]: '1' }), out.value)
      expect(out.state.status, JSON.stringify(body)).toBe(400)
      expect(out.state.body).toMatchObject({ ok: false })
      expect(typeof (out.state.body as { error?: unknown }).error).toBe('string')
      const serialized = JSON.stringify(out.state.body)
      expect(serialized).not.toContain('SECRETVALUE')
      expect(serialized).not.toContain('sid_guard=')
    }
    expect(importCookie).not.toHaveBeenCalled()
  })

  it('POST /auth/cookie maps importer failures to { ok: false, error } with secrets redacted', async () => {
    const cookie = 'Cookie: sessionid=SECRET-SID-VALUE; sid_guard=SECRET-GUARD-VALUE'
    const h = harness()
    const failing = vi.fn(async () => ({ ok: false, error: `upstream rejected ${cookie}` }))
    registerDoubaoStatusRoutes(h.ctx, { ...fullDeps(), importCookie: failing })
    const route = h.entries.find((e) => e.path === DOUBAO_AUTH_COOKIE_PATH)!
    const out = res()
    await route.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }, { [DOUBAO_WRITE_HEADER]: '1' }), out.value)
    expect(out.state.status).toBe(400)
    expect(out.state.body).toMatchObject({ ok: false })
    const text = JSON.stringify(out.state.body)
    expect(text).not.toContain('SECRET-SID-VALUE')
    expect(text).not.toContain('SECRET-GUARD-VALUE')
    expect(text).toContain('[redacted]')

    const h2 = harness()
    const throwing = vi.fn(async () => {
      throw new Error('boom sessionid=SECRET-SID-VALUE cookie=SECRET-GUARD-VALUE')
    })
    registerDoubaoStatusRoutes(h2.ctx, { ...fullDeps(), importCookie: throwing })
    const route2 = h2.entries.find((e) => e.path === DOUBAO_AUTH_COOKIE_PATH)!
    const out2 = res()
    await route2.handler(postReq(DOUBAO_AUTH_COOKIE_PATH, { cookie }, { [DOUBAO_WRITE_HEADER]: '1' }), out2.value)
    expect(out2.state.status).toBe(500)
    expect(out2.state.body).toMatchObject({ ok: false })
    const text2 = JSON.stringify(out2.state.body)
    expect(text2).not.toContain('SECRET-SID-VALUE')
    expect(text2).not.toContain('SECRET-GUARD-VALUE')
    expect(text2).toContain('[redacted]')
  })
})
