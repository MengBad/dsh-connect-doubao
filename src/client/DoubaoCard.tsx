import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  type DoubaoUsageView,
  type DoubaoClearCooldownResult,
  type DoubaoDiagProbeView,
  DOUBAO_MULTIPLIERS_REFRESH_PATH,
  DOUBAO_MODELS_REFRESH_PATH,
  DOUBAO_POOL_PATH,
  DOUBAO_PROBE_PATH,
  DOUBAO_SAVE_PATH,
  DOUBAO_TPS_PATH,
  DOUBAO_USAGE_PATH,
  DOUBAO_CHECKIN_LAUNCH_PATH,
  type DoubaoModelInfo,
  type DoubaoCheckinView,
} from './contract'
import { fetchDoubaoJson } from './request-url'
import { PluginIcon, setPluginIconStyle, usePluginIconStyle } from './icon'
import { ensureStyles } from './styles'
import { AccountPool, formatExpiry } from './AccountPool'
import { modelLabelVerdictOf } from './ModelLabel'

interface CardUsage extends DoubaoUsageView {
  probes?: Record<string, DoubaoDiagProbeView>
  models?: DoubaoModelInfo[]
  sidebarPanelEnabled?: boolean
  checkin?: DoubaoCheckinView
}

type T = (key: string, vars?: Record<string, string | number>) => string

export interface SettingsScopeLike {
  getSnapshot: () => { value: unknown }
  set: (field: string, value: unknown) => Promise<unknown> | unknown
  subscribe?: (listener: () => void) => () => void
}

export interface DoubaoCardProps {
  t: T
  settingsScope?: SettingsScopeLike
  surface?: 'settings' | 'page'
  backToConversation?: () => void
  setSidebarPanelWanted?: (next: boolean) => void
  modelLabelVerdict?: () => unknown
}

type TabKey = 'accounts' | 'models' | 'capabilities' | 'diag'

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

async function write(scope: SettingsScopeLike | undefined, field: string, value: unknown): Promise<void> {
  if (!scope) return
  await scope.set(field, value)
}

interface ModelDraft {
  id: string
  name: string
  enabled: boolean
  multiplier?: number
  contextWindow: number
  effort: string
  images: boolean
  off: boolean
}

