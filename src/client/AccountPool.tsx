import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DOUBAO_ACCOUNTS_REFRESH_PATH,
  DOUBAO_AUTH_COOKIE_PATH,
  DOUBAO_MODELS_REFRESH_PATH,
  DOUBAO_OAUTH_PATH,
  DOUBAO_POOL_PATH,
  DOUBAO_TRANSFER_PATH,
  DOUBAO_USAGE_PATH,
  DOUBAO_VERIFY_OPEN_PATH,
  type DoubaoAccountSummary,
  type DoubaoModelInfo,
} from './contract'
import { fetchDoubaoJson } from './request-url'
import { resolveRequestUrl } from './request-url'

type T = (key: string, vars?: Record<string, string | number>) => string

export interface AccountPoolProps {
  t: T
  settingsScope?: {
    getSnapshot: () => { value: unknown }
    set: (field: string, value: unknown) => Promise<unknown> | unknown
    subscribe?: (listener: () => void) => () => void
  }
  onAccountsChanged?: () => void
}

interface UsagePayload {
  accounts?: DoubaoAccountSummary[]
  activeAccountId?: string
  models?: DoubaoModelInfo[]
}

interface PoolPayload {
  enabled?: boolean
  memberAccountIds?: string[]
  orderAccountIds?: string[]
  targetModelId?: string
  creditFloor?: number
  probes?: Record<string, { usable?: boolean; message?: string; cooldownUntilMs?: number }>
}

function unwrap(value: unknown): any {
  let current = value
  for (let i = 0; i < 8 && current && typeof current === 'object' && typeof (current as any).get === 'function'; i += 1) {
    current = (current as any).get()
  }
  return current
}

function scopeConfig(scope: AccountPoolProps['settingsScope']): Record<string, any> {
  const value = unwrap(scope?.getSnapshot().value)
  return value && typeof value === 'object' ? value : {}
}

function writeConfig(scope: AccountPoolProps['settingsScope'], field: string, value: unknown): void {
  void scope?.set(field, value)
}

function countdownLabel(ms: number | undefined, t: T): string {
  if (ms === undefined) return '-'
  const left = Math.max(0, ms - Date.now())
  if (left === 0) return t('accounts.oauthExpired')
  return `${Math.ceil(left / 1000)}s`
}

/** Account title: prefer the live nickname; otherwise a short, readable id. */
export function accountTitle(account: { nickname?: string; uid?: string; accountId?: string }): string {
  const nickname = typeof account.nickname === 'string' ? account.nickname.trim() : ''
  if (nickname !== '') return nickname
  const raw = (account.uid || account.accountId || '').trim()
  if (raw === '') return '-'
  return raw.length > 12 ? `${raw.slice(0, 12)}…` : raw
}

