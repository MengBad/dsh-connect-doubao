#!/usr/bin/env node
/**
 * Standalone diagnostics CLI for the Doubao bundle.
 *
 * Subcommands: doctor | status | logout [--json] [--confirm].
 * Mirrors dsh-connect-workbuddy's `lib/bin.js` discipline: `doctor` and
 * `status` never issue an inference request and never spend credit, and
 * `logout` is a dry-run unless `--confirm` is given and only ever touches this
 * plugin's own `.doubao-vault/` directory.
 *
 * Local modules written by the parallel feature agents are loaded dynamically
 * and defensively, so this CLI keeps working before those files land and stays
 * free of any pi-ai import.
 */

import { realpathSync } from 'node:fs'
import { readdir, stat, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLUGIN_ID } from './constants'

/** Version of the `doctor --json` / `status --json` document. */
export const JSON_SCHEMA_VERSION = 1
/** Directory this plugin owns. `logout` never deletes anything outside it. */
export const DOUBAO_VAULT_DIRNAME = '.doubao-vault'
/** Directory where redacted diagnostics are stored. */
export const DOUBAO_DIAGNOSTICS_DIRNAME = '.doubao-diagnostics'

export interface DoctorReport {
  schemaVersion: number
  package: string
  version: string
  installed: boolean
  vault: { path: string; present: boolean }
  credentials: { complete: boolean; count: number }
  accounts: number
  routes: string[]
  hints: string[]
}

export interface StatusReport {
  schemaVersion: number
  package: string
  loggedIn: boolean
  accountCount: number
  activeAccountId?: string
  vaultPresent: boolean
  hints: string[]
}

export interface LogoutReport {
  dryRun: boolean
  confirmed: boolean
  target: string
  removed: string[]
}

export interface DiagnosticFileEntry {
  name: string
  mtimeMs: number
  size: number
}

export interface DiagnosticsReport {
  schemaVersion: number
  package: string
  directory: string
  present: boolean
  entries: DiagnosticFileEntry[]
  hints: string[]
}

/** All IO this CLI performs, injectable so tests need no real vault. */
export interface DoubaoBinDeps {
  vaultDir?: string
  diagnosticsDir?: string
  doctor?: () => Promise<DoctorReport>
  status?: () => Promise<StatusReport>
  logout?: (confirm: boolean) => Promise<LogoutReport>
  diagnostics?: () => Promise<DiagnosticsReport>
}

/** Route paths reported by `doctor` as configured on the Host. */
export const DOUBAO_ROUTE_PATHS = [
  '/plugins/dsh-connect-doubao/usage',
  '/plugins/dsh-connect-doubao/account-credits',
  '/plugins/dsh-connect-doubao/accounts/refresh',
  '/plugins/dsh-connect-doubao/models/refresh',
  '/plugins/dsh-connect-doubao/models/multipliers',
  '/plugins/dsh-connect-doubao/probe',
  '/plugins/dsh-connect-doubao/tps',
  '/plugins/dsh-connect-doubao/pool',
  '/plugins/dsh-connect-doubao/__save',
  '/plugins/dsh-connect-doubao/oauth',
  '/plugins/dsh-connect-doubao/transfer',
  '/plugins/dsh-connect-doubao/checkin/launch',
  '/plugins/dsh-connect-doubao/verify/open',
  '/plugins/dsh-connect-doubao/auth/cookie',
]

/** Redact token-like strings from an unexpected diagnostic message. */
export function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]')
    .replace(/(\b(?:code|token|refresh_token|access_token|sessionid|cookie)=)[^&\s]+/giu, '$1[redacted]')
}

