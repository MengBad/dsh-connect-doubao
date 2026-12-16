/**
 * Asynchronous browser QR-code sign-in, in the WorkBuddy `oauth` shape:
 * `start` returns immediately, a background task drives an isolated Chromium
 * over CDP, and `poll` reads the in-process result. Sessions are NEVER persisted.
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { doubaoAccountId, parseCookiePairs, parseSidGuardExpiry, CORE_AUTH_COOKIES } from './auth'
import type { DoubaoBrowserFingerprint, DoubaoCredential } from './types'

const VERIFICATION_URI = 'https://www.doubao.com/chat/'
const SESSION_TTL_MS = 10 * 60_000
const EXPIRES_IN_SECONDS = 600

/** CDP connection a test can supply without a real browser. */
export interface CdpConnection {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(event: string, handler: (params: Record<string, unknown>) => void): void
  close(): void | Promise<void>
}

export interface BrowserLaunchResult {
  process?: ChildProcess | { kill(): void }
  cdp: CdpConnection
}

export interface OAuthDependencies {
  /** Create the isolated temp profile dir; defaults to os.tmpdir(). */
  makeTempDir?: (prefix: string) => Promise<string>
  /** Pick an available localhost debugging port; tests can pin one. */
  freePort?: () => Promise<number>
  /** Launch the browser with the given args; returns a CDP connection. */
  launchBrowser?: (args: {
    port: number
    userDataDir: string
    url: string
  }) => Promise<BrowserLaunchResult>
  /** Poll interval for Storage.getCookies. */
  pollIntervalMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

interface LoginSession {
  loginId: string
  userDataDir?: string
  deadlineMs: number
  done: boolean
  cancelled: boolean
  credential?: DoubaoCredential
  error?: string
  process?: BrowserLaunchResult['process']
  cdp?: CdpConnection
}

export interface OAuthStartOptions extends OAuthDependencies {
  launchBrowser?: OAuthDependencies['launchBrowser']
  timeoutMs?: number
}

export type OAuthPollResult =
  | { done: false; status: 'pending' }
  | { done: true; credential: DoubaoCredential }
  | { done: true; error: string }

/** In-process only: a restart discards every pending login. */
export const sessions = new Map<string, LoginSession>()

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function defaultMakeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

async function defaultFreePort(): Promise<number> {
  const { createServer } = await import('node:net')
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/**
 * Start a login. Returns immediately; the browser work runs detached and its
 * failures are collected into the session for the next poll.
 */
export async function oauthStart(
  options: OAuthStartOptions = {},
): Promise<{ loginId: string; status: 'pending'; expiresIn: number; verificationUri: string; error?: string }> {
  const now = options.now ?? Date.now
  const loginId = `dbo_${randomUUID().replaceAll('-', '')}`
  const deadlineMs = now() + (options.timeoutMs ?? SESSION_TTL_MS)
  const session: LoginSession = { loginId, deadlineMs, done: false, cancelled: false }
  sessions.set(loginId, session)

  // Detached on purpose: never block the HTTP request that started the login.
  void runLogin(session, options).catch((error) => {
    session.done = true
    session.error = `sign-in failed: ${error instanceof Error ? error.message : String(error)}`
    void cleanup(session)
  })

  return {
    loginId,
    status: 'pending',
    expiresIn: EXPIRES_IN_SECONDS,
    verificationUri: VERIFICATION_URI,
  }
}

async function runLogin(session: LoginSession, options: OAuthStartOptions): Promise<void> {
  const makeTempDir = options.makeTempDir ?? defaultMakeTempDir
  const freePort = options.freePort ?? defaultFreePort
  const launch = options.launchBrowser ?? launchLocalChromium
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  const pollMs = options.pollIntervalMs ?? 1000

  const userDataDir = await makeTempDir('dsh-doubao-login-')
  session.userDataDir = userDataDir
  const port = await freePort()
  const launched = await launch({ port, userDataDir, url: VERIFICATION_URI })
  session.cdp = launched.cdp
  session.process = launched.process

  const capture = createFingerprintCapture(now)
  launched.cdp.on('Network.requestWillBeSent', (params) => {
    capture.onRequest(params)
  })
  const browserProcess = launched.process as (BrowserLaunchResult['process'] & { once?: (event: string, cb: (...args: unknown[]) => void) => void; exitCode?: number | null })
  if (browserProcess?.once) {
    const onExit = () => {
      if (session.done || session.cancelled) return
      session.done = true
      session.error = '登录窗口已关闭'
      void cleanup(session)
    }
    // Node emits both: `exit` when the process ends, `close` once its stdio has
    // drained. The login window may be gone before the next cookie poll, so end
    // the session on whichever arrives first instead of waiting out the TTL.
    browserProcess.once('exit', onExit)
    browserProcess.once('close', onExit)
    if (browserProcess.exitCode !== undefined && browserProcess.exitCode !== null) onExit()
  }

  const deadline = session.deadlineMs
  while (!session.done && !session.cancelled) {
    if (now() > deadline) {
      session.done = true
      session.error = 'the sign-in timed out; start again'
      break
    }
    const cookies = await readCookies(launched.cdp)
    // Progressive polling: the jar is empty/partial until sign-in completes.
    const map = parseCookiePairs(cookies)
    if (hasCoreCookies(map)) {
      const uid = map.uid_tt || map.uid || map.sessionid || ''
      const issuedAtMs = now()
      const expiry = parseSidGuardExpiry(map.sid_guard)
      session.credential = {
        accountId: doubaoAccountId(uid),
        uid,
        source: 'web',
        cookies: map,
        cookieHeader: cookies,
        ...capture.current() === undefined ? {} : { fingerprint: capture.current() },
        issuedAtMs,
        ...expiry === undefined ? {} : { expiresAtMs: expiry },
        provenance: 'oauth-qr-browser',
      }
      session.done = true
      break
    }
    await sleep(pollMs)
  }
  await cleanup(session)
}

function hasCoreCookies(map: Record<string, string>): boolean {
  return CORE_AUTH_COOKIES.every((name) => typeof map[name] === 'string' && map[name] !== '')
}

interface CdpCookie {
  name?: unknown
  value?: unknown
  domain?: unknown
  path?: unknown
}

function isDoubaoDomain(domain: unknown): boolean {
  if (typeof domain !== 'string') return false
  const normalized = domain.trim().toLowerCase().replace(/^\./, '')
  return normalized === 'doubao.com' || normalized.endsWith('.doubao.com')
}

function cookiePathLength(cookie: CdpCookie): number {
  return (typeof cookie.path === 'string' && cookie.path.length > 0 ? cookie.path : '/').length
}

async function readCookies(cdp: CdpConnection): Promise<string> {
  const load = async (method: string): Promise<CdpCookie[]> => {
    try {
      const result = await cdp.send(method) as { cookies?: unknown }
      return Array.isArray(result?.cookies) ? result.cookies as CdpCookie[] : []
    } catch {
      return []
    }
  }
  let list = await load('Storage.getCookies')
  if (!list.some((c) => isDoubaoDomain(c.domain))) list = await load('Network.getAllCookies')
  const best = new Map<string, CdpCookie>()
  for (const cookie of list) {
    if (typeof cookie.name !== 'string' || cookie.name === '' || typeof cookie.value !== 'string') continue
    if (cookie.domain && !isDoubaoDomain(cookie.domain)) continue
    const previous = best.get(cookie.name)
    if (!previous || cookiePathLength(cookie) > cookiePathLength(previous)) best.set(cookie.name, cookie)
  }
  return [...best.values()].map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
}

/** Build a same-origin fingerprint, dropping volatile query parameters. */
function fingerprintFromRequest(params: Record<string, unknown>, nowMs: number): DoubaoBrowserFingerprint | undefined {
  const request = params.request as { url?: string; headers?: Record<string, string> } | undefined
  if (!request || typeof request.url !== 'string') return undefined
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return undefined
  }
  if (!/(^|\.)doubao\.com$/iu.test(url.hostname)) return undefined
  const headers = request.headers ?? {}
  const pick = (name: string): string | undefined => {
    const key = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase())
    return key === undefined ? undefined : headers[key]
  }
  const query: Record<string, string> = {}
  for (const [key, value] of url.searchParams.entries()) {
    if (['msToken', 'a_bogus', 'web_tab_id'].includes(key)) continue
    query[key] = value
  }
  return {
    userAgent: pick('user-agent') ?? '',
    referer: pick('referer') ?? '',
    ...pick('sec-ch-ua') === undefined ? {} : { secChUa: pick('sec-ch-ua') },
    query,
  }
}