/** Human-readable expiry for the account row / diagnostics (absolute date-time). */
export function formatExpiry(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '-'
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Compact, strictly user-triggered「过验证」button for one account row.
 * Kept as its own component so it is renderable in isolation (and testable
 * without the pool's useEffect-driven fetch) while sharing the row styling.
 */
export function VerifyAccountButton({ t, accountId }: { t: T; accountId: string }) {
  const [status, setStatus] = useState('')
  const openVerify = async () => {
    setStatus(t('accounts.verifyBusy'))
    try {
      const result = await fetchDoubaoJson<{ ok?: boolean; opened?: boolean; reason?: string }>(
        DOUBAO_VERIFY_OPEN_PATH,
        { method: 'POST', body: JSON.stringify({ accountId }) },
      )
      setStatus(result?.opened ? t('accounts.verifyOk') : (result?.reason ?? t('accounts.verifyBusy')))
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <>
      <button
        type="button"
        className="dsm-doubao-btn dsm-doubao-btn-compact"
        disabled={status === t('accounts.verifyBusy')}
        title={t('accounts.verify')}
        onClick={() => { void openVerify() }}
      >{t('accounts.verify')}</button>
      {status && status !== t('accounts.verifyBusy') ? <span className="dsm-doubao-hint" role="status">{status}</span> : null}
    </>
  )
}

/** Scan-to-sign-in panel driven by POST /oauth start/poll. */
export function OAuthSignIn({ t, onDone }: { t: T; onDone?: () => void }) {
  const [loginId, setLoginId] = useState('')
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [started, setStarted] = useState(false)
  const [deadline, setDeadline] = useState<number | undefined>()
  const cancelled = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    cancelled.current = false
    return () => { cancelled.current = true }
  }, [])

  useEffect(() => {
    if (!loginId || !deadline) return
    let active = true
    cancelled.current = false
    const poll = async () => {
      if (!active || cancelled.current) return
      try {
        const body = await fetchDoubaoJson<any>(`${DOUBAO_OAUTH_PATH}?action=poll`, {
          method: 'POST',
          body: JSON.stringify({ loginId }),
        })
        if (!active || cancelled.current) return
        if (body?.done || body?.status === 'done' || body?.status === 'expired' || body?.signedIn === true) {
          setLoginId('')
          setDeadline(undefined)
          setUrl('')
          setStarted(false)
          if (body?.error || body?.status === 'expired') { setStatus(body?.error ?? t('accounts.oauthExpired')); return }
          setStatus(t('accounts.oauthDone'))
          await onDoneRef.current?.()
          return
        }
      } catch (error) {
        if (!active || cancelled.current) return
        setStatus(error instanceof Error ? error.message : String(error))
        return
      }
      timerRef.current = setTimeout(() => { void poll() }, 1200)
    }
    timerRef.current = setTimeout(() => { void poll() }, 1200)
    return () => {
      active = false
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [loginId, deadline, t])

  const start = async () => {
    cancelled.current = false
    setBusy(true)
    setStarted(false)
    setUrl('')
    setStatus('')
    try {
      const body = await fetchDoubaoJson<any>(`${DOUBAO_OAUTH_PATH}?action=start`, { method: 'POST', body: '{}' })
      const id = String(body?.loginId ?? body?.id ?? '')
      setLoginId(id)
      setUrl(body?.verificationUri ?? body?.url ?? '')
      setDeadline(Date.now() + (body?.expiresInMs ?? (body?.expiresIn ?? 180) * 1000))
      setStarted(!!id)
      setStatus(id ? t('accounts.oauthGuide') : (body?.error ?? t('accounts.oauthExpired')))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => {
    cancelled.current = true
    setUrl('')
    setBusy(true)
    setStarted(false)
    void fetchDoubaoJson(`${DOUBAO_OAUTH_PATH}?action=cancel`, { method: 'POST', body: JSON.stringify({ loginId }) })
      .catch(e => setStatus(String(e))).finally(() => setBusy(false))
    setLoginId('')
    setDeadline(undefined)
    setStatus(t('accounts.oauthCancelled'))
  }

  return (
    <div className="dsm-doubao-oauth">
      <button type="button" className="dsm-doubao-btn" disabled={busy || !!loginId} onClick={start}>
        {t('accounts.oauthStart')}
      </button>
      {loginId ? <button type="button" className="dsm-doubao-btn" onClick={cancel}>{t('accounts.oauthCancel')}</button> : null}
      {started ? <span className="dsm-doubao-hint">{t('accounts.oauthWaiting')}</span> : null}
      {deadline ? <span className="dsm-doubao-hint">{countdownLabel(deadline, t)}</span> : null}
      {status ? <span className="dsm-doubao-hint">{status}</span> : null}
      {url ? <span className="dsm-doubao-hint">{t('accounts.oauthBrowserOnly')}</span> : null}
    </div>
  )
}

/**
 * Compact, collapsible「粘贴 Cookie 导入」panel, placed right below the QR
 * sign-in. The pasted header lives only in the uncontrolled password input's
 * DOM value: it is never stored in React state, rendered back or logged.
 */
export function CookieImport({ t, onDone }: { t: T; onDone?: () => void | Promise<void> }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const importCookie = async () => {
    if (busy) return
    const raw = inputRef.current?.value ?? ''
    if (raw.trim() === '') {
      setStatus('')
      setError(t('accounts.cookieImportEmpty'))
      return
    }
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const response = await fetch(resolveRequestUrl(DOUBAO_AUTH_COOKIE_PATH), {
        method: 'POST',
        headers: { 'x-dsh-doubao-write': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ cookie: raw }),
        credentials: 'same-origin',
      })
      let payload: { ok?: boolean; accountId?: string; nickname?: string; error?: string } | undefined
      try { payload = await response.json() as typeof payload } catch { payload = undefined }
      if (!response.ok || payload?.ok !== true) {
        const fallback = `${t('accounts.cookieImportFailed')}（HTTP ${response.status}）`
        setError(typeof payload?.error === 'string' && payload.error !== '' ? payload.error : fallback)
        return
      }
      if (inputRef.current) inputRef.current.value = ''
      setStatus(t('accounts.cookieImportOk'))
      await onDone?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details
      className="dsm-doubao-cookie-import"
      style={{
        border: '1px solid var(--dsw-alias-border-l2, #3a3d45)',
        borderRadius: 6,
        padding: '6px 8px',
        background: 'var(--dsw-alias-bg-layer-1, #17181b)',
      }}
    >
      <summary
        style={{
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 600,
          color: 'var(--dsw-alias-label-primary, #e6e6e6)',
        }}
      >{t('accounts.cookieLogin')}</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        <input
          ref={inputRef}
          type="password"
          name="doubao-cookie-header"
          aria-label={t('accounts.cookieLogin')}
          placeholder={t('accounts.cookiePlaceholder')}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          style={{ width: '100%', boxSizing: 'border-box' }}
        />
        <p className="dsm-doubao-hint">{t('accounts.cookiePrivacy')}</p>
        <div className="dsm-doubao-row-actions">
          <button
            type="button"
            className="dsm-doubao-btn"
            disabled={busy}
            onClick={() => { void importCookie() }}
          >{busy ? t('accounts.cookieImporting') : t('accounts.cookieImport')}</button>
        </div>
        {error ? <p className="dsm-doubao-err" role="alert">{error}</p> : null}
        {status ? <p className="dsm-doubao-hint" role="status">{status}</p> : null}
      </div>
    </details>
  )
}

/** Export / masked-preview / import accounts via POST /transfer. */
export function AccountTransfer({ t, onDone }: { t: T; onDone?: () => void }) {
  const [preview, setPreview] = useState<unknown>()
  const [bundle, setBundle] = useState<unknown>()
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')

  const exportAccounts = async () => {
    setError('')
    let objectUrl: string | undefined
    try {
      const response = await fetch(resolveRequestUrl(`${DOUBAO_TRANSFER_PATH}?action=export`), {
        method: 'POST',
        headers: { 'x-dsh-doubao-write': '1', 'content-type': 'application/json' },
        body: '{}',
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error(`Doubao request failed: ${response.status}`)
      const blob = new Blob([await response.text()], { type: 'application/json' })
      const link = document.createElement('a')
      objectUrl = URL.createObjectURL(blob)
      link.href = objectUrl
      link.download = 'doubao-accounts.json'
      link.click()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setError('')
    try {
      const payload = await file.text()
      const parsed: unknown = JSON.parse(payload)
      const result = await fetchDoubaoJson<any>(`${DOUBAO_TRANSFER_PATH}?action=preview`, {
        method: 'POST',
        body: JSON.stringify(parsed),
      })
      setBundle(parsed)
      setPreview(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const confirmImport = async (records: unknown) => {
    if (confirming || bundle === undefined) return
    setConfirming(true)
    setError('')
    try {
      await fetchDoubaoJson(`${DOUBAO_TRANSFER_PATH}?action=import`, {
        method: 'POST',
        body: JSON.stringify(bundle),
      })
      setPreview(undefined)
      setBundle(undefined)
      onDone?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setConfirming(false)
    }
  }

  return (
    <div className="dsm-doubao-section">
      <h4>{t('accounts.import')}</h4>
      <div className="dsm-doubao-row-actions">
        <button type="button" className="dsm-doubao-btn" onClick={exportAccounts}>{t('accounts.export')}</button>
        <label className="dsm-doubao-btn">{t('accounts.import')}<input type="file" accept="application/json" hidden onChange={onFile} /></label>
      </div>
      {Array.isArray(preview) ? (
        <div>
          <strong>{t('accounts.importPreview')}</strong>
          {preview.map((record: any, i: number) => <p className="dsm-doubao-hint" key={`${record?.accountId ?? 'account'}-${i}`}>{record?.accountId} · {t('accounts.cookieCount')} {record?.cookieCount ?? 0}</p>)}
          <div className="dsm-doubao-row-actions">
            <button type="button" className="dsm-doubao-btn" disabled={confirming} onClick={() => { void confirmImport(preview) }}>{t('accounts.importConfirm')}</button>
            <button type="button" className="dsm-doubao-btn" onClick={() => { setPreview(undefined); setBundle(undefined) }}>{t('accounts.importCancel')}</button>
          </div>
        </div>
      ) : null}
      <p className="dsm-doubao-hint">{t('accounts.importMasked')}</p>
      {error ? <p className="dsm-doubao-err">{error}</p> : null}
    </div>
  )
}

/** Full account pool interaction: membership, manual order, probes and actions. */
export function AccountPool({ t, settingsScope, onAccountsChanged }: AccountPoolProps) {
  const [accounts, setAccounts] = useState<DoubaoAccountSummary[]>([])
  const [models, setModels] = useState<DoubaoModelInfo[]>([])
  const [pool, setPool] = useState<PoolPayload>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [, setTick] = useState(0)

  const config = useMemo(() => scopeConfig(settingsScope), [settingsScope, pool])
  const selected = useMemo(() => new Set(pool.memberAccountIds ?? []), [pool.memberAccountIds])
  const ordered = useMemo(() => {
    const rank = new Map((pool.orderAccountIds ?? []).map((id, i) => [id, i]))
    return [...accounts].sort((a, b) => (rank.get(a.accountId) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.accountId) ?? Number.MAX_SAFE_INTEGER))
  }, [accounts, pool.orderAccountIds])

  const refresh = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const [usage, poolState] = await Promise.all([
        fetchDoubaoJson<UsagePayload>(`${DOUBAO_USAGE_PATH}?detail=fast`),
        fetchDoubaoJson<{ pool: PoolPayload; probes: PoolPayload['probes']; accounts: DoubaoAccountSummary[] }>(`${DOUBAO_POOL_PATH}?action=state`),
      ])
      setAccounts(poolState.accounts ?? usage.accounts ?? [])
      setModels(usage.models ?? [])
      setPool({ ...poolState.pool, probes: poolState.probes })
      onAccountsChanged?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [onAccountsChanged])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])

  const postPool = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true)
    setError('')
    try {
      const result = await fetchDoubaoJson<any>(`${DOUBAO_POOL_PATH}?action=${action}`, {
        method: 'POST',
        body: JSON.stringify(extra),
      })
      if (result?.pool) setPool(result.pool)
      await refresh()
      return result
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const persistPool = (patch: Partial<PoolPayload>) => {
    const next = { ...pool, ...patch }
    setPool(next)
    writeConfig(settingsScope, 'pool', {
      ...unwrap(config.pool),
      ...patch,
    })
  }

  const toggleMember = (id: string, checked: boolean) => {
    const members = new Set(pool.memberAccountIds ?? [])
    if (checked) members.add(id); else members.delete(id)
    persistPool({ memberAccountIds: [...members] })
  }

  const move = (id: string, delta: number) => {
    const order = ordered.map((a) => a.accountId)
    const from = order.indexOf(id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= order.length) return
    ;[order[from], order[to]] = [order[to], order[from]]
    persistPool({ orderAccountIds: order })
  }

  const singleAction = (action: string, accountId: string) => postPool(action, { accountId })

  return (
    <div className="dsm-doubao-section">
      <h4>{t('accounts.title')}</h4>
      <div className="dsm-doubao-field">
        <label><input type="checkbox" checked={pool.enabled === true} disabled={busy} onChange={(e) => persistPool({ enabled: e.target.checked })} />{t('accounts.poolEnabled')}</label>
        <label>{t('accounts.creditFloor')}<input type="number" min={0} value={pool.creditFloor ?? 0} onChange={(e) => persistPool({ creditFloor: Number(e.target.value) })} /></label>
        <label>{t('accounts.targetModel')}
          <select value={pool.targetModelId ?? ''} onChange={(e) => persistPool({ targetModelId: e.target.value })}>
            <option value="">-</option>
            {models.map((model) => <option value={model.id} key={model.id}>{model.name}</option>)}
          </select>
        </label>
      </div>
      <div className="dsm-doubao-row-actions">
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => persistPool({ memberAccountIds: ordered.map((a) => a.accountId) })}>{t('accounts.selectAll')}</button>
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => persistPool({ memberAccountIds: [] })}>{t('accounts.clearAll')}</button>
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void postPool('test', { accountIds: [...selected] }) }}>{t('accounts.testBatch')}</button>
        <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void fetchDoubaoJson(`${DOUBAO_ACCOUNTS_REFRESH_PATH}`, { method: 'POST', body: '{}' }).then(refresh).catch((e) => setError(String(e))) }}>{t('accounts.refreshAccounts')}</button>
      </div>
      <div className="dsm-doubao-list">
        {ordered.length === 0 ? <p className="dsm-doubao-hint">{t('accounts.none')}</p> : null}
        {ordered.map((account, index) => {
          const probe = pool.probes?.[account.accountId]
          return (
            <div className={`dsm-doubao-row${account.active ? ' dsm-doubao-row-active' : ''}`} key={account.accountId}>
              <input type="checkbox" aria-label={t('accounts.member')} checked={selected.has(account.accountId)} onChange={(e) => toggleMember(account.accountId, e.target.checked)} />
              <div className="dsm-doubao-row-main">
                <strong className="dsm-doubao-row-title" title={account.nickname || account.uid || account.accountId}>{accountTitle(account)}</strong>
                <span className="dsm-doubao-hint">
                  {account.active ? <span className="dsm-doubao-tag">{t('accounts.active')}</span> : null}
                  <span className="dsm-doubao-tag">{t(`accounts.source.${account.source}`)}</span>
                  {account.expiresAtMs ? <span className="dsm-doubao-tag" title={formatExpiry(account.expiresAtMs)}>{t('accounts.expires')} {formatExpiry(account.expiresAtMs)}</span> : null}
                  {probe?.cooldownUntilMs && probe.cooldownUntilMs > Date.now() ? <span className="dsm-doubao-tag">{t('accounts.cooled')} {countdownLabel(probe.cooldownUntilMs, t)}</span> : null}
                  {probe ? <span className="dsm-doubao-tag">{probe.usable ? t('accounts.probe.ok') : t('accounts.probe.bad')}</span> : null}
                </span>
              </div>
              <div className="dsm-doubao-row-actions">
                <button type="button" className="dsm-doubao-btn" disabled={busy || index === 0} onClick={() => move(account.accountId, -1)}>{t('accounts.moveUp')}</button>
                <button type="button" className="dsm-doubao-btn" disabled={busy || index === ordered.length - 1} onClick={() => move(account.accountId, 1)}>{t('accounts.moveDown')}</button>
                <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void singleAction('activate', account.accountId) }}>{t('accounts.switch')}</button>
                <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void singleAction('test', account.accountId) }}>{t('accounts.test')}</button>
                <VerifyAccountButton t={t} accountId={account.accountId} />
                <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void singleAction('remove', account.accountId) }}>{t('accounts.remove')}</button>
              </div>
            </div>
          )
        })}
      </div>
      <OAuthSignIn t={t} onDone={refresh} />
      <CookieImport t={t} onDone={refresh} />
      <AccountTransfer t={t} onDone={refresh} />
      {error ? <p className="dsm-doubao-err">{error}</p> : null}
      <button type="button" className="dsm-doubao-btn" disabled={busy} onClick={() => { void fetchDoubaoJson(`${DOUBAO_MODELS_REFRESH_PATH}`, { method: 'POST', body: '{}' }).then(refresh).catch((e) => setError(String(e))) }}>{t('models.refresh')}</button>
    </div>
  )
}

export default AccountPool
