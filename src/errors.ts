/**
 * Unified Doubao upstream error classification + full-text diagnostics redaction.
 *
 * Two JSON envelopes reach this module:
 *   - `/alice/*` routes: top-level `{ error_code, error_msg }`.
 *   - `/passport/*` routes: nested `{ data: { error_code: 13, description } }`,
 *     whose outer `message` is the useless constant `"error"` — the inner
 *     `description` must win.
 *
 * Pure functions only: no IO, no network, no module state.
 */

import { detectQuotaWall } from './quota-wall'

export class DoubaoProviderError extends Error {
  readonly status: number
  readonly code: string
  readonly signIn?: 'expired'
  readonly resetsAt?: number
  readonly isChallenge?: boolean
  readonly subtype?: string

  constructor(
    message: string,
    options: {
      status: number
      code: string
      signIn?: 'expired'
      resetsAt?: number
      isChallenge?: boolean
      subtype?: string
    },
  ) {
    super(message)
    this.name = 'DoubaoProviderError'
    this.status = options.status
    this.code = options.code
    if (options.signIn !== undefined) this.signIn = options.signIn
    if (options.resetsAt !== undefined) this.resetsAt = options.resetsAt
    if (options.isChallenge !== undefined) this.isChallenge = options.isChallenge
    if (options.subtype !== undefined) this.subtype = options.subtype
  }
}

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

/** Extract the decision object (risk-control metadata) from either envelope. */
function decisionOf(root: Record<string, unknown>, data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return asRecord(data?.decision) ?? asRecord(root.decision) ?? asRecord(asRecord(data?.extra)?.decision)
    ?? asRecord(asRecord(root.extra)?.decision)
}

/** The subtype string used to choose the对症 Chinese hint. */
function subtypeOf(decision: Record<string, unknown> | undefined): string | undefined {
  if (decision === undefined) return undefined
  return firstString(decision.subtype, decision.reason, decision.type)
}

/** Chinese, actionable hint keyed by the risk-control decision subtype. */
export function challengeHint(subtype: string | undefined): string {
  const key = (subtype ?? '').toLowerCase()
  if (/device|session|fingerprint/.test(key)) {
    return '登录状态或设备校验已变化，请重新登录后再试'
  }
  if (/rate|frequen|speed/.test(key)) {
    return '操作过于频繁，请暂停重试，稍后再试'
  }
  return '请前往 https://www.doubao.com/chat/ 完成验证后再试'
}

interface CodeRule {
  status: number
  code: string
  signIn?: 'expired'
}

/** Exact business-code table. Specific codes always win over HTTP status. */
const CODE_RULES: Readonly<Record<string, CodeRule>> = Object.freeze({
  '710012000': { status: 401, code: 'sign_in_required' },
  '710012001': { status: 401, code: 'sign_in_expired', signIn: 'expired' },
  '13': { status: 401, code: 'sign_in_expired', signIn: 'expired' },
  '710010202': { status: 400, code: 'invalid_param' },
  '710020202': { status: 400, code: 'invalid_param' },
  '710022004': { status: 403, code: 'captcha_required' },
  '710010702': { status: 403, code: 'checkin_rejected' },
})

/** `710012004` is rate_limited UNLESS a decision marks it as a risk challenge. */
const RATE_LIMIT_CODE = '710012004'

/**
 * Classify a Doubao error payload into a `DoubaoProviderError`.
 *
 * @param payload - parsed JSON object, raw JSON/text string, or an `Error`.
 * @param fallbackStatus - HTTP status to use when no code decides one.
 */
