import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccountPoolStore } from '../src/account-pool-store'
import {
  cooldownOf,
  isChallengeError,
  pickFromRanked,
  rankPool,
  testAllAccounts,
  upstreamErrorKindOf,
} from '../src/account-pool'
import type { DoubaoCredential, DoubaoPoolProbeRecord } from '../src/types'

function account(uid: string, issuedAtMs: number): DoubaoCredential {
  return {
    accountId: `id-${uid}`,
    uid,
    source: 'web',
    cookies: {},
    cookieHeader: '',
    issuedAtMs,
    provenance: 'test',
  }
}

describe('cooldownOf', () => {
  const now = 1_000_000
  it('uses fixed windows per error kind', () => {
    expect(cooldownOf({ kind: 'risk_challenge', nowMs: now })).toBe(60 * 60_000)
    expect(cooldownOf({ kind: 'session_dead', nowMs: now })).toBe(24 * 60 * 60_000)
    expect(cooldownOf({ kind: 'transport', nowMs: now })).toBe(2 * 60_000)
    expect(cooldownOf({ kind: 'server', nowMs: now })).toBe(2 * 60_000)
  })
  it('honours rate-limit retryAfter and quota reset', () => {
    expect(cooldownOf({ kind: 'rate_limit', retryAfterMs: 9000, nowMs: now })).toBe(9000)
    expect(cooldownOf({ kind: 'rate_limit', nowMs: now })).toBe(5 * 60_000)
    expect(cooldownOf({ kind: 'quota_exhausted', nextResetAtMs: now + 42_000, nowMs: now })).toBe(42_000)
    expect(cooldownOf({ kind: 'quota_exhausted', nowMs: now })).toBe(30 * 60_000)
  })
  it('does not cool down non-account-blocking kinds', () => {
    for (const kind of ['client', 'content_moderation', 'model_unavailable'] as const) {
      expect(cooldownOf({ kind, nowMs: now })).toBe(0)
    }
  })
  it('uses resetsAt (unix seconds) for quota_exhausted', () => {
    const resetsAt = Math.floor(now / 1000) + 42 // now + 42s
    expect(cooldownOf({ kind: 'quota_exhausted', resetsAt, nowMs: now })).toBe(42_000)
    // expired reset clamps to zero
    expect(cooldownOf({ kind: 'quota_exhausted', resetsAt: 1, nowMs: now })).toBe(0)
  })
  it('returns 5 minutes for an explicit or coded risk challenge', () => {
    expect(cooldownOf({ kind: 'risk_challenge', isChallenge: true, nowMs: now })).toBe(5 * 60_000)
    expect(cooldownOf({ kind: 'risk_challenge', code: '710022004', nowMs: now })).toBe(5 * 60_000)
    expect(cooldownOf({ kind: 'risk_challenge', code: 710012004, nowMs: now })).toBe(5 * 60_000)
    // default window is unchanged when no challenge signal is present
    expect(cooldownOf({ kind: 'risk_challenge', nowMs: now })).toBe(60 * 60_000)
  })
  it('maps upstream codes to kinds', () => {
    expect(upstreamErrorKindOf(200, '{"code":710022004}')).toBe('risk_challenge')
    expect(upstreamErrorKindOf(429, '')).toBe('rate_limit')
    expect(upstreamErrorKindOf(403, '')).toBe('session_dead')
    expect(upstreamErrorKindOf(503, '')).toBe('server')
  })
})

describe('isChallengeError', () => {
  it('detects challenge codes in numeric and string form', () => {
    expect(isChallengeError(710022004)).toBe(true)
    expect(isChallengeError('710022004')).toBe(true)
    expect(isChallengeError(710012004)).toBe(true)
    expect(isChallengeError('710012004')).toBe(true)
  })
  it('detects decision and challenge semantics in the body', () => {
    expect(isChallengeError(undefined, '{"decision":true}')).toBe(true)
    expect(isChallengeError(undefined, { decision: true })).toBe(true)
    expect(isChallengeError(undefined, 'shark_admin slide verify')).toBe(true)
  })
  it('returns false for ordinary errors', () => {
    expect(isChallengeError(710022002, 'rate limited')).toBe(false)
    expect(isChallengeError(undefined, '{"code":500}')).toBe(false)
    expect(isChallengeError(undefined)).toBe(false)
  })
})

