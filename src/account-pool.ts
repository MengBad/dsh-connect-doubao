/**
 * Account pool ranking, cooldown rules and per-account probing.
 * `rankPool` and `cooldownOf` are pure; probe execution is injected.
 */
import type {
  DoubaoCredential,
  DoubaoPoolPreferences,
  DoubaoPoolProbeRecord,
  UpstreamErrorKind,
} from './types'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const CHALLENGE_CODES = new Set(['710022004', '710012004'])

/** Extract a 9-digit upstream code in numeric or string form. */
function nineDigitCode(code: string | number | undefined): string | undefined {
  if (code === undefined) return undefined
  return /(\d{9})/u.exec(String(code))?.[1]
}

function isChallengeCode(code: string | number | undefined): boolean {
  const extracted = nineDigitCode(code)
  return extracted !== undefined && CHALLENGE_CODES.has(extracted)
}

export interface CooldownInput {
  kind: UpstreamErrorKind
  retryAfterMs?: number
  nextResetAtMs?: number
  nowMs?: number
  message?: string
  /** Quota reset time in unix seconds (preferred over nextResetAtMs). */
  resetsAt?: number
  /** Upstream error code, numeric or string form. */
  code?: string | number
  /** Explicit risk-challenge flag. */
  isChallenge?: boolean
  /** Risk decision flag from upstream. */
  decision?: boolean
}

/**
 * Account cooldown in milliseconds by upstream error kind.
 * Non-account-blocking kinds return 0.
 */
export function cooldownOf(input: CooldownInput): number {
  const nowMs = input.nowMs ?? Date.now()
  switch (input.kind) {
    case 'risk_challenge':
      if (input.isChallenge === true || isChallengeCode(input.code)) return 5 * MINUTE
      return 60 * MINUTE // default: do not auto-retry an unspecified challenge
    case 'quota_exhausted':
      if (input.resetsAt !== undefined) {
        return Math.max(0, input.resetsAt * 1000 - nowMs)
      }
      if (input.nextResetAtMs !== undefined && input.nextResetAtMs > nowMs) {
        return input.nextResetAtMs - nowMs
      }
      return 30 * MINUTE
    case 'rate_limit':
      return input.retryAfterMs !== undefined && input.retryAfterMs > 0 ? input.retryAfterMs : 5 * MINUTE
    case 'session_dead':
      return 24 * HOUR
    case 'transport':
    case 'server':
      return 2 * MINUTE
    case 'client':
    case 'content_moderation':
    case 'model_unavailable':
      return 0
  }
}

/**
 * Detect a risk/slider challenge from an upstream code or error body.
 * Pure: no I/O, no clock access.
 */
export function isChallengeError(code: string | number | undefined, body?: unknown): boolean {
  if (isChallengeCode(code)) return true
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? {})
  if (/decision["']?\s*[:=]\s*(?:true|1|"true")/iu.test(text)) return true
  if (/slide[\s_-]*verify|shark_admin|captcha|\bchallenge\b/iu.test(text)) return true
  return false
}

/** Map an upstream error code to its kind (best-effort, message-based fallback). */
export function upstreamErrorKindOf(status: number, body: unknown): UpstreamErrorKind {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? {})
  const codeMatch = /(\d{9})/u.exec(text)
  const code = codeMatch?.[1]
  if (code === '710022004') return 'risk_challenge'
  if (code === '710022002') return 'rate_limit'
  if (code === '710012000') return 'session_dead'
  if (status === 401 || status === 403) return 'session_dead'
  if (status === 429) return 'rate_limit'
  if (status === 0) return 'transport'
  if (status >= 500) return 'server'
  if (/credit|quota|额度|积分不足/iu.test(text)) return 'quota_exhausted'
  if (/moderation|违规|content policy/iu.test(text)) return 'content_moderation'
  if (/model.*(not found|unavailable)/iu.test(text)) return 'model_unavailable'
  return 'client'
}

export interface PoolMember {
  account: DoubaoCredential
  /** Remaining quota percentage (0–100), when known. */
  remainingPercent?: number
  /** Earliest known quota reset, epoch ms. */
  nextResetAtMs?: number
  probe?: DoubaoPoolProbeRecord
}

export interface RankedMember extends PoolMember {
  excludedBy?: 'not-member' | 'cooldown' | 'session-dead' | 'below-credit-floor'
}

export interface RankPoolInput {
  members: PoolMember[]
  preferences: Partial<DoubaoPoolPreferences>
  nowMs?: number
}

