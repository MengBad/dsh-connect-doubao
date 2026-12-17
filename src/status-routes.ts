/**
 * Hardened Host web routes for the Doubao plugin.
 *
 * Mirrors dsh-connect-workbuddy's `src/web-status.ts` route skeleton: one
 * `raw()` wrapper applies the method gate, the Host/Origin loopback check, the
 * write-header gate for POSTs, and a uniform try/catch with `safeMessage`.
 * Every registration disposer is collected so a hot reload cannot leave a
 * duplicate route behind (a second registration makes the host throw 405).
 *
 * Business logic is injected through `DoubaoStatusDeps` — this file owns only
 * the transport hardening and the 14-route dispatch table.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DOUBAO_CREDIT_HEADER,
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
} from './constants'
import { DOUBAO_AUTH_COOKIE_PATH, DOUBAO_VERIFY_OPEN_PATH } from './client/contract'
import { parseCookieHeader } from './auth'
import {
  findDoubaoDesktopExe,
  launchDoubaoDesktopForCheckin,
  readDoneTodayReceipts,
  fetchReadOnlyCheckin,
  type CheckinDeps,
  type CheckinOutcome,
  type DesktopLaunchResult,
} from './checkin'
import type { DoubaoCheckinView } from './client/contract'

/** Local route path for the desktop-app launch action. */
export const DOUBAO_CHECKIN_LAUNCH_PATH = '/plugins/dsh-connect-doubao/checkin/launch'
/** Default private cache directory for checkin receipts. */
export const DOUBAO_CHECKIN_CACHE_DIR = join(tmpdir(), 'dsh-connect-doubao', 'checkin')

/** Body cap for probe-style routes (model ids, never content). */
export const DOUBAO_PROBE_BODY_LIMIT = 65_536
/** Body cap for transfer routes that carry a whole account-export file. */
export const DOUBAO_TRANSFER_BODY_LIMIT = 67_108_864
/** Default body cap. */
export const DOUBAO_JSON_BODY_LIMIT = DOUBAO_PROBE_BODY_LIMIT

/**
 * Config fields the `__save` route is allowed to write. A closed allow-list —
 * deriving it from the schema would let an unrelated future field quietly widen
 * what the browser can mutate.
 */
export const WRITABLE_FIELDS = new Set([
  'enabled',
  'accountId',
  'enabledModelIds',
  'imageModelIds',
  'imageSelectionExplicit',
  'offModelIds',
  'contextBudgets',
  'defaultThinkingEfforts',
  'pool',
  'imageToolEnabled',
  'webSearch',
  'sidebarPanel',
  'creditPosition',
  'showCreditsInMainUi',
  'pollIntervalMs',
  'autoRefreshMultipliers',
  'multiplierRefreshHours',
  'dropForeignThinking',
  'dropAllThinking',
  'sessionConversationId',
  'localProxy',
  'trustedHosts',
])

/** Raised when a JSON body exceeds its route cap. */
export class JsonBodyTooLargeError extends Error {
  readonly limitBytes: number
  constructor(limitBytes: number) {
    super(`request body too large (limit ${limitBytes} bytes)`)
    this.name = 'JsonBodyTooLargeError'
    this.limitBytes = limitBytes
  }
}

/** Redact JWT / secret-bearing query strings and cap the length. */
export function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]')
    .replace(/(\b(?:code|token|refresh_token|access_token|sessionid|cookie)=)[^&\s]+/giu, '$1[redacted]')
    .slice(0, 500)
}