/** Keep an ordinary request as fallback, but lock only on a same-origin `aid` request. */
export function createFingerprintCapture(now: () => number): {
  onRequest: (params: Record<string, unknown>) => void
  current: () => DoubaoBrowserFingerprint | undefined
} {
  let fallback: DoubaoBrowserFingerprint | undefined
  let locked: DoubaoBrowserFingerprint | undefined
  return {
    onRequest(params) {
      if (locked) return
      const candidate = fingerprintFromRequest(params, now())
      if (!candidate) return
      if (Object.prototype.hasOwnProperty.call(candidate.query, 'aid')) locked = candidate
      else fallback = candidate
    },
    current: () => locked ?? fallback,
  }
}

/** Poll the outcome once. Never throws for an unknown id. */
export function oauthPoll(loginId: string): OAuthPollResult {
  const session = sessions.get(loginId)
  if (!session) return { done: true, error: 'sign-in session not found; start a new one' }
  const now = Date.now
  if (session.done) {
    sessions.delete(loginId)
    if (session.error) return { done: true, error: session.error }
    if (session.credential) return { done: true, credential: session.credential }
    return { done: true, error: 'sign-in ended without a credential' }
  }
  if (session.cancelled) {
    sessions.delete(loginId)
    return { done: true, error: 'sign-in cancelled' }
  }
  if (now() > session.deadlineMs) {
    session.done = true
    session.error = 'the sign-in timed out; start again'
    sessions.delete(loginId)
    void cleanup(session)
    return { done: true, error: session.error }
  }
  return { done: false, status: 'pending' }
}

