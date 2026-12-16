import { describe, expect, it } from 'vitest'
import {
  DoubaoProviderError,
  classifyDoubaoError,
  quotaWallError,
  redactSensitiveText,
  challengeHint,
} from '../src/errors'

describe('classifyDoubaoError — alice envelope', () => {
  it('classifies 710012000 as sign_in_required 401', () => {
    const error = classifyDoubaoError({ error_code: 710012000, error_msg: '请先登录' }, 200)
    expect(error).toBeInstanceOf(DoubaoProviderError)
    expect(error.status).toBe(401)
    expect(error.code).toBe('sign_in_required')
  })

  it('classifies 710012004 WITHOUT decision as rate_limited 429', () => {
    const error = classifyDoubaoError({ error_code: 710012004, error_msg: '操作频繁' })
    expect(error.status).toBe(429)
    expect(error.code).toBe('rate_limited')
    expect(error.isChallenge).toBeUndefined()
  })

  it('classifies 710012004 WITH decision as a captcha challenge 403', () => {
    const error = classifyDoubaoError({
      error_code: 710012004,
      error_msg: '请求被拦截',
      extra: { decision: { subtype: 'device' } },
    })
    expect(error.status).toBe(403)
    expect(error.code).toBe('captcha_required')
    expect(error.isChallenge).toBe(true)
    expect(error.subtype).toBe('device')
    expect(error.message).toContain('重新登录')
  })

  it('classifies exact param / checkin codes', () => {
    expect(classifyDoubaoError({ error_code: 710010202 }).code).toBe('invalid_param')
    expect(classifyDoubaoError({ error_code: 710020202 }).status).toBe(400)
    expect(classifyDoubaoError({ error_code: 710010702 }).code).toBe('checkin_rejected')
    expect(classifyDoubaoError({ error_code: 710022004 }).code).toBe('captcha_required')
  })
})

describe('classifyDoubaoError — passport envelope', () => {
  it('uses the INNER description for code 13, not the outer "error" message', () => {
    const payload = {
      message: 'error',
      data: { error_code: 13, description: '登录态已失效' },
    }
    const error = classifyDoubaoError(payload)
    expect(error.status).toBe(401)
    expect(error.code).toBe('sign_in_expired')
    expect(error.signIn).toBe('expired')
    expect(error.message).toContain('登录态已失效')
    expect(error.message).not.toBe('error')
  })
})

describe('challengeHint by decision.subtype', () => {
  it('device / session / fingerprint → re-login hint', () => {
    for (const subtype of ['device', 'session', 'fingerprint']) {
      expect(challengeHint(subtype)).toContain('重新登录')
    }
  })
  it('rate / frequency / speed → pause hint', () => {
    for (const subtype of ['rate', 'frequency', 'speed']) {
      expect(challengeHint(subtype)).toContain('暂停')
    }
  })
  it('other → visit chat page hint', () => {
    expect(challengeHint('unknown')).toContain('https://www.doubao.com/chat/')
  })
})

describe('quotaWallError', () => {
  it('turns a wall body into 429 quota_exhausted with resetsAt', () => {
    const error = quotaWallError('近 7 天免费额度已用完，预计12月11日 19:57 恢复', 1733903820)
    expect(error.status).toBe(429)
    expect(error.code).toBe('quota_exhausted')
    expect(error.resetsAt).toBe(1733903820)
  })
})

describe('redactSensitiveText (no short-string fast path)', () => {
  it('redacts a short (<50 char) token string', () => {
    const short = 'token=abc123def456'
    expect(short.length).toBeLessThan(50)
    expect(redactSensitiveText(short)).toBe('token=[redacted]')
  })

  it('redacts cookie / authorization / bearer / multiple key styles', () => {
    const text = [
      'Cookie: sessionid=abcdef',
      'Authorization: Bearer abc123xyz',
      'sid_guard=guardvalue&sid_tt=ttvalue',
      'password=hunter2 api_key=key123',
      'key=sk_abcdefgh12345678 ghp_abcdefgh12345678 AKIAABCDEFGH12345678',
    ].join('\n')
    const redacted = redactSensitiveText(text)
    expect(redacted).not.toContain('abcdef')
    expect(redacted).not.toContain('abc123xyz')
    expect(redacted).not.toContain('hunter2')
    expect(redacted).not.toContain('guardvalue')
    expect(redacted).not.toContain('sk_abcdefgh12345678')
    expect(redacted).not.toContain('ghp_abcdefgh12345678')
    expect(redacted).not.toContain('AKIAABCDEFGH12345678')
    expect(redacted).toContain('[redacted]')
  })

  it('redacts a JWT in otherwise short text', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abcDEF123'
    expect(redactSensitiveText(`Bearer ${jwt}`)).toContain('[redacted jwt]')
  })

  it('leaves ordinary text untouched', () => {
    expect(redactSensitiveText('你好，这是正常回答')).toBe('你好，这是正常回答')
  })
})
