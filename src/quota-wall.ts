/**
 * Doubao quota-wall interception.
 *
 * Doubao can answer a chat turn with HTTP 200 and a perfectly ordinary-looking
 * assistant message that is actually a quota wall, e.g.
 *   "近 7 天免费额度已用完，预计12月11日 19:57 恢复"
 * A status-code check never sees it. This module detects that shape with a
 * deliberately conservative two-condition rule and a streaming prefix probe
 * that lets ordinary replies through on their first character.
 *
 * Pure functions only: no IO, no module state, no network.
 */

/** Only the first N characters count as "the head" of the reply. */
export const HEAD_LIMIT = 40
/** Recovery wording is searched within this window. */
export const RECOVER_ZONE = 120
/** Streaming prefix probe window. */
export const PROBE_LIMIT = 200

/**
 * Exhaustion phrase. Matched anywhere in the text, then checked to be within
 * `HEAD_LIMIT`. Covers the measured "免费额度已用完" and common variants.
 */
export const EXHAUSTED_RE = /(?:免费)?(?:额度|积分|次数|credits?)\s*(?:已经?|已)?\s*(?:用完|用尽|耗尽|不足|超限|不够)/i
/** Recovery phrase, checked within `RECOVER_ZONE`. */
export const RECOVER_AT_WORD_RE = /(?:预计|恢复|重置|将于|下次|expect|recover|resume)/i

/** Known beginnings of the wall text, used by the streaming prefix probe. */
export const WALL_HEADS: readonly string[] = Object.freeze([
  '近7天免费额度已用完',
  '近 7 天免费额度已用完',
  '当前免费额度已用完',
  '本周免费额度已用完',
  '免费额度已用完',
  '额度已用完',
])

export interface QuotaWallDetection {
  /** Unix seconds when the quota is advertised to reset, when parseable. */
  resetsAt?: number
}

export type QuotaWallProbe =
  | { wall: true; hold: false; resetsAt?: number }
  | { wall: false; hold: true }
  | { wall: false; hold: false }

/** Detect a quota wall with BOTH conditions: exhaustion in the head, recovery nearby. */
export function detectQuotaWall(text: string): QuotaWallDetection | null {
  if (typeof text !== 'string' || text.length === 0) return null
  const exhausted = EXHAUSTED_RE.exec(text)
  if (exhausted === null || exhausted.index >= HEAD_LIMIT) return null
  const recover = RECOVER_AT_WORD_RE.exec(text)
  if (recover === null || recover.index >= RECOVER_ZONE) return null
  const resetsAt = resetAtOf(text)
  return resetsAt === undefined ? {} : { resetsAt }
}

/**
 * Parse a Beijing-time recovery phrase into unix seconds.
 *
 * Accepts `预计12月11日 19:57 恢复` and `预计 12-11 19:57 恢复`. If the parsed
 * instant is already in the past for the current Beijing year, the next year
 * is used. Returns `undefined` when anything is missing or out of range — it
 * never fabricates a timestamp.
 *
 * @param text - text possibly containing the recovery phrase
 * @param nowMs - reference instant in milliseconds (defaults to `Date.now()`)
 */
export function resetAtOf(text: string, nowMs: number = Date.now()): number | undefined {
  if (typeof text !== 'string') return undefined
  const mdMatch = /(\d{1,2})\s*月\s*(\d{1,2})\s*日?/.exec(text)
    ?? /(\d{1,2})\s*-\s*(\d{1,2})/.exec(text)
  if (mdMatch === null) return undefined
  const month = Number(mdMatch[1])
  const day = Number(mdMatch[2])
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined

  const hmMatch = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(text)
  if (hmMatch === null) return undefined
  const hour = Number(hmMatch[1])
  const minute = Number(hmMatch[2])
  if (hour > 23 || minute > 59) return undefined

  // Beijing is UTC+8. Represent the wall-clock fields as UTC by shifting the
  // hour by -8; Date.UTC rolls into the previous day when hour - 8 < 0.
  const candidateSeconds = (year: number): number =>
    Math.floor(Date.UTC(year, month - 1, day, hour - 8, minute, 0) / 1000)

  const beijingNow = new Date(nowMs + 8 * 60 * 60 * 1000)
  let year = beijingNow.getUTCFullYear()
  let seconds = candidateSeconds(year)
  if (seconds * 1000 <= nowMs) {
    seconds = candidateSeconds(year + 1)
  }
  return Number.isFinite(seconds) ? seconds : undefined
}

/**
 * Streaming prefix probe. A reply is held only while its prefix could still
 * become a wall; an ordinary reply is released on its very first character,
 * so there is zero added latency for normal traffic.
 */
export function probeQuotaWall(text: string): QuotaWallProbe {
  if (typeof text !== 'string' || text.length === 0) return { wall: false, hold: true }
  const prefix = text.slice(0, PROBE_LIMIT)

  const detection = detectQuotaWall(prefix)
  if (detection !== null) {
    return detection.resetsAt === undefined
      ? { wall: true, hold: false }
      : { wall: true, hold: false, resetsAt: detection.resetsAt }
  }

  const trimmed = prefix.trimStart()
  for (const head of WALL_HEADS) {
    // Still matching a known wall opening (or exactly at one, waiting for the
    // recovery clause) → hold the bytes until the verdict is clear.
    if (head.startsWith(trimmed) || trimmed.startsWith(head)) {
      return { wall: false, hold: true }
    }
  }
  // Diverged from every wall head on the first character → ordinary reply.
  return { wall: false, hold: false }
}
