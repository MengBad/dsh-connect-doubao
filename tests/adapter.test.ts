import { describe, expect, it, vi } from 'vitest'
import {
  REQUEST_IMAGE_BUDGETS,
  INERT_AUTH,
  DOUBAO_MODEL_IDENTITY,
  toPiModel,
  resolveDoubaoModelBadge,
  foldModernContext,
  adaptLegacyPiAiContext,
  alignAssistantIdentities,
  applyTranscriptRepair,
  prepareContext,
  withCreditHeader,
  createDoubaoAdapter,
  type DoubaoAdapterRuntime,
} from '../src/adapter'
import type { DoubaoModelInfo } from '../src/types'

const info: DoubaoModelInfo = {
  id: 'doubao-pro',
  name: 'Doubao Pro',
  modelItemKey: 'pro',
  contextWindow: 128000,
  maxTokens: 32000,
  creditMultiplier: 0.8,
  multimodal: true,
  reasoning: {
    supportedEfforts: ['low', 'high'],
    defaultEffort: 'high',
    canDisableThinking: true,
  },
}

describe('image budgets (0.2.x + 0.3.x field names)', () => {
  it('declares both generations of image caps', () => {
    expect(REQUEST_IMAGE_BUDGETS).toMatchObject({
      requestImageMaxBytes: 1048576,
      maxImageBytes: 1048576,
      requestImageBudgetCount: 14,
      maxRequestImages: 1e6,
      imageOffloadCountQuantum: 1e6,
      maxRequestImageBytes: 20971520,
      requestImagePixelBudget: 4194304,
    })
  })
})

describe('INERT_AUTH', () => {
  it('answers every ambient credential question with nothing', async () => {
    expect(await INERT_AUTH.credentials.list()).toEqual([])
    expect(await INERT_AUTH.credentials.read()).toBeUndefined()
    expect(await INERT_AUTH.authContext.fileExists()).toBe(false)
    await expect(INERT_AUTH.credentials.modify()).rejects.toThrow('no pi-ai credential lifecycle')
  })
})

describe('toPiModel', () => {
  it('builds a shim-pointed descriptor with reasoning compat and Route B affinity', () => {
    const model = toPiModel(info, 'http://127.0.0.1:1234/v1', {
      sessionAffinity: true,
      midConvoSystemMessages: true,
    }) as Record<string, unknown>
    expect(model.id).toBe('doubao-pro')
    expect(model.baseUrl).toBe('http://127.0.0.1:1234/v1')
    expect(model.provider).toBe(DOUBAO_MODEL_IDENTITY)
    expect(model.api).toBe('openai-completions')
    expect(model.name).toBe('Doubao Pro · x0.80')
    expect(model.input).toEqual(['text', 'image'])
    const compat = model.compat as Record<string, unknown>
    expect(compat.supportsReasoningEffort).toBe(true)
    expect(compat.supportsMidConvoSystemMessages).toBe(true)
    expect(compat.sendSessionAffinityHeaders).toBe(true)
    expect(compat.sessionAffinityFormat).toBe('openai')
    const map = model.thinkingLevelMap as Record<string, string | null>
    expect(map.high).toBe('high')
    expect(map.low).toBe('low')
    expect(map.off).toBe('off')
  })
})

describe('foldModernContext', () => {
  it('folds a raw envelope into a leading system message with toolsAdded', () => {
    const raw = {
      systemPrompt: 'be helpful',
      tools: [{ name: 'search' }],
      messages: [{ role: 'user', content: 'hi' }],
    }
    const folded = foldModernContext(raw) as Record<string, unknown>
    const messages = folded.messages as Array<Record<string, unknown>>
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({ role: 'system', content: 'be helpful', timestamp: 0 })
    expect(messages[0].toolsAdded).toEqual([{ name: 'search' }])
    expect(folded).not.toHaveProperty('systemPrompt')
    expect(folded).not.toHaveProperty('tools')
  })

  it('is idempotent when there is nothing to fold', () => {
    const ctx = { messages: [{ role: 'user', content: 'hi' }] }
    expect(foldModernContext(ctx)).toBe(ctx)
  })
})

