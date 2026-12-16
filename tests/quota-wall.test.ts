import { describe, expect, it } from 'vitest'
import {
  detectQuotaWall,
  resetAtOf,
  probeQuotaWall,
  HEAD_LIMIT,
  EXHAUSTED_RE,
} from '../src/quota-wall'

const beijingMs = (iso: string): number => new Date(iso).getTime()

describe('detectQuotaWall (two-condition rule)', () => {
  it('detects the measured Chinese quota wall with a reset time', () => {
    const text = '近 7 天免费额度已用完，预计12月11日 19:57 恢复'
    const result = detectQuotaWall(text)
    expect(result).not.toBeNull()
    expect(result?.resetsAt).toBeTypeOf('number')
  })

  it('detects a wall without a parseable reset time', () => {
    const result = detectQuotaWall('免费额度已用完，稍后恢复')
    expect(result).not.toBeNull()
    expect(result?.resetsAt).toBeUndefined()
  })

  it('does NOT fire when exhaustion appears after HEAD_LIMIT', () => {
    const text = `${'很长的正常回答'.repeat(10)}，免费额度已用完，预计12月11日 19:57 恢复`
    expect(detectQuotaWall(text)).toBeNull()
  })

  it('does NOT fire when recovery wording is far away', () => {
    const text = `免费额度已用完，${'中间隔了很长一段正常说明文字'.repeat(12)}预计12月11日 19:57 恢复`
    expect(text.indexOf('预计')).toBeGreaterThanOrEqual(120)
    expect(detectQuotaWall(text)).toBeNull()
  })

  it('does NOT misjudge an ordinary reply that merely mentions 额度', () => {
    expect(detectQuotaWall('你的额度查询结果是 100 点，可以继续使用')).toBeNull()
    expect(detectQuotaWall('额度说明：本套餐每月 1000 次调用')).toBeNull()
  })

  it('honours HEAD_LIMIT constant', () => {
    expect(HEAD_LIMIT).toBe(40)
    expect(EXHAUSTED_RE.test('免费额度已用完')).toBe(true)
  })
})

describe('resetAtOf (Beijing time UTC+8)', () => {
  it('parses 预计12月11日 19:57 恢复 into the correct unix seconds', () => {
    const now = beijingMs('2024-12-10T00:00:00Z')
    const seconds = resetAtOf('预计12月11日 19:57 恢复', now)
    // Beijing 2024-12-11 19:57 == UTC 2024-12-11 11:57
    expect(seconds).toBe(Math.floor(beijingMs('2024-12-11T11:57:00Z') / 1000))
  })

  it('parses the 12-11 19:57 variant', () => {
    const now = beijingMs('2024-12-10T00:00:00Z')
    expect(resetAtOf('预计 12-11 19:57 恢复', now)).toBe(Math.floor(beijingMs('2024-12-11T11:57:00Z') / 1000))
  })

  it('rolls to the next year when the instant already passed', () => {
    const now = beijingMs('2025-06-01T00:00:00Z')
    const seconds = resetAtOf('预计12月11日 19:57 恢复', now)
    expect(seconds).toBe(Math.floor(beijingMs('2025-12-11T11:57:00Z') / 1000))
  })

  it('returns undefined when no full date/time is present', () => {
    expect(resetAtOf('预计很快恢复', Date.now())).toBeUndefined()
    expect(resetAtOf('额度已用完', Date.now())).toBeUndefined()
    expect(resetAtOf('预计13月40日 99:99 恢复', Date.now())).toBeUndefined()
  })
})

describe('probeQuotaWall (streaming prefix)', () => {
  it('releases an ordinary reply on its first character (zero delay)', () => {
    expect(probeQuotaWall('你')).toEqual({ wall: false, hold: false })
    expect(probeQuotaWall('你好，这是正常的回答')).toEqual({ wall: false, hold: false })
  })

  it('holds empty prefix', () => {
    expect(probeQuotaWall('')).toEqual({ wall: false, hold: true })
  })

  it('holds while the prefix still matches a wall head', () => {
    expect(probeQuotaWall('近7天免')).toEqual({ wall: false, hold: true })
    expect(probeQuotaWall('近 7 天免费额度')).toEqual({ wall: false, hold: true })
  })

  it('flags the wall once both conditions are present, with reset', () => {
    const probe = probeQuotaWall('近 7 天免费额度已用完，预计12月11日 19:57 恢复')
    expect(probe.wall).toBe(true)
    expect(probe.hold).toBe(false)
    if (probe.wall) expect(probe.resetsAt).toBeTypeOf('number')
  })

  it('each character of a wall head is held until divergence proves ordinary', () => {
    // Feed the known wall opening one char at a time; it must never release
    // early as an ordinary reply while still matching.
    const head = '近7天免费额度已用完'
    for (let i = 1; i < head.length; i += 1) {
      expect(probeQuotaWall(head.slice(0, i)).hold).toBe(true)
    }
  })
})
