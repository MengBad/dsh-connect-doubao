/**
 * Strictly read-only Doubao daily-checkin support.
 *
 * SAFETY INVARIANT: this module NEVER sends a checkin / reward-claim write
 * request. It only (1) parses the read-only `/alice/ug/campaign/v3/detail/`
 * response, (2) maintains a local, token-free daily receipt cache, and
 * (3) optionally launches the Doubao desktop app so the user can check in
 * themselves. There is deliberately no code path that POSTs to
 * `/alice/ug/campaign/landing/checkin` or `item/reward/claim/`.
 *
 * All IO enters through injected `CheckinDeps`, so the module is testable with
 * a fake fetch and a temp cache dir.
 *
 * CONTRACT: `accountKey` written into the receipt file MUST be an opaque key
 * (e.g. sha256(uid)), never a plaintext uid/nickname. The receipt value object
 * stores only `{ day, streak?, points?, checkedAt }` — no token or account
 * text — so callers uphold the "no plaintext account" rule by passing an
 * opaque key here, consistent with the other modules' hashed directory names.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export const DEFAULT_CAMPAIGN_GROUP_CODE = 'pc_incentive_task_mvp_v3'
export const CHECKIN_RECEIPTS_FILE = 'checkin-receipts.json'
/** Unclaimed state is cached for ten minutes to avoid polling. */
export const UNCLAIMED_CACHE_MS = 10 * 60 * 1000

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

export type CheckinTaskStatus = 'claimed' | 'claimable' | 'inactive' | 'unknown'

export interface CheckinDetail {
  found: boolean
  group?: string
  claimed?: boolean
  points?: number
  streak?: number
  lastDate?: string
  claimable?: boolean
  status?: CheckinTaskStatus
}

/** Visit every `tasks` array in `tasks` / `campaign_group.tasks`, yield each task. */
function* iterTasks(detail: unknown): Generator<Record<string, unknown>> {
  const root = asRecord(detail)
  if (root === undefined) return
  const containers: Record<string, unknown>[] = [root]
  const data = asRecord(root.data)
  if (data !== undefined) containers.push(data)
  for (const container of containers) {
    if (Array.isArray(container.tasks)) {
      for (const task of container.tasks) {
        const record = asRecord(task)
        if (record !== undefined) yield record
      }
    }
    const group = asRecord(container.campaign_group) ?? asRecord(container.campaignGroup)
    if (group !== undefined && Array.isArray(group.tasks)) {
      for (const task of group.tasks) {
        const record = asRecord(task)
        if (record !== undefined) yield record
      }
    }
  }
}

