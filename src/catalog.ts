/**
 * Doubao model catalog: static fallback table + pure transform functions.
 *
 * Mirrors the WorkBuddy bundle's catalog module. Selection fields
 * (`enabledModelIds` / `imageModelIds` / context budgets) are NEVER part of a
 * roster — they are stamped on by the pure functions here, so a price refresh
 * or a roster repair can never drop a user's tick.
 */

import type { DoubaoModelInfo, DoubaoReasoning } from './types'

/** pi-ai thinking tiers, in DSH order (`off` is handled separately). */
export const THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

/** Models whose thinking cannot be disabled by the user's `off` selection. */
export const REFUSES_OFF_MODEL_IDS: readonly string[] = Object.freeze([
  'doubao-thinking-pro',
  'deepseek-r1',
])

function reasoning(
  efforts: string[],
  defaultEffort: string,
  canDisableThinking = true,
): DoubaoReasoning {
  return { supportedEfforts: efforts, defaultEffort, canDisableThinking }
}

/**
 * Static fallback roster, mirroring the live web model menu captured on
 * 2026-12-15 (21 real models). Used only until a live `_ROUTER_DATA` read
 * succeeds; `creditMultiplier`/`rateLabel` are refreshed from the live answer.
 * `id` is the upstream `model_item_key`, so a chat request always names the
 * exact model the web client would send.
 */
export const FALLBACK_DOUBAO_MODELS: DoubaoModelInfo[] = [
  {
    id: '9', name: '自动', modelItemKey: '9', modeId: '3', conversationMode: 'office',
    contextWindow: 256000, maxTokens: 32768, creditMultiplier: 0, rateLabel: '小额免费',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'medium', 'high'], 'high'),
  },
  {
    id: 'person-deepseek-v4-1-flash-261017', name: 'DeepSeek V4.1 Flash', modelItemKey: 'person-deepseek-v4-1-flash-261017',
    modeId: '3', conversationMode: 'office', contextWindow: 300000, maxTokens: 32768,
    creditMultiplier: 0.01, rateLabel: '限时优惠 0.01x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'seed-2-2-preview', name: '豆包 2.2 Preview', modelItemKey: 'seed-2-2-preview',
    modeId: '3', conversationMode: 'office', contextWindow: 256000, maxTokens: 32768,
    creditMultiplier: 0.05, rateLabel: '限时优惠 0.05x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high'], 'high'),
  },
  {
    id: 'seed-lite-7b', name: '豆包 2.1 Lite', modelItemKey: 'seed-lite-7b',
    modeId: '3', conversationMode: 'office', contextWindow: 256000, maxTokens: 32768,
    creditMultiplier: 0.01, rateLabel: '限时优惠 0.01x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high'], 'high'),
  },
  {
    id: '0', name: '快速', modelItemKey: '0', modeId: '1', conversationMode: 'chat',
    contextWindow: 128000, maxTokens: 32768, supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high'], 'low'),
  },
  {
    id: '3', name: '专家', modelItemKey: '3', modeId: '1', conversationMode: 'chat',
    contextWindow: 128000, maxTokens: 32768, supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high'], 'medium'),
  },
  {
    id: '5', name: '豆包 2.1 Pro', modelItemKey: '5', modeId: '3', conversationMode: 'office',
    contextWindow: 256000, maxTokens: 32768, creditMultiplier: 0.65, rateLabel: '0.65x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'medium', 'high'], 'high'),
  },
  {
    id: 'person-glm-5-4', name: 'GLM 5.4', modelItemKey: 'person-glm-5-4', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.8, rateLabel: '0.80x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'high', 'max'], 'high'),
  },
  {
    id: 'person-qwen4-max', name: 'Qwen 4 Max', modelItemKey: 'person-qwen4-max', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.47, rateLabel: '0.47x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'high', 'xhigh'], 'high'),
  },
  {
    id: 'person-kimi-k3-1-pro-261111', name: 'Kimi K3.1 Pro', modelItemKey: 'person-kimi-k3-1-pro-261111',
    modeId: '3', conversationMode: 'office', contextWindow: 300000, maxTokens: 32768,
    creditMultiplier: 0.95, rateLabel: '0.95x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'person-kimi-k3-1-pro-highspeed-261111', name: 'Kimi K3.1 Pro 高速', modelItemKey: 'person-kimi-k3-1-pro-highspeed-261111',
    modeId: '3', conversationMode: 'office', contextWindow: 300000, maxTokens: 32768,
    creditMultiplier: 1.44, rateLabel: '1.44x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'person-kimi-k3-261111', name: 'Kimi K3', modelItemKey: 'person-kimi-k3-261111',
    modeId: '3', conversationMode: 'office', contextWindow: 300000, maxTokens: 32768,
    creditMultiplier: 1.48, rateLabel: '1.48x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'person-glm-5-3-261111', name: 'GLM 5.3', modelItemKey: 'person-glm-5-3-261111', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.8, rateLabel: '0.80x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'high', 'max'], 'high'),
  },
  {
    id: 'person-glm-5-3-flash-261111', name: 'GLM 5.3 Flash', modelItemKey: 'person-glm-5-3-flash-261111',
    modeId: '3', conversationMode: 'office', contextWindow: 300000, maxTokens: 32768,
    creditMultiplier: 0.08, rateLabel: '0.08x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'high', 'max'], 'high'),
  },
  {
    id: 'person-deepseek-v4-pro-ga-260813', name: 'DeepSeek V4 Pro', modelItemKey: 'person-deepseek-v4-pro-ga-260813',
    modeId: '3', conversationMode: 'office', contextWindow: 300000, maxTokens: 32768,
    creditMultiplier: 0.46, rateLabel: '0.46x', supportsImages: true, multimodal: true,
    reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'person-qwen3-8-max', name: 'Qwen 3.8 Max', modelItemKey: 'person-qwen3-8-max', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.74, rateLabel: '0.74x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'high', 'xhigh'], 'high'),
  },
  {
    id: 'person-qwen3-8-flash', name: 'Qwen 3.8 Flash', modelItemKey: 'person-qwen3-8-flash', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.05, rateLabel: '0.05x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'high', 'xhigh'], 'high'),
  },
  {
    id: 'person-minimax-m4', name: 'MiniMax M4', modelItemKey: 'person-minimax-m4', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.38, rateLabel: '0.38x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'person-step-5', name: 'Step 5', modelItemKey: 'person-step-5', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.38, rateLabel: '0.38x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'medium', 'high', 'xhigh', 'max'], 'high'),
  },
  {
    id: 'person-mimo-v2-6-pro', name: 'MiMo V2.6 Pro', modelItemKey: 'person-mimo-v2-6-pro', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.07, rateLabel: '0.07x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'medium', 'high'], 'high'),
  },
  {
    id: 'person-mimo-v2-6-flash', name: 'MiMo V2.6 Flash', modelItemKey: 'person-mimo-v2-6-flash', modeId: '3', conversationMode: 'office',
    contextWindow: 300000, maxTokens: 32768, creditMultiplier: 0.03, rateLabel: '0.03x',
    supportsImages: true, multimodal: true, reasoning: reasoning(['low', 'medium', 'high'], 'high'),
  },
]

