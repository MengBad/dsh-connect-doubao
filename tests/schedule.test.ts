import { describe, expect, it } from 'vitest'
import {
  DOUBAO_MULTIPLIER_REFRESH_HOURS,
  MULTIPLIER_REFRESH_BACKOFF_MS,
  emptyMultiplierRefreshState,
  isMultiplierRefreshDue,
  multiplierRefreshFailed,
  multiplierRefreshHoursOf,
  multiplierRefreshIntervalMs,
  multiplierRefreshPaused,
  multiplierRefreshSucceeded,
  nextMultiplierRefreshDelayMs,
  parseRetryAfter,
  refreshHoursOf,
} from '../src/schedule'

describe('multiplier schedule constants & coercion', () => {
  it('offers the fixed hour set and 6h default', () => {
    expect([...DOUBAO_MULTIPLIER_REFRESH_HOURS]).toEqual([1, 3, 6, 12, 24])
    expect(multiplierRefreshHoursOf(undefined)).toBe(6)
    expect(multiplierRefreshHoursOf(8)).toBe(6)
    expect(multiplierRefreshHoursOf(3)).toBe(3)
    expect(refreshHoursOf({ multiplierRefreshHours: 12 })).toBe(12)
    expect(multiplierRefreshIntervalMs(6)).toBe(6 * 60 * 60_000)
  })
  it('uses 5/15/60 minute backoff', () => {
    expect([...MULTIPLIER_REFRESH_BACKOFF_MS]).toEqual([5 * 60_000, 15 * 60_000, 60 * 60_000])
  })
  it('parses Retry-After delay-seconds and HTTP-date', () => {
    const now = 1_700_000_000_000
    expect(parseRetryAfter('120', now)).toBe(now + 120_000)
    expect(parseRetryAfter('0', now)).toBeUndefined()
    expect(parseRetryAfter('Wed, 21 Oct 2026 07:28:00 GMT', now)).toBe(Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))
    expect(parseRetryAfter(null, now)).toBeUndefined()
  })
})

describe('multiplier state transitions', () => {
  const now = 1_700_000_000_000
  it('never-run is due and has zero delay', () => {
    const state = emptyMultiplierRefreshState()
    expect(isMultiplierRefreshDue(state, 6, now)).toBe(true)
    expect(nextMultiplierRefreshDelayMs(state, 6, now, () => 0)).toBe(0)
  })
  it('success resets failures and schedules the full interval', () => {
    const ok = multiplierRefreshSucceeded(2, false, now)
    expect(ok).toMatchObject({ lastAttemptAtMs: now, changed: 2, degraded: false })
    expect(isMultiplierRefreshDue(ok, 6, now)).toBe(false)
    expect(nextMultiplierRefreshDelayMs(ok, 6, now, () => 0)).toBe(6 * 60 * 60_000)
    expect(isMultiplierRefreshDue(ok, 6, now + 6 * 60 * 60_000)).toBe(true)
  })
  it('failure advances the backoff ladder and records the error', () => {
    let state = multiplierRefreshFailed(emptyMultiplierRefreshState(), 'boom', now)
    expect(state).toMatchObject({ failures: 1, lastError: 'boom', lastAttemptAtMs: now })
    expect(nextMultiplierRefreshDelayMs(state, 6, now, () => 0)).toBe(5 * 60_000)
    state = multiplierRefreshFailed(state, 'again', now + 1000)
    expect(state.failures).toBe(2)
    expect(nextMultiplierRefreshDelayMs(state, 6, now + 1000, () => 0)).toBe(15 * 60_000)
    state = multiplierRefreshSucceeded(1, false, now + 2000)
    expect(state.failures).toBeUndefined()
  })
  it('honours a 429 Retry-After pause with no jitter', () => {
    const state = multiplierRefreshFailed(emptyMultiplierRefreshState(), '429', now, 10 * 60_000)
    expect(isMultiplierRefreshDue(state, 6, now + 60_000)).toBe(false)
    expect(nextMultiplierRefreshDelayMs(state, 6, now, () => 1)).toBe(10 * 60_000)
  })
  it('adds up to 10% jitter (capped at 15 minutes)', () => {
    const ok = multiplierRefreshSucceeded(0, false, now)
    // 10% of 6h = 36min, capped at 15min; 0.5 draw => +7.5min.
    expect(nextMultiplierRefreshDelayMs(ok, 6, now, () => 0.5)).toBe(6 * 60 * 60_000 + 7.5 * 60_000)
  })
  it('signed-out pause blocks refresh until resumed', () => {
    const paused = multiplierRefreshPaused(emptyMultiplierRefreshState())
    expect(paused.paused).toBe('signed-out')
    expect(isMultiplierRefreshDue(paused, 6, now)).toBe(false)
  })
})
