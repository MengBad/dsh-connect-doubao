import { useEffect, useState } from 'react'
import {
  DOUBAO_POOL_PATH,
  DOUBAO_USAGE_PATH,
  DOUBAO_PROVIDER,
  type DoubaoQuotaWindow,
  type DoubaoUsageView,
} from './contract'
import { fetchDoubaoJson } from './request-url'

type T = (key: string, vars?: Record<string, string | number>) => string

export interface SettingsScopeLike {
  getSnapshot: () => { value: unknown }
  subscribe?: (listener: () => void) => () => void
}

function unwrap(value: unknown): any {
  let current = value
  for (let i = 0; i < 8 && current && typeof current === 'object' && typeof (current as any).get === 'function'; i += 1) {
    current = (current as any).get()
  }
  return current
}

function scopeValue(scope?: SettingsScopeLike): any {
  return scope ? unwrap(scope.getSnapshot().value) : undefined
}

function selectedProvider(projection: any): string | undefined {
  const provider = projection?.next?.provider ?? projection?.lastUsed?.provider
  if (typeof provider !== 'string' || provider === '') return undefined
  return provider.endsWith('-vision') ? provider.slice(0, -7) : provider
}

export interface ComposerCreditsGateProps {
  t: T
  position: 'composer' | 'stats'
  settingsScope?: SettingsScopeLike
  useProjection?: (name: string) => any
  hostShowCredits?: boolean
  onOpenSettings?: () => void
}

function countdown(ms: number | undefined, t: T): string {
  if (!ms) return '-'
  const seconds = Math.max(0, Math.ceil((ms - Date.now()) / 1000))
  return seconds === 0 ? t('credits.reset') : `${seconds}s`
}

function windowLabel(type: string, t: T): string {
  return t(`credits.window.${type}`)
}

/** Readout shown in composer/stats seats only for a selected Doubao session. */
export function ComposerCreditsGate(props: ComposerCreditsGateProps) {
  const { t, position, settingsScope, useProjection, hostShowCredits, onOpenSettings } = props
  const [, setRevision] = useState(0)
  const projection = useProjection?.('modelSelection')
  const provider = selectedProvider(projection)

  useEffect(() => settingsScope?.subscribe?.(() => setRevision((n) => n + 1)), [settingsScope])

  const value = scopeValue(settingsScope)
  const show = hostShowCredits === undefined ? value?.showCreditsInMainUi !== false : hostShowCredits
  const wantedPosition = value?.creditPosition === 'stats' ? 'stats' : 'composer'
  if (provider !== DOUBAO_PROVIDER || !show || wantedPosition !== position) return null
  return <ComposerCredits t={t} provider={provider} onOpenSettings={onOpenSettings} settingsScope={settingsScope} />
}

function ComposerCredits({ t, onOpenSettings, settingsScope }: { t: T; provider: string; onOpenSettings?: () => void; settingsScope?: SettingsScopeLike }) {
  const [usage, setUsage] = useState<DoubaoUsageView | undefined>()
  const [open, setOpen] = useState(false)
  const [accounts, setAccounts] = useState<any[]>([])
  const interval = Number(scopeValue(settingsScope)?.pollIntervalMs) || 300_000

  useEffect(() => {
    let live = true
    const load = async () => {
      try {
        const body = await fetchDoubaoJson<DoubaoUsageView>(`${DOUBAO_USAGE_PATH}?detail=fast`)
        if (live) setUsage(body)
      } catch {}
    }
    void load()
    const timer = setInterval(load, interval)
    return () => { live = false; clearInterval(timer) }
  }, [interval])

  const toggle = async () => {
    setOpen((value) => !value)
    if (!open) {
      try {
        const body = await fetchDoubaoJson<any>(`${DOUBAO_POOL_PATH}?action=state`)
        setAccounts(body?.accounts ?? [])
      } catch {}
    }
  }

  const switchAccount = async (accountId: string) => {
    try {
      await fetchDoubaoJson(`${DOUBAO_POOL_PATH}?action=activate`, { method: 'POST', body: JSON.stringify({ accountId }) })
      setOpen(false)
      setUsage(await fetchDoubaoJson<DoubaoUsageView>(`${DOUBAO_USAGE_PATH}?detail=fast`))
    } catch {}
  }

  const windows: DoubaoQuotaWindow[] = usage?.windows ?? []
  const primary = windows[0]
  const label = primary
    ? primary.unlimited
      ? t('credits.unlimited')
      : `${primary.remainingPercent}%`
    : t('card.quotaNone')

  return (
    <span className="dsm-doubao-popover">
      <button type="button" className={`dsm-doubao-pill${usage?.exhausted ? ' dsm-doubao-pill-warn' : ''}`} onClick={toggle}>
        {label}
      </button>
      {open ? (
        <span className="dsm-doubao-popover-card">
          <strong>{t('credits.title')}</strong>
          {windows.map((window, i) => (
            <span className="dsm-doubao-window" key={`${window.windowType}-${i}`}>
              <span>{windowLabel(window.windowType, t)}</span>
              <span>{window.unlimited ? t('credits.unlimited') : `${t('credits.remaining')} ${window.remainingPercent}%`}</span>
              <span>{countdown(window.endTimeMs, t)}</span>
            </span>
          ))}
          <span className="dsm-doubao-hint">{usage?.planName ? `${t('card.plan')}: ${usage.planName}` : ''}</span>
          {accounts.map((account) => (
            <button type="button" className="dsm-doubao-btn" key={account.accountId} onClick={() => { void switchAccount(account.accountId) }}>
              {t('credits.quickSwitch')}: {account.nickname || account.uid}
            </button>
          ))}
          {onOpenSettings ? <button type="button" className="dsm-doubao-btn" onClick={onOpenSettings}>{t('credits.openSettings')}</button> : null}
        </span>
      ) : null}
    </span>
  )
}

/**
 * Pure formatter for the turn pill: the value is the REMAINING quota share
 * (`remainingPercent`), never the amount consumed this turn. Kept separate
 * from the component so it is assertable without a browser fetch.
 */
export function turnCreditsText(
  t: T,
  window: { unlimited?: boolean; remainingPercent?: number } | undefined,
): string {
  if (!window) return ''
  const value = window.unlimited ? t('credits.unlimited') : `${window.remainingPercent ?? 0}%`
  return `${t('turn.remaining')}: ${value}`
}

/** Assistant-actions pill for the current turn, displays remaining quota. */
export function DoubaoTurnCredits({ t }: { t: T }) {
  const [usage, setUsage] = useState<DoubaoUsageView | undefined>()
  useEffect(() => {
    let live = true
    fetchDoubaoJson<DoubaoUsageView>(`${DOUBAO_USAGE_PATH}?detail=fast`)
      .then((body) => { if (live) setUsage(body) })
      .catch(() => {})
    return () => { live = false }
  }, [])
  if (!usage || usage.windows.length === 0) return null
  const window = usage.windows[0]
  return <span className="dsm-doubao-turn">{turnCreditsText(t, window)}</span>
}

export default ComposerCreditsGate
