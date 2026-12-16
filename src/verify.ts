/**
 * Strictly user-triggered "过验证" browser window.
 *
 * The `710022004 / semantic_reasoning` risk challenge is bound to the account
 * cookies held in OUR vault (sessionid / s_v_web_id), not to whatever the user
 * has open in their daily browser. So the only reliable way to clear it is to
 * open an isolated Chromium with exactly those cookies injected and let the
 * user send one message in that same session.
 *
 * Safety invariants:
 *  - NO automatic popup. `openVerifyWindow` is only ever called from the POST
 *    route, which is only ever called from the explicit 账号行「过验证」button.
 *  - Reuses oauth.ts's already-proven local Chrome/Edge detection, dedicated
 *    debugging port, isolated temp profile and WHATWG WebSocket CDP bridge.
 *  - Plaintext cookies are passed only to CDP `Network.setCookie`; they are
 *    never logged, returned, or persisted.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchLocalChromium, type BrowserLaunchResult, type CdpConnection } from './oauth'
import type { DoubaoCredential } from './types'

export const VERIFY_URL = 'https://www.doubao.com/chat/'
export const VERIFY_COOKIE_DOMAIN = '.doubao.com'

export interface VerifyDependencies {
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
}

export interface VerifyResult {
  opened: boolean
  reason?: string
}

interface OpenWindow {
  process?: BrowserLaunchResult['process']
  cdp?: CdpConnection
  userDataDir?: string
}

/**
 * In-process registry of live verify windows, keyed by accountId. Exported so
 * tests can assert dedupe and cleanup without reaching into a real browser.
 */
export const verifyWindows = new Map<string, OpenWindow>()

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

async function cleanup(accountId: string, window: OpenWindow): Promise<void> {
  // Drop the registry entry first: a second click must never observe a dead window.
  if (verifyWindows.get(accountId) === window) verifyWindows.delete(accountId)
  try { window.cdp?.close() } catch { /* ignore */ }
  try { window.process?.kill() } catch { /* ignore */ }
  if (window.userDataDir) {
    await rm(window.userDataDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * Open (or refuse to duplicate) a verification window for one account.
 * Cookies are injected via CDP into the doubao domain before navigating, so
 * the challenge is cleared in the SAME session the shim later reuses.
 */
export async function openVerifyWindow(
  credential: DoubaoCredential,
  deps: VerifyDependencies = {},
): Promise<VerifyResult> {
  const accountId = credential.accountId
  if (verifyWindows.has(accountId)) {
    return { opened: false, reason: '该账号的验证窗口已打开' }
  }

  const window: OpenWindow = {}
  // Reserve the seat synchronously before the first await to make concurrent
  // double-clicks deterministic (the second call sees the reservation).
  verifyWindows.set(accountId, window)
  try {
    const makeTempDir = deps.makeTempDir ?? defaultMakeTempDir
    const freePort = deps.freePort ?? defaultFreePort
    const launch = deps.launchBrowser ?? launchLocalChromium

    window.userDataDir = await makeTempDir('dsh-doubao-verify-')
    const port = await freePort()
    // Land on a blank page first: cookies must be in place before the doubao
    // origin is ever loaded, otherwise the challenge cookie may be overwritten.
    const launched = await launch({ port, userDataDir: window.userDataDir, url: 'about:blank' })
    window.cdp = launched.cdp
    window.process = launched.process

    for (const [name, value] of Object.entries(credential.cookies ?? {})) {
      if (name === '' || typeof value !== 'string' || value === '') continue
      await window.cdp.send('Network.setCookie', {
        name,
        value,
        domain: VERIFY_COOKIE_DOMAIN,
        path: '/',
        secure: true,
      })
    }
    await window.cdp.send('Page.navigate', { url: VERIFY_URL })

    const proc = window.process as (BrowserLaunchResult['process'] & {
      once?: (event: string, cb: (...args: unknown[]) => void) => void
      exitCode?: number | null
    }) | undefined
    if (proc?.once) {
      const onExit = () => { void cleanup(accountId, window) }
      proc.once('exit', onExit)
      proc.once('close', onExit)
      if (proc.exitCode !== undefined && proc.exitCode !== null) onExit()
    }

    return { opened: true }
  } catch (error) {
    await cleanup(accountId, window)
    // Never surface upstream error strings that could carry cookie values;
    // return a fixed, actionable message instead.
    const name = error instanceof Error ? error.name : 'Error'
    return { opened: false, reason: `验证窗口启动失败（${name}），请稍后重试` }
  }
}
