/**
 * Pure 6-hour multiplier refresh rules, mirroring WorkBuddy's
 * `multiplier-schedule` module. No timers live here; callers arm their own.
 */
import type { DoubaoPoolPreferences } from './types'

/** Hours a user may select for the background multiplier refresh. */
export const DOUBAO_MULTIPLIER_REFRESH_HOURS = [1, 3, 6, 12, 24] as const

/** Default cycle when the stored value is absent or unrecognized. */
export const DOUBAO_MULTIPLIER_REFRESH_DEFAULT_HOURS = 6

/** Retry ladder after a failed attempt (5m, 15m, 60m). */
export const MULTIPLIER_REFRESH_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const

const JITTER_RATIO = 0.1
const JITTER_MAX_MS = 15 * 60_000

export interface MultiplierRefreshState {
  lastAttemptAtMs?: number
  changed?: number
  degraded?: boolean
  lastError?: string
  failures?: number
  rateLimitedUntilMs?: number
  paused?: 'signed-out'
}

/** Coerce a stored hour count onto the offered set; unknown values degrade to 6h. */
export function multiplierRefreshHoursOf(value: unknown): number {
  return typeof value === 'number' && (DOUBAO_MULTIPLIER_REFRESH_HOURS as readonly number[]).includes(value)
    ? value
    : DOUBAO_MULTIPLIER_REFRESH_DEFAULT_HOURS
}

/** The interval in milliseconds for a given (coerced) hour count. */
export function multiplierRefreshIntervalMs(value: unknown): number {
  return multiplierRefreshHoursOf(value) * 60 * 60_000
}

/** The state before anything has ever run. */
export function emptyMultiplierRefreshState(): MultiplierRefreshState {
  return { changed: 0, degraded: false }
}

/** Parse an RFC-9110 `Retry-After` (delay-seconds or HTTP-date), else undefined. */
export function parseRetryAfter(value: string | number | null | undefined, nowMs: number = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined
  const trimmed = String(value).trim()
  if (trimmed === '') return undefined
  if (/^\d+$/u.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined
    return nowMs + seconds * 1000
  }
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed) || parsed <= nowMs) return undefined
  return parsed
}

/** How long a settled state says to wait, ignoring jitter. */
function settledWaitMs(state: MultiplierRefreshState, intervalMs: number, nowMs: number): number {
  if (state.rateLimitedUntilMs !== undefined && state.rateLimitedUntilMs > nowMs) {
    return Math.min(state.rateLimitedUntilMs - nowMs, intervalMs)
  }
  const failures = state.failures ?? 0
  if (failures <= 0) return intervalMs
  const step = MULTIPLIER_REFRESH_BACKOFF_MS[Math.min(failures, MULTIPLIER_REFRESH_BACKOFF_MS.length) - 1]
  return Math.min(step, intervalMs)
}

/** Whether a refresh attempt is due now. Never-run is always due. */
export function isMultiplierRefreshDue(state: MultiplierRefreshState, hours: unknown, nowMs: number = Date.now()): boolean {
  if (state.paused === 'signed-out') return false
  if (state.lastAttemptAtMs === undefined) return true
  const interval = multiplierRefreshIntervalMs(hours)
  if (state.rateLimitedUntilMs !== undefined && state.rateLimitedUntilMs > nowMs) return false
  return nowMs - state.lastAttemptAtMs >= settledWaitMs(state, interval, nowMs)
}

function jitterMs(baseMs: number, random: () => number): number {
  const span = Math.min(baseMs * JITTER_RATIO, JITTER_MAX_MS)
  const draw = Math.min(1, Math.max(0, random()))
  return Math.floor(span * draw)
}

/** How long to wait before the next attempt, with additive jitter. */
export function nextMultiplierRefreshDelayMs(
  state: MultiplierRefreshState,
  hours: unknown,
  nowMs: number = Date.now(),
  random: () => number = Math.random,
): number {
  const interval = multiplierRefreshIntervalMs(hours)
  if (state.rateLimitedUntilMs !== undefined && state.rateLimitedUntilMs > nowMs) {
    return state.rateLimitedUntilMs - nowMs
  }
  if (state.lastAttemptAtMs === undefined) return 0
  const wait = settledWaitMs(state, interval, nowMs)
  const remaining = Math.min(wait, Math.max(0, state.lastAttemptAtMs + wait - nowMs))
  return remaining + jitterMs(wait, random)
}

/** Next state after a successful refresh: clears failures and any rate limit. */
export function multiplierRefreshSucceeded(changed: number, degraded: boolean, nowMs: number = Date.now()): MultiplierRefreshState {
  return { lastAttemptAtMs: nowMs, changed, degraded }
}

/** Next state after a failed attempt: advances the backoff ladder. */
export function multiplierRefreshFailed(
  state: MultiplierRefreshState,
  message: string,
  nowMs: number = Date.now(),
  pauseMs?: number,
): MultiplierRefreshState {
  const { rateLimitedUntilMs: _stale, paused: _paused, ...rest } = state
  return {
    ...rest,
    lastAttemptAtMs: nowMs,
    changed: 0,
    degraded: false,
    lastError: message,
    failures: Math.min((state.failures ?? 0) + 1, MULTIPLIER_REFRESH_BACKOFF_MS.length),
    ...pauseMs === undefined ? {} : { rateLimitedUntilMs: nowMs + pauseMs },
  }
}

/** Next state when a tick declines to run because nobody is signed in. */
export function multiplierRefreshPaused(state: MultiplierRefreshState): MultiplierRefreshState {
  const { lastError: _cleared, ...rest } = state
  return { ...rest, paused: 'signed-out' }
}

/** Read the configured refresh hours from pool preferences, coerced safely. */
export function refreshHoursOf(preferences: Partial<DoubaoPoolPreferences> | undefined): number {
  return multiplierRefreshHoursOf(preferences?.multiplierRefreshHours)
}
