/**
 * Real-device regression tests (2026-12-15 restart findings):
 *  - percent-encoded sid_guard expiry, profile nickname persistence
 *  - real quota payload normalization (comma-grouped amounts, plan label)
 *  - live model menu from GET /chat/ `_ROUTER_DATA`, POST quota, brief_list fallback
 *  - account row title/expiry helpers, default-all model drafts, multi-window quota UI
 *  - model label slot only claims keyed slots (never the host's single badge)
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseSidGuardExpiry, DoubaoCredentialStore, createInMemoryCipher } from '../src/auth'
import { normalizeQuotaSummary } from '../src/quota'
import {
  DoubaoUpstreamClient, parseModelMenu, parseRouterData, parseRouterModels,
  QUOTA_ENDPOINT, BRIEF_LIST_ENDPOINT, ACCOUNT_ENDPOINT,
} from '../src/upstream'
import { FALLBACK_DOUBAO_MODELS } from '../src/catalog'
import { locales } from '../src/client/locales'
import { accountTitle, formatExpiry } from '../src/client/AccountPool'
import { toDrafts, QuotaSummary } from '../src/client/DoubaoCard'
import { registerDoubaoModelLabel, modelLabelVerdictOf, modelLabelState, MODEL_LABEL_PRIORITY } from '../src/client/ModelLabel'
import css from '../src/client/styles'
import type { DoubaoCredential, DoubaoModelInfo } from '../src/types'

const t = (key: string) => locales.zh[key as keyof typeof locales.zh] ?? key

function cred(): DoubaoCredential {
  return {
    accountId: 'acc-web', uid: 'uid-web', source: 'web',
    cookies: { sessionid: 's', sid_guard: 'guard%7C1700000000%7C86400' },
    cookieHeader: 'sessionid=s; sid_guard=guard%7C1700000000%7C86400',
    issuedAtMs: 0, provenance: 'test',
    fingerprint: { userAgent: 'UA', referer: 'https://www.doubao.com/chat/', query: { aid: '497858' } },
  }
}

describe('sid_guard expiry', () => {
  it('decodes percent-encoded real cookie form and plain form alike', () => {
    // Real cookie arrives as `guard%7C<issued>%7C<ttl>%7C...`.
    expect(parseSidGuardExpiry('guard%7C1700000000%7C86400%7Csuffix')).toBe((1700000000 + 86400) * 1000)
    expect(parseSidGuardExpiry('guard|1700000000|86400|x')).toBe((1700000000 + 86400) * 1000)
    expect(parseSidGuardExpiry('guard|1700000000000|86400000')).toBe(1700000000000 + 86400000)
    expect(parseSidGuardExpiry('garbage')).toBeUndefined()
    expect(parseSidGuardExpiry(undefined)).toBeUndefined()
  })
})

describe('quota normalization on the real payload shape', () => {
  const raw = {
    data: {
      current_subscription: { display: { product_name: '个人订阅', short_name: '免费体验' } },
      member_info: { hasActiveSubscription: false },
      incentive_quota_section: {
        entitlement_count: 2,
        window_limit_groups: [{
          feature_group: 'doubao_activity_reward_quota',
          feature_group_name: '活动赠送额度',
          window_limits: [{ window_type: 3, total_amount: '1,200', used_amount: '0', used_percent: 0, start_time: 0, end_time: 1799716354397 }],
        }],
      },
    },
  }
  it('parses comma-grouped amounts, plan name and keeps the window finite', () => {
    const s = normalizeQuotaSummary(raw, 1797317875535)
    expect(s.planName).toBe('个人订阅')
    expect(s.hasActiveSubscription).toBe(false)
    expect(s.windows).toHaveLength(1)
    const w = s.windows[0]
    expect(w.windowType).toBe('monthly')
    expect(w.total).toBe(1200)
    expect(w.used).toBe(0)
    expect(w.unlimited).toBe(false)
    expect(w.remainingPercent).toBe(100)
    expect(w.endTimeMs).toBe(1799716354397)
    expect(s.nextResetAtMs).toBe(1799716354397)
    expect(s.exhausted).toBe(false)
  })
  it('falls back to short_name when product_name is absent', () => {
    const s = normalizeQuotaSummary({ data: { current_subscription: { display: { short_name: '免费体验' } } } })
    expect(s.planName).toBe('免费体验')
  })
})

describe('live model menu from GET /chat/ _ROUTER_DATA', () => {
  // Shape captured from the real logged-in page (only a few entries kept).
  const leaf = [
    { model_item_key: '9', name: '自动', item_id: 9, default_mode: '3', conversation_mode_list: ['office', 'creation'], model_extra_params: { total_window_size: '256000' }, tag_list: [{ text: '小额免费', type: 6 }], reasoning_effort_config: { default_level: 8, option_list: [{ level: 8, name: '自动' }, { level: 3, name: '低' }, { level: 4, name: '中' }, { level: 5, name: '高' }] } },
    { model_item_key: 'person-deepseek-v4-1-flash-261017', name: 'DeepSeek V4.1 Flash', item_id: 10001, default_mode: '3', conversation_mode_list: ['office', 'creation'], model_extra_params: { memory_profile: '300k_230', total_window_size: '300000' }, tag_list: [{ text: '限时优惠 0.01x', type: 6 }], reasoning_effort_config: { default_level: 5, option_list: [{ level: 3 }, { level: 4 }, { level: 5 }, { level: 6 }, { level: 7 }] } },
    { model_item_key: '0', name: '快速', item_id: 0, default_mode: '1', conversation_mode_list: ['chat', 'creation'], tag_list: null, reasoning_effort_config: { default_level: 3, option_list: [{ level: 3 }, { level: 4 }, { level: 5 }] } },
  ]
  const rawResponse = { code: 0, data: { entry_list: [{ active_switch_conf: { menu_conf_v2: { model_list: { item_list: leaf } } } }] } }
  const page = { loaderData: { chat_layout: { chat_layout: { actionBarBriefList: { rawResponse, responseReceived: true } } } } }

  it('extracts the router JSON and decodes 21-style entries with rate, window and efforts', () => {
    const html = `<html><script>window._ROUTER_DATA = ${JSON.stringify(page)};</script></html>`
    const router = parseRouterData(html)
    expect(router).toBeTruthy()
    const models = parseRouterModels(router)
    expect(models.map((m) => m.id)).toEqual(['9', 'person-deepseek-v4-1-flash-261017', '0'])
    const auto = models[0]
    expect(auto).toMatchObject({ id: '9', name: '自动', modelItemKey: '9', modeId: '3', conversationMode: 'office', contextWindow: 256000, creditMultiplier: 0, rateLabel: '小额免费' })
    expect(auto.reasoning?.supportedEfforts).toEqual(['low', 'medium', 'high'])
    const flash = models[1]
    expect(flash).toMatchObject({ id: 'person-deepseek-v4-1-flash-261017', name: 'DeepSeek V4.1 Flash', modeId: '3', conversationMode: 'office', contextWindow: 300000, creditMultiplier: 0.01, rateLabel: '限时优惠 0.01x' })
    expect(flash.reasoning).toEqual({ supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high', canDisableThinking: true })
    expect(models[2]).toMatchObject({ id: '0', name: '快速', modeId: '1', conversationMode: 'chat' })
  })

  it('also parses a brief_list rawResponse passed directly to parseModelMenu', () => {
    expect(parseModelMenu(rawResponse).map((m) => m.id)).toEqual(['9', 'person-deepseek-v4-1-flash-261017', '0'])
    expect(parseModelMenu({ data: { entry_list: [{ active_switch_conf: { menu_conf_v2: { model_list: { item_list: leaf } } } }] } })).toHaveLength(3)
  })

  it('fetchModels falls back from brief_list to the logged-in chat page', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined })
      if (u.startsWith(BRIEF_LIST_ENDPOINT)) {
        return new Response(JSON.stringify({ code: 710010202, msg: '系统错误', message: 'common invalid param', data: null }), { status: 200 })
      }
      if (u.startsWith('https://www.doubao.com/chat/')) {
        return new Response(`<script>window._ROUTER_DATA = ${JSON.stringify(page)};</script>`, { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    const read = await client.fetchModels(cred())
    expect(read.models).toHaveLength(3)
    expect(read.degraded).toBeUndefined()
    expect(calls[0]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({ bot_id: '7338286299411103781', language_code: 'zh' })
    expect(calls[1]).toMatchObject({ method: 'GET' })
    expect(calls[1].url.startsWith('https://www.doubao.com/chat/')).toBe(true)
  })

  it('fetchQuota uses POST with the membership product line', async () => {
    const seen: Array<{ url: string; method: string; body?: string }> = []
    const fakeFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined })
      return new Response(JSON.stringify({ data: {} }), { status: 200 })
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    await client.fetchQuota(cred())
    expect(seen[0].url.startsWith(QUOTA_ENDPOINT)).toBe(true)
    expect(seen[0].method).toBe('POST')
    expect(JSON.parse(seen[0].body ?? '{}')).toEqual({ product_line: 'membership' })
  })

  it('fetchAccountProfile reads the real data.name / screen_name fields and prefers user_id_str', async () => {
    const fakeFetch = vi.fn(async (url: string | URL) => {
      expect(String(url).startsWith(ACCOUNT_ENDPOINT)).toBe(true)
      return new Response(JSON.stringify({ data: { user_id: 123, user_id_str: '9988776655443322', name: '测试昵称', screen_name: '测试昵称', avatar_url: 'x' }, message: 'success' }), { status: 200 })
    }) as unknown as typeof fetch
    const client = new DoubaoUpstreamClient({ fetchImpl: fakeFetch })
    await expect(client.fetchAccountProfile(cred())).resolves.toEqual({ uid: '9988776655443322', nickname: '测试昵称' })
  })
})

describe('real fallback roster', () => {
  it('contains only real upstream model keys, no placeholder Doubao-Pro-32k names', () => {
    expect(FALLBACK_DOUBAO_MODELS.length).toBe(21)
    const ids = FALLBACK_DOUBAO_MODELS.map((m) => m.id)
    expect(ids).toContain('9')
    expect(ids).toContain('person-deepseek-v4-1-flash-261017')
    expect(ids).toContain('person-mimo-v2-6-flash')
    expect(ids.some((id) => /pro-32k|pro-128k|pro-256k|lite-32k|doubao-auto/i.test(id))).toBe(false)
    expect(FALLBACK_DOUBAO_MODELS.every((m) => m.modelItemKey === m.id)).toBe(true)
    for (const m of FALLBACK_DOUBAO_MODELS) expect(m.contextWindow).toBeGreaterThanOrEqual(128000)
  })
})

describe('credential store updateProfile', () => {
  it('persists nickname and expiry into the sealed credential and index summary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-profile-test-'))
    try {
      const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
      const base = cred()
      await store.saveCredential(base)
      const updated = await store.updateProfile(base.accountId, { nickname: '测试昵称', expiresAtMs: 1799909579000 })
      expect(updated).toMatchObject({ accountId: base.accountId, nickname: '测试昵称', expiresAtMs: 1799909579000 })
      const reloaded = await store.credentialFor(base.accountId)
      expect(reloaded?.nickname).toBe('测试昵称')
      expect(reloaded?.expiresAtMs).toBe(1799909579000)
      const listed = (await store.accounts()).find((a) => a.accountId === base.accountId)
      expect(listed?.nickname).toBe('测试昵称')
      expect(listed?.expiresAtMs).toBe(1799909579000)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('account row helpers', () => {
  it('prefers nickname, otherwise truncates a long uid to 12 chars with ellipsis', () => {
    expect(accountTitle({ nickname: '测试昵称', uid: 'ce961adbe9ef33ca4b227a19458df026' })).toBe('测试昵称')
    expect(accountTitle({ uid: 'ce961adbe9ef33ca4b227a19458df026' })).toBe('ce961adbe9ef…')
    expect(accountTitle({ uid: 'short-id' })).toBe('short-id')
    expect(accountTitle({ accountId: '207a602c9282d7e3577dacbf' })).toBe('207a602c9282…')
  })
  it('formats expiry as an absolute date-time and "-" when absent', () => {
    expect(formatExpiry(undefined)).toBe('-')
    expect(formatExpiry(0)).toBe('-')
    expect(formatExpiry(1799909579000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })
  it('styles prevent text overflow from covering row buttons', () => {
    expect(css).toMatch(/\.dsm-doubao-row-main\{[^}]*min-width:0[^}]*overflow:hidden[^}]*flex:1 1 0/)
    expect(css).toMatch(/\.dsm-doubao-row-title\{[^}]*overflow:hidden[^}]*text-overflow:ellipsis[^}]*white-space:nowrap/)
    expect(css).toMatch(/\.dsm-doubao-row\{[^}]*overflow:hidden/)
  })
})

describe('model draft defaults', () => {
  const models: DoubaoModelInfo[] = [
    { id: '9', name: '自动', modelItemKey: '9', contextWindow: 256000, maxTokens: 32768, creditMultiplier: 0, rateLabel: '小额免费', supportsImages: true, reasoning: { supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'high' } },
    { id: '5', name: '豆包 2.1 Pro', modelItemKey: '5', contextWindow: 256000, maxTokens: 32768, creditMultiplier: 0.65, rateLabel: '0.65x', supportsImages: false, reasoning: { supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'high' } },
  ]
  it('treats an empty enabledModelIds as "all enabled" and mirrors saved choices otherwise', () => {
    const fresh = toDrafts(models, { enabledModelIds: [] })
    expect(fresh.map((d) => d.enabled)).toEqual([true, true])
    expect(fresh[0].images).toBe(true)
    expect(fresh[1].images).toBe(false)
    expect(fresh[0].effort).toBe('high')
    expect(fresh[0].contextWindow).toBe(256000)
    const chosen = toDrafts(models, { enabledModelIds: ['5'], imageModelIds: ['5'], imageSelectionExplicit: true, offModelIds: ['9'], defaultThinkingEfforts: { '9': 'low' }, contextBudgets: { '9': 64000 } })
    expect(chosen.map((d) => d.enabled)).toEqual([false, true])
    expect(chosen[0]).toMatchObject({ images: false, off: true, effort: 'low', contextWindow: 64000 })
    expect(chosen[1].images).toBe(true)
  })
})

describe('quota summary rendering', () => {
  it('renders every window with balance and reset countdown, and a refresh button', () => {
    const html = renderToStaticMarkup(createElement(QuotaSummary, {
      t,
      busy: false,
      onRefresh: () => {},
      usage: {
        provider: 'doubao', hasActiveSubscription: false, planName: '个人订阅', exhausted: false, fetchedAtMs: Date.now(), accounts: [],
        windows: [
          { windowType: '5h', total: 100, used: 25, usedPercent: 25, remainingPercent: 75, unlimited: false, exemption: false, endTimeMs: Date.now() + 3_600_000 },
          { windowType: 'monthly', total: 1200, used: 0, usedPercent: 0, remainingPercent: 100, unlimited: false, exemption: false, endTimeMs: Date.now() + 86_400_000 },
        ],
      } as any,
    }))
    expect(html).toContain('个人订阅')
    expect(html).toContain('5 小时')
    expect(html).toContain('25/100')
    expect(html).toContain('剩余 75%')
    expect(html).toContain('0/1200')
    expect(html).toContain('重置')
    expect(html).toContain('额度概览')
    expect(html).toContain('刷新')
  })
})

describe('model label slot respects host slot kind', () => {
  it('does not claim a single slot (keeps WorkBuddy/host badge intact)', () => {
    const registered: any[] = []
    let injected = false
    const slots = {
      inject(_key: string, cb: () => any) { injected = true; return cb() },
      register(options: any) { registered.push(options); return () => {} },
      spec() { return { kind: 'single' } },
    }
    registerDoubaoModelLabel(slots, () => null)
    expect(injected).toBe(true)
    expect(registered).toEqual([])
    expect(modelLabelState.slotKind).toBe('single')
    expect(modelLabelState.seats).toBe(0)
    expect(modelLabelVerdictOf().verdict).toBe('skipped')
  })
  it('registers only the doubao provider key on a keyed slot', () => {
    const registered: any[] = []
    const slots = {
      inject(_key: string, cb: () => any) { return cb() },
      register(options: any) { registered.push(options); return () => {} },
      spec() { return { kind: 'keyed' } },
    }
    registerDoubaoModelLabel(slots, () => null)
    expect(registered).toEqual([{ name: 'conversation.input.model.label', key: 'doubao', priority: MODEL_LABEL_PRIORITY }])
    expect(modelLabelVerdictOf().verdict).toBe('registered')
  })
  it('also stands down on list/chain/unknown slot kinds', () => {
    for (const kind of ['list', 'chain', undefined]) {
      const registered: any[] = []
      const slots = { inject(_k: string, cb: () => any) { return cb() }, register(o: any) { registered.push(o); return () => {} }, spec() { return kind === undefined ? undefined : { kind } } }
      registerDoubaoModelLabel(slots, () => null)
      expect(registered).toEqual([])
      expect(modelLabelVerdictOf().verdict).toBe('skipped')
    }
  })
})