/** Cancel a pending login and clean up its browser/temp profile. */
export function cancelLogin(loginId: string): boolean {
  const session = sessions.get(loginId)
  if (!session || session.done) return false
  session.cancelled = true
  session.done = true
  sessions.delete(loginId)
  void cleanup(session)
  return true
}

async function cleanup(session: LoginSession): Promise<void> {
  try {
    session.cdp?.close()
  } catch {
    // ignore
  }
  try {
    session.process?.kill()
  } catch {
    // ignore
  }
  if (session.userDataDir) {
    await rm(session.userDataDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Standard WHATWG WebSocket surface used by the CDP adapter. */
export interface CdpWebSocket {
  addEventListener(type: string, handler: (event: any) => void, options?: { once?: boolean }): void
  removeEventListener?(type: string, handler: (event: any) => void): void
  send(data: string): void
  close(): void
}

/** Bridge a WHATWG WebSocket (Node's built-in or a browser-compatible test double) to CDP. */
export async function connectCdp(ws: CdpWebSocket): Promise<CdpConnection> {
  await new Promise<void>((resolve, reject) => {
    const opened = () => {
      ws.removeEventListener?.('open', opened)
      ws.removeEventListener?.('error', failed)
      resolve()
    }
    const failed = () => {
      ws.removeEventListener?.('open', opened)
      ws.removeEventListener?.('error', failed)
      reject(new Error('CDP WebSocket connection failed'))
    }
    ws.addEventListener('open', opened, { once: true })
    ws.addEventListener('error', failed, { once: true })
  })
  let seq = 0
  let closed = false
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
  const handlers = new Map<string, Set<(params: Record<string, unknown>) => void>>()
  ws.addEventListener('message', (event: { data?: unknown }) => {
    const raw = typeof event?.data === 'string' ? event.data : String(event?.data)
    let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }
    try {
      msg = JSON.parse(raw) as typeof msg
    } catch {
      return
    }
    if (msg.id !== undefined) {
      const entry = pending.get(msg.id)
      if (entry) {
        pending.delete(msg.id)
        if (msg.error) entry.reject(msg.error)
        else entry.resolve(msg.result)
      }
    } else if (msg.method) {
      for (const handler of handlers.get(msg.method) ?? []) handler(msg.params ?? {})
    }
  })
  ws.addEventListener('close', () => {
    closed = true
    const error = new Error('CDP WebSocket closed')
    for (const entry of pending.values()) entry.reject(error)
    pending.clear()
  })
  return {
    send(method, params) {
      if (closed) return Promise.reject(new Error('CDP WebSocket closed'))
      const id = ++seq
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        try {
          ws.send(JSON.stringify({ id, method, params: params ?? {} }))
        } catch (error) {
          pending.delete(id)
          reject(error)
        }
      })
    },
    on(event, handler) {
      const set = handlers.get(event) ?? new Set()
      set.add(handler)
      handlers.set(event, set)
    },
    close() {
      if (closed) return
      closed = true
      ws.close()
    },
  }
}

