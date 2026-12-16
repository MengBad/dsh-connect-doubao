/** Plugin identity and upstream provider constants shared by every module. */
export const PLUGIN_ID = 'dsh-connect-doubao'
export const DOUBAO_PROVIDER = 'doubao'
export const DOUBAO_PROVIDER_DISPLAY_NAME = 'Doubao'
export const DOUBAO_SETTINGS_NS = 'dsh-connect-doubao'

/** Idle stream timeout applied to upstream SSE reads (5 minutes). */
export const DOUBAO_STREAM_IDLE_TIMEOUT_MS = 300_000

/** Internal request headers used by the loopback shim. */
export const DOUBAO_CREDIT_HEADER = 'x-dsh-doubao-credit-request'
export const DOUBAO_WRITE_HEADER = 'x-dsh-doubao-write'

/** Host web routes exposed by this plugin. */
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
