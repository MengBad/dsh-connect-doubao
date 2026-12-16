/**
 * Fail-soft, redacted diagnostics for slow turns and 400-class errors.
 *
 * Design rules:
 *  - EVERY field passing through `dumpRedactedDiagnostic` is recursively run
 *    through `redactSensitiveText` before it reaches disk. Cookies, tokens and
 *    credential-like strings are neutralized even in nested objects.
 *  - Writes are atomic (tmp file + rename) and best-effort: an IO failure is
 *    swallowed so a diagnostic can NEVER break a chat turn.
 *  - The directory is capped at `maxFiles` newest entries (rotation by mtime).
 *  - `TurnTimingTracker` measures the four hop timestamps of one turn with an
 *    injectable clock; `formatSlowSummary` only speaks above a threshold.
 */

import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { redactSensitiveText } from './errors'

export interface DiagnosticFs {
  mkdir(path: string): Promise<unknown>
  readdir(path: string): Promise<string[]>
  stat(path: string): Promise<{ mtimeMs: number }>
  unlink(path: string): Promise<unknown>
  writeFile(path: string, data: string): Promise<unknown>
  rename(from: string, to: string): Promise<unknown>
}

const nodeFs: DiagnosticFs = {
  mkdir: (path) => mkdir(path, { recursive: true }),
  readdir,
  stat: async (path) => ({ mtimeMs: (await stat(path)).mtimeMs }),
  unlink,
  writeFile,
  rename,
}

export interface DiagnosticDeps {
  fs?: DiagnosticFs
  now?: () => number
  randomBytes?: (size: number) => Uint8Array
}

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[redacted:deep]'
  if (typeof value === 'string') return redactSensitiveText(value)
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1))
  if (value instanceof Error) {
    return { name: redactSensitiveText(value.name), message: redactSensitiveText(value.message) }
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[redactSensitiveText(key)] = redactValue(item, depth + 1)
    }
    return out
  }
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function' || typeof value === 'symbol') return '[redacted]'
  return value
}

/**
 * Write one fully-redacted diagnostic JSON into `dir`, atomically, and rotate
 * old files so at most `maxFiles` remain. Never throws: any IO problem silently
 * degrades to "no diagnostic". Returns the written path, or undefined on a
 * best-effort failure.
 */
export async function dumpRedactedDiagnostic(
  dir: string,
  entry: Record<string, unknown>,
  maxFiles = 20,
  deps: DiagnosticDeps = {},
): Promise<string | undefined> {
  const fs = deps.fs ?? nodeFs
  const now = deps.now ?? Date.now
  const rand = deps.randomBytes ?? ((size: number) => {
    // Node's crypto is optional here: a timestamp + Math.random is enough for
    // a collision-resistant diagnostic filename.
    return new Uint8Array(Array.from({ length: size }, () => Math.floor(Math.random() * 256)))
  })
  const tag = Array.from(rand(6), (b) => b.toString(16).padStart(2, '0')).join('')
  const ts = new Date(now()).toISOString().replace(/[:.]/g, '-')
  const finalPath = join(dir, `diag-${ts}-${tag}.json`)
  const tmpPath = `${finalPath}.tmp`
  const payload = JSON.stringify({
    recordedAtMs: now(),
    ...(redactValue(entry) as Record<string, unknown>),
  }, null, 2)
  try {
    await fs.mkdir(dir)
    await fs.writeFile(tmpPath, payload)
    await fs.rename(tmpPath, finalPath)
  } catch {
    // Best-effort: a diagnostic must never affect the request path.
    return undefined
  }
  // Rotate: keep only the newest `maxFiles` files. Rotation is independent of
  // the write result above and equally fail-soft.
  try {
    const names = (await fs.readdir(dir)).filter((name) => /^diag-.*\.json$/u.test(name))
    if (names.length > maxFiles) {
      const scored = await Promise.all(names.map(async (name) => {
        try { return { name, mtimeMs: (await fs.stat(join(dir, name))).mtimeMs } }
        catch { return { name, mtimeMs: 0 } }
      }))
      scored.sort((a, b) => b.mtimeMs - a.mtimeMs)
      for (const old of scored.slice(maxFiles)) {
        try { await fs.unlink(join(dir, old.name)) } catch { /* ignore one stale file */ }
      }
    }
  } catch { /* ignore rotation failure */ }
  return finalPath
}

export interface TurnTimings {
  sessionReadyMs?: number
  upstreamHeadersMs?: number
  upstreamFirstDeltaMs?: number
  totalMs?: number
}

/**
 * Records the four hop timestamps of a single turn using a monotonic-ish
 * injectable clock. `mark` overwrites a hop only if it has not been set, so the
 * first observation of each hop wins.
 */
export class TurnTimingTracker {
  private readonly startMs: number
  private readonly timings: TurnTimings = {}

  constructor(private readonly clock: () => number = () => Date.now()) {
    this.startMs = clock()
  }

  mark(hop: keyof TurnTimings): void {
    if (this.timings[hop] !== undefined) return
    this.timings[hop] = this.clock() - this.startMs
  }

  snapshot(): TurnTimings {
    return { ...this.timings }
  }

  finish(): TurnTimings {
    this.mark('totalMs')
    return this.snapshot()
  }
}

/** Human-readable slow-turn summary — only above `thresholdMs`. */
export function formatSlowSummary(
  timings: TurnTimings,
  thresholdMs = 10_000,
): string | undefined {
  const total = timings.totalMs ?? 0
  if (total < thresholdMs) return undefined
  const fmt = (value: number | undefined): string => value === undefined ? 'n/a' : `${value}ms`
  return [
    `slow turn total=${fmt(timings.totalMs)}`,
    `sessionReady=${fmt(timings.sessionReadyMs)}`,
    `upstreamHeaders=${fmt(timings.upstreamHeadersMs)}`,
    `firstDelta=${fmt(timings.upstreamFirstDeltaMs)}`,
  ].join(' ')
}