describe('rankPool', () => {
  const now = 2_000_000
  const prefs = { memberAccountIds: ['id-a', 'id-b', 'id-c'] }
  it('only considers opt-in members and excludes cooled-down/dead/below-floor', () => {
    const a = account('a', 100)
    const b = account('b', 200)
    const c = account('c', 300)
    const outsider = account('x', 400)
    const rows = rankPool({
      members: [
        { account: a, remainingPercent: 50 },
        { account: b, remainingPercent: 50, probe: { accountId: 'id-b', modelId: 'm', usable: false, status: 200, checkedAtMs: now, cooldownUntilMs: now + 1000 } },
        { account: c, remainingPercent: 50, probe: { accountId: 'id-c', modelId: 'm', usable: false, status: 401, checkedAtMs: now, kind: 'session_dead' } },
        { account: outsider, remainingPercent: 99 },
      ],
      preferences: prefs,
      nowMs: now,
    })
    expect(rows.find((r) => r.account.accountId === 'id-a')?.excludedBy).toBeUndefined()
    expect(rows.find((r) => r.account.accountId === 'id-b')?.excludedBy).toBe('cooldown')
    expect(rows.find((r) => r.account.accountId === 'id-c')?.excludedBy).toBe('session-dead')
    expect(rows.find((r) => r.account.accountId === 'id-x')?.excludedBy).toBe('not-member')
    expect(pickFromRanked(rows)?.accountId).toBe('id-a')
  })
  it('a risk-challenge cooldown on one account does not block switching to a healthy one', () => {
    const challenged = account('challenged', 100)
    const healthy = account('healthy', 200)
    // A 710022004 decision challenge cools this account for exactly 5 minutes.
    const cooldownMs = cooldownOf({ kind: 'risk_challenge', code: '710022004', nowMs: now })
    expect(cooldownMs).toBe(5 * 60_000)
    const rows = rankPool({
      members: [
        { account: challenged, remainingPercent: 80, probe: {
          accountId: 'id-challenged', modelId: 'm', usable: false, status: 200,
          checkedAtMs: now, kind: 'risk_challenge', cooldownUntilMs: now + cooldownMs,
        } },
        { account: healthy, remainingPercent: 60 },
      ],
      preferences: { memberAccountIds: ['id-challenged', 'id-healthy'] },
      nowMs: now,
    })
    expect(rows.find((r) => r.account.accountId === 'id-challenged')?.excludedBy).toBe('cooldown')
    expect(rows.find((r) => r.account.accountId === 'id-healthy')?.excludedBy).toBeUndefined()
    // Failover still has a healthy target.
    expect(pickFromRanked(rows)?.accountId).toBe('id-healthy')
  })

  it('applies manual order, then soonest reset, remaining quota and freshness', () => {
    const a = account('a', 100)
    const b = account('b', 300)
    const c = account('c', 200)
    const rows = rankPool({
      members: [
        { account: a, remainingPercent: 10, nextResetAtMs: now + 5000 },
        { account: b, remainingPercent: 90, nextResetAtMs: now + 1000 },
        { account: c, remainingPercent: 50, nextResetAtMs: now + 1000 },
      ],
      preferences: { ...prefs, orderAccountIds: ['id-a'] },
      nowMs: now,
    })
    // id-a is pinned first by manual order; b and c tie on reset time, so the
    // higher remaining quota (b: 90%) wins over freshness.
    expect(rows.map((r) => r.account.accountId)).toEqual(['id-a', 'id-b', 'id-c'])
  })
  it('excludes known balances below the credit floor', () => {
    const a = account('a', 1)
    const rows = rankPool({
      members: [{ account: a, remainingPercent: 5 }],
      preferences: { ...prefs, creditFloor: 10 },
      nowMs: now,
    })
    expect(rows[0].excludedBy).toBe('below-credit-floor')
  })
})

