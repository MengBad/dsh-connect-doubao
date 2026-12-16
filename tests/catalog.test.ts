import { describe, expect, it } from 'vitest'
import type { DoubaoModelInfo } from '../src/types'
import {
  FALLBACK_DOUBAO_MODELS,
  REFUSES_OFF_MODEL_IDS,
  catalogFingerprint,
  defaultEffortFor,
  deriveCatalog,
  doubaoDisplayName,
  doubaoModelInput,
  doubaoThinkingLevelMap,
  effectiveImageIds,
  normalizeModelId,
  canonicalModelIdMap,
  dedupeModels,
  mergeRoster,
  unionWithBaseline,
  repairedCatalog,
  resolveRoster,
  withEffectiveOff,
  withImageSelection,
  withLiveMultipliers,
} from '../src/catalog'
import { DoubaoCatalog } from '../src/catalog-sync'
import { CatalogSingleFlight, CATALOG_SUCCESS_TTL_MS, CATALOG_FAILURE_TTL_MS } from '../src/catalog-sync'

function model(id: string, overrides: Partial<DoubaoModelInfo> = {}): DoubaoModelInfo {
  return {
    id,
    name: id,
    modelItemKey: id,
    contextWindow: 128000,
    maxTokens: 32768,
    ...overrides,
  }
}

describe('withLiveMultipliers', () => {
  it('updates only rate fields of existing rows, never adds/removes and keeps selection', () => {
    const saved = [
      model('a', { creditMultiplier: 0.65, rateLabel: '0.65x' }),
      model('b', { creditMultiplier: 0.08, rateLabel: '0.08x' }),
    ]
    const live = [
      model('a', { creditMultiplier: 0.01, rateLabel: '0.01x' }),
      model('new-model', { creditMultiplier: 1 }),
    ]
    const next = withLiveMultipliers(saved, live)
    expect(next).toHaveLength(2)
    expect(next.map((m) => m.id)).toEqual(['a', 'b'])
    expect(next[0].creditMultiplier).toBe(0.01)
    expect(next[0].rateLabel).toBe('0.01x')
    // b not in live → keeps saved price
    expect(next[1].creditMultiplier).toBe(0.08)
    // live-only model never added
    expect(next.some((m) => m.id === 'new-model')).toBe(false)
    // original unchanged
    expect(saved[0].creditMultiplier).toBe(0.65)
  })

  it('returns the SAME array identity when nothing changed', () => {
    const saved = [model('a', { creditMultiplier: 0.65, rateLabel: '0.65x' })]
    const live = [model('a', { creditMultiplier: 0.65, rateLabel: '0.65x' })]
    expect(withLiveMultipliers(saved, live)).toBe(saved)
  })

  it('keeps the saved rate when the live row has no price', () => {
    const saved = [model('a', { creditMultiplier: 2, rateLabel: '2x' })]
    expect(withLiveMultipliers(saved, [model('a')])[0].rateLabel).toBe('2x')
  })
})

