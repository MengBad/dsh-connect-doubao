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
/** Version of the `doctor --json` / `status --json` document. */
declare const JSON_SCHEMA_VERSION = 1;
/** Directory this plugin owns. `logout` never deletes anything outside it. */
declare const DOUBAO_VAULT_DIRNAME = ".doubao-vault";
/** Directory where redacted diagnostics are stored. */
declare const DOUBAO_DIAGNOSTICS_DIRNAME = ".doubao-diagnostics";
interface DoctorReport {
  schemaVersion: number;
  package: string;
  version: string;
  installed: boolean;
  vault: {
    path: string;
    present: boolean;
  };
  credentials: {
    complete: boolean;
    count: number;
  };
  accounts: number;
  routes: string[];
  hints: string[];
}
interface StatusReport {
  schemaVersion: number;
  package: string;
  loggedIn: boolean;
  accountCount: number;
  activeAccountId?: string;
  vaultPresent: boolean;
  hints: string[];
}
interface LogoutReport {
  dryRun: boolean;
  confirmed: boolean;
  target: string;
  removed: string[];
}
interface DiagnosticFileEntry {
  name: string;
  mtimeMs: number;
  size: number;
}
interface DiagnosticsReport {
  schemaVersion: number;
  package: string;
  directory: string;
  present: boolean;
  entries: DiagnosticFileEntry[];
  hints: string[];
}
/** All IO this CLI performs, injectable so tests need no real vault. */
interface DoubaoBinDeps {
  vaultDir?: string;
  diagnosticsDir?: string;
  doctor?: () => Promise<DoctorReport>;
  status?: () => Promise<StatusReport>;
  logout?: (confirm: boolean) => Promise<LogoutReport>;
  diagnostics?: () => Promise<DiagnosticsReport>;
}
/** Route paths reported by `doctor` as configured on the Host. */
declare const DOUBAO_ROUTE_PATHS: string[];
/** Redact token-like strings from an unexpected diagnostic message. */
declare function safeMessage(error: unknown): string;
/** Read recent redacted diagnostic file metadata; never opens file contents. */
declare function collectDiagnostics(directory: string): Promise<DiagnosticsReport>;
/** Execute one boot-free command. Returns the process exit code. */
declare function run(argv: string[], deps?: DoubaoBinDeps): Promise<number>;
/**
 * Synchronous compatibility shim retained for early callers. Only the trivial
 * informational forms are answered here; real commands go through `run`.
 */
declare function main(argv?: string[]): string;
export { DOUBAO_DIAGNOSTICS_DIRNAME, DOUBAO_ROUTE_PATHS, DOUBAO_VAULT_DIRNAME, DiagnosticFileEntry, DiagnosticsReport, DoctorReport, DoubaoBinDeps, JSON_SCHEMA_VERSION, LogoutReport, StatusReport, collectDiagnostics, main, run, safeMessage };