function isSigninTask(task: Record<string, unknown>): boolean {
  const key = firstString(task.task_key, task.taskKey, task.task_name, task.name, task.type, task.id) ?? ''
  return /daily[_-]?signin|daily[_-]?checkin|每日签到|每日打卡/i.test(key)
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/**
 * Parse the read-only campaign detail into a checkin summary.
 * `claimable = task_status === 2`.
 */
export function readCheckinDetail(detail: unknown): CheckinDetail {
  const root = asRecord(detail) ?? {}
  const data = asRecord(root.data) ?? root
  const group = asRecord(data.campaign_group) ?? asRecord(data.campaignGroup)
  const groupCode = firstString(group?.group_code, group?.groupCode, data.campaign_group_code, data.campaignGroupCode)

  for (const task of iterTasks(detail)) {
    if (!isSigninTask(task)) continue
    const rawStatus = toNumber(task.task_status ?? task.taskStatus)
    const claimable = rawStatus === 2
    const claimed = rawStatus === 3 || task.is_claimed === true || task.claimed === true
    const points = toNumber(task.points ?? task.reward_points ?? task.rewardPoints)
    const streak = toNumber(task.streak ?? task.continuous_days ?? task.continuousDays)
    return {
      found: true,
      ...(groupCode === undefined ? {} : { group: groupCode }),
      claimed,
      ...(points === undefined ? {} : { points }),
      ...(streak === undefined ? {} : { streak }),
      ...(firstString(task.last_date, task.lastDate) ? { lastDate: firstString(task.last_date, task.lastDate) } : {}),
      claimable,
      status: claimed ? 'claimed' : claimable ? 'claimable' : 'unknown',
    }
  }
  return {
    found: false,
    ...(groupCode === undefined ? {} : { group: groupCode }),
    status: 'inactive',
  }
}

/** Local calendar day key in `YYYY-MM-DD` (local time, no UTC drift). */
export function localDayKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export interface CheckinReceipt {
  day: string
  streak?: number
  points?: number
  checkedAt: number
}

export type ReceiptMap = Record<string, CheckinReceipt>

/** Read the daily-receipt file. Missing/corrupt files yield an empty map. */
export async function readDoneTodayReceipts(cacheDir: string): Promise<ReceiptMap> {
  try {
    const text = await readFile(join(cacheDir, CHECKIN_RECEIPTS_FILE), 'utf8')
    const parsed: unknown = JSON.parse(text)
    const record = asRecord(parsed)
    if (record === undefined) return {}
    const out: ReceiptMap = {}
    for (const [key, value] of Object.entries(record)) {
      const receipt = asRecord(value)
      if (receipt === undefined) continue
      const day = firstString(receipt.day)
      const checkedAt = toNumber(receipt.checkedAt)
      if (day === undefined || checkedAt === undefined) continue
      out[key] = {
        day,
        checkedAt,
        ...(toNumber(receipt.streak) === undefined ? {} : { streak: toNumber(receipt.streak) }),
        ...(toNumber(receipt.points) === undefined ? {} : { points: toNumber(receipt.points) }),
      }
    }
    return out
  } catch {
    return {}
  }
}

/** Write a token-free receipt for `accountKey`, marking today as checked in. */
export async function markCheckedInToday(
  cacheDir: string,
  accountKey: string,
  info: { streak?: number; points?: number; nowMs?: number } = {},
): Promise<void> {
  const nowMs = info.nowMs ?? Date.now()
  await mkdir(cacheDir, { recursive: true })
  const receipts = await readDoneTodayReceipts(cacheDir)
  receipts[accountKey] = {
    day: localDayKey(nowMs),
    checkedAt: nowMs,
    ...(info.streak === undefined ? {} : { streak: info.streak }),
    ...(info.points === undefined ? {} : { points: info.points }),
  }
  await writeFile(join(cacheDir, CHECKIN_RECEIPTS_FILE), JSON.stringify(receipts, null, 2), 'utf8')
}

export interface CheckinDeps {
  /** Path to the plugin's private cache directory (receipts live here). */
  cacheDir: string
  /** Read-only GET. Injectable for tests; must never POST a write endpoint. */
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>
  /** Fetch the launch document that carries `ug_campaign_info.campaign_group_code`. */
  fetchLaunch?: (accountKey: string, signal?: AbortSignal) => Promise<unknown>
  /** Fetch the read-only campaign detail document for a group code. */
  fetchDetail: (groupCode: string, signal?: AbortSignal) => Promise<unknown>
}

export type CheckinOutcome =
  | { outcome: 'done'; cached: boolean; streak?: number; points?: number; message: string }
  | { outcome: 'unclaimed'; streak?: number; points?: number; message: string }
  | { outcome: 'inactive'; message: string }
  | { outcome: 'error'; message: string }

/** In-memory ten-minute cache of the "unclaimed" state, keyed by account. */
const unclaimedCache = new Map<string, { expiresAtMs: number; value: CheckinOutcome }>()

/** Clear the in-memory cache (mainly for tests). */
export function clearUnclaimedCache(): void {
  unclaimedCache.clear()
}

/**
 * Strictly read-only checkin state query.
 *
 * Order: local today receipt → in-memory unclaimed cache → launch group code
 * → campaign detail. Never issues a checkin or claim write request.
 */
export async function fetchReadOnlyCheckin(
  deps: CheckinDeps,
  accountKey: string,
  options: { nowMs?: number; signal?: AbortSignal } = {},
): Promise<CheckinOutcome> {
  const nowMs = options.nowMs ?? Date.now()
  const today = localDayKey(nowMs)

  // 1. Local daily receipt wins; no upstream traffic at all.
  const receipts = await readDoneTodayReceipts(deps.cacheDir)
  const receipt = receipts[accountKey]
  if (receipt !== undefined && receipt.day === today) {
    return {
      outcome: 'done',
      cached: true,
      ...(receipt.streak === undefined ? {} : { streak: receipt.streak }),
      ...(receipt.points === undefined ? {} : { points: receipt.points }),
      message: '今日已签到（本地收据）',
    }
  }

  // 2. Ten-minute in-memory cache for the unclaimed state.
  const cached = unclaimedCache.get(accountKey)
  if (cached !== undefined && cached.expiresAtMs > nowMs) return cached.value
  if (cached !== undefined) unclaimedCache.delete(accountKey)

  try {
    // 3. Resolve the campaign group code; fall back to the MVP default.
    let groupCode: string | undefined
    if (deps.fetchLaunch !== undefined) {
      const launch = asRecord(await deps.fetchLaunch(accountKey, options.signal))
      const info = asRecord(launch?.ug_campaign_info) ?? asRecord(launch?.ugCampaignInfo)
      groupCode = firstString(info?.campaign_group_code, info?.campaignGroupCode)
    }
    if (groupCode === undefined || groupCode === '') groupCode = DEFAULT_CAMPAIGN_GROUP_CODE

    // 4. READ-ONLY detail fetch. No write is possible through this dependency.
    const detail = await deps.fetchDetail(groupCode, options.signal)
    const parsed = readCheckinDetail(detail)

    if (parsed.found && parsed.claimed === true) {
      await markCheckedInToday(deps.cacheDir, accountKey, {
        ...(parsed.streak === undefined ? {} : { streak: parsed.streak }),
        ...(parsed.points === undefined ? {} : { points: parsed.points }),
        nowMs,
      })
      return {
        outcome: 'done',
        cached: false,
        ...(parsed.streak === undefined ? {} : { streak: parsed.streak }),
        ...(parsed.points === undefined ? {} : { points: parsed.points }),
        message: '今日已签到',
      }
    }

    if (parsed.found && parsed.claimable === true && parsed.claimed !== true) {
      const reward = parsed.points === undefined ? '额度' : `${parsed.points} 额度`
      const value: CheckinOutcome = {
        outcome: 'unclaimed',
        ...(parsed.streak === undefined ? {} : { streak: parsed.streak }),
        ...(parsed.points === undefined ? {} : { points: parsed.points }),
        message: `今日未签，可领 ${reward}（请去豆包电脑版签到）`,
      }
      unclaimedCache.set(accountKey, { expiresAtMs: nowMs + UNCLAIMED_CACHE_MS, value })
      return value
    }

    return { outcome: 'inactive', message: '签到活动未开放或当前无签到任务' }
  } catch (error) {
    return { outcome: 'error', message: error instanceof Error ? error.message : String(error) }
  }
}

/** Windows desktop-app launch candidates. */
export const DOUBAO_DESKTOP_CANDIDATES: readonly string[] = Object.freeze([
  '%LOCALAPPDATA%\\Doubao\\Doubao.exe',
  '%LOCALAPPDATA%\\DoubaoWork\\DoubaoWork.exe',
  '%LOCALAPPDATA%\\Programs\\Doubao\\Doubao.exe',
  '%PROGRAMFILES%\\Doubao\\Doubao.exe',
])

function expandEnv(value: string): string {
  return value.replace(/%([^%]+)%/g, (_match, name: string) => process.env[name] ?? '')
}

export interface DesktopLaunchResult {
  launched: boolean
  reason?: string
  path?: string
}

/** Expand `%VAR%` using an explicit env map. */
function expandEnvWith(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/%([^%]+)%/g, (_match, name: string) => env[name] ?? '')
}