describe('testAllAccounts', () => {
  it('probes serially and turns failures into rows', async () => {
    const order: string[] = []
    const cred = account('a', 1)
    const rows = await testAllAccounts(
      [{ accountId: 'id-a' }, { accountId: 'id-missing' }],
      'model-x',
      {
        credentialFor: async (id) => {
          order.push(`cred:${id}`)
          return id === 'id-a' ? cred : undefined
        },
        probe: async (c, modelId) => {
          order.push(`probe:${c.accountId}`)
          const row: DoubaoPoolProbeRecord = { accountId: c.accountId, modelId, usable: true, status: 200, checkedAtMs: 1 }
          return row
        },
        sleep: async () => {},
      },
    )
    expect(order).toEqual(['cred:id-a', 'probe:id-a', 'cred:id-missing'])
    expect(rows[0].usable).toBe(true)
    expect(rows[1]).toMatchObject({ usable: false, kind: 'session_dead' })
  })
})

describe('AccountPoolStore', () => {
  it('merges and reads probe measurements from disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-pool-test-'))
    try {
      const store = new AccountPoolStore({ path: join(dir, 'pool.json') })
      const probe: DoubaoPoolProbeRecord = {
        accountId: 'id-a', modelId: 'm', usable: true, status: 200, checkedAtMs: 123, tps: 42,
      }
      await store.mergeProbe(probe)
      const fresh = new AccountPoolStore({ path: join(dir, 'pool.json') })
      expect((await fresh.readAll())['id-a']).toEqual(probe)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clears cooldown for one account and persists the change', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-pool-clear-one-'))
    try {
      const store = new AccountPoolStore({ path: join(dir, 'pool.json') })
      const cooled: DoubaoPoolProbeRecord = {
        accountId: 'id-a', modelId: 'm', usable: false, status: 200, checkedAtMs: 10, cooldownUntilMs: 999_999,
      }
      const healthy: DoubaoPoolProbeRecord = {
        accountId: 'id-b', modelId: 'm', usable: true, status: 200, checkedAtMs: 20,
      }
      await store.mergeProbe(cooled)
      await store.mergeProbe(healthy)

      expect(await store.clearCooldown('id-a')).toBe(1)
      const fresh = new AccountPoolStore({ path: join(dir, 'pool.json') })
      const probes = await fresh.readAll()
      expect(probes['id-a'].cooldownUntilMs).toBeUndefined()
      expect('cooldownUntilMs' in probes['id-a']).toBe(false)
      expect(probes['id-b']).toEqual(healthy)
      expect(await store.clearCooldown('id-a')).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clears cooldown across all accounts and reports the cleared count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-pool-clear-all-'))
    try {
      const path = join(dir, 'pool.json')
      const store = new AccountPoolStore({ path })
      await store.writeAll({
        'id-a': {
          accountId: 'id-a', modelId: 'm', usable: false, status: 200,
          checkedAtMs: 1, cooldownUntilMs: 12_345,
        },
        'id-b': {
          accountId: 'id-b', modelId: 'm', usable: false, status: 429,
          checkedAtMs: 2, cooldownUntilMs: 67_890,
        },
        'id-c': {
          accountId: 'id-c', modelId: 'm', usable: true, status: 200, checkedAtMs: 3,
        },
      })

      expect(await store.clearCooldown()).toBe(2)
      const fresh = new AccountPoolStore({ path })
      const probes = await fresh.readAll()
      for (const probe of Object.values(probes)) {
        expect(probe.cooldownUntilMs).toBeUndefined()
        expect('cooldownUntilMs' in probe).toBe(false)
      }
      expect(Object.keys(probes).sort()).toEqual(['id-a', 'id-b', 'id-c'])
      expect(await store.clearCooldown()).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
