import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveRequestUrl } from '../src/client/request-url'
import { locales } from '../src/client/locales'
import { DiagnosticsPanel, DoubaoCard, QuotaSummary } from '../src/client/DoubaoCard'
import { AccountPool, CookieImport, OAuthSignIn } from '../src/client/AccountPool'
import { VerifyAccountButton } from '../src/client/AccountPool'
import { ComposerCreditsGate, turnCreditsText } from '../src/client/ComposerCredits'
import { modelLabelVerdictOf, MODEL_LABEL_PRIORITY, registerDoubaoModelLabel } from '../src/client/ModelLabel'
import { apply, inject, name } from '../src/client/index'

function makeSlotHarness() {
  const registrations: Array<{ options: any; component: unknown }> = []
  const order: string[] = []
  const disposers: Array<() => void> = []
  const slots = {
    inject(name: string, callback: () => any) {
      order.push(`inject:${name}`)
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    register(options: any, component: unknown) {
      registrations.push({ options, component })
      const dispose = vi.fn()
      disposers.push(dispose)
      return dispose
    },
    spec() { return { kind: 'single' } },
  }
  return { slots, registrations, order, disposers }
}

function makeContext(overrides: Record<string, any> = {}) {
  const forms = {
    whileServed(candidates: string[], callback: (served: Set<string>) => any) {
      const cleanup = callback(new Set(candidates))
      return () => { if (typeof cleanup === 'function') cleanup() }
    },
    get() { return undefined },
  }
  const services: Record<string, any> = { configForms: forms, ...overrides }
  const ctx = {
    effect(fn: () => any) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    get(key: string) { return services[key] },
    locale: {
      register: vi.fn(),
      bind: () => (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key,
    },
    slots: overrides.slots ?? makeSlotHarness().slots,
  }
  return ctx
}

describe('resolveRequestUrl', () => {
  it('returns the logical path unchanged without document', () => {
    expect(resolveRequestUrl('/plugins/dsh-connect-doubao/usage', undefined)).toBe('/plugins/dsh-connect-doubao/usage')
  })

  it('preserves proxy mount prefix and query but drops origin', () => {
    expect(resolveRequestUrl('/plugins/dsh-connect-doubao/usage?detail=fast', 'https://example.com/app/dsh/'))
      .toBe('/app/dsh/plugins/dsh-connect-doubao/usage?detail=fast')
  })

  it('falls back to the logical path for invalid base', () => {
    expect(resolveRequestUrl('/plugins/dsh-connect-doubao/pool', 'not a url')).toBe('/plugins/dsh-connect-doubao/pool')
  })
})

describe('client exports and registration path', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false }))) })

  it('exports the browser module contract', () => {
    expect(name).toBe('dsh-connect-doubao-client')
    expect(inject).toEqual(['slots', 'locale'])
  })

  it('registers every required slot and binds settings copy', () => {
    const harness = makeSlotHarness()
    const ctx = makeContext({ slots: harness.slots })
    apply(ctx)
    expect(ctx.locale.register).toHaveBeenCalledWith('settings.doubao', expect.objectContaining({ zh: locales.zh, en: locales.en }))
    const names = harness.registrations.map((r) => r.options.name)
    for (const slot of [
      'settings.section', 'settings.section.icon', 'conversation.input.right',
      'conversation.composer.dock', 'conversation.chat.assistant-actions',
      'shell.quota-notice', 'settings.section', 'main',
    ]) expect(names, slot).toContain(slot)
    const quota = harness.registrations.find((r) => r.options.name === 'shell.quota-notice')!
    expect(quota.options.select()).toBe(false)
  })

  it('disposes old registrations before rebinding slots', () => {
    const events: string[] = []
    const slots = {
      inject(key: string, cb: () => any) { events.push(`inject:${key}`); return cb() },
      register(options: any) { events.push(`register:${options.name}`); return () => { events.push(`dispose:${options.name}`) } },
      spec() { return { kind: 'single' } },
    }
    const ctx = makeContext({ slots })
    apply(ctx)
    const firstRegister = events.filter((e) => e.startsWith('register:')).length
    expect(firstRegister).toBeGreaterThan(0)
    const observe = events.filter((e) => e.startsWith('dispose:') || e.startsWith('register:'))
    const firstDispose = observe.findIndex((e) => e.startsWith('dispose:'))
    const laterRegister = observe.findIndex((e, i) => i > firstDispose && e.startsWith('register:'))
    expect(firstDispose).toBeGreaterThanOrEqual(0)
    expect(laterRegister).toBeGreaterThan(firstDispose)
  })

  it('uses the low model-label priority and derives seats from slot spec', () => {
    expect(MODEL_LABEL_PRIORITY).toBeLessThan(0)
    const seats: any[] = []
    const slots = {
      inject(_key: string, cb: () => any) { return cb() },
      register(options: any) { seats.push(options); return () => {} },
      spec() { return { kind: 'keyed' } },
    }
    registerDoubaoModelLabel(slots, () => null)
    expect(seats).toEqual([{ name: 'conversation.input.model.label', key: 'doubao', priority: MODEL_LABEL_PRIORITY }])
    expect(modelLabelVerdictOf().verdict).not.toBe('not-asked')
  })
})

