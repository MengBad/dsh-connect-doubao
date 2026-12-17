import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { apply, name, inject, Config } from '../src/index'
import { createDoubaoShim } from '../src/shim'
import { DoubaoUpstreamClient, type DoubaoStreamEvent } from '../src/upstream'
import { DoubaoCatalog } from '../src/catalog-sync'
import { DoubaoCredentialStore } from '../src/auth'
import type { DoubaoCredential } from '../src/types'
import {
  DOUBAO_PROVIDER,
  DOUBAO_SAVE_PATH,
  DOUBAO_USAGE_PATH,
  DOUBAO_ACCOUNT_CREDITS_PATH,
  DOUBAO_ACCOUNTS_REFRESH_PATH,
  DOUBAO_MODELS_REFRESH_PATH,
  DOUBAO_MULTIPLIERS_REFRESH_PATH,
  DOUBAO_PROBE_PATH,
  DOUBAO_TPS_PATH,
  DOUBAO_POOL_PATH,
  DOUBAO_OAUTH_PATH,
  DOUBAO_TRANSFER_PATH,
  DOUBAO_WRITE_HEADER,
  DOUBAO_PROVIDER_DISPLAY_NAME,
} from '../src/constants'
import { DOUBAO_CHECKIN_LAUNCH_PATH } from '../src/status-routes'
import { DOUBAO_AUTH_COOKIE_PATH, DOUBAO_VERIFY_OPEN_PATH } from '../src/client/contract'

