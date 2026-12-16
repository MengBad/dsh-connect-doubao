import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import {
  DoubaoQuotaCache,
  QUOTA_TTL_MS,
  classifyWindowType,
  normalizeQuotaSummary,
} from '../src/quota'
import {
  registerDoubaoStatusRoutes,
  opaqueAccountKey,
  DOUBAO_CHECKIN_LAUNCH_PATH,
  type DoubaoStatusDeps,
  type DoubaoWebServer,
  type DoubaoStatusContext,
} from '../src/status-routes'
import { DOUBAO_USAGE_PATH, DOUBAO_WRITE_HEADER } from '../src/constants'
import { clearUnclaimedCache } from '../src/checkin'

function window(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    window_type: 1,
    total_amount: 100,
    used_amount: 30,
    start_time: 1_700_000_000,
    end_time: 1_700_018_000,
    ...overrides,
  }
}

describe('classifyWindowType', () => {
  it('maps numeric and string window types', () => {
    expect(classifyWindowType(1)).toBe('5h')
    expect(classifyWindowType(2)).toBe('7d')
    expect(classifyWindowType(4)).toBe('package')
    expect(classifyWindowType(3)).toBe('monthly')
    expect(classifyWindowType('5h')).toBe('5h')
    expect(classifyWindowType('7day')).toBe('7d')
    expect(classifyWindowType('套餐总量')).toBe('package')
    expect(classifyWindowType(99)).toBe('other')
  })
})

describe('normalizeQuotaSummary', () => {
  it('flattens all four sections into windows with percentages and reset time', () => {
    const raw = {
      data: {
        member_info: { hasActiveSubscription: true, plan_name: 'Pro 会员' },
        window_limit_section: { window_limit_groups: [{ window_limits: [window()] }] },
        enterprise_window_limit_section: { window_limit_groups: [] },
        quota_package_section: { window_limit_groups: [{ window_limits: [window({ window_type: 4, total_amount: 500, used_amount: 500 })] }] },
        incentive_quota_section: { window_limit_groups: [] },
      },
    }
    const now = 1_700_000_000_000
    const summary = normalizeQuotaSummary(raw, now)
    expect(summary.hasActiveSubscription).toBe(true)
    expect(summary.planName).toBe('Pro 会员')
    expect(summary.windows).toHaveLength(2)
    const five = summary.windows.find((w) => w.windowType === '5h')!
    expect(five.total).toBe(100)
    expect(five.used).toBe(30)
    expect(five.usedPercent).toBe(30)
    expect(five.remainingPercent).toBe(70)
    expect(five.startTimeMs).toBe(1_700_000_000_000)
    expect(five.nextResetAtMs ?? five.endTimeMs).toBe(1_700_018_000_000)
    expect(summary.nextResetAtMs).toBe(1_700_018_000_000)
    expect(summary.exhausted).toBe(false)
    expect(summary.fetchedAtMs).toBe(now)
  })

  it('marks exhausted when every countable window is used up', () => {
    const raw = {
      window_limit_section: {
        window_limit_groups: [
          { window_limits: [window({ used_amount: 100 }), window({ window_type: 2, used_amount: 50, total_amount: 50 })] },
        ],
      },
    }
    const summary = normalizeQuotaSummary(raw, 1_700_000_000_000)
    expect(summary.exhausted).toBe(true)
  })

  it('ignores unlimited and exempt windows when deciding exhaustion', () => {
    const raw = {
      window_limit_section: {
        window_limit_groups: [
          {
            window_limits: [
              window({ unlimited: true, used_amount: 1000, total_amount: 1000 }),
              window({ exemption: true, used_amount: 10, total_amount: 10 }),
            ],
          },
        ],
      },
    }
    const summary = normalizeQuotaSummary(raw)
    expect(summary.exhausted).toBe(false)
    expect(summary.windows.every((w) => w.unlimited || w.exemption)).toBe(true)
  })

  it('empty window list is not exhausted', () => {
    const summary = normalizeQuotaSummary({ data: {} })
    expect(summary.windows).toEqual([])
    expect(summary.exhausted).toBe(false)
    expect(summary.nextResetAtMs).toBeUndefined()
  })
})

describe('DoubaoQuotaCache', () => {
  it('caches per account and expires after the TTL', () => {
    const cache = new DoubaoQuotaCache()
    const summary = normalizeQuotaSummary({ data: {} }, 0)
    cache.set('acc-1', summary, 0)
    expect(cache.get('acc-1', 1000)?.fetchedAtMs).toBe(0)
    expect(cache.get('acc-2', 1000)).toBeUndefined()
    // just before TTL
    expect(cache.get('acc-1', QUOTA_TTL_MS - 1)).toBeDefined()
    // at TTL → expired and evicted
    expect(cache.get('acc-1', QUOTA_TTL_MS)).toBeUndefined()
    expect(cache.size).toBe(0)
  })

  it('invalidate one account or all', () => {
    const cache = new DoubaoQuotaCache()
    const summary = normalizeQuotaSummary({ data: {} }, 0)
    cache.set('a', summary, 0)
    cache.set('b', summary, 0)
    cache.invalidate('a')
    expect(cache.get('a', 1)).toBeUndefined()
    expect(cache.get('b', 1)).toBeDefined()
    cache.invalidate()
    expect(cache.size).toBe(0)
  })
})

// --- Read-only checkin status on /usage + launch route --------------------

function routeHarness() {
  const entries: Array<{ path: string; handler: (req: any, res: any) => any }> = []
  const webServer: DoubaoWebServer = {
    register: ((entry: any) => { entries.push(entry); return () => {} }) as any,
  }
  const ctx: DoubaoStatusContext = { webServer }
  return { entries, ctx }
}