async function present(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** Minimum read surface the CLI needs; backed by the real credential store. */
interface ReadonlyStore {
  accounts(): Promise<Array<{ accountId?: unknown; active?: unknown }>>
}

/**
 * Load this plugin's real credential store. It only ever reads `.doubao-vault/`;
 * a missing or broken store degrades to an empty account list, never a crash.
 */
async function loadStore(vaultDir: string): Promise<ReadonlyStore | undefined> {
  try {
    const auth = await import('./auth.js') as {
      DoubaoCredentialStore?: new (options: { vaultDir: string }) => ReadonlyStore
    }
    if (typeof auth.DoubaoCredentialStore !== 'function') return undefined
    return new auth.DoubaoCredentialStore({ vaultDir })
  } catch {
    return undefined
  }
}

async function safeAccounts(store: ReadonlyStore | undefined): Promise<Array<{ accountId?: unknown; active?: unknown }>> {
  if (!store) return []
  try {
    const accounts = await store.accounts()
    return Array.isArray(accounts) ? accounts : []
  } catch {
    return []
  }
}

function defaultDeps(vaultDir: string): Required<Pick<DoubaoBinDeps, 'doctor' | 'status' | 'logout'>> {
  return {
    doctor: async () => {
      const vaultPresent = await present(vaultDir)
      const store = await loadStore(vaultDir)
      const accounts = await safeAccounts(store)
      const accountCount = accounts.length
      return {
        schemaVersion: JSON_SCHEMA_VERSION,
        package: PLUGIN_ID,
        version: '2.0.0',
        installed: true,
        vault: { path: vaultDir, present: vaultPresent },
        credentials: { complete: vaultPresent && accountCount > 0, count: accountCount },
        accounts: accountCount,
        routes: [...DOUBAO_ROUTE_PATHS],
        hints: [
          ...(vaultPresent ? [] : [`No ${DOUBAO_VAULT_DIRNAME} directory at ${vaultDir}; doctor is read-only and never spends credit.`]),
          ...(accountCount > 0 ? [] : ['No signed-in account found; doctor never spends credit, so nothing was inferred.']),
        ],
      }
    },
    status: async () => {
      const vaultPresent = await present(vaultDir)
      const store = await loadStore(vaultDir)
      const accounts = await safeAccounts(store)
      const accountCount = accounts.length
      const activeAccountId = accounts.find((a) => a.active === true && typeof a.accountId === 'string')?.accountId as string | undefined
      return {
        schemaVersion: JSON_SCHEMA_VERSION,
        package: PLUGIN_ID,
        // A clean install has no vault yet; status is a read-only probe, not a
        // gate. It reports signed-out honestly but still exits 0 (see run()).
        loggedIn: vaultPresent && accountCount > 0,
        accountCount,
        ...(activeAccountId === undefined ? {} : { activeAccountId }),
        vaultPresent,
        hints: vaultPresent && accountCount > 0 ? [] : ['Sign in once through the plugin card, then run status again.'],
      }
    },
    logout: async (confirm: boolean) => {
      const removed: string[] = []
      if (confirm && await present(vaultDir)) {
        await rm(vaultDir, { recursive: true, force: true })
        removed.push(vaultDir)
      }
      return {
        dryRun: !confirm,
        confirmed: confirm,
        target: vaultDir,
        removed,
      }
    },
  }
}

function printHelp(): void {
  process.stdout.write([
    `Usage: ${PLUGIN_ID} <doctor|status|logout|diagnostics> [--json] [--confirm]`,
    '',
    '  doctor       secret-free vault / credential / account / route diagnostics (no inference, no credit)',
    '  status       sign-in state and account summary',
    '  diagnostics  list recent redacted diagnostic files (read-only)',
    '  logout       dry-run by default; --confirm removes only this plugin\'s .doubao-vault/',
    '  --json       emit one secret-free JSON document (doctor/status/diagnostics only)',
    '',
  ].join('\n'))
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

function formatDoctor(report: DoctorReport): string[] {
  return [
    `Doubao Connect ${report.version} on ${process.version}`,
    `Vault: ${report.vault.present ? 'present' : 'missing'} (${report.vault.path})`,
    `Credential complete: ${report.credentials.complete} (${report.credentials.count} local)`,
    `Accounts: ${report.accounts}`,
    `Routes: ${report.routes.length} configured`,
    ...report.hints.map((hint) => `Hint: ${hint}`),
    '',
  ]
}

function formatStatus(report: StatusReport): string[] {
  return [
    `Sign-in: ${report.loggedIn ? 'signed in' : 'signed out'}`,
    `Local accounts: ${report.accountCount}`,
    ...(report.activeAccountId === undefined ? [] : [`Active account: ${report.activeAccountId}`]),
    `Vault: ${report.vaultPresent ? 'present' : 'missing'}`,
    ...report.hints.map((hint) => `Hint: ${hint}`),
    '',
  ]
}

/** Read recent redacted diagnostic file metadata; never opens file contents. */
export async function collectDiagnostics(directory: string): Promise<DiagnosticsReport> {
  let names: string[]
  try {
    names = (await readdir(directory)).filter((name) => /^diag-.*\.json$/u.test(name))
  } catch {
    return {
      schemaVersion: JSON_SCHEMA_VERSION,
      package: PLUGIN_ID,
      directory,
      present: false,
      entries: [],
      hints: ['暂无诊断记录'],
    }
  }
  const entries: DiagnosticFileEntry[] = []
  for (const name of names) {
    try {
      const info = await stat(join(directory, name))
      entries.push({ name, mtimeMs: info.mtimeMs, size: info.size })
    } catch {
      // A file that disappears between readdir and stat is simply skipped.
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const recent = entries.slice(0, 20)
  return {
    schemaVersion: JSON_SCHEMA_VERSION,
    package: PLUGIN_ID,
    directory,
    present: true,
    entries: recent,
    hints: recent.length > 0 ? [] : ['暂无诊断记录'],
  }
}

function formatDiagnostics(report: DiagnosticsReport): string[] {
  if (report.entries.length === 0) {
    return [`Diagnostics: ${report.hints[0] ?? '暂无诊断记录'} (${report.directory})`, '']
  }
  return [
    `Diagnostics: ${report.entries.length} recent file(s) (${report.directory})`,
    ...report.entries.map((entry) =>
      `${entry.name}  ${new Date(entry.mtimeMs).toISOString()}  ${entry.size} B`),
    '',
  ]
}

/** Execute one boot-free command. Returns the process exit code. */
export async function run(argv: string[], deps: DoubaoBinDeps = {}): Promise<number> {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp()
    return 0
  }
  const [action, ...flags] = argv
  if (action !== 'doctor' && action !== 'status' && action !== 'logout' && action !== 'diagnostics') {
    process.stderr.write(`${PLUGIN_ID}: expected doctor, status, or logout, or diagnostics; got ${JSON.stringify(action)}\n`)
    return 1
  }
  const jsonOutput = flags.includes('--json')
  const confirm = flags.includes('--confirm')
  const allowed = action === 'logout' ? ['--confirm'] : ['--json']
  const invalid = flags.filter((flag) => !allowed.includes(flag))
  if (invalid.length > 0 || (action === 'logout' && jsonOutput)) {
    process.stderr.write(`${PLUGIN_ID}: invalid options for ${action}: ${flags.join(' ')}\n`)
    return 1
  }

  // Same root as `defaultVaultDir()` in auth.ts: `<DSH_HOME>/.doubao-vault/`,
  // falling back to `~/.dsh/.doubao-vault/`. Never cwd-relative: the CLI must
  // inspect the vault the running plugin actually writes.
  const dshHome = process.env.DSH_HOME && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  const vaultDir = deps.vaultDir ?? join(dshHome, DOUBAO_VAULT_DIRNAME)
  const diagnosticsDir = deps.diagnosticsDir ?? join(dshHome, DOUBAO_DIAGNOSTICS_DIRNAME)
  const resolved = { ...defaultDeps(vaultDir), ...deps }
  try {
    switch (action) {
      case 'doctor': {
        const report = await resolved.doctor()
        if (jsonOutput) printJson(report)
        else process.stdout.write(formatDoctor(report).join('\n'))
        return 0
      }
      case 'status': {
        const report = await resolved.status()
        if (jsonOutput) printJson(report)
        else process.stdout.write(formatStatus(report).join('\n'))
        // Injected diagnostics can still signal signed-out with 1; the default
        // read-only probe is informational and never fails a clean install.
        return deps.status === undefined ? 0 : (report.loggedIn ? 0 : 1)
      }
      case 'logout': {
        const report = await resolved.logout(confirm)
        process.stdout.write(report.dryRun
          ? `${PLUGIN_ID}: dry-run — would remove ${report.target} (pass --confirm to actually remove it); external files are untouched\n`
          : `${PLUGIN_ID}: removed ${report.removed.length ? report.removed.join(', ') : 'nothing'} at ${report.target}; external files are untouched\n`)
        return 0
      }
      case 'diagnostics': {
        const report = deps.diagnostics !== undefined
          ? await deps.diagnostics()
          : await collectDiagnostics(diagnosticsDir)
        if (jsonOutput) printJson(report)
        else process.stdout.write(formatDiagnostics(report).join('\n'))
        return 0
      }
    }
  } catch (error) {
    process.stderr.write(`${PLUGIN_ID}: ${action} failed: ${safeMessage(error)}\n`)
    return 1
  }
}

/**
 * Synchronous compatibility shim retained for early callers. Only the trivial
 * informational forms are answered here; real commands go through `run`.
 */
export function main(argv: string[] = []): string {
  if (argv.includes('--version') || argv.includes('-v')) return '2.0.0'
  if (argv.length === 0) return PLUGIN_ID
  return PLUGIN_ID
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = await run(process.argv.slice(2))
}
