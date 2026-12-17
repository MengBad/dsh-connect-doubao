#!/usr/bin/env node
/**
 * Live route smoke test for dsh-connect-doubao.
 *
 * Boots the REAL host WebServer (0.3.x from the running DSH installation,
 * NOT the stale project copy) inside an isolated process with a temporary
 * HOME/DSH_HOME, mounts lib/index.js's apply(), and drives every assertion
 * over genuine HTTP. Nothing touches the user's real ~/.dsh or running Desktop.
 *
 * Run (from this package dir):
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/live-routes.mjs
 * On Windows PowerShell:
 *   $env:ELECTRON_RUN_AS_NODE=1; & $env:DSH_NODE_EXECUTABLE scripts/live-routes.mjs
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const assert = (ok, msg) => { if (!ok) throw new Error(`ASSERT FAILED: ${msg}`) }
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) throw new Error(`ASSERT FAILED: ${name} ${detail}`)
}

// --- 1. isolated home -------------------------------------------------------
const home = await mkdtemp(join(tmpdir(), 'doubao-live-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.env.DSH_HOME = join(home, '.dsh')

// --- 2. load the running host's real packages ------------------------------
const require = createRequire(import.meta.url)
const anchor = process.env.DSH_INSTALL_DIR
const resolveFromHost = (p) => require.resolve(p, { paths: [anchor] })
const load = (pkgJsonPath, sub) => import(pathToFileURL(join(dirname(pkgJsonPath), sub)).href)

const webserverPkg = resolveFromHost('@deepseek-ai/dsh-host-webserver/package.json')
const cordisPkg = resolveFromHost('@deepseek-ai/cordis/package.json')
const { WebServer } = await load(webserverPkg, 'lib/index.js')
const { Context } = await load(cordisPkg, 'lib/index.js')

const pluginUrl = pathToFileURL(join(process.cwd(), 'lib/index.js')).href
const plugin = await import(pluginUrl)

let fiber
let disposers = []
const effectDisposers = []
try {
  const ctx = new Context()
  ctx.logger = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} })

  // WebServer defaults to `required`; every route needs an allow decision with
  // a peer carrying a live signal, otherwise authorize() answers 503.
  const offAuth = ctx.on('webserver/authorize', (request) => ({
    kind: 'allow', peer: { signal: request.signal },
  }))
  disposers.push(() => offAuth?.())

  fiber = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await fiber
  const webServer = ctx.webServer
  assert(typeof webServer.getOrigin === 'function', 'real 0.3.x webserver exposes getOrigin()')
  const origin = webServer.getOrigin()

  // --- 3. mount the plugin's real apply(ctx, config) -----------------------
  // apply() registers its cleanup via ctx.effect on the calling fiber. Since we
  // call apply() directly on the root ctx (not through a plugin fiber), collect
  // those effect disposers here and run them in finally so the loopback shim's
  // HTTP listener is released and the process can exit cleanly.
  ctx.effect = (fn) => {
    const d = fn()
    if (typeof d === 'function') effectDisposers.push(d)
    return () => { /* collected; disposed explicitly in finally */ }
  }

  const config = {
    enabled: true, accountId: '', lastCatalog: [], enabledModelIds: [],
    imageModelIds: [], imageSelectionExplicit: false, offModelIds: [],
    contextBudgets: {}, defaultThinkingEfforts: {},
    pool: { enabled: false, memberAccountIds: [] },
    imageToolEnabled: false, webSearch: { enabled: false },
    trustedHosts: [], localProxy: { enabled: false },
    autoRefreshMultipliers: false, multiplierRefreshHours: 6,
  }
  // apply() needs a fiber-shaped id for the settings namespace; Context has one.
  ctx.provide('settings')
  ctx.set('settings', {
    describe: () => [],
    update: async (_ns, patch) => { Object.assign(config, patch) },
  })
  const { mkdir, writeFile } = await import('node:fs/promises')
  const vault = join(process.env.DSH_HOME, '.doubao-vault')
  await mkdir(vault, { recursive: true })
  await writeFile(join(vault, 'index.json'), JSON.stringify({ version: 1, accounts: ['a1', 'a2'].map(accountId => ({
    accountId, uid: accountId, source: 'import', issuedAtMs: Date.now(), cookies: { sentinel: 'SECRET_VALUE' },
  })) }))
  plugin.apply(ctx, config)

  const request = async (path, init = {}) => {
    const headers = { origin, 'sec-fetch-site': 'same-origin', ...(init.headers ?? {}) }
    return fetch(`${origin}${path}`, { ...init, headers })
  }

  // --- 4. assertions -------------------------------------------------------
  const usage = await request('/plugins/dsh-connect-doubao/usage?detail=fast')
  check('GET usage?detail=fast → 200', usage.status === 200, `status=${usage.status}`)
  const usageDoc = await usage.json()
  check('usage body is provider-scoped', usageDoc.provider === 'doubao', JSON.stringify(usageDoc).slice(0, 80))

  const credits = await request('/plugins/dsh-connect-doubao/account-credits')
  check('GET account-credits → 200', credits.status === 200, `status=${credits.status}`)

  const saveGet = await request('/plugins/dsh-connect-doubao/__save')
  check('GET __save → 200', saveGet.status === 200, `status=${saveGet.status}`)

  const saveNoHeader = await request('/plugins/dsh-connect-doubao/__save', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  check('POST __save without write header → 403', saveNoHeader.status === 403, `status=${saveNoHeader.status}`)

  const saveWithHeader = await request('/plugins/dsh-connect-doubao/__save', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-doubao-write': '1' },
    body: '{}',
  })
  check('POST __save with write header → 200', saveWithHeader.status === 200, `status=${saveWithHeader.status}`)

  const launchNoHeader = await request('/plugins/dsh-connect-doubao/checkin/launch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  check('POST checkin/launch without write header → 403', launchNoHeader.status === 403, `status=${launchNoHeader.status}`)

  const verifyNoHeader = await request('/plugins/dsh-connect-doubao/verify/open', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  check('POST verify/open without write header → 403', verifyNoHeader.status === 403, `status=${verifyNoHeader.status}`)

  const cookieNoHeader = await request('/plugins/dsh-connect-doubao/auth/cookie', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cookie: 'foo=bar' }),
  })
  check('POST auth/cookie without write header → 403', cookieNoHeader.status === 403, `status=${cookieNoHeader.status}`)

  const cookieBad = await request('/plugins/dsh-connect-doubao/auth/cookie', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-doubao-write': '1' },
    body: JSON.stringify({ cookie: 'foo=bar' }),
  })
  const cookieBadText = await cookieBad.text()
  check('POST auth/cookie invalid Cookie → 400', cookieBad.status === 400 && !cookieBadText.includes('foo=bar'), `status=${cookieBad.status}`)

  const bundle = JSON.stringify({
    format: 'dsh-connect-doubao-transfer', version: 1, exportedAtMs: Date.now(),
    accounts: [{
      accountId: 'a1', uid: 'u1', source: 'import', cookies: { sessionid: 'SECRET_VALUE' },
      issuedAtMs: Date.now(),
    }],
  })
  const preview = await request('/plugins/dsh-connect-doubao/transfer?action=preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-doubao-write': '1' },
    body: bundle,
  })
  check('POST transfer?action=preview → 200', preview.status === 200, `status=${preview.status}`)
  const previewText = await preview.text()
  check('transfer preview is desensitized', !previewText.includes('SECRET_VALUE') && previewText.includes('cookieCount'), previewText.slice(0, 120))

  const path = '/plugins/dsh-connect-doubao/pool'
  const write = { method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-doubao-write': '1' } }
  const state = await request(`${path}?action=state`)
  const view = await state.json()
  check('GET /pool?action=state → 200', state.status === 200 && view.ok && view.accounts.length === 2 && view.pool && view.probes && !/cookie|SECRET_VALUE/i.test(JSON.stringify(view)))
  const accountId = view.activeAccountId === 'a1' ? 'a2' : 'a1'
  const body = JSON.stringify({ accountId })
  const blocked = await request(`${path}?action=activate`, { method: 'POST', body })
  check('activate without write header → 403', blocked.status === 403 && !config.accountId)
  const activated = await request(`${path}?action=activate`, { ...write, body })
  const after = await (await request(path)).json()
  check('POST /pool?action=activate → 200 + settings + store', activated.status === 200 && (await activated.json()).ok && config.accountId === accountId && after.activeAccountId === accountId && after.accounts.some(a => a.active && a.accountId === accountId))

  // undici fetch refuses to override the Host header, so use raw http for the
  // hostile-host probe (the loopback gate reads req.headers.host).
  const { request: httpRequest } = await import('node:http')
  const hostileStatus = await new Promise((resolve, reject) => {
    const url = new URL(`${origin}/plugins/dsh-connect-doubao/usage`)
    const req = httpRequest({
      hostname: '127.0.0.1', port: url.port, path: url.pathname, method: 'GET',
      headers: { host: 'evil.example.com', origin, 'sec-fetch-site': 'same-origin' },
    }, (res) => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end()
  })
  check('non-loopback Host → 403', hostileStatus === 403, `status=${hostileStatus}`)

  const unknown = await request('/plugins/dsh-connect-doubao/definitely-unknown')
  check('unknown path → 404', unknown.status === 404, `status=${unknown.status}`)

  console.log(`\nALL ${results.length} LIVE ASSERTIONS PASSED`)
} finally {
  // Dispose the plugin's effect scopes first (this closes the loopback shim),
  // then the WebServer fiber, then the authorize hook, then the temp home.
  for (const d of effectDisposers.reverse()) {
    try { await d() } catch {}
  }
  if (fiber) await fiber.dispose()
  for (const d of disposers.reverse()) { try { d() } catch {} }
  await rm(home, { recursive: true, force: true })
  console.log('CLEANUP  temp home removed; shim + webserver disposed')
}
