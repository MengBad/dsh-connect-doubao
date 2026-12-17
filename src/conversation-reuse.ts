/**
 * Real multi-turn conversation reuse for the Doubao upstream.
 *
 * The key insight: the query sent for turn N is `[..A1, U2]` while the
 * message list persisted after turn N is `[..A1, U2, A2]`. Hashing the whole
 * list with `slice(0, -1)` therefore yields two *different* keys and produces
 * a 100% cache miss. We instead hash the "settled prefix": every message
 * strictly before the last assistant reply. Both shapes then hash to the same
 * key, so a follow-up turn actually reuses the stored conversation id.
 *
 * All persistence is atomic (`.part` + rename) and every timestamp comes from
 * an injectable clock so tests can advance time without sleeping.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Minimal message shape needed to derive a conversation key. */
export interface ReusableMessage {
  role: string
  content?: unknown
  tool_calls?: unknown
}

export interface ConversationKey {
  key: string
  prefixCount: number
}

/** Record persisted under `contexts/<accountHash>/<key>.json`. */
export interface ConversationRecord {
  conversationId: string
  localConversationId?: string
  modelFingerprint?: string
  prefixCount: number
  /** Number of completed upstream turns; drives last_message_index on reuse. */
  upstreamTurnCount?: number
  createdAtMs: number
  updatedAtMs: number
  [extra: string]: unknown
}

export interface ConversationRegistryOptions {
  cacheDir: string
  accountKey: string
  clock?: () => number
  randomBytes?: (size: number) => Buffer
}

export const CONVERSATION_TTL_MS = 2 * 60 * 60_000
export const CONVERSATION_MAX_ENTRIES = 32

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Return every message strictly before the LAST assistant reply.
 * When there is no assistant reply at all, the prefix is empty (cold start).
 */
export function settledPrefix(messages: ReusableMessage[]): ReusableMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) return []
  let lastAssistant = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'assistant') {
      lastAssistant = i
      break
    }
  }
  return lastAssistant <= 0 ? [] : messages.slice(0, lastAssistant)
}

/** True when the message list contains at least one assistant reply. */
function hasAssistant(messages: ReusableMessage[]): boolean {
  return Array.isArray(messages) && messages.some((message) => message?.role === 'assistant')
}

/**
 * Stable conversation key. Cold start (no assistant) => `{ key: 'empty' }`.
 * Otherwise sha256(model + settled history + optional context fingerprint),
 * first 32 hex chars. Omitting `contextFingerprint` preserves the legacy hash
 * so existing persisted keys keep working.
 */
export function conversationKey(
  messages: ReusableMessage[],
  modelFingerprint: string,
  contextFingerprint?: string,
): ConversationKey {
  if (!hasAssistant(messages)) return { key: 'empty', prefixCount: 0 }
  const prefix = settledPrefix(messages)
  const history = prefix.map((message) => [
    String(message?.role ?? ''),
    typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? ''),
    Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0,
  ])
  const context = contextFingerprint === undefined || contextFingerprint === ''
    ? undefined
    : String(contextFingerprint)
  const digest = sha256(JSON.stringify({
    model: String(modelFingerprint ?? ''),
    history,
    ...(context !== undefined ? { context } : {}),
  })).slice(0, 32)
  return { key: digest, prefixCount: prefix.length }
}

/**
 * Estimate `cached_tokens` from the ratio of prompt characters that were
 * reused (not re-sent). `deltaChars` is the size of the newly appended turn.
 * When the upstream reports prompt tokens we scale them; otherwise we use the
 * conventional 4-chars-per-token approximation for the total.
 */
export function estimateCachedTokens(
  fullPromptChars: number,
  deltaChars: number,
  reportedPromptTokens?: number,
): number {
  const full = Math.max(0, Math.floor(fullPromptChars))
  if (full === 0) return 0
  const delta = Math.min(full, Math.max(0, Math.floor(deltaChars)))
  const total = Number.isFinite(reportedPromptTokens) && (reportedPromptTokens as number) >= 0
    ? Math.floor(reportedPromptTokens as number)
    : Math.ceil(full / 4)
  const reusedRatio = (full - delta) / full
  return Math.min(total, Math.max(0, Math.floor(total * reusedRatio)))
}

