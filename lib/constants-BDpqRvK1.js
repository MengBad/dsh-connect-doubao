// src/constants.ts
/** Plugin identity and upstream provider constants shared by every module. */
const PLUGIN_ID = "dsh-connect-doubao";
const DOUBAO_PROVIDER = "doubao";
const DOUBAO_PROVIDER_DISPLAY_NAME = "Doubao";
const DOUBAO_SETTINGS_NS = "dsh-connect-doubao";
/** Idle stream timeout applied to upstream SSE reads (5 minutes). */
const DOUBAO_STREAM_IDLE_TIMEOUT_MS = 3e5;
/** Internal request headers used by the loopback shim. */
const DOUBAO_CREDIT_HEADER = "x-dsh-doubao-credit-request";
const DOUBAO_WRITE_HEADER = "x-dsh-doubao-write";
/** Host web routes exposed by this plugin. */
const DOUBAO_USAGE_PATH = "/plugins/dsh-connect-doubao/usage";
const DOUBAO_ACCOUNT_CREDITS_PATH = "/plugins/dsh-connect-doubao/account-credits";
const DOUBAO_ACCOUNTS_REFRESH_PATH = "/plugins/dsh-connect-doubao/accounts/refresh";
const DOUBAO_MODELS_REFRESH_PATH = "/plugins/dsh-connect-doubao/models/refresh";
const DOUBAO_MULTIPLIERS_REFRESH_PATH = "/plugins/dsh-connect-doubao/models/multipliers";
const DOUBAO_PROBE_PATH = "/plugins/dsh-connect-doubao/probe";
const DOUBAO_TPS_PATH = "/plugins/dsh-connect-doubao/tps";
const DOUBAO_POOL_PATH = "/plugins/dsh-connect-doubao/pool";
const DOUBAO_SAVE_PATH = "/plugins/dsh-connect-doubao/__save";
const DOUBAO_OAUTH_PATH = "/plugins/dsh-connect-doubao/oauth";
const DOUBAO_TRANSFER_PATH = "/plugins/dsh-connect-doubao/transfer";
export { DOUBAO_WRITE_HEADER as _, DOUBAO_MULTIPLIERS_REFRESH_PATH as a, DOUBAO_PROBE_PATH as c, DOUBAO_SAVE_PATH as d, DOUBAO_SETTINGS_NS as f, DOUBAO_USAGE_PATH as g, DOUBAO_TRANSFER_PATH as h, DOUBAO_MODELS_REFRESH_PATH as i, DOUBAO_PROVIDER as l, DOUBAO_TPS_PATH as m, DOUBAO_ACCOUNT_CREDITS_PATH as n, DOUBAO_OAUTH_PATH as o, DOUBAO_STREAM_IDLE_TIMEOUT_MS as p, DOUBAO_CREDIT_HEADER as r, DOUBAO_POOL_PATH as s, DOUBAO_ACCOUNTS_REFRESH_PATH as t, DOUBAO_PROVIDER_DISPLAY_NAME as u, PLUGIN_ID as v };