/** Browser executables in preference order, including per-user installs. */
export function chromiumExecutableCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const localAppData = env.LOCALAPPDATA ?? ''
  return [
    env.DOUBAO_CHROME_PATH,
    localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : undefined,
    localAppData ? join(localAppData, 'Google', 'Chrome Dev', 'Application', 'chrome.exe') : undefined,
    localAppData ? join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : undefined,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter((p): p is string => typeof p === 'string' && p !== '')
}

/** Fixed Chromium arguments for the isolated QR sign-in profile. */
export function chromiumLaunchArgs(args: { port: number; userDataDir: string; url: string }): string[] {
  return [
    `--remote-debugging-port=${args.port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${args.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    args.url,
  ]
}

/** Default launcher: local Chrome/Edge with a dedicated debugging port. */
export async function launchLocalChromium(args: { port: number; userDataDir: string; url: string }): Promise<BrowserLaunchResult> {
  const WsCtor = (globalThis as unknown as { WebSocket?: new (url: string) => CdpWebSocket }).WebSocket
  if (!WsCtor) throw new Error('global WebSocket is unavailable; inject launchBrowser instead')
  const candidates = chromiumExecutableCandidates()
  const { existsSync } = await import('node:fs')
  const executable = candidates.find((p) => existsSync(p))
  if (!executable) throw new Error('no local Chrome/Edge executable found')
  const child = spawn(executable, chromiumLaunchArgs(args), { stdio: 'ignore', detached: false })

  try {
    const target = await waitForDebuggerTarget(args.port)
    const ws = new WsCtor(target.webSocketDebuggerUrl)
    const cdp = await connectCdp(ws)
    await cdp.send('Network.enable')
    return { process: child, cdp }
  } catch (error) {
    try {
      child.kill()
    } catch {
      // ignore cleanup failure
    }
    throw error
  }
}

async function waitForDebuggerTarget(port: number): Promise<{ webSocketDebuggerUrl: string }> {
  const { fetch: fetchImpl } = globalThis
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}/json/list`)
      const list = await response.json() as Array<{ type?: string; webSocketDebuggerUrl?: string }>
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page?.webSocketDebuggerUrl) return { webSocketDebuggerUrl: page.webSocketDebuggerUrl }
    } catch {
      // browser not up yet
    }
    await defaultSleep(200)
  }
  throw new Error('timed out waiting for the browser debugger')
}
