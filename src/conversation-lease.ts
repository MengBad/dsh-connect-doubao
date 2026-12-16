/**
 * Lease management for Doubao `conversation_type = 3` temporary conversations.
 *
 * A one-shot ("temporary") conversation must be deleted on the server once
 * the turn finishes; a reused conversation belongs to the registry and must
 * be released locally only. Orphans left by a crash are reclaimed by `begin()`
 * under a strict budget (time / records / pages / staleness) so startup never
 * hangs on a dead upstream.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Opaque IM request function: POST a JSON body to a Doubao IM endpoint. */
export type ImRequest = (path: string, body: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>

const DELETE_CONVERSATION_PATH = '/im/conversation/batch_del_user_conv'
const RECENT_CONVERSATION_PATH = '/im/chain/recent_conv'
export const TEMP_CONVERSATION_TYPE = 3
export const IM_CMD_DELETE = 4171
export const IM_CMD_RECENT = 3200

export const DOUBAO_BOT_ID = '7338286299411103781'

export const CLEANUP_BUDGET_MS = 3_000
export const CLEANUP_MAX_RECORDS = 8
export const CLEANUP_MAX_PAGES = 5
export const CLEANUP_TIMEOUT_MS = 5_000
export const CLEANUP_GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000
/** A PID is only considered a live owner for five minutes after the last write. */
export const LIVE_PID_GRACE_MS = 5 * 60_000

/** Upstream acknowledgement produced by the chat stream. */
export interface ConversationAck {
  conversation_id?: string
  conversationId?: string
  local_conversation_id?: string
  localConversationId?: string
  reused?: boolean
  conversationIdFromAck?: string
}

/** A locally persisted lease placeholder. */
export interface ConversationLeaseRecord {
  localId: string
  conversationId?: string
  localConversationId?: string
  createdAtMs: number
  updatedAtMs: number
  pid?: number
  reused?: boolean
  [extra: string]: unknown
}

export interface ConversationLeaseOptions {
  cacheDir: string
  accountKey: string
  imRequest: ImRequest
  clock?: () => number
  isProcessAlive?: (pid: number) => boolean
  randomBytes?: (size: number) => Buffer
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function isLeaseRecord(value: unknown): value is ConversationLeaseRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<ConversationLeaseRecord>
  return typeof record.localId === 'string'
    && typeof record.createdAtMs === 'number'
    && typeof record.updatedAtMs === 'number'
}

function ackConversationId(ack: ConversationAck): string | undefined {
  return ack.conversation_id ?? ack.conversationId ?? ack.conversationIdFromAck
}

function ackLocalId(ack: ConversationAck): string | undefined {
  return ack.local_conversation_id ?? ack.localConversationId
}

/**
 * Delete a server-side temporary conversation. Never throws on transport
 * errors so cleanup can always continue to remove the local placeholder.
 */
export async function deleteConversation(
  imRequest: ImRequest,
  conversationId: string,
  timeoutMs: number = CLEANUP_TIMEOUT_MS,
): Promise<boolean> {
  if (!conversationId) return false
  try {
    await imRequest(DELETE_CONVERSATION_PATH, {
      cmd: IM_CMD_DELETE,
      conversation_type: TEMP_CONVERSATION_TYPE,
      conversation_ids: [conversationId],
      bot_id: DOUBAO_BOT_ID,
    }, timeoutMs)
    return true
  } catch {
    return false
  }
}

interface RecentConversation {
  conversation_id?: string
  conversationId?: string
  local_conversation_id?: string
  localConversationId?: string
}

/**
 * Walk `/im/chain/recent_conv` pages and claim the conversation whose
 * `local_conversation_id` AND `bot_id` both match our record. This prevents
 * deleting a conversation that merely happens to share an id fragment with a
 * user-owned chat.
 */
export async function findOwnedConversation(
  imRequest: ImRequest,
  record: ConversationLeaseRecord,
  options: { maxPages?: number; timeoutMs?: number; pageSize?: number } = {},
): Promise<string | undefined> {
  const maxPages = options.maxPages ?? CLEANUP_MAX_PAGES
  const timeoutMs = options.timeoutMs ?? CLEANUP_TIMEOUT_MS
  const pageSize = options.pageSize ?? 20
  const wantedLocal = record.localConversationId
  if (!wantedLocal) return undefined

  for (let page = 0; page < maxPages; page += 1) {
    let response: unknown
    try {
      response = await imRequest(RECENT_CONVERSATION_PATH, {
        cmd: IM_CMD_RECENT,
        conversation_type: TEMP_CONVERSATION_TYPE,
        bot_id: DOUBAO_BOT_ID,
        limit: pageSize,
        offset: page * pageSize,
      }, timeoutMs)
    } catch {
      return undefined
    }
    const rows = extractRecentRows(response)
    if (rows.length === 0) return undefined
    for (const row of rows) {
      const rowLocal = row.local_conversation_id ?? row.localConversationId
      const rowId = row.conversation_id ?? row.conversationId
      if (rowLocal === wantedLocal && rowId) return rowId
    }
    if (rows.length < pageSize) return undefined
  }
  return undefined
}

function extractRecentRows(response: unknown): RecentConversation[] {
  if (!response || typeof response !== 'object') return []
  const data = response as Record<string, unknown>
  const candidates = data.conversations ?? data.conversation_list ?? data.list ?? data.data
  if (!Array.isArray(candidates)) return []
  return candidates.filter((row): row is RecentConversation => typeof row === 'object' && row !== null)
}

export class ConversationLease {
  static readonly CLEANUP_BUDGET_MS = CLEANUP_BUDGET_MS
  static readonly CLEANUP_MAX_RECORDS = CLEANUP_MAX_RECORDS
  static readonly CLEANUP_MAX_PAGES = CLEANUP_MAX_PAGES
  static readonly CLEANUP_TIMEOUT_MS = CLEANUP_TIMEOUT_MS
  static readonly CLEANUP_GIVE_UP_MS = CLEANUP_GIVE_UP_MS
  static readonly LIVE_PID_GRACE_MS = LIVE_PID_GRACE_MS

  private readonly dir: string
  private readonly imRequest: ImRequest
  private readonly now: () => number
  private readonly isAlive: (pid: number) => boolean
  private readonly rand: (size: number) => Buffer
  private readonly active = new Set<string>()
  private readonly records = new Map<string, ConversationLeaseRecord>()

  constructor(options: ConversationLeaseOptions) {
    this.dir = join(options.cacheDir, 'conversations', sha256(options.accountKey))
    this.imRequest = options.imRequest
    this.now = options.clock ?? Date.now
    this.isAlive = options.isProcessAlive ?? (() => true)
    this.rand = options.randomBytes ?? ((size: number) =>
      Buffer.from(sha256(`${this.now()}-${size}-${Math.random()}`).slice(0, size * 2), 'hex'))
  }

  get directory(): string {
    return this.dir
  }

  private fileFor(localId: string): string {
    return join(this.dir, `${localId}.json`)
  }

  /**
   * On startup, reclaim orphan placeholders left by crashed processes.
   * The work is budgeted: at most 8 records, 5 pages per claim, 3 s total,
   * with per-call 5 s timeouts, skipping live PIDs and records older than 7 d
   * (which are removed locally without any network retry).
   */
  async begin(): Promise<void> {
    const started = this.now()
    let entries: string[]
    try {
      entries = await readdir(this.dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
      throw error
    }
    const files = entries.filter((entry) => entry.endsWith('.json')).slice(0, CLEANUP_MAX_RECORDS)
    for (const file of files) {
      if (this.now() - started >= CLEANUP_BUDGET_MS) break
      const full = join(this.dir, file)
      let record: ConversationLeaseRecord
      try {
        const parsed = JSON.parse(await readFile(full, 'utf8'))
        if (!isLeaseRecord(parsed)) {
          await unlink(full).catch(() => undefined)
          continue
        }
        record = parsed
      } catch {
        await unlink(full).catch(() => undefined)
        continue
      }
      if (typeof record.pid === 'number'
        && this.now() - record.updatedAtMs <= LIVE_PID_GRACE_MS
        && this.isAlive(record.pid)) continue
      if (this.now() - record.updatedAtMs > CLEANUP_GIVE_UP_MS) {
        await unlink(full).catch(() => undefined)
        continue
      }
      const conversationId = record.conversationId
        ?? await findOwnedConversation(this.imRequest, record, { maxPages: CLEANUP_MAX_PAGES })
      if (conversationId) await deleteConversation(this.imRequest, conversationId)
      await unlink(full).catch(() => undefined)
    }
  }

  /** Persist (or refresh) a local placeholder for a live lease. */
  async track(record: ConversationLeaseRecord): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const target = this.fileFor(record.localId)
    const part = `${target}.${this.rand(4).toString('hex')}.part`
    const stamp = this.now()
    const payload = JSON.stringify({
      ...record,
      createdAtMs: Number.isFinite(record.createdAtMs) ? record.createdAtMs : stamp,
      updatedAtMs: stamp,
    })
    try {
      await writeFile(part, payload, { mode: 0o600 })
      await rename(part, target)
    } catch (error) {
      await unlink(part).catch(() => undefined)
      throw error
    }
    this.active.add(record.localId)
    this.records.set(record.localId, record)
  }

  /**
   * Feed an upstream acknowledgement back into the lease. For a reused
   * conversation the ack's `conversation_id` is the authoritative id even
   * though `local_conversation_id` still holds the first-turn value.
   *
   * The local id can be supplied explicitly, or resolved from the ack's
   * `local_conversation_id` / a conversation id seen by `track()`.
   */
  observeAck(ack: ConversationAck, localId?: string): ConversationLeaseRecord | undefined {
    const id = ackConversationId(ack)
    const local = ackLocalId(ack)
    const resolved = localId
      ?? local
      ?? (id ? [...this.records.values()].find((record) => record.conversationId === id)?.localId : undefined)
      ?? ''
    if (ack.reused && id) {
      const result: ConversationLeaseRecord = {
        localId: resolved,
        conversationId: id,
        localConversationId: local,
        createdAtMs: this.now(),
        updatedAtMs: this.now(),
        reused: true,
      }
      this.records.set(resolved, result)
      return result
    }
    if (!id && !local) return undefined
    const result: ConversationLeaseRecord = {
      localId: resolved,
      conversationId: id,
      localConversationId: local,
      createdAtMs: this.now(),
      updatedAtMs: this.now(),
      reused: ack.reused === true,
    }
    this.records.set(resolved, result)
    return result
  }

  /**
   * Release a REUSED conversation: only drop the local placeholder. The
   * server-side session is owned by `ConversationRegistry` and must survive.
   */
  async release(localId: string): Promise<void> {
    this.active.delete(localId)
    this.records.delete(localId)
    await unlink(this.fileFor(localId)).catch((error: NodeJS.ErrnoException) => {
      if (error?.code !== 'ENOENT') throw error
    })
  }

  /**
   * Finish a ONE-SHOT temporary conversation: delete the server session, then
   * remove the local placeholder. ENOENT on the local file is tolerated so a
   * crash between two calls never reports a spurious cleanup failure.
   */
  async finish(localId: string, conversationId?: string): Promise<void> {
    this.active.delete(localId)
    this.records.delete(localId)
    if (conversationId) await deleteConversation(this.imRequest, conversationId)
    await unlink(this.fileFor(localId)).catch((error: NodeJS.ErrnoException) => {
      if (error?.code !== 'ENOENT') throw error
    })
  }
}