export function classifyDoubaoError(payload: unknown, fallbackStatus?: number): DoubaoProviderError {
  let root = asRecord(payload)
  let rawText = ''
  if (payload instanceof Error) {
    rawText = payload.message
  } else if (typeof payload === 'string') {
    rawText = payload
    try {
      const parsed: unknown = JSON.parse(payload)
      root = asRecord(parsed) ?? root
    } catch { /* plain text */ }
  }

  const data = asRecord(root?.data)
  const decision = root ? decisionOf(root, data) : undefined
  const subtype = subtypeOf(decision)
  const hasDecision = decision !== undefined

  // Passport envelope: prefer the inner description over the outer constant
  // "error" message. Alice envelope: top-level error_msg.
  const message = firstString(
    data?.description,
    data?.error_msg,
    data?.errorMsg,
    data?.message,
    root?.error_msg,
    root?.errorMsg,
    root?.message,
    root?.msg,
  ) ?? (rawText !== '' ? rawText : '')

  const rawCode = firstString(
    data?.error_code,
    data?.errorCode,
    root?.error_code,
    root?.errorCode,
    root?.code,
  ) ?? (/(\d{4,9})/.exec(rawText)?.[1])

  // A quota-wall reply can arrive as an otherwise successful error payload.
  if (message !== '') {
    const wall = detectQuotaWall(message)
    if (wall !== null) return quotaWallError(message, wall.resetsAt)
  }

  const rule = rawCode !== undefined ? CODE_RULES[rawCode] : undefined

  if (rawCode === RATE_LIMIT_CODE && hasDecision) {
    return new DoubaoProviderError(
      `${message || '上游风控拦截'}；${challengeHint(subtype)}`,
      { status: 403, code: 'captcha_required', isChallenge: true, ...(subtype === undefined ? {} : { subtype }) },
    )
  }
  if (rawCode === RATE_LIMIT_CODE) {
    return new DoubaoProviderError(message || '请求过于频繁，请稍后重试', {
      status: 429,
      code: 'rate_limited',
    })
  }

  if (rule !== undefined) {
    const enriched = hasDecision && rule.code === 'captcha_required'
      ? `${message || '需要验证'}；${challengeHint(subtype)}`
      : message || codeDefaultMessage(rule.code)
    return new DoubaoProviderError(enriched, {
      status: rule.status,
      code: rule.code,
      ...(rule.signIn === undefined ? {} : { signIn: rule.signIn }),
      ...(subtype === undefined ? {} : { subtype }),
      ...(rule.code === 'captcha_required' ? { isChallenge: true } : {}),
    })
  }

  return new DoubaoProviderError(message || 'upstream error', {
    status: fallbackStatus ?? 400,
    code: 'upstream_error',
    ...(subtype === undefined ? {} : { subtype }),
  })
}

function codeDefaultMessage(code: string): string {
  switch (code) {
    case 'sign_in_required': return '请先登录豆包账号'
    case 'sign_in_expired': return '登录已过期，请重新登录'
    case 'invalid_param': return '请求参数无效'
    case 'captcha_required': return '需要完成验证'
    case 'checkin_rejected': return '签到请求被拒绝'
    default: return '上游错误'
  }
}

/** Convert a quota-wall body into a `429 quota_exhausted` provider error. */
export function quotaWallError(text: string, resetsAt?: number): DoubaoProviderError {
  const detection = detectQuotaWall(text)
  const resolvedResetsAt = resetsAt ?? detection?.resetsAt
  return new DoubaoProviderError(
    '免费额度已用完' + (resolvedResetsAt === undefined ? '' : `，预计 ${new Date(resolvedResetsAt * 1000).toISOString()} 恢复`),
    {
      status: 429,
      code: 'quota_exhausted',
      ...(resolvedResetsAt === undefined ? {} : { resetsAt: resolvedResetsAt }),
    },
  )
}

/** Patterns whose captured value must be replaced, in order. */
const SECRET_PATTERNS: Array<{ re: RegExp; replacement: string }> = [
  { re: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, replacement: '[redacted jwt]' },
  { re: /\b(Cookie|Authorization|Set-Cookie)\s*:\s*[^\r\n]*/gi, replacement: '$1: [redacted]' },
  { re: /\bBearer\s+[A-Za-z0-9._~-]+/gi, replacement: 'Bearer [redacted]' },
  { re: /\b(sessionid|sid_guard|sid_tt|token|refresh_token|access_token|password|api_key|secret)\s*=\s*[^&\s;]*/gi, replacement: '$1=[redacted]' },
  { re: /\bsk_[A-Za-z0-9_-]{8,}/g, replacement: 'sk_[redacted]' },
  { re: /\bghp_[A-Za-z0-9]{8,}/g, replacement: 'ghp_[redacted]' },
  { re: /\bAKIA[A-Z0-9]{8,}/g, replacement: 'AKIA[redacted]' },
]

/**
 * Redact secrets from ANY text, regardless of length. There is deliberately no
 * `<200`-character fast path: a short string is exactly where a token often
 * lives, and skipping it would leak credentials into diagnostics.
 */
export function redactSensitiveText(text: string): string {
  if (typeof text !== 'string') return ''
  let out = text
  for (const { re, replacement } of SECRET_PATTERNS) {
    out = out.replace(re, replacement)
  }
  return out
}
