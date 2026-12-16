import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readCheckinDetail,
  localDayKey,
  readDoneTodayReceipts,
  markCheckedInToday,
  fetchReadOnlyCheckin,
  clearUnclaimedCache,
  findDoubaoDesktopExe,
  launchDoubaoDesktopForCheckin,
  DEFAULT_CAMPAIGN_GROUP_CODE,
  CHECKIN_RECEIPTS_FILE,
  type CheckinDeps,
} from '../src/checkin'

const NOW = new Date('2024-12-10T05:00:00Z').getTime() // Beijing 13:00 2024-12-10

function fakeResponse(payload: unknown): Response {
  return { ok: true, json: async () => payload } as Response
}

const claimedDetail = {
  data: {
    campaign_group: {
      group_code: 'pc_incentive_task_mvp_v3',
      tasks: [
        { task_key: 'daily_signin', task_status: 3, points: 20, streak: 5, last_date: '2024-12-10' },
      ],
    },
  },
}

describe('readCheckinDetail', () => {
  it('parses daily_signin from campaign_group.tasks', () => {
    const detail = readCheckinDetail(claimedDetail)
    expect(detail.found).toBe(true)
    expect(detail.group).toBe('pc_incentive_task_mvp_v3')
    expect(detail.claimed).toBe(true)
    expect(detail.points).toBe(20)
    expect(detail.streak).toBe(5)
    expect(detail.lastDate).toBe('2024-12-10')
    expect(detail.status).toBe('claimed')
  })

  it('claimable = task_status === 2', () => {
    const detail = readCheckinDetail({
      tasks: [{ task_key: 'daily_checkin', task_status: 2, points: 15 }],
    })
    expect(detail.found).toBe(true)
    expect(detail.claimable).toBe(true)
    expect(detail.claimed).toBe(false)
    expect(detail.status).toBe('claimable')
  })

  it('returns inactive when no signin task exists', () => {
    const detail = readCheckinDetail({ tasks: [{ task_key: 'other_task', task_status: 2 }] })
    expect(detail.found).toBe(false)
    expect(detail.status).toBe('inactive')
  })
})

describe('localDayKey + receipts', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'checkin-test-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('localDayKey uses YYYY-MM-DD', () => {
    expect(localDayKey(NOW)).toBe('2024-12-10')
  })

  it('writes and reads a token-free daily receipt', async () => {
    await markCheckedInToday(dir, 'acct-1', { streak: 5, points: 20, nowMs: NOW })
    const receipts = await readDoneTodayReceipts(dir)
    expect(receipts['acct-1']).toMatchObject({ day: '2024-12-10', streak: 5, points: 20 })
    const raw = await (await import('node:fs/promises')).readFile(join(dir, CHECKIN_RECEIPTS_FILE), 'utf8')
    expect(raw).not.toMatch(/token|cookie|sessionid/i)
  })

  it('missing receipt file yields empty map', async () => {
    expect(await readDoneTodayReceipts(dir)).toEqual({})
  })
})

describe('fetchReadOnlyCheckin', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'checkin-test-')); clearUnclaimedCache() })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('today receipt short-circuits: no upstream call', async () => {
    await markCheckedInToday(dir, 'acct-1', { nowMs: NOW })
    const fetchDetail = vi.fn(async () => claimedDetail)
    const deps: CheckinDeps = {
      cacheDir: dir,
      fetchImpl: async () => fakeResponse({}),
      fetchDetail,
    }
    const result = await fetchReadOnlyCheckin(deps, 'acct-1', { nowMs: NOW })
    expect(result.outcome).toBe('done')
    expect(result.cached).toBe(true)
    expect(fetchDetail).not.toHaveBeenCalled()
  })

  it('falls back to pc_incentive_task_mvp_v3 when launch has no group code', async () => {
    const fetchDetail = vi.fn(async () => claimedDetail)
    const deps: CheckinDeps = {
      cacheDir: dir,
      fetchImpl: async () => fakeResponse({}),
      fetchLaunch: async () => ({ launch: { ug_campaign_info: {} } }),
      fetchDetail,
    }
    await fetchReadOnlyCheckin(deps, 'acct-2', { nowMs: NOW })
    expect(fetchDetail).toHaveBeenCalledWith(DEFAULT_CAMPAIGN_GROUP_CODE, undefined)
  })

  it('claimed upstream writes a local receipt in memory-equivalent form', async () => {
    const deps: CheckinDeps = {
      cacheDir: dir,
      fetchImpl: async () => fakeResponse({}),
      fetchDetail: async () => claimedDetail,
    }
    const result = await fetchReadOnlyCheckin(deps, 'acct-3', { nowMs: NOW })
    expect(result.outcome).toBe('done')
    expect(result.cached).toBe(false)
    const receipts = await readDoneTodayReceipts(dir)
    expect(receipts['acct-3']?.day).toBe('2024-12-10')
  })

  it('claimable & unclaimed returns actionable message with no write', async () => {
    const deps: CheckinDeps = {
      cacheDir: dir,
      fetchImpl: async () => fakeResponse({}),
      fetchDetail: async () => ({ tasks: [{ task_key: 'daily_signin', task_status: 2, points: 18 }] }),
    }
    const result = await fetchReadOnlyCheckin(deps, 'acct-4', { nowMs: NOW })
    expect(result.outcome).toBe('unclaimed')
    expect(result.message).toContain('今日未签')
    expect(result.message).toContain('豆包电脑版签到')
  })

  it('campaign not found → inactive', async () => {
    const deps: CheckinDeps = {
      cacheDir: dir,
      fetchImpl: async () => fakeResponse({}),
      fetchDetail: async () => ({ tasks: [] }),
    }
    const result = await fetchReadOnlyCheckin(deps, 'acct-5', { nowMs: NOW })
    expect(result.outcome).toBe('inactive')
  })

  it('SAFETY: never issues any checkin / claim write request', async () => {
    const called: string[] = []
    const deps: CheckinDeps = {
      cacheDir: dir,
      fetchImpl: async (url, init) => {
        called.push(`${init?.method ?? 'GET'} ${url}`)
        return fakeResponse({})
      },
      fetchLaunch: async () => { called.push('LAUNCH'); return {} },
      fetchDetail: async () => { called.push('DETAIL'); return claimedDetail },
    }
    await fetchReadOnlyCheckin(deps, 'acct-6', { nowMs: NOW })
    const allWrite = called.filter((c) => /landing\/checkin|item\/reward\/claim|POST/i.test(c))
    expect(allWrite).toEqual([])
    expect(called.every((c) => !c.includes('landing/checkin') && !c.includes('item/reward/claim'))).toBe(true)
  })
})

describe('desktop launch (best-effort, never throws)', () => {
  it('non-Windows or missing exe returns launched:false with a reason', () => {
    const result = findDoubaoDesktopExe({} as NodeJS.ProcessEnv)
    expect(result.launched).toBe(false)
    expect(result.reason).toBeTruthy()
  })

  it('launch returns launched:false when exe is missing, without throwing', () => {
    expect(() => launchDoubaoDesktopForCheckin({} as NodeJS.ProcessEnv)).not.toThrow()
    const result = launchDoubaoDesktopForCheckin({} as NodeJS.ProcessEnv)
    expect(result.launched).toBe(false)
  })
})