/** Find the first existing Doubao desktop executable (Windows only). */
export function findDoubaoDesktopExe(env: NodeJS.ProcessEnv = process.env): DesktopLaunchResult {
  if (process.platform !== 'win32') return { launched: false, reason: 'not-windows' }
  for (const candidate of DOUBAO_DESKTOP_CANDIDATES) {
    const expanded = expandEnvWith(candidate, env)
    if (expanded !== '' && existsSync(expanded)) return { launched: true, path: expanded }
  }
  return { launched: false, reason: 'not-found' }
}

/**
 * Launch the Doubao desktop app detached so the user can complete the checkin
 * themselves. Never throws an uncaught error; returns a reason on failure.
 */
export function launchDoubaoDesktopForCheckin(env: NodeJS.ProcessEnv = process.env): DesktopLaunchResult {
  const found = findDoubaoDesktopExe(env)
  if (!found.launched || found.path === undefined) {
    return { launched: false, reason: found.reason ?? 'not-found' }
  }
  try {
    const child = spawn(found.path, [], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      env,
    })
    child.on('error', () => { /* detached launch failures are reported via the return value only */ })
    child.unref()
    return { launched: true, path: found.path }
  } catch (error) {
    return { launched: false, reason: error instanceof Error ? error.message : String(error) }
  }
}