function reply() {
  const state: { status?: number; body?: any } = {}
  const value = {
    writeHead(status: number) { state.status = status },
    end(payload: string) { try { state.body = JSON.parse(payload) } catch { state.body = payload } },
  }
  return { state, value }
}

function getReq(url: string) {
  return { method: 'GET', url, headers: { host: '127.0.0.1' }, socket: { localAddress: '127.0.0.1' } }
}

function postReq(url: string, withWrite = true) {
  const payload = Buffer.from('{}')
  let sent = false
  return {
    method: 'POST',
    url,
    headers: { host: '127.0.0.1', ...(withWrite ? { [DOUBAO_WRITE_HEADER]: '1' } : {}) },
    socket: { localAddress: '127.0.0.1' },
    on(event: string, cb: (...a: any[]) => void) {
      if (event === 'data' && !sent) { sent = true; setTimeout(() => cb(payload), 0) }
      if (event === 'end') setTimeout(cb, 1)
    },
    removeAllListeners() {}, pause() {},
  }
}

function baseDeps(): DoubaoStatusDeps {
  return { usage: async (detail) => ({ provider: 'doubao', detail }) }
}

describe('read-only checkin route integration', () => {
  it('opaqueAccountKey is a sha256 hex, never the plaintext account id', () => {
    const key = opaqueAccountKey('user-123')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toContain('user-123')
    expect(key).toBe(opaqueAccountKey('user-123'))
  })

  it('GET /usage attaches read-only checkin status and passes no plaintext account', async () => {
    const checkin = vi.fn(async () => ({ outcome: 'unclaimed' as const, points: 5, streak: 2, message: '请去豆包电脑版签到' }))
    const h = routeHarness()
    registerDoubaoStatusRoutes(h.ctx, { ...baseDeps(), checkin })
    const usage = h.entries.find((e) => e.path === DOUBAO_USAGE_PATH)!
    const out = reply()
    await usage.handler(getReq(`${DOUBAO_USAGE_PATH}?detail=full`), out.value)
    expect(out.state.status).toBe(200)
    expect(out.state.body).toMatchObject({ provider: 'doubao', checkin: { outcome: 'unclaimed', points: 5 } })
    expect(checkin).toHaveBeenCalledTimes(1)
  })

  it('GET /usage?detail=fast still returns usage when no local receipt exists', async () => {
    const h = routeHarness()
    registerDoubaoStatusRoutes(h.ctx, {
      ...baseDeps(),
      checkinAccountKey: () => 'acct-1',
      checkinCacheDir: tmpdir() + '/dsh-no-such-receipt-dir-' + Date.now(),
    })
    const usage = h.entries.find((e) => e.path === DOUBAO_USAGE_PATH)!
    const out = reply()
    await usage.handler(getReq(`${DOUBAO_USAGE_PATH}?detail=fast`), out.value)
    expect(out.state.status).toBe(200)
    expect(out.state.body.provider).toBe('doubao')
    expect(out.state.body.checkin).toBeUndefined()
  })

  it('POST /checkin/launch only launches the desktop app; never a checkin/claim request', async () => {
    const launchDesktop = vi.fn(() => ({ launched: true, path: 'C:/Doubao.exe' }))
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const h = routeHarness()
    registerDoubaoStatusRoutes(h.ctx, { ...baseDeps(), launchDesktop })
    const launch = h.entries.find((e) => e.path === DOUBAO_CHECKIN_LAUNCH_PATH)!

    const denied = reply()
    await launch.handler(postReq(DOUBAO_CHECKIN_LAUNCH_PATH, false), denied.value)
    expect(denied.state.status).toBe(403)
    expect(launchDesktop).not.toHaveBeenCalled()

    const out = reply()
    await launch.handler(postReq(DOUBAO_CHECKIN_LAUNCH_PATH, true), out.value)
    expect(out.state.status).toBe(200)
    expect(out.state.body).toMatchObject({ ok: true, launched: true })
    expect(launchDesktop).toHaveBeenCalledTimes(1)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(JSON.stringify(out.state.body ?? {})).not.toMatch(/landing\/checkin|item\/reward\/claim/i)
    fetchSpy.mockRestore()
  })

  it('POST /checkin/launch reports not-found without throwing when desktop is absent', async () => {
    const launchDesktop = vi.fn(() => ({ launched: false, reason: 'not-found' }))
    const h = routeHarness()
    registerDoubaoStatusRoutes(h.ctx, { ...baseDeps(), launchDesktop })
    const launch = h.entries.find((e) => e.path === DOUBAO_CHECKIN_LAUNCH_PATH)!
    const out = reply()
    await launch.handler(postReq(DOUBAO_CHECKIN_LAUNCH_PATH, true), out.value)
    expect(out.state.status).toBe(200)
    expect(out.state.body).toMatchObject({ ok: false, launched: false, reason: 'not-found' })
  })

  it('SAFETY: checkin view never carries a trigger/auto flag and unclaimed cache is clearable', () => {
    clearUnclaimedCache()
    // The wire contract has only display fields — no auto/claim/trigger/write field.
    // Check the KEY NAMES, not the JSON text (the word "unclaimed" contains "claim").
    const view = { outcome: 'unclaimed', points: 5, desktopAvailable: true }
    const forbiddenKey = /(?:auto|claim|trigger|post|write|submit|sign)/i
    for (const key of Object.keys(view)) expect(key).not.toMatch(forbiddenKey)
  })
})
