/**
 * Doubao quota normalization + cache.
 *
 * The upstream quota response nests four sections, each carrying
 * `window_limit_groups[].window_limits[]`. Different plan types populate
 * different sections, so all four are flattened into one window list.
 */

import type {
  DoubaoQuotaSummary,
  DoubaoQuotaWindow,
  DoubaoQuotaWindowType,
} from './types'

/** Five-minute quota TTL, matching the refresh cadence of the account panel. */
export const QUOTA_TTL_MS = 300_000

const QUOTA_SECTIONS = [
  'window_limit_section',
  'enterprise_window_limit_section',
  'quota_package_section',
  'incentive_quota_section',
] as const

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function toNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    // Upstream amount strings are grouped, e.g. "1,200".
    const parsed = Number(value.trim().replace(/,/g, ''))
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function toMs(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const raw = toNumber(value)
  if (raw <= 0) return undefined
  // Upstream uses seconds; values already in ms are ~1e12+.
  return raw > 1e11 ? Math.floor(raw) : Math.floor(raw * 1000)
}

/** Map the upstream numeric/enum window type into the normalized vocabulary. */
export function classifyWindowType(value: unknown): DoubaoQuotaWindowType {
  if (typeof value === 'number') {
    if (value === 1) return '5h'
    if (value === 2) return '7d'
    if (value === 4) return 'package'
    if (value === 3) return 'monthly'
    return 'other'
  }
  if (typeof value === 'string') {
    const key = value.toLowerCase()
    if (key === '5h' || key.includes('5hour') || key.includes('5_hour') || key === '1') return '5h'
    if (key === '7d' || key.includes('7day') || key.includes('7_day') || key === '2') return '7d'
    if (key.includes('package') || key.includes('套餐') || key === '4') return 'package'
    if (key.includes('month') || key.includes('月') || key === '3') return 'monthly'
    return 'other'
  }
  return 'other'
}

/** Normalize one upstream `window_limits[]` entry. */
function normalizeWindow(raw: Record<string, unknown>): DoubaoQuotaWindow {
  const total = toNumber(raw.total_amount ?? raw.totalAmount ?? raw.total)
  const used = toNumber(raw.used_amount ?? raw.usedAmount ?? raw.used)
  const unlimited = raw.unlimited === true || raw.unlimited === 'true' || total <= 0
  const exemption = raw.exemption === true || raw.exemption === 'true' || unlimited
  const usedPercent =
    total > 0
      ? Math.max(0, Math.min(100, (used / total) * 100))
      : toNumber(raw.used_percent ?? raw.usedPercent)
  return {
    windowType: classifyWindowType(raw.window_type ?? raw.windowType),
    total,
    used,
    usedPercent: Math.round(usedPercent * 100) / 100,
    remainingPercent: Math.round(Math.max(0, 100 - usedPercent) * 100) / 100,
    startTimeMs: toMs(raw.start_time ?? raw.startTime),
    endTimeMs: toMs(raw.end_time ?? raw.endTime),
    unlimited,
    exemption,
  }
}

/**
 * Flatten the raw quota response into a `DoubaoQuotaSummary`.
 *
 * `exhausted` is true only when every non-exempt, non-unlimited window is at
 * or over its total. An empty window list means "not exhausted" (unknown is
 * not exhausted). `nextResetAtMs` is the earliest future window end.
 */
export function normalizeQuotaSummary(raw: unknown, nowMs: number = Date.now()): DoubaoQuotaSummary {
  const root = asRecord(raw) ?? {}
  const data = asRecord(root.data) ?? root
  const windows: DoubaoQuotaWindow[] = []

  for (const sectionName of QUOTA_SECTIONS) {
    const section = asRecord(data[sectionName])
    if (!section) continue
    const groups = section.window_limit_groups ?? section.windowLimitGroups
    if (!Array.isArray(groups)) continue
    for (const groupValue of groups) {
      const group = asRecord(groupValue)
      const limits = group?.window_limits ?? group?.windowLimits
      if (!Array.isArray(limits)) continue
      for (const limitValue of limits) {
        const limit = asRecord(limitValue)
        if (limit) windows.push(normalizeWindow(limit))
      }
    }
  }

  const countable = windows.filter((window) => !window.unlimited && !window.exemption)
  const exhausted = countable.length > 0 && countable.every((window) => window.used >= window.total)

  const futureEnds = windows
    .map((window) => window.endTimeMs)
    .filter((value): value is number => value !== undefined && value > nowMs)
  const nextResetAtMs = futureEnds.length ? Math.min(...futureEnds) : undefined

  const memberInfo = asRecord(data.member_info) ?? asRecord(data.memberInfo)
  const hasActiveSubscription =
    memberInfo?.hasActiveSubscription === true ||
    memberInfo?.has_active_subscription === true ||
    data.hasActiveSubscription === true
  // Real payload: plan label lives under current_subscription.display.
  const subscription = asRecord(data.current_subscription) ?? asRecord(data.currentSubscription)
  const display = asRecord(subscription?.display)
  const planName = firstString(
    display?.product_name, display?.productName, display?.short_name, display?.shortName,
    memberInfo?.plan_name, memberInfo?.planName, memberInfo?.membership_name, data.planName,
  )

  return {
    hasActiveSubscription,
    ...(planName ? { planName } : {}),
    windows,
    fetchedAtMs: nowMs,
    exhausted,
    ...(nextResetAtMs !== undefined ? { nextResetAtMs } : {}),
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

/** Per-account quota cache with a five-minute TTL. */
export class DoubaoQuotaCache {
  private readonly entries = new Map<string, { summary: DoubaoQuotaSummary; expiresAtMs: number }>()

  constructor(private readonly ttlMs: number = QUOTA_TTL_MS) {}

  get(accountId: string, nowMs: number = Date.now()): DoubaoQuotaSummary | undefined {
    const entry = this.entries.get(accountId)
    if (!entry) return undefined
    if (entry.expiresAtMs <= nowMs) {
      this.entries.delete(accountId)
      return undefined
    }
    return entry.summary
  }

  set(accountId: string, summary: DoubaoQuotaSummary, nowMs: number = Date.now()): void {
    this.entries.set(accountId, { summary, expiresAtMs: nowMs + this.ttlMs })
  }

  /** Invalidate one account, or every cached account. */
  invalidate(accountId?: string): void {
    if (accountId === undefined) this.entries.clear()
    else this.entries.delete(accountId)
  }

  get size(): number {
    return this.entries.size
  }
}
