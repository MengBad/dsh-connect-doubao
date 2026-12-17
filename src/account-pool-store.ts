/**
 * Measurement-only persistence for pool probes. User preferences live in
 * `Config.pool`; this file NEVER writes preferences, only observed facts.
 */
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import type { DoubaoPoolProbeRecord } from './types'

/** Default pool-probe file: `<DSH_HOME>/.doubao-pool.json`. */
export function defaultPoolProbesPath(): string {
  const home = process.env.DSH_HOME && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh')
  return join(home, '.doubao-pool.json')
}

export interface AccountPoolStoreOptions {
  path?: string
}

export class AccountPoolStore {
  private readonly path: string
  private cache?: Map<string, DoubaoPoolProbeRecord>

  constructor(options: AccountPoolStoreOptions = {}) {
    this.path = options.path ?? defaultPoolProbesPath()
  }

  private async read(): Promise<Map<string, DoubaoPoolProbeRecord>> {
    if (this.cache) return this.cache
    const map = new Map<string, DoubaoPoolProbeRecord>()
    try {
      const raw = await readFile(this.path, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const doc = parsed as { version?: number; probes?: unknown }
        const source = Array.isArray(doc.probes)
          ? doc.probes
          : Object.values(parsed as Record<string, unknown>)
        for (const item of source) {
          if (isProbe(item) && item.accountId !== '') map.set(item.accountId, item)
        }
      }
    } catch {
      // missing / corrupt file: empty measurements
    }
    this.cache = map
    return map
  }

  async readAll(): Promise<Record<string, DoubaoPoolProbeRecord>> {
    const map = await this.read()
    return Object.fromEntries(map)
  }

  async writeAll(probes: Record<string, DoubaoPoolProbeRecord>): Promise<void> {
    const map = new Map<string, DoubaoPoolProbeRecord>()
    for (const [key, value] of Object.entries(probes)) {
      if (isProbe(value)) map.set(key, value)
    }
    await this.persist(map)
  }

  async mergeProbe(record: DoubaoPoolProbeRecord): Promise<void> {
    const map = await this.read()
    map.set(record.accountId, record)
    await this.persist(map)
  }

  async remove(accountId: string): Promise<void> {
    const map = await this.read()
    if (map.delete(accountId)) await this.persist(map)
  }

  /**
   * Clear cooldownUntilMs from one probe record (when accountId is given) or
   * from every probe record. Returns how many records were actually changed.
   */
  async clearCooldown(accountId?: string): Promise<number> {
    const map = await this.read()
    let cleared = 0
    const ids = accountId === undefined ? [...map.keys()] : [accountId]
    for (const id of ids) {
      const record = map.get(id)
      if (record === undefined || record.cooldownUntilMs === undefined) continue
      const updated = { ...record }
      delete updated.cooldownUntilMs
      map.set(id, updated)
      cleared += 1
    }
    if (cleared > 0) await this.persist(map)
    return cleared
  }

  private async persist(map: Map<string, DoubaoPoolProbeRecord>): Promise<void> {
    const dir = dirname(this.path)
    await mkdir(dir, { recursive: true })
    const tmp = join(dir, `.${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`)
    const payload = JSON.stringify({ version: 1, probes: [...map.values()] }, null, 2)
    await writeFile(tmp, payload, { mode: 0o600 })
    try {
      await rename(tmp, this.path)
    } catch (error) {
      await unlink(tmp).catch(() => undefined)
      throw error
    }
    this.cache = map
  }
}

function isProbe(value: unknown): value is DoubaoPoolProbeRecord {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Partial<DoubaoPoolProbeRecord>
  return typeof p.accountId === 'string' && typeof p.modelId === 'string'
    && typeof p.usable === 'boolean' && typeof p.status === 'number'
    && typeof p.checkedAtMs === 'number'
}

/** Convenience free functions matching the module's public contract. */
export async function readPoolProbes(path?: string): Promise<Record<string, DoubaoPoolProbeRecord>> {
  return new AccountPoolStore({ path }).readAll()
}

export async function writePoolProbes(probes: Record<string, DoubaoPoolProbeRecord>, path?: string): Promise<void> {
  return new AccountPoolStore({ path }).writeAll(probes)
}

export async function mergePoolProbe(record: DoubaoPoolProbeRecord, path?: string): Promise<void> {
  return new AccountPoolStore({ path }).mergeProbe(record)
}
