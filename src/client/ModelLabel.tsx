import { useEffect, useState } from 'react'
import { DOUBAO_PROVIDER, DOUBAO_USAGE_PATH } from './contract'
import { fetchDoubaoJson } from './request-url'

/** Keep below the host's 1017 badge at priority 0. */
export const MODEL_LABEL_PRIORITY = -105
export const DOUBAO_PROVIDER_IDS = [DOUBAO_PROVIDER]

export interface ModelLabelState {
  askedAt?: number
  injectRanAt?: number
  failure?: string
  slotKind?: string
  seats?: number
  rebinds?: number
  dispose?: () => void
}

export const modelLabelState: ModelLabelState = {}

export interface ModelLabelVerdictView {
  verdict: 'registered' | 'skipped' | 'failed' | 'parent-not-mounted' | 'not-asked'
  askedAt?: number
  injectRanAt?: number
  failure?: string
  slotKind?: string
  seats?: number
  rebinds?: number
}

export function modelLabelVerdictOf(state: ModelLabelState = modelLabelState): ModelLabelVerdictView {
  const verdict = state.failure !== undefined
    ? 'failed'
    : state.injectRanAt !== undefined
      ? (state.seats === 0 ? 'skipped' : 'registered')
      : state.askedAt !== undefined
        ? 'parent-not-mounted'
        : 'not-asked'
  return {
    verdict,
    askedAt: state.askedAt,
    injectRanAt: state.injectRanAt,
    failure: state.failure,
    slotKind: state.slotKind,
    seats: state.seats,
    rebinds: state.rebinds,
  }
}

export function publishModelLabelState(state: ModelLabelState = modelLabelState): ModelLabelVerdictView {
  const view = modelLabelVerdictOf(state)
  try {
    ;(globalThis as any).__dshDoubaoModelLabel__ = view
  } catch {
    // Diagnostics are best-effort only.
  }
  return view
}

function declaredSlotKind(slots: any, key: string): string | undefined {
  if (!slots || typeof slots.spec !== 'function') return undefined
  try {
    const spec = slots.spec(key)
    const kind = spec?.kind
    return kind === 'single' || kind === 'list' || kind === 'keyed' || kind === 'chain' ? kind : undefined
  } catch {
    return undefined
  }
}

function modelLabelSeats(params: { name: string; kind: string | undefined; providerIds: string[]; priority: number }): Array<{ name: string; key?: string; priority: number }> {
  const { name, kind, providerIds, priority } = params
  // Only a keyed slot can address our own provider rows. A `single` slot is
  // shared with the host badge / other providers: claiming it would replace
  // WorkBuddy's model label, so we deliberately stand down. The multiplier is
  // already embedded in the model display name (`doubaoDisplayName`).
  if (kind !== 'keyed') return []
  return providerIds.map((key) => ({ name, key, priority }))
}

function registerModelLabelSeats(seats: Array<{ name: string; key?: string; priority: number }>, register: (seat: { name: string; key?: string; priority: number }) => () => void): () => void {
  const claimed: Array<() => void> = []
  try {
    for (const seat of seats) claimed.push(register(seat))
  } catch (error) {
    for (const dispose of [...claimed].reverse()) { try { dispose() } catch {} }
    throw error
  }
  return () => {
    for (const dispose of [...claimed].reverse()) { try { dispose() } catch {} }
  }
}

/** Claim the model-label seats using the HOST's declared slot shape. */
export function registerDoubaoModelLabel(slots: any, component: unknown): () => void {
  modelLabelState.askedAt = Date.now()
  const refuse = (error: unknown) => {
    modelLabelState.failure = error instanceof Error ? error.message : String(error)
    console.error('[dsh-connect-doubao] model label slot failed to register (host provider unaffected):', error)
    publishModelLabelState()
  }
  try {
    return slots.inject('conversation.input.model.label', () => {
      modelLabelState.injectRanAt = Date.now()
      const kind = declaredSlotKind(slots, 'conversation.input.model.label')
      const seats = modelLabelSeats({
        name: 'conversation.input.model.label',
        kind,
        providerIds: DOUBAO_PROVIDER_IDS,
        priority: MODEL_LABEL_PRIORITY,
      })
      modelLabelState.slotKind = kind ?? 'unknown'
      modelLabelState.seats = seats.length
      if (seats.length === 0) {
        // Host slot is single/list/chain (or unknown): never register, so the
        // WorkBuddy badge and host 1017 label stay untouched.
        modelLabelState.dispose = () => {}
        publishModelLabelState()
        return () => {}
      }
      try {
        const dispose = registerModelLabelSeats(seats, (seat) => slots.register(seat, component))
        publishModelLabelState()
        return dispose
      } catch (error) {
        refuse(error)
        return () => {}
      }
    })
  } catch (error) {
    refuse(error)
    return () => {}
  }
}

const cache = { at: 0, rates: {} as Record<string, number> }
const CACHE_MS = 60_000

async function ratesNow(): Promise<Record<string, number>> {
  if (Date.now() - cache.at < CACHE_MS) return cache.rates
  try {
    const body = await fetchDoubaoJson<any>(`${DOUBAO_USAGE_PATH}?detail=fast`)
    const rates: Record<string, number> = {}
    for (const model of body?.models ?? []) {
      if (typeof model?.creditMultiplier === 'number') rates[model.id] = model.creditMultiplier
    }
    cache.rates = rates
    cache.at = Date.now()
  } catch {}
  return cache.rates
}

function badgeText(badge: unknown): string | undefined {
  if (!badge || typeof badge !== 'object') return undefined
  const text = (badge as any).text
  if (typeof text === 'string' && text !== '') return text
  if (typeof text === 'number') return String(text)
  return undefined
}

/** Inline model-picker label: Doubao rows get a multiplier chip. */
export function DoubaoModelLabel(props: any) {
  const providerId = props?.provider?.id
  const model = props?.model ?? {}
  const name = typeof model.name === 'string' ? model.name : ''
  const [rates, setRates] = useState<Record<string, number>>(cache.rates)

  useEffect(() => {
    let live = true
    ratesNow().then((next) => { if (live) setRates(next) })
    return () => { live = false }
  }, [model.id])

  if (providerId !== undefined && providerId !== DOUBAO_PROVIDER) {
    const label = badgeText(model.badge)
    return <span className="dsm-doubao-model-label">{name}{label ? <span className="dsm-doubao-tag">{label}</span> : null}</span>
  }
  const rate = rates[model.id]
  return (
    <span className="dsm-doubao-model-label">
      {name}
      {rate === undefined ? null : <span className="dsm-doubao-model-rate"> · x{rate.toFixed(2)}</span>}
    </span>
  )
}

export default DoubaoModelLabel
