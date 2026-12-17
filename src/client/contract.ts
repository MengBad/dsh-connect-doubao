/**
 * Browser-side contract mirror. PURE types + path constants only.
 * NEVER import a Node module here (fs, path, http, crypto, ...) — this file is
 * bundled into the browser module table loaded by window.__ModuleLoader__.
 */

export const PLUGIN_ID = 'dsh-connect-doubao'
export const DOUBAO_PROVIDER = 'doubao'
export const DOUBAO_PROVIDER_DISPLAY_NAME = 'Doubao'
export const DOUBAO_SETTINGS_NS = 'dsh-connect-doubao'

export const DOUBAO_USAGE_PATH = '/plugins/dsh-connect-doubao/usage'
export const DOUBAO_ACCOUNT_CREDITS_PATH = '/plugins/dsh-connect-doubao/account-credits'
export const DOUBAO_ACCOUNTS_REFRESH_PATH = '/plugins/dsh-connect-doubao/accounts/refresh'
export const DOUBAO_MODELS_REFRESH_PATH = '/plugins/dsh-connect-doubao/models/refresh'
export const DOUBAO_MULTIPLIERS_REFRESH_PATH = '/plugins/dsh-connect-doubao/models/multipliers'
export const DOUBAO_PROBE_PATH = '/plugins/dsh-connect-doubao/probe'
export const DOUBAO_TPS_PATH = '/plugins/dsh-connect-doubao/tps'
export const DOUBAO_POOL_PATH = '/plugins/dsh-connect-doubao/pool'
export const DOUBAO_SAVE_PATH = '/plugins/dsh-connect-doubao/__save'
export const DOUBAO_OAUTH_PATH = '/plugins/dsh-connect-doubao/oauth'
export const DOUBAO_TRANSFER_PATH = '/plugins/dsh-connect-doubao/transfer'
export const DOUBAO_CHECKIN_LAUNCH_PATH = '/plugins/dsh-connect-doubao/checkin/launch'
export const DOUBAO_VERIFY_OPEN_PATH = '/plugins/dsh-connect-doubao/verify/open'
export const DOUBAO_AUTH_COOKIE_PATH = '/plugins/dsh-connect-doubao/auth/cookie'

/**
 * Strictly read-only daily-checkin status. The client can render this badge
 * and ask the host to launch the desktop app; there is deliberately no field
 * for triggering a checkin/claim — that action stays in the user's hands.
 */
export interface DoubaoCheckinView {
  outcome: 'done' | 'unclaimed' | 'inactive' | 'ineligible' | 'failed'
  points?: number
  streak?: number
  message?: string
  cached?: boolean
  desktopAvailable?: boolean
}

/** Per-account probe and cooldown diagnostics entry. */
export interface DoubaoDiagProbeView {
  cooldownUntilMs?: number
  usable?: boolean
  status?: number
  kind?: string
  message?: string
  checkedAtMs?: number
}

/** Response shape for `POST /plugins/dsh-connect-doubao/pool?action=clear-cooldown`. */
export interface DoubaoClearCooldownResult {
  ok: boolean
  cleared?: number
  error?: string
}

export type {
  DoubaoAccountSummary,
  DoubaoBrowserFingerprint,
  DoubaoCredential,
  DoubaoCredentialSource,
  DoubaoModelInfo,
  DoubaoPoolPreferences,
  DoubaoPoolProbeRecord,
  DoubaoQuotaSummary,
  DoubaoQuotaWindow,
  DoubaoReasoning,
  DoubaoUsageView,
  DoubaoWebStatus,
  UpstreamErrorKind,
} from '../types'