export function fallbackModelsFor(): DoubaoModelInfo[] {
  return FALLBACK_DOUBAO_MODELS.map((model) => ({ ...model }))
}

// ---------------------------------------------------------------------------
// Stable ID normalization + de-duplication
// ---------------------------------------------------------------------------

/**
 * Normalize a model id into its stable comparison key. Upstream sometimes
 * emits `person-deepseek-v4.1-flash` where the baseline uses
 * `person-deepseek-v4-1-flash`; treating the two as different produced
 * duplicate rows in the served catalog. Dots collapse to dashes so both spell
 * the same key.
 */
export function normalizeModelId(id: string): string {
  return id.replace(/\./gu, '-')
}

/** Map each normalized id to the first (canonical) id seen. */
export function canonicalModelIdMap(models: DoubaoModelInfo[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const model of models) {
    const key = normalizeModelId(model.id)
    if (map[key] === undefined) map[key] = model.id
  }
  return map
}

/** De-duplicate by normalized id, keeping the first occurrence. */
export function dedupeModels(models: DoubaoModelInfo[]): DoubaoModelInfo[] {
  const seen = new Set<string>()
  const out: DoubaoModelInfo[] = []
  for (const model of models) {
    const key = normalizeModelId(model.id)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(model)
  }
  return out
}

/**
 * Overlay live capability onto a saved entry. The saved row keeps IDENTITY
 * (id/name/context window); the live row contributes capability fields only.
 */
