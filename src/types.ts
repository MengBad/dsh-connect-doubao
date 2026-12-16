/**
 * Shared core data structures. Pure TypeScript only — no Node runtime imports,
 * so both the Host side and the browser client can consume this module.
 */

export type DoubaoCredentialSource = 'web' | 'desktop' | 'import'

export interface DoubaoBrowserFingerprint {
  userAgent: string
  referer: string
  secChUa?: string
  query: Record<string, string>
}

export interface DoubaoCredential {
  accountId: string
  uid: string
  nickname?: string
  source: DoubaoCredentialSource
  cookies: Record<string, string>
  cookieHeader: string
  fingerprint?: DoubaoBrowserFingerprint
  issuedAtMs: number
  expiresAtMs?: number
  lastRefreshAtMs?: number
  provenance: string
}

/** Sanitized front-end account view — MUST NOT contain cookies or tokens. */
export interface DoubaoAccountSummary {
  accountId: string
  uid: string
  nickname?: string
  source: DoubaoCredentialSource
  active: boolean
  issuedAtMs: number
  expiresAtMs?: number
  lastRefreshAtMs?: number
}

export type DoubaoQuotaWindowType = '5h' | '7d' | 'package' | 'monthly' | 'other'

export interface DoubaoQuotaWindow {
  windowType: DoubaoQuotaWindowType
  total: number
  used: number
  usedPercent: number
  remainingPercent: number
  startTimeMs?: number
  endTimeMs?: number
  unlimited: boolean
  exemption: boolean
}

export interface DoubaoQuotaSummary {
  hasActiveSubscription: boolean
  planName?: string
  windows: DoubaoQuotaWindow[]
  fetchedAtMs: number
  exhausted: boolean
  nextResetAtMs?: number
}

export interface DoubaoReasoning {
  supportedEfforts: string[]
  defaultEffort?: string
  canDisableThinking?: boolean
  refusesOff?: boolean
}

export interface DoubaoModelInfo {
  id: string
  name: string
  modelItemKey: string
  modeId?: string
  agentMode?: string
  conversationMode?: string
  contextWindow: number
  maxTokens: number
  creditMultiplier?: number
  rateLabel?: string
  multimodal?: boolean
  supportsImages?: boolean
  supportsToolCall?: boolean
  reasoning?: DoubaoReasoning
}

export type UpstreamErrorKind =
  | 'quota_exhausted'
  | 'rate_limit'
  | 'risk_challenge'
  | 'session_dead'
  | 'client'
  | 'content_moderation'
  | 'model_unavailable'
  | 'transport'
  | 'server'

export interface DoubaoPoolPreferences {
  enabled: boolean
  memberAccountIds: string[]
  orderAccountIds: string[]
  targetModelId: string
  creditFloor: number
  probeInputTokens: number
  autoRefreshMultipliers: boolean
  multiplierRefreshHours: number
}

export interface DoubaoPoolProbeRecord {
  accountId: string
  modelId: string
  usable: boolean
  status: number
  kind?: UpstreamErrorKind
  message?: string
  checkedAtMs: number
  cooldownUntilMs?: number
  ttftMs?: number
  tps?: number
}

/** Sanitized DTO consumed by the /usage route and both UI surfaces. */
export interface DoubaoUsageView {
  provider: string
  hasActiveSubscription: boolean
  planName?: string
  windows: DoubaoQuotaWindow[]
  exhausted: boolean
  nextResetAtMs?: number
  fetchedAtMs: number
  accounts: DoubaoAccountSummary[]
  activeAccountId?: string
}

/** Sanitized web status DTO — no credential material ever crosses this boundary. */
export interface DoubaoWebStatus {
  installed: boolean
  loggedIn: boolean
  accountCount: number
  activeAccountId?: string
  poolEnabled: boolean
  message?: string
}