describe('adaptLegacyPiAiContext', () => {
  it('unfolds a 0.87 transcript back into the flat 0.85 shape', () => {
    const normalized = {
      messages: [
        { role: 'system', content: 'be helpful', toolsAdded: [{ name: 'search' }], timestamp: 0 },
        { role: 'user', content: 'hi' },
      ],
    }
    const flat = adaptLegacyPiAiContext(normalized) as Record<string, unknown>
    expect(flat.systemPrompt).toBe('be helpful')
    expect(flat.tools).toEqual([{ name: 'search' }])
    expect((flat.messages as unknown[])[0]).toMatchObject({ role: 'user' })
  })

  it('replays toolsRemoved before toolsAdded, keyed by name', () => {
    const normalized = {
      messages: [
        { role: 'system', content: 's', toolsAdded: [{ name: 'a' }, { name: 'b' }], timestamp: 0 },
        { role: 'system', content: '', toolsRemoved: [{ name: 'a' }], toolsAdded: [{ name: 'c' }], timestamp: 0 },
        { role: 'user', content: 'hi' },
      ],
    }
    const flat = adaptLegacyPiAiContext(normalized) as Record<string, unknown>
    expect((flat.tools as Array<{ name: string }>).map((t) => t.name)).toEqual(['b', 'c'])
  })

  it('returns the same object when systemPrompt is already set', () => {
    const ctx = { systemPrompt: 'already', messages: [{ role: 'user', content: 'x' }] }
    expect(adaptLegacyPiAiContext(ctx)).toBe(ctx)
  })
})

describe('alignAssistantIdentities', () => {
  it('rewrites an owned-route assistant turn to this adapter identity', () => {
    const ctx = {
      messages: [
        { role: 'assistant', provider: 'doubao', api: 'dsh-foreign', content: [] },
        { role: 'assistant', provider: 'other', api: 'openai-completions', content: [] },
      ],
    }
    const aligned = alignAssistantIdentities(ctx) as Record<string, unknown>
    const messages = aligned.messages as Array<Record<string, unknown>>
    expect(messages[0].provider).toBe(DOUBAO_MODEL_IDENTITY)
    expect(messages[0].api).toBe('openai-completions')
    expect(messages[1].provider).toBe('other')
  })
})

describe('thinking repair', () => {
  const withThinking = [
    { role: 'assistant', provider: 'other', api: 'dsh-foreign', content: [{ type: 'thinking', text: 'foreign' }] },
    { role: 'assistant', provider: 'doubao', api: 'openai-completions', model: 'doubao-pro', content: [{ type: 'thinking', text: 'own' }] },
  ]

  it('drops cross-provider thinking by default', () => {
    const result = applyTranscriptRepair({ messages: withThinking }, undefined) as Record<string, unknown>
    const messages = result.messages as Array<Record<string, unknown>>
    expect(messages[0].content).toEqual([])
    expect((messages[1].content as unknown[]).length).toBe(1)
  })

  it('dropAllThinking removes every thinking block', () => {
    const result = applyTranscriptRepair({ messages: withThinking }, { dropAllThinking: true }) as Record<string, unknown>
    const messages = result.messages as Array<Record<string, unknown>>
    expect((messages[0].content as unknown[]).length).toBe(0)
    expect((messages[1].content as unknown[]).length).toBe(0)
  })

  it('prepareContext composes fold + align + repair for modern generation', () => {
    const raw = {
      systemPrompt: 's',
      tools: [{ name: 't' }],
      messages: withThinking,
    }
    const result = prepareContext(raw, 'modern', { dropAllThinking: true }) as Record<string, unknown>
    const messages = result.messages as Array<Record<string, unknown>>
    expect(messages[0].role).toBe('system')
    expect((messages[2].content as unknown[]).length).toBe(0)
  })
})

describe('withCreditHeader', () => {
  it('passes models through unchanged when no correlation id is live', () => {
    const api = {
      stream: vi.fn((m) => m),
      streamSimple: vi.fn((m) => m),
    }
    const wrapped = withCreditHeader(api)
    const model = { id: 'm' }
    expect((wrapped.stream as (m: unknown) => unknown)(model)).toBe(model)
  })
})