function overlayLiveCapabilities(
  saved: DoubaoModelInfo,
  live: DoubaoModelInfo | undefined,
): DoubaoModelInfo {
  if (!live) return saved
  const overlay: Partial<DoubaoModelInfo> = {}
  if (live.reasoning !== undefined) overlay.reasoning = live.reasoning
  if (live.supportsImages !== undefined) overlay.supportsImages = live.supportsImages
  if (live.multimodal !== undefined) overlay.multimodal = live.multimodal
  if (Object.keys(overlay).length === 0) return saved
  return { ...saved, ...overlay }
}

/**
 * The live roster, with saved-only models appended. Live order is preserved;
 * live wins on every shared id.
 */
export function mergeRoster(
  saved: DoubaoModelInfo[],
  live: DoubaoModelInfo[],
): DoubaoModelInfo[] {
  const savedByKey = new Map<string, DoubaoModelInfo>()
  for (const model of saved) {
    const key = normalizeModelId(model.id)
    if (!savedByKey.has(key)) savedByKey.set(key, model)
  }
  const merged: DoubaoModelInfo[] = []
  const seen = new Set<string>()
  for (const model of live) {
    const key = normalizeModelId(model.id)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(overlayLiveCapabilities(savedByKey.get(key) ?? model, model))
  }
  for (const model of saved) {
    const key = normalizeModelId(model.id)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(model)
  }
  return merged
}

/**
 * SSR `/chat` menu union with the built-in baseline: live rows win, any
 * baseline row whose normalized id is absent is appended. This is strictly
 * additive — a free/Feishu account menu that lists only two models never
 * overwrites the full baseline roster.
 */
export function unionWithBaseline(
  live: DoubaoModelInfo[],
  baseline: DoubaoModelInfo[] = FALLBACK_DOUBAO_MODELS,
): DoubaoModelInfo[] {
  return mergeRoster(baseline, live)
}

/** The roster served by an upstream read: live-first, saved rows kept. */
export function resolveRoster(
  saved: DoubaoModelInfo[],
  live: DoubaoModelInfo[],
): DoubaoModelInfo[] {
  return mergeRoster(saved, live)
}

/** Fingerprint of the fields that matter, for write-decision identity checks. */
export function catalogFingerprint(models: DoubaoModelInfo[]): string {
  return JSON.stringify(
    models.map((model) => ({
      id: model.id,
      ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
      ...(model.creditMultiplier === undefined ? {} : { creditMultiplier: model.creditMultiplier }),
      ...(model.supportsImages === undefined ? {} : { supportsImages: model.supportsImages }),
    })),
  )
}

/** The saved directory repaired against the live roster. Selection untouched. */
export function repairedCatalog(
  saved: DoubaoModelInfo[],
  live: DoubaoModelInfo[],
): DoubaoModelInfo[] {
  return mergeRoster(saved, live)
}

/**
 * Overlay ONLY price fields onto saved rows. Never adds or removes a row,
 * never touches a user selection, and keeps the saved rate when the live row
 * has no price (an absent price is not a price of zero).
 */
export function withLiveMultipliers(
  saved: DoubaoModelInfo[],
  live: DoubaoModelInfo[],
): DoubaoModelInfo[] {
  const liveById = new Map<string, DoubaoModelInfo>()
  for (const model of live) {
    const key = normalizeModelId(model.id)
    if (!liveById.has(key)) liveById.set(key, model)
  }
  let changed = false
  const next = saved.map((model) => {
    const fresh = liveById.get(normalizeModelId(model.id))
    if (!fresh) return model
    const rateChanged =
      fresh.rateLabel !== undefined &&
      (fresh.rateLabel !== model.rateLabel || fresh.creditMultiplier !== model.creditMultiplier)
    if (!rateChanged) return model
    changed = true
    return {
      ...model,
      ...(fresh.rateLabel !== undefined ? { rateLabel: fresh.rateLabel } : {}),
      ...(fresh.creditMultiplier !== undefined ? { creditMultiplier: fresh.creditMultiplier } : {}),
    }
  })
  return changed ? next : saved
}

/**
 * Apply the user's enabled-id selection and per-model context budgets. An
 * empty `enabledIds` means "no explicit selection — expose the whole roster".
 */
export function deriveCatalog(
  roster: DoubaoModelInfo[],
  enabledIds: Iterable<string>,
  contextBudgets: Record<string, number>,
): DoubaoModelInfo[] {
  const enabled = new Set([...enabledIds].map(normalizeModelId))
  return roster
    .filter((model) => enabled.size === 0 || enabled.has(normalizeModelId(model.id)))
    .map((model) => {
      const budget = contextBudgets[model.id] ?? contextBudgets[normalizeModelId(model.id)]
      if (typeof budget !== 'number' || !Number.isFinite(budget) || budget <= 0) return model
      return { ...model, contextWindow: Math.floor(budget) }
    })
}

