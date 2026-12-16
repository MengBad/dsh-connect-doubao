import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  VERIFY_COOKIE_DOMAIN, VERIFY_URL, openVerifyWindow, verifyWindows,
  type VerifyDependencies,
} from '../src/verify'
import type { BrowserLaunchResult, CdpConnection } from '../src/oauth'
import type { DoubaoCredential } from '../src/types'

const SECRET = 'SUPER_SECRET_SESSION_VALUE_DO_NOT_LEAK'

function credential(accountId = 'acct-verify-1'): DoubaoCredential {
  return {
    accountId,
    uid: `uid-${accountId}`,
    source: 'web',
    cookies: { sessionid: SECRET, ttwid: 'ttwid-value', s_v_web_id: 'fp-value' },
    cookieHeader: `sessionid=${SECRET}; ttwid=ttwid-value`,
    issuedAtMs: Date.now(),
    provenance: 'test',
  }
}

interface Calls {
  send: Array<{ method: string; params?: Record<string, unknown> }>
  closed: number
  launched: number
}

function harness() {
  const calls: Calls = { send: [], closed: 0, launched: 0 }
  const cdp: CdpConnection = {
    async send(method, params) { calls.send.push({ method, params }); return {} },
    on() {},
    close() { calls.closed += 1 },
  }
  const proc = {
    once() {},
    kill() {},
    exitCode: undefined as number | null | undefined,
  }
  const deps: VerifyDependencies = {
    makeTempDir: async () => 'D:/tmp/verify-profile',
    freePort: async () => 9222,
    launchBrowser: async () => {
      calls.launched += 1
      return { process: proc, cdp } as BrowserLaunchResult
    },
  }
  return { calls, cdp, deps }
}

beforeEach(() => {
  verifyWindows.clear()
})

describe('openVerifyWindow', () => {
  it('injects every cookie via Network.setCookie on .doubao.com BEFORE Page.navigate', async () => {
    const { calls, deps } = harness()
    const result = await openVerifyWindow(credential(), deps)
    expect(result).toEqual({ opened: true })

    const setCookies = calls.send.filter((c) => c.method === 'Network.setCookie')
    const navigate = calls.send.findIndex((c) => c.method === 'Page.navigate')
    expect(setCookies).toHaveLength(3)
    for (const call of setCookies) {
      expect(call.params?.domain).toBe(VERIFY_COOKIE_DOMAIN)
      expect(call.params?.path).toBe('/')
      expect(call.params?.secure).toBe(true)
    }
    const names = setCookies.map((c) => c.params?.name)
    expect(names).toEqual(['sessionid', 'ttwid', 's_v_web_id'])
    const lastSetCookie = calls.send.findIndex((c) => c.method === 'Network.setCookie' && c.params?.name === 's_v_web_id')
    expect(lastSetCookie).toBeLessThan(navigate)
    expect(calls.send[navigate].params?.url).toBe(VERIFY_URL)
  })

  it('dedupes by accountId: a second open is refused without launching again', async () => {
    const { calls, deps } = harness()
    expect(await openVerifyWindow(credential('acct-A'), deps)).toEqual({ opened: true })
    const second = await openVerifyWindow(credential('acct-A'), deps)
    expect(second.opened).toBe(false)
    expect(second.reason).toBe('该账号的验证窗口已打开')
    expect(calls.launched).toBe(1)
    // A different account still gets its own window.
    expect(await openVerifyWindow(credential('acct-B'), deps)).toEqual({ opened: true })
    expect(calls.launched).toBe(2)
  })

  it('never leaks plaintext cookies through the returned result or reason', async () => {
    const { deps } = harness()
    const result = await openVerifyWindow(credential(), deps)
    expect(JSON.stringify(result)).not.toContain(SECRET)
    // Failure path uses a fixed message, never the raw error text.
    const failing = {
      ...deps,
      launchBrowser: vi.fn(async () => { throw new Error(`cookie=${SECRET}`) }),
    }
    const failure = await openVerifyWindow(credential('acct-fail'), failing)
    expect(failure.opened).toBe(false)
    expect(failure.reason).not.toContain(SECRET)
    expect(failure.reason).toContain('验证窗口启动失败')
  })

  it('clears the registry seat when the browser process exits', async () => {
    const { deps } = harness()
    const listeners: Record<string, () => void> = {}
    const proc = {
      once: (event: string, cb: () => void) => { listeners[event] = cb },
      kill: vi.fn(),
      exitCode: undefined as number | null | undefined,
    }
    const cdp: CdpConnection = { send: async () => ({}), on() {}, close: vi.fn() }
    await openVerifyWindow(credential('acct-exit'), {
      ...deps,
      launchBrowser: async () => ({ process: proc, cdp } as BrowserLaunchResult),
    })
    expect(verifyWindows.has('acct-exit')).toBe(true)
    listeners['exit']?.()
    await new Promise((r) => setTimeout(r, 0))
    expect(verifyWindows.has('acct-exit')).toBe(false)
    expect(cdp.close).toHaveBeenCalled()
  })
})