describe('roster transforms', () => {
  const saved = [model('keep', { name: 'Keep-Saved' }), model('old')]
  const live = [model('keep', { supportsImages: true }), model('fresh')]

  it('resolveRoster is live-first with saved-only rows appended', () => {
    const roster = resolveRoster(saved, live)
    expect(roster.map((m) => m.id)).toEqual(['keep', 'fresh', 'old'])
    expect(roster[0].supportsImages).toBe(true)
    expect(roster[0].name).toBe('Keep-Saved')
  })

  it('repairedCatalog matches resolveRoster', () => {
    expect(catalogFingerprint(repairedCatalog(saved, live))).toBe(catalogFingerprint(resolveRoster(saved, live)))
  })

  it('catalogFingerprint is stable over irrelevant fields', () => {
    const a = [model('a', { maxTokens: 100 })]
    const b = [model('a', { maxTokens: 999 })]
    expect(catalogFingerprint(a)).toBe(catalogFingerprint(b))
  })

  it('deriveCatalog applies selection and context budgets', () => {
    const roster = [model('a'), model('b'), model('c')]
    const derived = deriveCatalog(roster, new Set(['a', 'c']), { c: 64000 })
    expect(derived.map((m) => m.id)).toEqual(['a', 'c'])
    expect(derived[1].contextWindow).toBe(64000)
    expect(deriveCatalog(roster, new Set(), {}).map((m) => m.id)).toEqual(['a', 'b', 'c'])
  })

  it('image selection: explicit wins, otherwise auto-detect', () => {
    const roster = [model('a', { supportsImages: true }), model('b')]
    expect(effectiveImageIds(['b'], true, roster)).toEqual(['b'])
    expect(effectiveImageIds(['stale'], false, roster)).toEqual(['a'])
    const stamped = withImageSelection(roster, ['b'])
    expect(stamped[0].supportsImages).toBe(false)
    expect(stamped[1].supportsImages).toBe(true)
  })

  it('withEffectiveOff respects REFUSES_OFF_MODEL_IDS', () => {
    const offModel = model('off-able', { reasoning: { supportedEfforts: ['high'], canDisableThinking: true } })
    const refusesId = REFUSES_OFF_MODEL_IDS[0]
    const refuses = model(refusesId, { reasoning: { supportedEfforts: ['high'], canDisableThinking: true } })
    const next = withEffectiveOff([offModel, refuses], new Set([offModel.id, refusesId]))
    expect(next[0].reasoning?.defaultEffort).toBeUndefined()
    expect(next[1].reasoning?.canDisableThinking).toBe(false)
    expect(next[1].reasoning?.refusesOff).toBe(true)
  })

  it('defaultEffortFor: explicit > upstream default > middle tier', () => {
    const m = model('m', {
      reasoning: { supportedEfforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' },
    })
    expect(defaultEffortFor(m, { m: 'low' })).toBe('low')
    expect(defaultEffortFor(m, {})).toBe('high')
    expect(defaultEffortFor(m, { m: 'max' })).toBe('high') // unsupported → upstream default
    const noDefault = model('n', { reasoning: { supportedEfforts: ['low', 'medium', 'high'] } })
    expect(defaultEffortFor(noDefault, {})).toBe('medium') // middle of 3
  })
})

describe('display helpers', () => {
  it('doubaoDisplayName', () => {
    expect(doubaoDisplayName(model('x', { name: 'Doubao-Pro', creditMultiplier: 0.65, rateLabel: '0.65x' })))
      .toBe('Doubao-Pro · 0.65x')
    expect(doubaoDisplayName(model('x', { name: 'Doubao-Auto', creditMultiplier: 0, rateLabel: '免费' })))
      .toBe('Doubao-Auto · 免费')
  })

  it('doubaoModelInput and thinking level map', () => {
    expect(doubaoModelInput(model('x', { supportsImages: true }))).toEqual(['text', 'image'])
    expect(doubaoModelInput(model('x'))).toEqual(['text'])
    const map = doubaoThinkingLevelMap(model('x', { reasoning: { supportedEfforts: ['low', 'high'] } }))
    expect(map.low).toBe('low')
    expect(map.high).toBe('high')
    expect(map.medium).toBeUndefined()
    expect(map.off).toBe('off')
  })
})

describe('model id normalization and de-duplication', () => {
  it('normalizes dots to dashes so both spellings share one key', () => {
    expect(normalizeModelId('person-deepseek-v4.1-flash')).toBe('person-deepseek-v4-1-flash')
    expect(normalizeModelId('person-deepseek-v4-1-flash')).toBe('person-deepseek-v4-1-flash')
  })

  it('dedupes by normalized id, keeping the first occurrence', () => {
    const dotted = model('person-deepseek-v4.1-flash', { name: 'Dotted' })
    const dashed = model('person-deepseek-v4-1-flash', { name: 'Dashed' })
    const result = dedupeModels([dotted, dashed, model('other')])
    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('Dotted')
    expect(result.map((m) => m.id)).toEqual(['person-deepseek-v4.1-flash', 'other'])
  })

  it('canonicalModelIdMap maps normalized keys to the first canonical id', () => {
    const map = canonicalModelIdMap([model('a.b'), model('c-d')])
    expect(map['a-b']).toBe('a.b')
    expect(map['c-d']).toBe('c-d')
  })

  it('mergeRoster treats dotted live id as the same row as the dashed baseline', () => {
    const baseline = [model('person-deepseek-v4-1-flash', { name: 'Base', creditMultiplier: 0.5, rateLabel: '0.5x' })]
    const live = [model('person-deepseek-v4.1-flash', { supportsImages: true })]
    const merged = mergeRoster(baseline, live)
    expect(merged).toHaveLength(1)
    expect(merged[0].name).toBe('Base')
    expect(merged[0].supportsImages).toBe(true)
  })
})

describe('baseline union (additive)', () => {
  it('appends missing baseline models without dropping the live ones', () => {
    const sparseMenu = [model('keep', { supportsImages: true })]
    const result = unionWithBaseline(sparseMenu, [model('keep'), model('base-2'), model('base-3')])
    expect(result.map((m) => m.id)).toEqual(['keep', 'base-2', 'base-3'])
    expect(result[0].supportsImages).toBe(true) // live row kept its capability
  })

  it('DoubaoCatalog.unionBaseline never shrinks the current roster', () => {
    const catalog = new DoubaoCatalog([model('a'), model('b'), model('c')], 'saved')
    catalog.unionBaseline([model('a')], 'derived')
    expect(catalog.current().map((m) => m.id)).toEqual(['a', 'b', 'c'])
    expect(catalog.origin).toBe('derived')
  })
})

describe('CatalogSingleFlight', () => {
  it('coalesces concurrent callers into one upstream fetch', async () => {
    const flight = new CatalogSingleFlight(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return [model('live')]
    })
    const [a, b, c] = await Promise.all([flight.run(), flight.run(), flight.run()])
    expect(flight.calls).toBe(1)
    expect(a?.[0].id).toBe('live')
    expect(b).toBe(a)
    expect(c).toBe(a)
  })

  it('caches a success for 60s and a failure for 10m', async () => {
    let n = 0
    const flight = new CatalogSingleFlight(async () => {
      n += 1
      if (n === 1) return [model('ok')]
      throw new Error('upstream down')
    })
    expect((await flight.run(1000))?.[0].id).toBe('ok')
    // still inside success TTL → no new call
    expect((await flight.run(1000 + CATALOG_SUCCESS_TTL_MS - 1))?.[0].id).toBe('ok')
    expect(flight.calls).toBe(1)
    // success expired → one failing call, cached 10m
    expect(await flight.run(1000 + CATALOG_SUCCESS_TTL_MS)).toBeUndefined()
    expect(flight.calls).toBe(2)
    // inside failure TTL → no retry
    expect(await flight.run(1000 + CATALOG_SUCCESS_TTL_MS + CATALOG_FAILURE_TTL_MS - 1)).toBeUndefined()
    expect(flight.calls).toBe(2)
    // failure expired → retry
    await flight.run(1000 + CATALOG_SUCCESS_TTL_MS + CATALOG_FAILURE_TTL_MS)
    expect(flight.calls).toBe(3)
  })
})

describe('DoubaoCatalog', () => {
  it('tracks origin, usability, live roster and degraded reason', () => {
    const catalog = new DoubaoCatalog()
    expect(catalog.current().length).toBe(FALLBACK_DOUBAO_MODELS.length)
    expect(catalog.origin).toBe('fallback')
    expect(catalog.hasLiveRoster()).toBe(false)
    catalog.setUsable(true)
    expect(catalog.usable).toBe(true)
    catalog.set([model('live')], 'upstream', 'partial')
    expect(catalog.current()[0].id).toBe('live')
    expect(catalog.origin).toBe('upstream')
    expect(catalog.hasLiveRoster()).toBe(true)
    expect(catalog.degraded).toBe('partial')
  })

  it('applyLiveMultipliers does not add/remove rows', () => {
    const catalog = new DoubaoCatalog([model('a', { creditMultiplier: 1 })], 'saved')
    const changed = catalog.applyLiveMultipliers([model('a', { creditMultiplier: 2, rateLabel: '2x' }), model('b')])
    expect(changed).toBe(true)
    expect(catalog.current().map((m) => m.id)).toEqual(['a'])
    expect(catalog.current()[0].creditMultiplier).toBe(2)
  })
})