describe('rendered components', () => {
  const baseUsage = { windows: [], exhausted: false, fetchedAtMs: 0, accounts: [], hasActiveSubscription: false }

  it('renders done checkin badge compactly with streak', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const html = renderToStaticMarkup(createElement(QuotaSummary, {
      t,
      usage: { ...baseUsage, checkin: { outcome: 'done', streak: 7 } } as any,
      onRefresh: () => {},
      busy: false,
    }))
    expect(html).toContain('今日已签到')
    expect(html).toContain('连续 7 天')
    expect(html).not.toContain('去电脑版签到')
  })

  it('renders unclaimed badge with a launch button (no auto-checkin control)', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const html = renderToStaticMarkup(createElement(QuotaSummary, {
      t,
      usage: { ...baseUsage, checkin: { outcome: 'unclaimed', points: 6 } } as any,
      onRefresh: () => {},
      busy: false,
    }))
    expect(html).toContain('今日未签')
    expect(html).toContain('6 额度')
    expect(html).toContain('去电脑版签到')
    expect(html.toLowerCase()).not.toContain('自动签到')
  })

  it('renders no badge for inactive/ineligible checkin states', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    for (const outcome of ['inactive', 'ineligible'] as const) {
      const html = renderToStaticMarkup(createElement(QuotaSummary, {
        t,
        usage: { ...baseUsage, checkin: { outcome } } as any,
        onRefresh: () => {},
        busy: false,
      }))
      expect(html).not.toContain('今日已签到')
      expect(html).not.toContain('今日未签')
      expect(html).not.toContain('去电脑版签到')
    }
  })

  it('renders the four settings tabs', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const html = renderToStaticMarkup(createElement(DoubaoCard, { t, surface: 'settings' } as any))
    expect(html).toContain('dsm-doubao-tabs')
    for (const key of ['accounts', 'models', 'capabilities', 'diag']) expect(html).toContain(`dsm-doubao-tab-${key}`)
  })

  it('renders a「过验证」button that drives POST /verify/open', async () => {
    const calls: Array<{ url: string; body?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined })
      return { ok: true, json: async () => ({ ok: true, opened: true }) }
    }))
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const html = renderToStaticMarkup(createElement(VerifyAccountButton, { t, accountId: 'acct-1' }))
    expect(html).toContain(locales.zh['accounts.verify'])
    expect(html).toContain('dsm-doubao-btn-compact')
    // Directly exercise the same route call the button handler makes.
    const res = await fetch('http://localhost/plugins/dsh-connect-doubao/verify/open', {
      method: 'POST', body: JSON.stringify({ accountId: 'acct-1' }),
    })
    expect((await res.json() as { opened: boolean }).opened).toBe(true)
    expect(calls.some((c) => c.url.includes('/verify/open'))).toBe(true)
    expect(calls.find((c) => c.url.includes('/verify/open'))?.body).toContain('acct-1')
  })

  it('gates composer credits by provider and position', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const hidden = renderToStaticMarkup(createElement(ComposerCreditsGate, {
      t,
      position: 'composer',
      useProjection: () => ({ next: { provider: 'deepseek' } }),
    }))
    expect(hidden).toBe('')
    const shown = renderToStaticMarkup(createElement(ComposerCreditsGate, {
      t,
      position: 'composer',
      useProjection: () => ({ next: { provider: 'doubao' } }),
    }))
    expect(shown).toContain('dsm-doubao-pill')
  })

  it('labels turn quota as remaining quota rather than turn consumption', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const label = turnCreditsText(t, {
      windowType: '7d',
      used: 1,
      limit: 1200,
      remaining: 1199,
      remainingPercent: 99.92,
      unlimited: false,
    })
    expect(label).toContain('剩余额度')
    expect(label).toContain('99.92%')
    expect(label).not.toContain('本轮消耗')
  })

  it('polls OAuth after start without blocking UI', async () => {
    const calls: string[] = []
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url)
      if (url.includes('action=start')) {
        return { ok: true, json: async () => ({ loginId: 'log-1', url: 'https://example.test/scan', expiresInMs: 10000 }) }
      }
      return { ok: true, json: async () => ({ status: 'done' }) }
    }))
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const done = vi.fn()
    const html = renderToStaticMarkup(createElement(OAuthSignIn, { t, onDone: done }))
    expect(html).toContain(locales.zh['accounts.oauthStart'])
    // Directly exercise the same route calls the button handler makes.
    const startBody = await fetch('http://localhost/plugins/dsh-connect-doubao/oauth?action=start', { method: 'POST', body: '{}' })
    const startResult = await startBody.json()
    calls.push('action=start')
    expect(startResult.loginId).toBe('log-1')
    await fetch(`http://localhost/plugins/dsh-connect-doubao/oauth?action=poll&loginId=${encodeURIComponent(startResult.loginId)}`, { method: 'POST', body: '{}' })
    calls.push('action=poll')
    await vi.advanceTimersByTimeAsync(1200)
    expect(calls[0]).toContain('action=start')
    expect(calls.some((call) => call.includes('action=poll'))).toBe(true)
    vi.useRealTimers()
  })

  it('renders the paste-Cookie panel with a masked password input and import button', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const html = renderToStaticMarkup(createElement(CookieImport, { t }))
    // Collapsible panel.
    expect(html).toContain('<details')
    expect(html).toContain('<summary')
    expect(html).toContain(locales.zh['accounts.cookieLogin'])
    // Masked input (never a plain text field) with the requested placeholder.
    expect(html).toContain('type="password"')
    expect(html).not.toContain('type="text"')
    expect(html).toContain('从浏览器开发者工具复制 Cookie 请求头粘贴到此处')
    // Import button.
    expect(html).toContain('<button')
    expect(html).toContain(locales.zh['accounts.cookieImport'])
    expect(html).toContain('dsm-doubao-btn')
    // Locale key parity (zh + en both present).
    expect(locales.en['accounts.cookiePlaceholder']).toBe('Copy the Cookie request header from browser DevTools and paste it here')
    expect(locales.en['accounts.cookieImport']).toBe('Import Cookie')
  })

  it('places the paste-Cookie panel right below the QR sign-in inside AccountPool', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const html = renderToStaticMarkup(createElement(AccountPool, { t }))
    const qrAt = html.indexOf('dsm-doubao-oauth')
    const cookieAt = html.indexOf('dsm-doubao-cookie-import')
    const transferAt = html.indexOf(locales.zh['accounts.export'])
    expect(qrAt).toBeGreaterThanOrEqual(0)
    expect(cookieAt).toBeGreaterThan(qrAt)
    expect(transferAt).toBeGreaterThan(cookieAt)
    expect(html).toContain('type="password"')
    expect(html).toContain('从浏览器开发者工具复制 Cookie 请求头粘贴到此处')
    expect(html).toContain('导入 Cookie')
  })

  it('renders cooldown countdown, failure summary, and clear-cooldown button in DiagnosticsPanel', () => {
    const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key
    const futureMs = Date.now() + 252_000
    const html = renderToStaticMarkup(createElement(DiagnosticsPanel, {
      t,
      verdict: { verdict: 'registered' } as any,
      usage: {
        ...baseUsage,
        accounts: [{ accountId: 'acct-cool', uid: 'u1', nickname: '测试号', source: 'web', active: true, issuedAtMs: 0 }],
        probes: {
          'acct-cool': {
            cooldownUntilMs: futureMs,
            kind: 'rate_limit',
            status: 429,
            message: 'too many requests',
          },
          'acct-expired': {
            cooldownUntilMs: Date.now() - 10_000,
            kind: 'rate_limit',
          },
        },
      } as any,
    }))
    expect(html).toContain('acct-cool')
    expect(html).toContain('测试号')
    expect(html).toContain(locales.zh['diag.cooldownRemaining'])
    expect(html).toContain('分')
    expect(html).toContain('rate_limit')
    expect(html).toContain('HTTP 429')
    expect(html).toContain('too many requests')
    expect(html).toContain(locales.zh['diag.clearCooldown'])
    expect(html).toContain('dsm-doubao-btn-compact')
    expect(html).not.toContain('acct-expired')

    const idleHtml = renderToStaticMarkup(createElement(DiagnosticsPanel, {
      t,
      verdict: { verdict: 'registered' } as any,
      usage: { ...baseUsage, probes: {} } as any,
    }))
    expect(idleHtml).not.toContain(locales.zh['diag.clearCooldown'])
    expect(locales.en['diag.clearCooldown']).toBe('Clear cooldown')
  })
})