function isConversationRecord(value: unknown): value is ConversationRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<ConversationRecord>
  return typeof record.conversationId === 'string'
    && typeof record.prefixCount === 'number'
    && typeof record.updatedAtMs === 'number'
}

export class ConversationRegistry {
  static readonly TTL_MS = CONVERSATION_TTL_MS
  static readonly MAX_ENTRIES = CONVERSATION_MAX_ENTRIES

  private readonly dir: string
  private readonly now: () => number
  private readonly rand: (size: number) => Buffer

  constructor(options: ConversationRegistryOptions) {
    this.dir = join(options.cacheDir, 'contexts', sha256(options.accountKey))
    this.now = options.clock ?? Date.now
    this.rand = options.randomBytes ?? ((size: number) => {
      // Local import avoided intentionally: node:crypto already loaded above.
      return Buffer.from(sha256(`${this.now()}-${size}-${Math.random()}`).slice(0, size * 2), 'hex')
    })
  }

  /** Public directory, useful for diagnostics and tests. */
  get directory(): string {
    return this.dir
  }

  private fileFor(key: string): string {
    return join(this.dir, `${key}.json`)
  }

  private isFresh(record: ConversationRecord): boolean {
    return this.now() - record.updatedAtMs < CONVERSATION_TTL_MS
  }

  async get(key: string): Promise<ConversationRecord | undefined> {
    let raw: string
    try {
      raw = await readFile(this.fileFor(key), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await unlink(this.fileFor(key)).catch(() => undefined)
      return undefined
    }
    if (!isConversationRecord(parsed)) {
      await unlink(this.fileFor(key)).catch(() => undefined)
      return undefined
    }
    if (!this.isFresh(parsed)) {
      await unlink(this.fileFor(key)).catch(() => undefined)
      return undefined
    }
    return parsed
  }

  async put(key: string, record: ConversationRecord): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const target = this.fileFor(key)
    const part = `${target}.${this.rand(6).toString('hex')}.part`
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
  }

  async delete(key: string): Promise<void> {
    await unlink(this.fileFor(key)).catch((error: NodeJS.ErrnoException) => {
      if (error?.code !== 'ENOENT') throw error
    })
  }

  /**
   * Remove stray `.part` files, expired records, and records beyond the cap.
   * `onEvict` is awaited BEFORE the local file is removed so the caller can
   * delete the server-side conversation; its failures are swallowed so a dead
   * server session can never trap the local cleanup in a retry loop.
   */
  async prune(onEvict?: (record: ConversationRecord) => void | Promise<void>): Promise<void> {
    let entries: string[]
    try {
      entries = await readdir(this.dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      if (entry.endsWith('.part')) {
        await unlink(join(this.dir, entry)).catch(() => undefined)
      }
    }

    const candidates: Array<{ file: string; record: ConversationRecord }> = []
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      const file = join(this.dir, entry)
      let parsed: unknown
      try {
        parsed = JSON.parse(await readFile(file, 'utf8'))
      } catch {
        await unlink(file).catch(() => undefined)
        continue
      }
      if (!isConversationRecord(parsed)) {
        await unlink(file).catch(() => undefined)
        continue
      }
      if (!this.isFresh(parsed)) {
        if (onEvict) {
          try { await onEvict(parsed) } catch { /* server cleanup failed; still delete locally */ }
        }
        await unlink(file).catch(() => undefined)
        continue
      }
      candidates.push({ file, record: parsed })
    }

    candidates.sort((a, b) => b.record.updatedAtMs - a.record.updatedAtMs)
    for (const extra of candidates.slice(CONVERSATION_MAX_ENTRIES)) {
      if (onEvict) {
        try { await onEvict(extra.record) } catch { /* server cleanup failed; still delete locally */ }
      }
      await unlink(extra.file).catch(() => undefined)
    }
  }
}
