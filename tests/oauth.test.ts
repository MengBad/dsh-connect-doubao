import { EventEmitter } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  chromiumExecutableCandidates,
  chromiumLaunchArgs,
  connectCdp,
  createFingerprintCapture,
  oauthPoll,
  oauthStart,
  type CdpConnection,
  type CdpWebSocket,
} from '../src/oauth'

afterEach(async () => {
  vi.restoreAllMocks()
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('WHATWG WebSocket CDP adapter', () => {
  it('connects and dispatches using only addEventListener, not ws EventEmitter methods', async () => {
    const listeners = new Map<string, Set<(event: any) => void>>()
    const socket: CdpWebSocket = {
      addEventListener(type, handler) {
        const set = listeners.get(type) ?? new Set()
        set.add(handler)
        listeners.set(type, set)
      },
      send(data) {
        const request = JSON.parse(data) as { id: number; method: string; params: Record<string, unknown> }
        if (request.method === 'Runtime.evaluate') {
          queueMicrotask(() => listeners.get('message')?.forEach(fn => fn({
            data: JSON.stringify({ id: request.id, result: { answer: request.params.expression } }),
          })))
        }
      },
      close() {
        listeners.get('close')?.forEach(fn => fn({}))
      },
    }
    expect('on' in socket).toBe(false)
    expect('once' in socket).toBe(false)

    const connected = connectCdp(socket)
    listeners.get('open')?.forEach(fn => fn({}))
    const cdp = await connected
    const received = vi.fn()
    cdp.on('Network.requestWillBeSent', received)
    const params = { request: { url: 'https://www.doubao.com/chat/?aid=497858' } }
    listeners.get('message')?.forEach(fn => fn({ data: JSON.stringify({ method: 'Network.requestWillBeSent', params }) }))
    expect(received).toHaveBeenCalledWith(params)
    await expect(cdp.send('Runtime.evaluate', { expression: 'ok' })).resolves.toEqual({ answer: 'ok' })
    cdp.close()
    await expect(cdp.send('Runtime.evaluate', { expression: 'late' })).rejects.toThrow('closed')
  })

  it('rejects when the socket errors before opening and rejects pending calls on close', async () => {
    const listeners = new Map<string, Set<(event: any) => void>>()
    const socket: CdpWebSocket = {
      addEventListener(type, handler) {
        const set = listeners.get(type) ?? new Set()
        set.add(handler)
        listeners.set(type, set)
      },
      send() {},
      close() {},
    }
    const connected = connectCdp(socket)
    listeners.get('error')?.forEach(fn => fn({}))
    await expect(connected).rejects.toThrow('CDP WebSocket connection failed')

    const connected2 = connectCdp(socket)
    listeners.get('open')?.forEach(fn => fn({}))
    const cdp = await connected2
    const pending = cdp.send('Runtime.evaluate', { expression: 'never' })
    listeners.get('close')?.forEach(fn => fn({}))
    await expect(pending).rejects.toThrow('CDP WebSocket closed')
  })
})

describe('same-origin fingerprint capture', () => {
  const request = (url: string, headers: Record<string, string>) => ({ request: { url, headers } })

  it('upgrades the initial HTML fallback on the first aid request and locks the complete query', () => {
    const capture = createFingerprintCapture(() => 1)
    capture.onRequest(request('https://www.doubao.com/chat/', {
      'user-agent': 'fallback', referer: 'https://www.doubao.com/',
    }))
    expect(capture.current()?.userAgent).toBe('fallback')

    capture.onRequest(request('https://www.doubao.com/samantha/chat/completion?aid=497858&pc_version=2.38.14&device_id=d1&web_id=w1&tea_uuid=t1&msToken=drop', {
      'user-agent': 'complete', referer: 'https://www.doubao.com/chat/',
    }))
    expect(capture.current()).toMatchObject({
      userAgent: 'complete',
      referer: 'https://www.doubao.com/chat/',
      query: { aid: '497858', pc_version: '2.38.14', device_id: 'd1', web_id: 'w1', tea_uuid: 't1' },
    })
    expect(capture.current()?.query).not.toHaveProperty('msToken')

    capture.onRequest(request('https://www.doubao.com/chat/completion?aid=other', { 'user-agent': 'late' }))
    expect(capture.current()?.query.aid).toBe('497858')
    expect(capture.current()?.userAgent).toBe('complete')
  })

  it('ignores foreign domains even when they carry an aid parameter', () => {
    const capture = createFingerprintCapture(() => 1)
    capture.onRequest(request('https://doubao.com.evil.example/chat?aid=1', { 'user-agent': 'bad' }))
    capture.onRequest(request('https://evil.example/?aid=1', { 'user-agent': 'bad' }))
    expect(capture.current()).toBeUndefined()
  })
})

describe('OAuth browser lifecycle', () => {
  it('exposes per-user Chrome/Chrome Dev/Edge candidates and remote-allow-origins', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local' }
    const candidates = chromiumExecutableCandidates(env)
    expect(candidates).toContain(join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    expect(candidates).toContain(join(env.LOCALAPPDATA, 'Google', 'Chrome Dev', 'Application', 'chrome.exe'))
    expect(candidates).toContain(join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    expect(chromiumExecutableCandidates({ DOUBAO_CHROME_PATH: 'D:\\custom\\chrome.exe' })[0]).toBe('D:\\custom\\chrome.exe')
    const args = chromiumLaunchArgs({ port: 9333, userDataDir: 'C:\\temp\\profile', url: 'https://www.doubao.com/chat/' })
    expect(args).toContain('--remote-allow-origins=*')
    expect(args).toContain('--remote-debugging-port=9333')
    expect(args).toContain('--user-data-dir=C:\\temp\\profile')
  })

  it('falls back to Network.getAllCookies, keeps the longest path, and captures the upgraded fingerprint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-oauth-test-'))
    const gate = deferred()
    const handlers = new Map<string, Set<(params: Record<string, unknown>) => void>>()
    const calls: string[] = []
    let cookieRound = 0
    const browserCookies = [
      { name: 'sessionid', value: 'short', domain: '.doubao.com', path: '/' },
      { name: 'sessionid', value: 'long', domain: '.doubao.com', path: '/chat' },
      { name: 'sessionid_ss', value: 's2', domain: '.doubao.com', path: '/' },
      { name: 'sid_tt', value: 's3', domain: 'www.doubao.com', path: '/' },
      { name: 'uid_tt', value: 'user-1', domain: '.doubao.com', path: '/' },
      { name: 'foreign', value: 'ignore', domain: '.example.com', path: '/' },
    ]
    const cdp: CdpConnection = {
      on(event, handler) {
        const set = handlers.get(event) ?? new Set()
        set.add(handler)
        handlers.set(event, set)
      },
      async send(method) {
        calls.push(method)
        if (method === 'Storage.getCookies') return { cookies: [] }
        if (method === 'Network.getAllCookies') return { cookies: cookieRound++ === 0 ? [] : browserCookies }
        return {}
      },
      close: vi.fn(),
    }
    const child: any = new EventEmitter()
    child.exitCode = null
    child.kill = vi.fn()

    const started = await oauthStart({
      makeTempDir: async () => dir,
      freePort: async () => 12345,
      launchBrowser: async () => ({ process: child, cdp }),
      sleep: async () => { await gate.promise },
      pollIntervalMs: 1,
      timeoutMs: 600_000,
    })
    await vi.waitFor(() => expect(handlers.get('Network.requestWillBeSent')?.size).toBe(1))
    const emitRequest = (url: string, userAgent: string) => {
      for (const handler of handlers.get('Network.requestWillBeSent') ?? []) {
        handler({ request: { url, headers: { 'user-agent': userAgent, referer: 'https://www.doubao.com/chat/' } } })
      }
    }
    emitRequest('https://www.doubao.com/chat/', 'fallback-agent')
    emitRequest('https://www.doubao.com/chat/completion?aid=497858&pc_version=2.38.14&device_id=d1&web_id=w1&tea_uuid=t1', 'upgraded-agent')
    gate.resolve()

    let result: ReturnType<typeof oauthPoll> | undefined
    await vi.waitFor(() => {
      const polled = oauthPoll(started.loginId)
      expect(polled.done).toBe(true)
      result = polled
    })
    expect(result && 'credential' in result && result.credential.cookies.sessionid).toBe('long')
    expect(result && 'credential' in result && result.credential.cookies).not.toHaveProperty('foreign')
    expect(result && 'credential' in result && result.credential.fingerprint).toMatchObject({
      userAgent: 'upgraded-agent',
      query: { aid: '497858', pc_version: '2.38.14', device_id: 'd1', web_id: 'w1', tea_uuid: 't1' },
    })
    expect(calls).toContain('Storage.getCookies')
    expect(calls).toContain('Network.getAllCookies')
    await vi.waitFor(async () => {
      expect(cdp.close).toHaveBeenCalled()
      expect(child.kill).toHaveBeenCalled()
      await expect(stat(dir)).rejects.toThrow()
    })
  })

  it('also falls back when Storage.getCookies throws', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-oauth-error-test-'))
    const cdp: CdpConnection = {
      on() {},
      async send(method) {
        if (method === 'Storage.getCookies') throw new Error('method unavailable')
        return {
          cookies: [
            { name: 'sessionid', value: 's1', domain: '.doubao.com', path: '/' },
            { name: 'sessionid_ss', value: 's2', domain: '.doubao.com', path: '/' },
            { name: 'sid_tt', value: 's3', domain: '.doubao.com', path: '/' },
            { name: 'uid_tt', value: 'u1', domain: '.doubao.com', path: '/' },
          ],
        }
      },
      close: vi.fn(),
    }
    const started = await oauthStart({
      makeTempDir: async () => dir,
      freePort: async () => 12345,
      launchBrowser: async () => ({ process: { kill: vi.fn() }, cdp }),
      sleep: async () => {},
      pollIntervalMs: 1,
    })
    let result: ReturnType<typeof oauthPoll> | undefined
    await vi.waitFor(() => {
      const polled = oauthPoll(started.loginId)
      expect(polled.done).toBe(true)
      result = polled
    })
    expect(result && 'credential' in result && result.credential.cookies.uid_tt).toBe('u1')
  })

  it('finishes immediately with 登录窗口已关闭 when the user closes the browser', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-oauth-close-test-'))
    const gate = deferred()
    const handlers = new Map<string, Set<(params: Record<string, unknown>) => void>>()
    const cdp: CdpConnection = {
      on(event, handler) {
        const set = handlers.get(event) ?? new Set()
        set.add(handler)
        handlers.set(event, set)
      },
      async send() { return { cookies: [] } },
      close: vi.fn(),
    }
    const child: any = new EventEmitter()
    child.exitCode = null
    child.kill = vi.fn()
    const startedAt = Date.now()
    const started = await oauthStart({
      makeTempDir: async () => dir,
      freePort: async () => 12345,
      launchBrowser: async () => ({ process: child, cdp }),
      sleep: async () => { await gate.promise },
      pollIntervalMs: 1,
      timeoutMs: 10 * 60_000,
    })
    await vi.waitFor(() => expect(handlers.get('Network.requestWillBeSent')?.size).toBe(1))
    child.exitCode = 1
    child.emit('exit', 1, null)
    const result = oauthPoll(started.loginId)
    expect(result).toEqual({ done: true, error: '登录窗口已关闭' })
    expect(Date.now() - startedAt).toBeLessThan(1000)
    await vi.waitFor(() => {
      expect(cdp.close).toHaveBeenCalled()
      expect(child.kill).toHaveBeenCalled()
    })
    gate.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })

  it('also ends on close when the child emits close without exit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-oauth-close-event-test-'))
    const gate = deferred()
    const cdp: CdpConnection = {
      on() {},
      async send() { return { cookies: [] } },
      close: vi.fn(),
    }
    const child: any = new EventEmitter()
    child.exitCode = null
    child.kill = vi.fn()
    const started = await oauthStart({
      makeTempDir: async () => dir,
      freePort: async () => 12345,
      launchBrowser: async () => ({ process: child, cdp }),
      sleep: async () => { await gate.promise },
      pollIntervalMs: 1,
      timeoutMs: 10 * 60_000,
    })
    await new Promise(resolve => setTimeout(resolve, 5))
    child.emit('close', 0, null)
    expect(oauthPoll(started.loginId)).toEqual({ done: true, error: '登录窗口已关闭' })
    await vi.waitFor(() => {
      expect(cdp.close).toHaveBeenCalled()
      expect(child.kill).toHaveBeenCalled()
    })
    gate.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })

  it('completes a full-cookie sign-in and tears the browser down', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-oauth-success-test-'))
    const handlers = new Map<string, Set<(params: Record<string, unknown>) => void>>()
    const cdp: CdpConnection = {
      on(event, handler) {
        const set = handlers.get(event) ?? new Set()
        set.add(handler)
        handlers.set(event, set)
      },
      async send(method) {
        if (method === 'Storage.getCookies') {
          return {
            cookies: [
              { name: 'sessionid', value: 's1', domain: '.doubao.com', path: '/' },
              { name: 'sessionid_ss', value: 's2', domain: '.doubao.com', path: '/' },
              { name: 'sid_tt', value: 's3', domain: '.doubao.com', path: '/' },
              { name: 'uid_tt', value: 'u1', domain: '.doubao.com', path: '/' },
            ],
          }
        }
        return { cookies: [] }
      },
      close: vi.fn(),
    }
    const child: any = new EventEmitter()
    child.exitCode = null
    child.kill = vi.fn()
    const started = await oauthStart({
      makeTempDir: async () => dir,
      freePort: async () => 12345,
      launchBrowser: async () => ({ process: child, cdp }),
      sleep: async () => { await new Promise(resolve => setTimeout(resolve, 2)) },
      pollIntervalMs: 1,
    })
    let result: ReturnType<typeof oauthPoll> | undefined
    await vi.waitFor(() => {
      const polled = oauthPoll(started.loginId)
      expect(polled.done).toBe(true)
      result = polled
    })
    expect(result && 'credential' in result && result.credential.uid).toBe('u1')
    expect(result && 'credential' in result && result.credential.cookies.sessionid).toBe('s1')
  })
})