/** Stamp image capability from the saved image-id selection. */
export function withImageSelection(
  models: DoubaoModelInfo[],
  imageIds: Iterable<string>,
): DoubaoModelInfo[] {
  const selected = new Set([...imageIds].map(normalizeModelId))
  return models.map((model) => {
    const supports = selected.has(normalizeModelId(model.id))
    if (model.supportsImages === supports && model.multimodal === supports) return model
    return { ...model, supportsImages: supports, multimodal: supports }
  })
}

/** Resolve which model ids are image-capable: explicit selection wins. */
export function effectiveImageIds(
  savedImageIds: string[],
  explicit: boolean,
  roster: DoubaoModelInfo[],
): string[] {
  if (explicit) return [...savedImageIds]
  return roster.filter((model) => model.supportsImages === true).map((model) => model.id)
}

/** Stamp effective thinking-off state. `REFUSES_OFF_MODEL_IDS` always wins. */
export function withEffectiveOff(
  models: DoubaoModelInfo[],
  offIds: Iterable<string>,
): DoubaoModelInfo[] {
  const off = new Set([...offIds].map(normalizeModelId))
  const refuses = new Set(REFUSES_OFF_MODEL_IDS.map(normalizeModelId))
  return models.map((model) => {
    const reasoningBlock = model.reasoning
    const mustRefuse = refuses.has(normalizeModelId(model.id))
    const canDisable = mustRefuse ? false : reasoningBlock?.canDisableThinking !== false
    const wantsOff = off.has(normalizeModelId(model.id)) && !mustRefuse
    const nextReasoning: DoubaoReasoning | undefined = reasoningBlock
      ? {
          ...reasoningBlock,
          canDisableThinking: canDisable,
          refusesOff: mustRefuse,
          ...(wantsOff ? { defaultEffort: undefined } : {}),
        }
      : undefined
    if (
      nextReasoning?.canDisableThinking === reasoningBlock?.canDisableThinking &&
      nextReasoning?.refusesOff === reasoningBlock?.refusesOff &&
      !wantsOff
    ) {
      return model
    }
    return { ...model, ...(nextReasoning ? { reasoning: nextReasoning } : {}) }
  })
}

/** The one tier a model dispatches at when the caller names none. */
export function defaultEffortFor(
  model: DoubaoModelInfo,
  savedEfforts: Record<string, string> = {},
): string | undefined {
  const supported = model.reasoning?.supportedEfforts ?? []
  const declared = THINKING_LEVELS.filter((level) => supported.includes(level))
  if (declared.length === 0) return undefined
  const asked = savedEfforts[model.id] ?? savedEfforts[normalizeModelId(model.id)]
  if (typeof asked === 'string' && declared.includes(asked as ThinkingLevel)) return asked
  const upstreamDefault = model.reasoning?.defaultEffort
  if (typeof upstreamDefault === 'string' && declared.includes(upstreamDefault as ThinkingLevel)) {
    return upstreamDefault
  }
  return declared[Math.floor(declared.length / 2)]
}

/** Human-facing model label with the rate badge. */
export function doubaoDisplayName(info: DoubaoModelInfo): string {
  const base = info.name || info.id
  const rate =
    info.creditMultiplier === 0 ? '免费' : info.rateLabel ?? (info.creditMultiplier !== undefined ? `x${info.creditMultiplier}` : '')
  return rate ? `${base} · ${rate}` : base
}

/** pi-ai `input` modalities for a model. */
export function doubaoModelInput(info: DoubaoModelInfo): string[] {
  return info.supportsImages === true || info.multimodal === true ? ['text', 'image'] : ['text']
}

/** Full Doubao → pi-ai thinking level mapping, filtered to declared tiers. */
export function doubaoThinkingLevelMap(info: DoubaoModelInfo): Record<string, string> {
  const supported = new Set(info.reasoning?.supportedEfforts ?? [])
  const full: Record<string, string> = {
    minimal: 'minimal',
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
    off: 'off',
  }
  if (supported.size === 0) return { ...full }
  const mapped: Record<string, string> = {}
  for (const [key, value] of Object.entries(full)) {
    if (key === 'off') mapped[key] = value
    else if (supported.has(key)) mapped[key] = value
  }
  return mapped
}