// ---------------------------------------------------------------------------
// A minimal Cordis-like ctx that records every registration and lets us fire
// inject callbacks / effects / events deterministically.
// ---------------------------------------------------------------------------
interface RouteEntry {
  kind: string
  path: string
  auth?: string
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

/** Minimal pi-ai runtime so adapter construction works without host peers. */
const fakeRuntime = {
  createProvider: (input: any) => ({ ...input, id: input.id, models: input.models ?? [] }),
  openAICompletionsApi: () => ({ stream: async function* () {} }),
  PiAiAdapter: class {
    constructor(_options: any) {}
  },
}

function makeCtx(settingsDoc: Record<string, unknown> = {}) {
  const registrations = {
    adapters: [] as Array<{ providers: string[]; adapter: unknown }>,
    directories: [] as Array<Array<Record<string, unknown>>>,
    discoveries: [] as Array<{ ns: string; fn: unknown }>,
    routes: [] as RouteEntry[],
    tools: [] as any[],
    searchProviders: [] as any[],
    events: [] as Array<{ name: string; fn: (...a: any[]) => void }>,
    configureCalls: [] as any[],
  }
  const injectors: Record<string, (child: any) => void> = {}
  const effectDisposers: Array<() => void> = []
  const adapterHandle = {
    replace: vi.fn((providers: string[]) => { adapterHandle.providers = providers }),
    providers: [] as string[],
  }
  const directoryHandle = {
    replace: vi.fn((entries: Array<Record<string, unknown>>) => { directoryHandle.entries = entries }),
    entries: [] as Array<Record<string, unknown>>,
  }
  const settingsService = {
    configure: vi.fn((presentation: unknown, owner: unknown) => {
      registrations.configureCalls.push({ presentation, owner })
      return () => {}
    }),
    describe: vi.fn(() => [{
      ns: 'dsh-connect-doubao', revision: 1, value: settingsDoc, user: settingsDoc,
    }, {
      ns: 'web', revision: 1, value: {}, user: {},
    }]),
    update: vi.fn(async () => {}),
    mutate: vi.fn(async () => {}),
  }
  const ctx: any = {
    __piAiRuntime: fakeRuntime,
    fiber: { entry: { options: { id: 'dsh-connect-doubao' } } },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    llm: {
      registerAdapter: vi.fn((providers: string[], adapter: unknown) => {
        registrations.adapters.push({ providers, adapter })
        return adapterHandle
      }),
      registerConfigurableProviders: vi.fn((entries: Array<Record<string, unknown>>) => {
        registrations.directories.push(entries)
        return directoryHandle
      }),
      registerModelDiscovery: vi.fn((ns: string, fn: unknown) => {
        registrations.discoveries.push({ ns, fn })
      }),
    },
    get: vi.fn((svc: string) => svc === 'settings' ? settingsService : undefined),
    effect: vi.fn((fn: () => (() => void) | void) => {
      const d = fn()
      if (typeof d === 'function') effectDisposers.push(d)
      return () => { /* mocked scope */ }
    }),
    inject: vi.fn((deps: string[], fn: (child: any) => void) => {
      for (const dep of deps) injectors[dep] = fn
    }),
    on: vi.fn((event: string, fn: (...a: any[]) => void) => {
      registrations.events.push({ name: event, fn })
    }),
  }
  const fire = (dep: string, child: any) => { injectors[dep]?.(child) }
  const fireWebServer = () => fire('webServer', {
    webServer: {
      register: (entry: RouteEntry) => {
        registrations.routes.push(entry)
        return () => {
          const i = registrations.routes.findIndex((r) => r.path === entry.path)
          if (i >= 0) registrations.routes.splice(i, 1)
        }
      },
    },
    effect: ctx.effect,
  })
  const fireTools = () => fire('tools', {
    tools: { register: (tool: any) => { registrations.tools.push(tool); return () => {} } },
    effect: ctx.effect,
  })
  const fireWeb = () => fire('web', {
    web: { registerSearchProvider: (p: any) => { registrations.searchProviders.push(p); return () => {} } },
    effect: ctx.effect,
  })
  return { ctx, registrations, fire, fireWebServer, fireTools, fireWeb, adapterHandle, directoryHandle, effectDisposers, settingsService }
}

function makeConfig(overrides: Record<string, unknown> = {}): any {
  return {
    enabled: true,
    accountId: '',
    lastCatalog: [],
    enabledModelIds: [],
    imageModelIds: [],
    imageSelectionExplicit: false,
    offModelIds: [],
    contextBudgets: {},
    defaultThinkingEfforts: {},
    pool: { enabled: false, memberAccountIds: [] },
    imageToolEnabled: false,
    webSearch: { enabled: false },
    trustedHosts: [],
    localProxy: { enabled: false },
    autoRefreshMultipliers: false,
    ...overrides,
  }
}

const tick = () => new Promise((r) => setImmediate(r))

describe('host assembly contract', () => {
  it('exports bare named entry points and the Config schema', () => {
    expect(name).toBe('dsh-connect-doubao')
    expect(inject).toEqual(['llm', 'settings'])
    expect(Config).toBeDefined()
  })

  it('runs the full apply lifecycle: settings, adapter/provider/discovery, 14 routes, events', async () => {
    const h = makeCtx()
    apply(h.ctx, makeConfig())

    // settings page policy configured through the injected settings service
    h.fire('settings', { settings: h.settingsService })
    expect(h.settingsService.configure).toHaveBeenCalledWith({ auto: true }, h.ctx.fiber)

    // all 14 status routes registered once
    h.fireWebServer()
    const paths = h.registrations.routes.map((r) => r.path)
    expect(paths).toHaveLength(14)
    for (const p of [
      DOUBAO_USAGE_PATH, DOUBAO_ACCOUNT_CREDITS_PATH, DOUBAO_ACCOUNTS_REFRESH_PATH,
      DOUBAO_MODELS_REFRESH_PATH, DOUBAO_MULTIPLIERS_REFRESH_PATH, DOUBAO_PROBE_PATH,
      DOUBAO_TPS_PATH, DOUBAO_POOL_PATH, DOUBAO_SAVE_PATH, DOUBAO_OAUTH_PATH,
      DOUBAO_TRANSFER_PATH, DOUBAO_CHECKIN_LAUNCH_PATH, DOUBAO_VERIFY_OPEN_PATH,
      DOUBAO_AUTH_COOKIE_PATH,
    ]) expect(paths).toContain(p)

    // volatile-update handler installed
    expect(h.registrations.events.some((e) => e.name === 'loader/volatile-update')).toBe(true)

    // adapter registration happens after shim.ready + runtime resolution
    for (let i = 0; i < 200 && h.registrations.adapters.length === 0; i++) await tick()
    expect(h.registrations.adapters.length).toBe(1)
    expect(h.registrations.adapters[0].providers).toEqual([DOUBAO_PROVIDER])
    expect(h.registrations.directories[0][0]).toMatchObject({
      provider: DOUBAO_PROVIDER,
      displayName: DOUBAO_PROVIDER_DISPLAY_NAME,
      declared: false,
    })
    expect(h.registrations.discoveries[0].ns).toBe('dsh-connect-doubao')

    // cleanup disposes all effect scopes without throwing
    expect(() => h.effectDisposers.forEach((d) => d())).not.toThrow()
  })

  it('toggles the provider with replace([]) on volatile enabled=false', async () => {
    const h = makeCtx()
    const config = makeConfig()
    apply(h.ctx, config)
    for (let i = 0; i < 200 && h.registrations.adapters.length === 0; i++) await tick()

    config.enabled = false
    const volatile = h.registrations.events.find((e) => e.name === 'loader/volatile-update')!.fn
    volatile()
    expect(h.adapterHandle.replace).toHaveBeenCalledWith([])
    expect(h.directoryHandle.replace).toHaveBeenCalledWith([])

    config.enabled = true
    volatile()
    expect(h.adapterHandle.replace).toHaveBeenLastCalledWith([DOUBAO_PROVIDER])
  })

  it('mounts and unmounts the image tool from imageToolEnabled', async () => {
    const h = makeCtx()
    const config = makeConfig({ imageToolEnabled: true })
    apply(h.ctx, config)
    h.fireTools()
    expect(h.registrations.tools).toHaveLength(1)
    expect(h.registrations.tools[0].name).toBe('doubao_draw_image')
    expect(typeof h.registrations.tools[0].execute).toBe('function')
    expect(h.registrations.tools[0].output).toBeDefined()

    config.imageToolEnabled = false
    const volatile = h.registrations.events.find((e) => e.name === 'loader/volatile-update')!.fn
    volatile()
    // The disposer is effect-scoped; the important contract is that sync did not
    // register a duplicate tool when toggled off.
    expect(h.registrations.tools).toHaveLength(1)
  })

  it('registers the web search provider only when webSearch.enabled', async () => {
    const h = makeCtx()
    const config = makeConfig({ webSearch: { enabled: true } })
    apply(h.ctx, config)
    h.fireWeb()
    for (let i = 0; i < 20; i++) await tick()
    expect(h.registrations.searchProviders.length).toBe(1)
    expect(h.registrations.searchProviders[0].id).toBe('dsh-connect-doubao-search')
  })

  it('serves the write-header gate on the __save route handler', async () => {
    const h = makeCtx()
    apply(h.ctx, makeConfig())
    h.fireWebServer()
    const save = h.registrations.routes.find((r) => r.path === DOUBAO_SAVE_PATH)!
    const call = async (headers: Record<string, string>) => {
      const state: { status?: number; body?: unknown } = {}
      const res: any = {
        writeHead: (s: number) => { state.status = s },
        end: (p: string) => { try { state.body = JSON.parse(p) } catch { state.body = p } },
        writable: true,
      }
      const payload = Buffer.from('{}')
      let sent = false
      const req: any = {
        method: 'POST', url: DOUBAO_SAVE_PATH,
        headers: { host: '127.0.0.1', ...headers },
        socket: { localAddress: '127.0.0.1' },
        on(event: string, cb: (...a: any[]) => void) {
          if (event === 'data' && !sent) { sent = true; setTimeout(() => cb(payload), 0) }
          if (event === 'end' || event === 'error') setTimeout(() => cb(event === 'end' ? undefined : null), 1)
        },
        removeAllListeners() {},
        pause() {},
      }
      await save.handler(req, res)
      return state.status
    }
    expect(await call({})).toBe(403)
    expect(await call({ [DOUBAO_WRITE_HEADER]: '1' })).toBe(200)
  })
})

describe('loopback shim live endpoints (same factory apply() uses)', () => {
  it('answers /healthz and /v1/models over real HTTP with bearer auth', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'doubao-int-'))
    const store = new DoubaoCredentialStore({ vaultDir: dir })
    const catalog = new DoubaoCatalog()
    const shim = createDoubaoShim({
      store,
      client: {
        chatStream: async () => ({ ok: false as const, kind: 'client' as const, status: 400, message: 'unused' }),
      },
      catalog,
    })
    try {
      await shim.ready
      const base = shim.baseUrl()
      const token = shim.token()
      const unauth = await fetch(`${base}/healthz`)
      expect(unauth.status).toBe(401)
      const health = await fetch(`${base}/healthz`, { headers: { authorization: `Bearer ${token}` } })
      expect(health.status).toBe(200)
      expect(await health.json()).toEqual({ ok: true })
      const models = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${token}` } })
      expect(models.status).toBe(200)
      const doc = await models.json() as { object: string; data: unknown[] }
      expect(doc.object).toBe('list')
      expect(Array.isArray(doc.data)).toBe(true)
      expect(doc.data.length).toBe(catalog.current().length)
    } finally {
      await shim.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bridgeClient conversation reuse wiring', () => {
  const fakeCredential: DoubaoCredential = {
    accountId: 'bridge-reuse-fixture',
    uid: 'uid-bridge-reuse-fixture',
    source: 'web',
    cookies: {},
    cookieHeader: '',
    issuedAtMs: Date.now(),
    provenance: 'test',
  }

  const setup = async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'doubao-bridge-reuse-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    const resolveSpy = vi.spyOn(DoubaoCredentialStore.prototype, 'resolve')
      .mockResolvedValue(fakeCredential)
    const seen: any[] = []
    const chatSpy = vi.spyOn(DoubaoUpstreamClient.prototype, 'chatStream')
      .mockImplementation(async function* (_credential: DoubaoCredential, request: any) {
        seen.push(request)
        const id = `conv-${seen.length}`
        const events: DoubaoStreamEvent[] = [
          { type: 'ack', conversationId: id },
          { type: 'text', text: 'ok' },
          { type: 'done', conversationId: id },
        ]
        for (const event of events) yield event
      } as any)
    const h = makeCtx()
    apply(h.ctx, makeConfig())
    const shim = (h.ctx as any).__doubaoShim
    for (let i = 0; i < 200 && shim === undefined; i++) await tick()
    await shim.ready
    const post = async (payload: unknown) => {
      const response = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          Host: '127.0.0.1',
          authorization: `Bearer ${shim.token()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
      expect(response.status).toBe(200)
      await response.text()
    }
    const close = async () => {
      await shim.close()
      chatSpy.mockRestore()
      resolveSpy.mockRestore()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      await rm(dir, { recursive: true, force: true })
    }
    return { seen, post, close }
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

  it('reuses a pure-chat conversation with an upstream turn-based lastMessageIndex', async () => {
    const { seen, post, close } = await setup()
    try {
      const first = {
        model: 'doubao-pro',
        stream: true,
        messages: [
          { role: 'system', content: 'SYS_RULE: keep this' },
          { role: 'user', content: 'first turn' },
        ],
      }
      await post(first)
      await settle()
      await post({
        ...first,
        messages: [
          ...first.messages,
          { role: 'assistant', content: 'first reply' },
          { role: 'user', content: 'second turn' },
        ],
      })
      expect(seen).toHaveLength(2)
      expect(seen[0].conversationId).toBeUndefined()
      expect(seen[1].conversationId).toBe('conv-1')
      expect(seen[1].lastMessageIndex).toBe(2)
      expect(seen[1].messages.map((m: any) => m.content)).toEqual(['second turn'])
    } finally {
      await close()
    }
  })

  it('skips incremental reuse for tool turns and keeps the full system prompt', async () => {
    const { seen, post, close } = await setup()
    try {
      const tools = [{
        type: 'function',
        function: { name: 'read_file', description: 'read a local file', parameters: { type: 'object' } },
      }]
      const first = {
        model: 'doubao-pro',
        stream: true,
        messages: [
          { role: 'system', content: 'SYS_RULE: tools run locally' },
          { role: 'user', content: 'read the log' },
        ],
        tools,
      }
      await post(first)
      await settle()
      await post({
        ...first,
        messages: [
          ...first.messages,
          { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"a.log"}' } }] },
          { role: 'tool', content: 'log line 1', name: 'read_file' },
          { role: 'user', content: 'continue' },
        ],
      })
      expect(seen).toHaveLength(2)
      expect(seen[1].conversationId).toBeUndefined()
      expect(seen[1].messages).toHaveLength(5)
      expect(seen[1].messages[0]).toMatchObject({ role: 'system', content: 'SYS_RULE: tools run locally' })
      expect(seen[1].messages[3]).toMatchObject({ role: 'tool', content: 'log line 1' })
    } finally {
      await close()
    }
  })
})