describe('createDoubaoAdapter', () => {
  function runtime(): DoubaoAdapterRuntime {
    return {
      createProvider: (input) => ({ id: input.id, name: input.name, api: input.api }),
      openAICompletionsApi: () => ({ stream: () => undefined, streamSimple: () => undefined }),
      PiAiAdapter: class {
        constructor(readonly options: Record<string, unknown>) {}
      },
    }
  }

  it('assembles an adapter, rebuilds models from the live catalog, and invalidates', () => {
    let catalog = [info]
    const handle = createDoubaoAdapter({
      shim: { baseUrl: () => 'http://127.0.0.1:4321', token: () => 'secret' },
      catalog: { current: () => catalog },
      runtime: runtime(),
    })
    expect(handle.listModels()).toHaveLength(1)
    expect((handle.listModels()[0] as Record<string, unknown>).baseUrl).toBe('http://127.0.0.1:4321/v1')
    catalog = [info, { ...info, id: 'doubao-lite' }]
    expect(handle.listModels()).toHaveLength(2)
    expect(() => handle.invalidate()).not.toThrow()
    expect(handle.adapter).toBeDefined()
  })

  it('exposes resolveModelBadge on the handle and forwards it to PiAiAdapter options', () => {
    const freeModel: DoubaoModelInfo = { ...info, id: 'doubao-free', creditMultiplier: 0, rateLabel: '限时免费' }
    const promoModel: DoubaoModelInfo = { ...info, id: 'doubao-promo', creditMultiplier: 0.5, rateLabel: '限时优惠' }
    const handle = createDoubaoAdapter({
      shim: { baseUrl: () => 'http://127.0.0.1:4321', token: () => 'secret' },
      catalog: { current: () => [info, freeModel, promoModel] },
      runtime: runtime(),
    })
    expect(handle.resolveModelBadge('doubao-free')).toEqual({ text: { zh: '限时免费', en: 'Free' }, tone: 'free' })
    expect(handle.resolveModelBadge('doubao-promo')).toEqual({ text: { zh: '限时优惠', en: '限时优惠' }, tone: 'promo' })
    expect(handle.resolveModelBadge('doubao-pro')).toBeUndefined()
    expect(handle.resolveModelBadge('missing-model')).toBeUndefined()
    const options = (handle.adapter as { options: Record<string, unknown> }).options
    expect(typeof options.resolveModelBadge).toBe('function')
    expect((options.resolveModelBadge as (id: string) => unknown)('doubao-free')).toEqual({
      text: { zh: '限时免费', en: 'Free' },
      tone: 'free',
    })
  })
})

describe('resolveDoubaoModelBadge', () => {
  it('returns a free badge when creditMultiplier is 0 or rateLabel mentions 免费', () => {
    expect(resolveDoubaoModelBadge({ ...info, creditMultiplier: 0, rateLabel: undefined })).toEqual({
      text: { zh: '免费', en: 'Free' },
      tone: 'free',
    })
    expect(resolveDoubaoModelBadge({ ...info, creditMultiplier: 0, rateLabel: '限免 · 免费' })).toEqual({
      text: { zh: '限免 · 免费', en: 'Free' },
      tone: 'free',
    })
    expect(resolveDoubaoModelBadge({ ...info, creditMultiplier: 1, rateLabel: '公测免费' })).toEqual({
      text: { zh: '公测免费', en: 'Free' },
      tone: 'free',
    })
  })

  it('returns a promo badge when rateLabel mentions 限时, 优惠, or 新上线', () => {
    for (const rateLabel of ['限时 5 折', '优惠价', '新上线']) {
      expect(resolveDoubaoModelBadge({ ...info, creditMultiplier: 0.5, rateLabel })).toEqual({
        text: { zh: rateLabel, en: rateLabel },
        tone: 'promo',
      })
    }
  })

  it('returns undefined for regular models', () => {
    expect(resolveDoubaoModelBadge(info)).toBeUndefined()
    expect(resolveDoubaoModelBadge({ ...info, creditMultiplier: 1, rateLabel: 'x1.00' })).toBeUndefined()
  })
})