export function toDrafts(models: DoubaoModelInfo[], value: any): ModelDraft[] {
  const enabled = new Set<string>(Array.isArray(value?.enabledModelIds) ? value.enabledModelIds : [])
  // WorkBuddy parity: an empty `enabledModelIds` means "never chosen" → all models enabled.
  const defaultAll = enabled.size === 0
  const images = new Set<string>(value?.imageModelIds ?? [])
  const explicitImages = value?.imageSelectionExplicit === true
  const off = new Set<string>(value?.offModelIds ?? [])
  const budgets: Record<string, number> = value?.contextBudgets ?? {}
  const efforts: Record<string, string> = value?.defaultThinkingEfforts ?? {}
  return models.map((model) => {
    const supported = model.reasoning?.supportedEfforts ?? []
    const effort = efforts[model.id] ?? model.reasoning?.defaultEffort
      ?? (supported.includes('high') ? 'high' : supported[0] ?? '')
    return {
      id: model.id,
      name: model.name,
      enabled: defaultAll ? true : enabled.has(model.id),
      multiplier: model.creditMultiplier,
      contextWindow: budgets[model.id] ?? model.contextWindow,
      effort,
      images: explicitImages ? images.has(model.id) : model.supportsImages === true,
      off: off.has(model.id),
    }
  })
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

function formatRemaining(ms: number, t: T): string {
  if (ms <= 0) return `0${t('credits.unit.s')}`
  const totalSec = Math.floor(ms / 1000)
  const d = Math.floor(totalSec / 86400)
  const h = Math.floor((totalSec % 86400) / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  if (d > 0) return `${d}${t('credits.unit.d')} ${h}${t('credits.unit.h')} ${m}${t('credits.unit.m')}`
  if (h > 0) return `${h}${t('credits.unit.h')} ${m}${t('credits.unit.m')}`
  if (m > 0) return `${m}${t('credits.unit.m')} ${s}${t('credits.unit.s')}`
  return `${s}${t('credits.unit.s')}`
}

function CheckinBadge({ checkin, onRefresh }: { checkin?: DoubaoCheckinView; onRefresh: () => void }) {
  const [launching, setLaunching] = useState(false)
  const [hint, setHint] = useState<string | undefined>()

  if (checkin === undefined) return null

  // Inactive / failed states stay compact: no badge, no extra vertical space.
  if (checkin.outcome === 'inactive' || checkin.outcome === 'ineligible') return null

  if (checkin.outcome === 'done') {
    return (
      <span className="dsm-doubao-pill" title={checkin.message}>
        ✔ 今日已签到{checkin.streak === undefined ? '' : `（连续 ${checkin.streak} 天）`}
      </span>
    )
  }

  if (checkin.outcome === 'unclaimed') {
    const launch = async () => {
      setLaunching(true)
      setHint(undefined)
      try {
        const result = await fetchDoubaoJson<{ ok: boolean; launched: boolean; reason?: string }>(
          DOUBAO_CHECKIN_LAUNCH_PATH,
          { method: 'POST', body: '{}' },
        )
        if (result.ok && result.launched) {
          setHint('已拉起豆包电脑版，签到完成后点刷新即可更新额度')
        } else {
          setHint('未能自动拉起豆包电脑版，请手动打开豆包电脑版完成签到')
        }
      } catch {
        setHint('拉起豆包电脑版失败，请手动打开豆包电脑版完成签到')
      } finally {
        setLaunching(false)
      }
    }
    return (
      <span className="dsm-doubao-row-actions">
        <span className="dsm-doubao-pill dsm-doubao-pill-warn">
          今日未签 · 可领 {checkin.points === undefined ? '' : `${checkin.points} `}额度
        </span>
        <button type="button" className="dsm-doubao-btn" disabled={launching} onClick={() => { void launch() }}>
          {launching ? '拉起中…' : '去电脑版签到'}
        </button>
        {hint === undefined ? null : (
          <>
            <span className="dsm-doubao-hint">{hint}</span>
            <button type="button" className="dsm-doubao-btn" onClick={onRefresh}>刷新额度</button>
          </>
        )}
      </span>
    )
  }

  return null
}

export function QuotaSummary({ t, usage, onRefresh, busy }: { t: T; usage?: CardUsage; onRefresh: () => void; busy: boolean }) {
  const now = useNow(30_000)
  const windows = usage?.windows ?? []
  return (
    <div className="dsm-doubao-quota">
      <span className="dsm-doubao-hint">{t('card.quota')}</span>
      {usage?.exhausted ? <span className="dsm-doubao-pill dsm-doubao-pill-warn">{t('card.quotaExhausted')}</span> : null}
      {usage?.planName ? <span className="dsm-doubao-tag">{t('card.plan')}: {usage.planName}</span> : null}
      <CheckinBadge checkin={usage?.checkin} onRefresh={onRefresh} />
      {windows.length === 0 ? <span className="dsm-doubao-hint">{t('card.quotaNone')}</span> : (
        <div className="dsm-doubao-quota-windows">
          {windows.map((window, index) => (
            <span className="dsm-doubao-pill" key={`${window.windowType}-${index}`}>
              {t(`credits.window.${window.windowType}`)}
              {window.unlimited
                ? ` ${t('credits.unlimited')}`
                : ` ${window.used}/${window.total} · ${t('credits.remaining')} ${window.remainingPercent}%`}
              {window.endTimeMs ? ` · ${t('credits.reset')} ${formatRemaining(window.endTimeMs - now, t)}` : ''}
            </span>
          ))}
        </div>
      )}
      <span className="dsm-doubao-spacer" />
      <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={onRefresh}>{t('card.refresh')}</button>
    </div>
  )
}

export function ModelsPanel({ t, settingsScope, usage, reload }: { t: T; settingsScope?: SettingsScopeLike; usage?: CardUsage; reload: () => Promise<void> }) {
  const value = scopeValue(settingsScope)
  const [draft, setDraft] = useState<ModelDraft[]>(() => toDrafts(usage?.models ?? [], value))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => { setDraft(toDrafts(usage?.models ?? [], value)) }, [usage?.models, settingsScope])

  const patch = (id: string, next: Partial<ModelDraft>) => setDraft((rows) => rows.map((row) => row.id === id ? { ...row, ...next } : row))

  const save = async () => {
    setBusy(true)
    setMessage('')
    try {
      await fetchDoubaoJson(`${DOUBAO_SAVE_PATH}`, {
        method: 'POST',
        body: JSON.stringify({
          enabledModelIds: draft.filter((m) => m.enabled).map((m) => m.id),
          imageModelIds: draft.filter((m) => m.images).map((m) => m.id),
          offModelIds: draft.filter((m) => m.off).map((m) => m.id),
          contextBudgets: Object.fromEntries(draft.map((m) => [m.id, m.contextWindow])),
          defaultThinkingEfforts: Object.fromEntries(draft.filter((m) => m.effort).map((m) => [m.id, m.effort])),
        }),
      })
      setMessage(t('models.saved'))
      void write(settingsScope, 'enabledModelIds', draft.filter((m) => m.enabled).map((m) => m.id))
      void write(settingsScope, 'imageModelIds', draft.filter((m) => m.images).map((m) => m.id))
      void write(settingsScope, 'offModelIds', draft.filter((m) => m.off).map((m) => m.id))
      void write(settingsScope, 'contextBudgets', Object.fromEntries(draft.map((m) => [m.id, m.contextWindow])))
      void write(settingsScope, 'defaultThinkingEfforts', Object.fromEntries(draft.filter((m) => m.effort).map((m) => [m.id, m.effort])))
      await reload()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const refreshCatalog = async (path: string) => {
    setBusy(true)
    try {
      await fetchDoubaoJson(path, { method: 'POST', body: '{}' })
      await reload()
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const testModel = async (id: string, speed: boolean) => {
    setBusy(true)
    try {
      const body = await fetchDoubaoJson<any>(`${speed ? DOUBAO_TPS_PATH : DOUBAO_PROBE_PATH}?model=${encodeURIComponent(id)}`, {
        method: 'POST',
        body: '{}',
      })
      setMessage(`${id}: ${JSON.stringify(body)}`)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dsm-doubao-section">
      <h4>{t('models.title')}</h4>
      <div className="dsm-doubao-row-actions">
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void refreshCatalog(DOUBAO_MODELS_REFRESH_PATH) }}>{t('models.refresh')}</button>
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void refreshCatalog(DOUBAO_MULTIPLIERS_REFRESH_PATH) }}>{t('models.refreshMultipliers')}</button>
        <label className="dsm-doubao-field">
          <input type="checkbox" checked={value?.autoRefreshMultipliers !== false} onChange={(e) => { void write(settingsScope, 'autoRefreshMultipliers', e.target.checked) }} />
          {t('models.autoMultipliers')}
        </label>
      </div>
      {draft.length === 0 ? <p className="dsm-doubao-hint">{t('models.none')}</p> : (
        <table className="dsm-doubao-table">
          <thead><tr>
            <th>{t('models.enabled')}</th><th>{t('models.name')}</th><th>{t('models.multiplier')}</th>
            <th>{t('models.defaultEffort')}</th><th>{t('models.images')}</th><th>{t('models.offThinking')}</th>
            <th>{t('models.contextBudget')}</th><th>{t('accounts.test')}</th>
          </tr></thead>
          <tbody>
            {draft.map((model) => (
              <tr key={model.id}>
                <td><input type="checkbox" checked={model.enabled} onChange={(e) => patch(model.id, { enabled: e.target.checked })} /></td>
                <td>{model.name}{model.multiplier === 0 ? <span className="dsm-doubao-tag">{t('models.free')}</span> : null}</td>
                <td>{model.multiplier === undefined ? '-' : `x${model.multiplier.toFixed(2)}`}</td>
                <td>
                  <select value={model.effort} onChange={(e) => patch(model.id, { effort: e.target.value })}>
                    <option value="">-</option>
                    {(usage?.models?.find((m) => m.id === model.id)?.reasoning?.supportedEfforts ?? []).map((effort) => <option key={effort} value={effort}>{effort}</option>)}
                  </select>
                </td>
                <td><input type="checkbox" checked={model.images} onChange={(e) => patch(model.id, { images: e.target.checked })} /></td>
                <td><input type="checkbox" checked={model.off} onChange={(e) => patch(model.id, { off: e.target.checked })} /></td>
                <td><input type="number" min={1} value={model.contextWindow} onChange={(e) => patch(model.id, { contextWindow: Number(e.target.value) })} /></td>
                <td>
                  <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void testModel(model.id, false) }}>{t('models.test')}</button>
                  <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void testModel(model.id, true) }}>{t('models.speed')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="dsm-doubao-row-actions">
        <button type="button" className="dsm-doubao-btn dsm-doubao-btn-active" disabled={busy} onClick={() => { void save() }}>{busy ? t('models.saving') : t('models.save')}</button>
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => setDraft(toDrafts(usage?.models ?? [], value))}>{t('models.discard')}</button>
        {message ? <span className="dsm-doubao-hint">{message}</span> : null}
      </div>
    </div>
  )
}

function CapabilitiesPanel({ t, settingsScope, setSidebarPanelWanted }: { t: T; settingsScope?: SettingsScopeLike; setSidebarPanelWanted?: (next: boolean) => void }) {
  const value = scopeValue(settingsScope)
  const iconSkin = usePluginIconStyle()
  const localProxy = value?.localProxy ?? {}

  return (
    <div className="dsm-doubao-section-grid">
      <div className="dsm-doubao-section">
        <h4>{t('caps.title')}</h4>
        <label className="dsm-doubao-field"><input type="checkbox" checked={value?.imageToolEnabled === true} onChange={(e) => { void write(settingsScope, 'imageToolEnabled', e.target.checked) }} />{t('caps.imageTool')}</label>
        <label className="dsm-doubao-field"><input type="checkbox" checked={value?.webSearch?.enabled === true} onChange={(e) => { void write(settingsScope, 'webSearch', { ...(value?.webSearch ?? {}), enabled: e.target.checked }) }} />{t('caps.webSearch')}</label>
        <label className="dsm-doubao-field"><input type="checkbox" checked={value?.showCreditsInMainUi !== false} onChange={(e) => { void write(settingsScope, 'showCreditsInMainUi', e.target.checked) }} />{t('caps.showCredits')}</label>
        <label className="dsm-doubao-field">
          {t('caps.creditPosition')}
          <select value={value?.creditPosition ?? 'composer'} onChange={(e) => { void write(settingsScope, 'creditPosition', e.target.value) }}>
            <option value="composer">{t('caps.position.composer')}</option>
            <option value="stats">{t('caps.position.stats')}</option>
          </select>
        </label>
        <label className="dsm-doubao-field">
          <input type="checkbox" checked={value?.sidebarPanel === true} onChange={(e) => {
            void write(settingsScope, 'sidebarPanel', e.target.checked).then(() => setSidebarPanelWanted?.(e.target.checked))
          }} />
          {t('caps.sidebarPanel')}
        </label>
        <label className="dsm-doubao-field">
          {t('caps.iconSkin')}
          <select value={iconSkin} onChange={(e) => setPluginIconStyle(e.target.value as 'original' | 'claude')}>
            <option value="original">{t('caps.icon.original')}</option>
            <option value="claude">{t('caps.icon.claude')}</option>
          </select>
        </label>
      </div>
      <div className="dsm-doubao-section">
        <h4>{t('caps.localProxy')}</h4>
        <label className="dsm-doubao-field"><input type="checkbox" checked={localProxy.enabled === true} onChange={(e) => { void write(settingsScope, 'localProxy', { ...localProxy, enabled: e.target.checked }) }} />{t('caps.localProxyEnable')}</label>
        <p className="dsm-doubao-hint">{t('caps.localProxyKey')}: {localProxy.maskedKey || localProxy.token || t('caps.localProxyMasked')}</p>
      </div>
    </div>
  )
}

function formatProbeFailure(probe: DoubaoDiagProbeView): string {
  const parts: string[] = []
  if (typeof probe.kind === 'string' && probe.kind.trim() !== '') parts.push(probe.kind.trim())
  if (typeof probe.status === 'number' && probe.status > 0) parts.push(`HTTP ${probe.status}`)
  if (typeof probe.message === 'string' && probe.message.trim() !== '') parts.push(probe.message.trim())
  return parts.join(' · ')
}

export function DiagnosticsPanel({
  t,
  settingsScope,
  usage,
  verdict,
  onRefresh,
}: {
  t: T
  settingsScope?: SettingsScopeLike
  usage?: CardUsage
  verdict: ReturnType<typeof modelLabelVerdictOf>
  onRefresh?: () => Promise<void> | void
}) {
  const value = scopeValue(settingsScope)
  const now = useNow(1_000)
  const [clearing, setClearing] = useState(false)
  const [clearNotice, setClearNotice] = useState('')
  const active = usage?.accounts?.find((account) => account.active || account.accountId === usage.activeAccountId)
  const probes = usage?.probes ?? {}
  const cooling = Object.entries(probes).filter(
    (entry): entry is [string, DoubaoDiagProbeView & { cooldownUntilMs: number }] =>
      typeof entry[1]?.cooldownUntilMs === 'number' && entry[1].cooldownUntilMs > now,
  )

  const clearCooldown = async () => {
    setClearing(true)
    setClearNotice('')
    try {
      const result = await fetchDoubaoJson<DoubaoClearCooldownResult>(
        `${DOUBAO_POOL_PATH}?action=clear-cooldown`,
        { method: 'POST', body: '{}' },
      )
      if (result.ok) {
        await onRefresh?.()
        setClearNotice(
          typeof result.cleared === 'number'
            ? `${t('diag.cooldownCleared')} (${result.cleared})`
            : t('diag.cooldownCleared'),
        )
      } else {
        setClearNotice(result.error || t('diag.cooldownClearFailed'))
      }
    } catch (error) {
      setClearNotice(error instanceof Error ? error.message : t('diag.cooldownClearFailed'))
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="dsm-doubao-section">
      <h4>{t('diag.title')}</h4>
      <p className="dsm-doubao-hint">{t('diag.plugin')}: {value?.enabled === false ? 'off' : 'on'}</p>
      <p className="dsm-doubao-hint">{t('diag.activeAccount')}: {active ? `${active.nickname || active.uid} (${t(`accounts.source.${active.source}`)}, ${formatExpiry(active.expiresAtMs)})` : '-'}</p>
      <div className="dsm-doubao-list">
        <div className="dsm-doubao-row-actions">
          <span className="dsm-doubao-hint">
            {t('diag.cooldown')}: {cooling.length === 0 ? '-' : ''}
          </span>
          {cooling.length > 0 ? (
            <button
              type="button"
              className="dsm-doubao-btn dsm-doubao-btn-compact"
              disabled={clearing}
              onClick={() => { void clearCooldown() }}
            >
              {clearing ? t('diag.clearingCooldown') : t('diag.clearCooldown')}
            </button>
          ) : null}
          {clearNotice ? <span className="dsm-doubao-hint">{clearNotice}</span> : null}
        </div>
        {cooling.map(([id, probe]) => {
          const account = usage?.accounts?.find((a) => a.accountId === id)
          const label = account?.nickname ? `${account.nickname} (${id})` : id
          const failure = formatProbeFailure(probe)
          return (
            <p className="dsm-doubao-hint" key={id}>
              {label}: {t('diag.cooldownRemaining')} {formatRemaining(probe.cooldownUntilMs - now, t)}
              {failure ? ` · ${failure}` : ''}
            </p>
          )
        })}
      </div>
      <p className="dsm-doubao-hint">
        {t('diag.modelLabel')}: {verdict.verdict === 'registered' ? t('diag.modelLabelOk') : verdict.verdict === 'skipped' ? t('diag.modelLabelSkipped') : verdict.verdict === 'failed' ? `${t('diag.modelLabelFail')}: ${verdict.failure ?? ''}` : t('diag.modelLabelPending')}
        {verdict.slotKind ? ` (${verdict.slotKind}, ${verdict.seats ?? 0})` : ''}
      </p>
      <label className="dsm-doubao-field">
        {t('diag.pollInterval')}
        <select value={Number(value?.pollIntervalMs) || 300_000} onChange={(e) => { void write(settingsScope, 'pollIntervalMs', Number(e.target.value)) }}>
          <option value={60_000}>{t('diag.pollInterval.1m')}</option>
          <option value={300_000}>{t('diag.pollInterval.5m')}</option>
          <option value={900_000}>{t('diag.pollInterval.15m')}</option>
        </select>
      </label>
    </div>
  )
}

/** The four-tab settings/page card, matching WorkBuddy's registration path. */
export function DoubaoCard(props: DoubaoCardProps) {
  const { t, settingsScope, surface = 'settings', backToConversation, setSidebarPanelWanted } = props
  if (t === undefined) throw new Error('Doubao plugin card requires its translation function')
  ensureStyles()
  const pageSurface = surface === 'page'

  const [usage, setUsage] = useState<CardUsage | undefined>()
  const [tab, setTab] = useState<TabKey>('accounts')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [enabledLocal, setEnabledLocal] = useState<boolean | undefined>()
  const verdict = useMemo(() => (props.modelLabelVerdict?.() as ReturnType<typeof modelLabelVerdictOf>) ?? modelLabelVerdictOf(), [props.modelLabelVerdict, revision])

  const reload = useCallback(async (force = false) => {
    setBusy(true)
    try {
      const query = force ? '?detail=full&refresh=1' : '?detail=fast'
      setUsage(await fetchDoubaoJson<CardUsage>(`${DOUBAO_USAGE_PATH}${query}`))
    } catch {
      // A failed read leaves the last known snapshot in place.
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => settingsScope?.subscribe?.(() => setRevision((n) => n + 1)), [settingsScope])

  const value = scopeValue(settingsScope)
  const enabled = enabledLocal ?? (value?.enabled !== false)

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'accounts', label: t('tab.accounts') },
    { key: 'models', label: t('tab.models') },
    { key: 'capabilities', label: t('tab.capabilities') },
    { key: 'diag', label: t('tab.diag') },
  ]

  return (
    <div className="dsm-doubao-root" data-surface={surface}>
      <div className="dsm-doubao-header">
        <PluginIcon size={20} className="dsm-doubao-nav-icon" />
        <span className="dsm-doubao-title">{t('card.title')}</span>
        <span className="dsm-doubao-hint">{t('card.desc')}</span>
        <span className="dsm-doubao-spacer" />
        <label className="dsm-doubao-field"><input type="checkbox" checked={enabled} onChange={(e) => { setEnabledLocal(e.target.checked); void write(settingsScope, 'enabled', e.target.checked) }} />{t('card.enabled')}</label>
        {pageSurface && backToConversation ? <button type="button" className="dsm-doubao-btn" onClick={backToConversation}>{t('card.back')}</button> : null}
      </div>
      <QuotaSummary t={t} usage={usage} onRefresh={() => { void reload(true) }} busy={busy} />
      <div className="dsm-doubao-tabs" role="tablist" aria-label={t('tabs.aria')}>
        {tabs.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            id={`dsm-doubao-tab-${entry.key}`}
            aria-controls={`dsm-doubao-panel-${entry.key}`}
            aria-selected={tab === entry.key}
            className={`dsm-doubao-tab${tab === entry.key ? ' dsm-doubao-tab-active' : ''}`}
            onClick={() => setTab(entry.key)}
          >{entry.label}</button>
        ))}
      </div>
      <div className="dsm-doubao-panel" role="tabpanel" id="dsm-doubao-panel-accounts" aria-labelledby="dsm-doubao-tab-accounts" hidden={tab !== 'accounts'}>
        <AccountPool t={t} settingsScope={settingsScope} onAccountsChanged={reload} />
      </div>
      <div className="dsm-doubao-panel" role="tabpanel" id="dsm-doubao-panel-models" aria-labelledby="dsm-doubao-tab-models" hidden={tab !== 'models'}>
        <ModelsPanel t={t} settingsScope={settingsScope} usage={usage} reload={reload} />
      </div>
      <div className="dsm-doubao-panel" role="tabpanel" id="dsm-doubao-panel-capabilities" aria-labelledby="dsm-doubao-tab-capabilities" hidden={tab !== 'capabilities'}>
        <CapabilitiesPanel t={t} settingsScope={settingsScope} setSidebarPanelWanted={setSidebarPanelWanted} />
      </div>
      <div className="dsm-doubao-panel" role="tabpanel" id="dsm-doubao-panel-diag" aria-labelledby="dsm-doubao-tab-diag" hidden={tab !== 'diag'}>
        <DiagnosticsPanel t={t} settingsScope={settingsScope} usage={usage} verdict={verdict} onRefresh={() => reload(true)} />
      </div>
    </div>
  )
}

export default DoubaoCard