/** A JSON response. */
export function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** A JSON response that must never be cached (token-bearing exports). */
export function jsonPrivate(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

/** Replace any pasted Cookie material (whole header and each value) in free text. */
function redactPastedCookie(text: string, rawCookie: string): string {
  let out = text
  const secrets: string[] = []
  const trimmed = rawCookie.trim()
  if (trimmed !== '') secrets.push(trimmed)
  for (const part of rawCookie.split(/[;\r\n]+/u)) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const value = part.slice(eq + 1).trim().replace(/^(['"])([\s\S]*)\1$/u, '$2')
    if (value.length >= 4) secrets.push(value)
  }
  // Longest first so the whole header is replaced before its individual values.
  for (const secret of [...new Set(secrets)].sort((a, b) => b.length - a.length)) {
    if (secret === '') continue
    out = out.split(secret).join('[redacted]')
  }
  return out
}

/** Redact secrets and cap an import failure message before it crosses the wire. */
function sanitizeImportError(error: unknown, rawCookie = ''): string {
  const text = error instanceof Error ? error.message : String(error)
  return safeMessage(redactPastedCookie(text, rawCookie))
}

// ---------------------------------------------------------------------------
// Loopback / trusted-host gates
// ---------------------------------------------------------------------------

function hostnameOfHost(host: string): string {
  const value = host.trim()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end === -1 ? value.slice(1) : value.slice(1, end)
  }
  const colon = value.lastIndexOf(':')
  return colon === -1 ? value : value.slice(0, colon)
}

function isIpLiteral(value: string): boolean {
  return /^127(?:\.\d{1,3}){3}$/.test(value)
    || value === '::1'
    || /^[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){2,7}$/i.test(value)
}

function isLocalHostname(hostname: string): boolean {
  const name = hostname.endsWith('.') && !hostname.endsWith('..') ? hostname.slice(0, -1) : hostname
  return name.toLowerCase() === 'localhost' || name === '::1' || isIpLiteral(name)
}

/** Split an authority into hostname and port under a scheme. */
function authorityParts(authority: string, scheme: 'http:' | 'https:' = 'http:') {
  let value = authority.trim()
  // A trusted entry may carry its own scheme; honour it when present.
  const schemeMatch = /^(https?):\/\//i.exec(value)
  const effectiveScheme = schemeMatch === null ? scheme : `${schemeMatch[1].toLowerCase()}:`
  if (schemeMatch !== null) value = value.slice(schemeMatch[0].length)
  const slash = value.indexOf('/')
  if (slash !== -1) value = value.slice(0, slash)
  try {
    const url = new URL(`${effectiveScheme}//${value}`)
    return { host: url.host, hostname: url.hostname }
  } catch {
    return undefined
  }
}

function trustedEntries(getter: string[] | (() => string[]) | undefined): string[] {
  if (getter === undefined) return []
  return typeof getter === 'function' ? getter() : getter
}

function matchesTrustedAuthority(
  parts: { host: string; hostname: string } | undefined,
  trusted: string[],
  scheme: 'http:' | 'https:' = 'http:',
): boolean {
  if (parts === undefined) return false
  return trusted.some((entry) => {
    const configured = authorityParts(entry, scheme)
    if (configured === undefined) return false
    if (configured.host === configured.hostname) return configured.hostname === parts.hostname
    return configured.host === parts.host
  })
}

/**
 * Whether the Host header names this listener. Loopback always passes; a
 * deployer-declared trusted authority passes; otherwise it must equal the
 * socket's local IP (blocks DNS rebinding).
 */
export function hostMatchesListener(
  host: string | undefined,
  localAddress: string | undefined,
  trustedHosts?: string[] | (() => string[]),
): boolean {
  if (host === undefined || host.trim() === '') return false
  const hostname = hostnameOfHost(host)
  if (isLocalHostname(hostname)) return true
  if (hostname === '0.0.0.0' || hostname === '[::]') return false
  const parts = authorityParts(host.trim())
  if (matchesTrustedAuthority(parts, trustedEntries(trustedHosts))) return true
  if (localAddress === undefined || localAddress.trim() === '') return false
  const local = localAddress.trim().toLowerCase()
  if (!isIpLiteral(local)) return false
  return hostname.replace(/^\[|\]$/g, '').toLowerCase() === local.replace(/^\[|\]$/g, '')
}

/** Whether a browser Origin may drive the route. Absent Origin passes. */
export function originIsLoopback(
  origin: string | undefined,
  localAddress?: string,
  trustedHosts?: string[] | (() => string[]),
): boolean {
  if (origin === undefined || origin.trim() === '') return true
  try {
    const parsed = new URL(origin)
    const scheme = parsed.protocol === 'https:' ? 'https:' : parsed.protocol === 'http:' ? 'http:' : undefined
    if (scheme === undefined) return false
    if (isLocalHostname(parsed.hostname)) return true
    const parts = authorityParts(parsed.host, scheme)
    if (matchesTrustedAuthority(parts, trustedEntries(trustedHosts), scheme)) return true
    return hostMatchesListener(parsed.hostname, localAddress, trustedHosts)
  } catch {
    return false
  }
}

function requireLoopback(
  req: IncomingMessage,
  res: ServerResponse,
  trustedHosts?: string[] | (() => string[]),
): boolean {
  const localAddress = req.socket?.localAddress
  if (!hostMatchesListener(req.headers.host, localAddress, trustedHosts)) {
    json(res, 403, { error: 'host-not-trusted' })
    return false
  }
  if (!originIsLoopback(req.headers.origin, localAddress, trustedHosts)) {
    json(res, 403, { error: 'origin-not-trusted' })
    return false
  }
  const site = req.headers['sec-fetch-site']
  if (site === 'cross-site') {
    json(res, 403, { error: 'cross-site-not-trusted' })
    return false
  }
  return true
}

/** Read a bounded JSON object body; over-limit pauses the stream, never destroys it. */
export function readJsonBodyCapped(req: IncomingMessage, limit = DOUBAO_JSON_BODY_LIMIT): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        settled = true
        chunks.length = 0
        req.removeAllListeners('data')
        req.removeAllListeners('end')
        req.pause()
        reject(new JsonBodyTooLargeError(limit))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('request body must be a JSON object'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    req.on('error', reject)
  })
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/** Minimal webServer surface (matches the Host's `webServer.register`). */
export interface DoubaoWebServer {
  register(entry: {
    kind: 'exact'
    path: string
    auth?: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

export interface DoubaoStatusContext {
  webServer: DoubaoWebServer
  effect?: (fn: () => (() => void) | void, label?: string) => () => void
}

/** All business capabilities the 14 routes dispatch into. */
export interface DoubaoStatusDeps {
  trustedHosts?: string[] | (() => string[])
  /** Build the `/usage` document. `?detail=fast|full` and `?refresh=1` are passed through. */
  usage?: (detail: 'fast' | 'full', refresh?: boolean) => Promise<unknown>
  /** Build the `/account-credits` document. */
  accountCredits?: () => Promise<unknown>
  accountsRefresh?: () => Promise<unknown>
  modelsRefresh?: () => Promise<unknown>
  multipliersRefresh?: (body: Record<string, unknown>) => Promise<unknown>
  probe?: (body: Record<string, unknown>) => Promise<unknown>
  tps?: (body: Record<string, unknown>) => Promise<unknown>
  /** GET state; POST test/remove/activate. */
  pool?: (action: string, body: Record<string, unknown>) => Promise<unknown>
  /** Optional cooldown clearer for `POST /pool?action=clear-cooldown`. */
  clearCooldown?: (accountId?: string) => Promise<{ ok: boolean; cleared: number }>
  /** Read current settings for `__save` GET. */
  readSettings?: () => Promise<unknown> | unknown
  /** Write one allow-listed field for `__save` POST. */
  mutateSettings?: (field: string, value: unknown) => Promise<unknown> | unknown
  /** `?action=start|poll|cancel`. */
  oauth?: (action: string, body: Record<string, unknown>) => Promise<unknown>
  /** `?action=export|preview|import`. */
  transfer?: (action: string, body: Record<string, unknown>) => Promise<unknown>
  /**
   * Optional paste-Cookie importer. Receives the pre-validated raw Cookie
   * header and must return only a sanitized summary (never echo secrets).
   */
  importCookie?: (rawCookie: string) => Promise<{ ok: boolean; accountId?: string; nickname?: string; error?: string }>
  /** Strictly user-triggered verification window; undefined accountId = active account. */
  openVerify?: (accountId?: string) => Promise<{ opened: boolean; reason?: string }>
  /** Optional read-only checkin state builder. Defaults to the local module. */
  checkin?: () => Promise<DoubaoCheckinView | undefined>
  /** Optional desktop launcher. Defaults to `launchDoubaoDesktopForCheckin`. */
  launchDesktop?: () => DesktopLaunchResult
  /** Cache directory for local checkin receipts. */
  checkinCacheDir?: string
  /** Opaque account key source — MUST return a hash, never plaintext uid. */
  checkinAccountKey?: () => string | undefined
  /** Read-only launch/detail fetchers, injected by the host for the default builder. */
  checkinFetchLaunch?: CheckinDeps['fetchLaunch']
  checkinFetchDetail?: CheckinDeps['fetchDetail']
}

function queryParam(url: string, key: string): string | undefined {
  const question = url.indexOf('?')
  if (question === -1) return undefined
  return new URLSearchParams(url.slice(question + 1)).get(key) ?? undefined
}

function unavailable(name: string): never {
  throw new Error(`dsh-connect-doubao: ${name} is not available in this build`)
}

/** Hash an account id into an opaque key. Never returns plaintext. */
export function opaqueAccountKey(accountId: string): string {
  return createHash('sha256').update(accountId).digest('hex')
}

function checkinViewOf(outcome: CheckinOutcome): DoubaoCheckinView {
  const hasStats = outcome.outcome === 'done' || outcome.outcome === 'unclaimed'
  return {
    // `error` is the module-internal name; the wire contract calls it `failed`.
    outcome: outcome.outcome === 'error' ? 'failed' : outcome.outcome,
    ...(hasStats
      ? {
          ...(outcome.streak === undefined ? {} : { streak: outcome.streak }),
          ...(outcome.points === undefined ? {} : { points: outcome.points }),
        }
      : {}),
    ...(outcome.message === undefined ? {} : { message: outcome.message }),
    ...(outcome.outcome === 'done' ? { cached: outcome.cached } : {}),
  }
}

/** Register every status route; returns a single disposer for all of them. */
export function registerDoubaoStatusRoutes(ctx: DoubaoStatusContext, deps: DoubaoStatusDeps): () => void {
  const disposers: Array<() => void> = []
  const register = (entry: Parameters<DoubaoWebServer['register']>[0]): void => {
    if (typeof ctx.effect === 'function') {
      disposers.push(ctx.effect(() => ctx.webServer.register(entry)) as () => void)
    } else {
      disposers.push(ctx.webServer.register(entry))
    }
  }

  /** Method gate → loopback → optional write header → business → 500. */
  const raw = (
    spec: { path: string; method: 'GET' | 'POST' | 'GET|POST'; auth?: string; write?: boolean },
    run: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  ): void => {
    register({
      kind: 'exact',
      path: spec.path,
      ...(spec.auth === undefined ? {} : { auth: spec.auth }),
      handler: async (req, res) => {
        if (!spec.method.split('|').includes(req.method ?? '')) return json(res, 405, { error: 'method not allowed' })
        if (!requireLoopback(req, res, deps.trustedHosts)) return
        if (req.method === 'POST' && spec.write && !req.headers[DOUBAO_WRITE_HEADER]) {
          return json(res, 403, { error: 'write header required' })
        }
        try {
          await run(req, res)
        } catch (error) {
          if (error instanceof JsonBodyTooLargeError) return json(res, 413, { error: safeMessage(error) })
          json(res, 500, { error: safeMessage(error) })
        }
      },
    })
  }

  const postBody = async (req: IncomingMessage, limit = DOUBAO_JSON_BODY_LIMIT) => readJsonBodyCapped(req, limit)

  // Default read-only checkin builder. `fast` reads only the local receipt
  // (zero network); a full/refresh read goes through the injected read-only
  // fetchers. No plaintext account key is ever created or persisted.
  const defaultCheckin = async (detail: 'fast' | 'full', refresh?: boolean): Promise<DoubaoCheckinView | undefined> => {
    const accountId = deps.checkinAccountKey?.()
    if (accountId === undefined || accountId.trim() === '') return undefined
    const key = opaqueAccountKey(accountId)
    const cacheDir = deps.checkinCacheDir ?? DOUBAO_CHECKIN_CACHE_DIR

    if (detail === 'fast' && refresh !== true) {
      const receipts = await readDoneTodayReceipts(cacheDir)
      const receipt = receipts[key]
      if (receipt !== undefined) {
        return {
          outcome: 'done',
          cached: true,
          ...(receipt.streak === undefined ? {} : { streak: receipt.streak }),
          ...(receipt.points === undefined ? {} : { points: receipt.points }),
          message: '今日已签到（本地收据）',
          desktopAvailable: findDoubaoDesktopExe().launched,
        }
      }
      return undefined
    }

    if (deps.checkinFetchDetail === undefined) return undefined
    const depsForCheckin: CheckinDeps = {
      cacheDir,
      fetchImpl: async () => ({ ok: false }) as Response,
      ...(deps.checkinFetchLaunch === undefined ? {} : { fetchLaunch: deps.checkinFetchLaunch }),
      fetchDetail: deps.checkinFetchDetail,
    }
    const outcome = await fetchReadOnlyCheckin(depsForCheckin, key)
    return {
      ...checkinViewOf(outcome),
      desktopAvailable: findDoubaoDesktopExe().launched,
    }
  }

  const buildCheckin = async (detail: 'fast' | 'full', refresh?: boolean): Promise<DoubaoCheckinView | undefined> => {
    if (deps.checkin !== undefined) return deps.checkin()
    return defaultCheckin(detail, refresh)
  }

  // 1. GET /usage (anonymous, ?detail=fast|full)
  raw({ path: DOUBAO_USAGE_PATH, method: 'GET', auth: 'anonymous' }, async (req, res) => {
    const detail = queryParam(req.url ?? '', 'detail') === 'fast' ? 'fast' : 'full'
    const refresh = queryParam(req.url ?? '', 'refresh') === '1'
    // Keep the historical single-argument call shape unless a refresh is asked for.
    const base = await (refresh ? deps.usage?.(detail, true) : deps.usage?.(detail)) ?? unavailable('usage')
    const checkin = await buildCheckin(detail, refresh)
    json(res, 200, {
      ...(base as Record<string, unknown>),
      ...(checkin === undefined ? {} : { checkin }),
    })
  })

  // 2. GET /account-credits (anonymous)
  raw({ path: DOUBAO_ACCOUNT_CREDITS_PATH, method: 'GET', auth: 'anonymous' }, async (_req, res) => {
    json(res, 200, { accounts: await (deps.accountCredits?.() ?? unavailable('account-credits')) })
  })

  // 3. POST /accounts/refresh
  raw({ path: DOUBAO_ACCOUNTS_REFRESH_PATH, method: 'POST', write: true }, async (_req, res) => {
    json(res, 200, await (deps.accountsRefresh?.() ?? unavailable('accounts refresh')))
  })

  // 4. POST /models/refresh
  raw({ path: DOUBAO_MODELS_REFRESH_PATH, method: 'POST', write: true }, async (_req, res) => {
    json(res, 200, await (deps.modelsRefresh?.() ?? unavailable('models refresh')))
  })

  // 5. POST /models/multipliers
  raw({ path: DOUBAO_MULTIPLIERS_REFRESH_PATH, method: 'POST', write: true }, async (req, res) => {
    const body = await postBody(req)
    json(res, 200, await (deps.multipliersRefresh?.(body) ?? unavailable('multipliers refresh')))
  })

  // 6. POST /probe
  raw({ path: DOUBAO_PROBE_PATH, method: 'POST', write: true }, async (req, res) => {
    const body = await postBody(req)
    body.modelId ??= queryParam(req.url ?? '', 'model')
    json(res, 200, await (deps.probe?.(body) ?? unavailable('probe')))
  })

  // 7. POST /tps
  raw({ path: DOUBAO_TPS_PATH, method: 'POST', write: true }, async (req, res) => {
    const body = await postBody(req)
    body.modelId ??= queryParam(req.url ?? '', 'model')
    json(res, 200, await (deps.tps?.(body) ?? unavailable('tps')))
  })

  // 8. One exact registration: never dispatch mutations from GET.
  raw({ path: DOUBAO_POOL_PATH, method: 'GET|POST', write: true }, async (req, res) => {
    if (req.method === 'GET') {
      if ((queryParam(req.url ?? '', 'action') ?? 'state') !== 'state') return json(res, 400, { error: 'read only' })
      return json(res, 200, await (deps.pool?.('state', {}) ?? unavailable('pool')))
    }
    const action = queryParam(req.url ?? '', 'action') ?? 'test'
    if (action === 'clear-cooldown') {
      const body = await postBody(req)
      const accountId = typeof body.accountId === 'string' && body.accountId.trim() !== ''
        ? body.accountId.trim()
        : undefined
      if (deps.clearCooldown === undefined) {
        return json(res, 503, { ok: false, error: 'clear-cooldown unavailable' })
      }
      const result = await deps.clearCooldown(accountId)
      return json(res, 200, { ok: result.ok ?? true, cleared: result.cleared })
    }
    if (!['test', 'remove', 'activate'].includes(action)) return json(res, 400, { error: 'invalid pool action' })
    const body = await postBody(req)
    if (action !== 'test' && (typeof body.accountId !== 'string' || !body.accountId.trim())) return json(res, 400, { error: 'accountId required' })
    json(res, 200, await (deps.pool?.(action, body) ?? unavailable('pool')))
  })

  // 9. GET|POST /__save (closed WRITABLE_FIELDS allow-list, one registration)
  register({
    kind: 'exact',
    path: DOUBAO_SAVE_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
      if (!requireLoopback(req, res, deps.trustedHosts)) return
      if (req.method === 'POST' && req.headers[DOUBAO_WRITE_HEADER] === undefined) {
        return json(res, 403, { error: 'write header required' })
      }
      try {
        if (req.method === 'GET') {
          json(res, 200, await (deps.readSettings?.() ?? unavailable('settings read')))
          return
        }
        const body = await postBody(req)
        for (const [field, value] of Object.entries(body)) {
          if (!WRITABLE_FIELDS.has(field)) return json(res, 400, { error: `field not writable: ${field}` })
        }
        for (const [field, value] of Object.entries(body)) {
          await (deps.mutateSettings?.(field, value) ?? unavailable('settings write'))
        }
        json(res, 200, { ok: true })
      } catch (error) {
        if (error instanceof JsonBodyTooLargeError) return json(res, 413, { error: safeMessage(error) })
        json(res, 500, { error: safeMessage(error) })
      }
    },
  })

  // 10. POST /oauth (?action=start|poll|cancel)
  raw({ path: DOUBAO_OAUTH_PATH, method: 'POST', write: true }, async (req, res) => {
    const action = queryParam(req.url ?? '', 'action')
    if (action !== 'start' && action !== 'poll' && action !== 'cancel') {
      return json(res, 400, { error: 'action must be start, poll, or cancel' })
    }
    const body = action === 'start' ? {} : await postBody(req)
    if (action !== 'start') body.loginId ??= queryParam(req.url ?? '', 'loginId')
    json(res, 200, await (deps.oauth?.(action, body) ?? unavailable('oauth')))
  })

  // 11. POST /transfer (?action=export|preview|import; export is private)
  raw({ path: DOUBAO_TRANSFER_PATH, method: 'POST', write: true }, async (req, res) => {
    const action = queryParam(req.url ?? '', 'action')
    if (action !== 'export' && action !== 'preview' && action !== 'import') {
      return json(res, 400, { error: 'action must be export, preview, or import' })
    }
    const body = await postBody(req, action === 'export' ? DOUBAO_PROBE_BODY_LIMIT : DOUBAO_TRANSFER_BODY_LIMIT)
    const answer = await (deps.transfer?.(action, body) ?? unavailable('transfer'))
    if (action === 'export') jsonPrivate(res, 200, answer)
    else json(res, 200, answer)
  })

  // 12. POST /checkin/launch — launches the local desktop app only. It NEVER
  // issues a checkin or reward-claim request upstream.
  raw({ path: DOUBAO_CHECKIN_LAUNCH_PATH, method: 'POST', write: true }, async (_req, res) => {
    const result = (deps.launchDesktop ?? launchDoubaoDesktopForCheckin)()
    json(res, 200, {
      ok: result.launched,
      launched: result.launched,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    })
  })

  // 13. POST /verify/open — strictly user-triggered verification window.
  raw({ path: DOUBAO_VERIFY_OPEN_PATH, method: 'POST', write: true }, async (req, res) => {
    const body = await postBody(req)
    const accountId = typeof body.accountId === 'string' && body.accountId !== ''
      ? body.accountId
      : undefined
    const result = await (deps.openVerify?.(accountId)
      ?? Promise.resolve({ opened: false, reason: '验证窗口功能不可用' }))
    json(res, 200, { ok: true, ...result })
  })

  // 14. POST /auth/cookie — import a login from a pasted browser Cookie header.
  // The raw Cookie/Token never crosses back over the wire; only a sanitized
  // summary `{ ok, accountId, nickname }` or `{ ok: false, error }` is returned.
  raw({ path: DOUBAO_AUTH_COOKIE_PATH, method: 'POST', write: true }, async (req, res) => {
    let body: Record<string, unknown>
    try {
      body = await postBody(req)
    } catch (error) {
      if (error instanceof JsonBodyTooLargeError) return jsonPrivate(res, 413, { ok: false, error: safeMessage(error) })
      return jsonPrivate(res, 400, { ok: false, error: '请求体不是合法的 JSON 对象' })
    }
    const rawCookie = typeof body.cookie === 'string' ? body.cookie : ''
    if (rawCookie.trim() === '') {
      return jsonPrivate(res, 400, { ok: false, error: '请提供要导入的 Cookie 请求头' })
    }
    try {
      parseCookieHeader(rawCookie)
    } catch (error) {
      return jsonPrivate(res, 400, { ok: false, error: sanitizeImportError(error, rawCookie) })
    }
    const importer = deps.importCookie
    if (importer === undefined) {
      return jsonPrivate(res, 503, { ok: false, error: 'dsh-connect-doubao: importCookie is not available in this build' })
    }
    let result: { ok: boolean; accountId?: string; nickname?: string; error?: string }
    try {
      result = await importer(rawCookie)
    } catch (error) {
      return jsonPrivate(res, 500, { ok: false, error: sanitizeImportError(error, rawCookie) })
    }
    if (result?.ok === true) {
      // Whitelist only the sanitized summary fields: never echo cookie/token material.
      const accountId = typeof result.accountId === 'string'
        ? redactPastedCookie(result.accountId, rawCookie).slice(0, 128)
        : undefined
      const nickname = typeof result.nickname === 'string'
        ? redactPastedCookie(result.nickname, rawCookie).slice(0, 128)
        : undefined
      return jsonPrivate(res, 200, {
        ok: true,
        ...(accountId === undefined || accountId === '' ? {} : { accountId }),
        ...(nickname === undefined || nickname === '' ? {} : { nickname }),
      })
    }
    const message = typeof result?.error === 'string' && result.error !== ''
      ? sanitizeImportError(result.error, rawCookie)
      : 'Cookie 导入失败，请检查 Cookie 是否有效或已过期'
    return jsonPrivate(res, 400, { ok: false, error: message })
  })

  return () => {
    for (const dispose of disposers) {
      try { dispose() } catch { /* one failed disposer must not block the rest */ }
    }
  }
}

/** Re-export the credit header for the transfer export's no-store contract. */
export { DOUBAO_CREDIT_HEADER }