/**
 * Pure ranking: opt-in members only; exclude cooling-down / dead / below-floor
 * accounts; manual order first, then soonest reset, higher remaining quota,
 * freshest credential.
 */
export function rankPool(input: RankPoolInput): RankedMember[] {
  const nowMs = input.nowMs ?? Date.now()
  const prefs = input.preferences
  const memberIds = new Set(prefs.memberAccountIds ?? [])
  const manualOrder = new Map<string, number>()
  for (const [index, id] of (prefs.orderAccountIds ?? []).entries()) {
    if (!manualOrder.has(id)) manualOrder.set(id, index)
  }
  const creditFloor = prefs.creditFloor ?? 0

  const rows = input.members.map((member): RankedMember => {
    const id = member.account.accountId
    let excludedBy: RankedMember['excludedBy']
    if (!memberIds.has(id)) excludedBy = 'not-member'
    else if (member.probe?.kind === 'session_dead') excludedBy = 'session-dead'
    else if (member.probe?.cooldownUntilMs !== undefined && member.probe.cooldownUntilMs > nowMs) excludedBy = 'cooldown'
    else if (creditFloor > 0 && member.remainingPercent !== undefined && member.remainingPercent < creditFloor) {
      excludedBy = 'below-credit-floor'
    }
    return { ...member, ...excludedBy === undefined ? {} : { excludedBy } }
  })

  rows.sort((left, right) => {
    const lu = left.excludedBy === undefined
    const ru = right.excludedBy === undefined
    if (lu !== ru) return lu ? -1 : 1
    if (!lu && !ru && left.excludedBy !== right.excludedBy) {
      return String(left.excludedBy).localeCompare(String(right.excludedBy))
    }
    const lo = manualOrder.get(left.account.accountId) ?? Number.POSITIVE_INFINITY
    const ro = manualOrder.get(right.account.accountId) ?? Number.POSITIVE_INFINITY
    if (lo !== ro) return lo - ro
    const lReset = left.nextResetAtMs ?? Number.POSITIVE_INFINITY
    const rReset = right.nextResetAtMs ?? Number.POSITIVE_INFINITY
    if (lReset !== rReset) return lReset - rReset
    const lRemain = left.remainingPercent ?? 0
    const rRemain = right.remainingPercent ?? 0
    if (lRemain !== rRemain) return rRemain - lRemain
    const lIssued = left.account.issuedAtMs ?? 0
    const rIssued = right.account.issuedAtMs ?? 0
    if (lIssued !== rIssued) return rIssued - lIssued
    return left.account.accountId.localeCompare(right.account.accountId)
  })
  return rows
}

/** Select the first usable account from a ranked pool. */
export function pickFromRanked(rows: RankedMember[]): DoubaoCredential | undefined {
  return rows.find((row) => row.excludedBy === undefined)?.account
}

export interface ProbeTarget {
  accountId: string
}

export interface ProbeDeps {
  credentialFor(accountId: string): Promise<DoubaoCredential | undefined>
  probe(credential: DoubaoCredential, modelId: string): Promise<DoubaoPoolProbeRecord>
  nowMs?: () => number
  sleep?: (ms: number) => Promise<void>
  onRow?: (row: DoubaoPoolProbeRecord) => void
}

/**
 * Probe every target serially (never parallel — a whole-pool burst is the
 * fastest way to trip the upstream volume limit). Never throws: one dead
 * account becomes a row and the batch continues.
 */
export async function testAllAccounts(
  targets: ProbeTarget[],
  modelId: string,
  deps: ProbeDeps,
): Promise<DoubaoPoolProbeRecord[]> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = deps.nowMs ?? Date.now
  const rows: DoubaoPoolProbeRecord[] = []
  for (const [index, target] of targets.entries()) {
    if (index > 0) await sleep(400)
    let row: DoubaoPoolProbeRecord
    try {
      const credential = await deps.credentialFor(target.accountId)
      if (!credential) {
        row = {
          accountId: target.accountId,
          modelId,
          usable: false,
          status: 0,
          kind: 'session_dead',
          message: 'no stored credential for this account',
          checkedAtMs: now(),
        }
      } else {
        row = await deps.probe(credential, modelId)
      }
    } catch (error) {
      row = {
        accountId: target.accountId,
        modelId,
        usable: false,
        status: 0,
        kind: 'transport',
        message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        checkedAtMs: now(),
      }
    }
    rows.push(row)
    deps.onRow?.(row)
  }
  return rows
}
