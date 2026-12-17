import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CONVERSATION_MAX_ENTRIES,
  CONVERSATION_TTL_MS,
  ConversationRegistry,
  conversationKey,
  estimateCachedTokens,
  settledPrefix,
  type ConversationRecord,
  type ReusableMessage,
} from '../src/conversation-reuse'

let root: string
let now: number
const clock = () => now

function msg(role: string, content: string): ReusableMessage {
  return { role, content }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'doubao-reuse-'))
  now = 1_700_000_000_000
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('settledPrefix / conversationKey', () => {
  it('settledPrefix drops everything from the last assistant reply onward', () => {
    expect(settledPrefix([msg('user', 'U1')])).toEqual([])
    expect(settledPrefix([msg('user', 'U1'), msg('assistant', 'A1')])).toEqual([msg('user', 'U1')])
    expect(settledPrefix([msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')])).toEqual([msg('user', 'U1')])
  })

  it('turn 1 -> 2 -> 3: each follow-up query hits the key stored by the previous turn', () => {
    // Turn 1: cold start query, no assistant yet.
    const q1 = conversationKey([msg('user', 'U1')], 'model-A')
    expect(q1).toEqual({ key: 'empty', prefixCount: 0 })

    // Turn 1 persisted [U1, A1] -> K1.
    const persisted1 = conversationKey([msg('user', 'U1'), msg('assistant', 'A1')], 'model-A')
    // Turn 2 query [U1, A1, U2] -> SAME K1 (this is the bug slice(0,-1) caused).
    const q2 = conversationKey([msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')], 'model-A')
    expect(q2.key).toBe(persisted1.key)
    expect(q2.key).not.toBe('empty')

    // Turn 2 persisted -> K2; turn 3 query hits K2.
    const persisted2 = conversationKey([
      msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2'), msg('assistant', 'A2'),
    ], 'model-A')
    const q3 = conversationKey([
      msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2'), msg('assistant', 'A2'), msg('user', 'U3'),
    ], 'model-A')
    expect(q3.key).toBe(persisted2.key)
    expect(q3.key).not.toBe(persisted1.key)
  })

  it('persist key after a settled assistant equals the next turn query key', () => {
    // Turn 1 query [U1] has no assistant -> key 'empty' (nothing to reuse).
    const q1 = conversationKey([msg('user', 'U1')], 'model-A')
    expect(q1.key).toBe('empty')
    // Turn 1 settles with a placeholder assistant -> stores under the key the
    // next turn queries. This is exactly how bridgeClient persists the key.
    const persist1 = conversationKey([
      msg('user', 'U1'), { role: 'assistant', content: '' },
    ], 'model-A')
    const q2 = conversationKey([msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')], 'model-A')
    expect(persist1.key).toBe(q2.key)
  })

  it('changing history or model misses the cache', () => {
    const base = conversationKey([msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')], 'model-A')
    const edited = conversationKey([msg('user', 'U1-CHANGED'), msg('assistant', 'A1'), msg('user', 'U2')], 'model-A')
    const otherModel = conversationKey([msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')], 'model-B')
    expect(edited.key).not.toBe(base.key)
    expect(otherModel.key).not.toBe(base.key)
  })

  it('tool-call count participates in the key', () => {
    const withTool = conversationKey([
      { role: 'user', content: 'U1', tool_calls: [{}, {}] },
      msg('assistant', 'A1'),
      msg('user', 'U2'),
    ], 'model-A')
    const withoutTool = conversationKey([msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')], 'model-A')
    expect(withTool.key).not.toBe(withoutTool.key)
  })

  it('contextFingerprint (tools or system changes) changes the key and prevents mismatched reuse', () => {
    const turn1Persist = [msg('user', 'U1'), msg('assistant', 'A1')]
    const turn2Query = [msg('user', 'U1'), msg('assistant', 'A1'), msg('user', 'U2')]

    const withoutCtx = conversationKey(turn2Query, 'model-A')
    const undefCtx = conversationKey(turn2Query, 'model-A', undefined)
    expect(undefCtx.key).toBe(withoutCtx.key)

    const ctxA = 'tools:read,write|sys:be concise'
    const ctxMoreTools = 'tools:bash,read,write|sys:be concise'
    const ctxNewSystem = 'tools:read,write|sys:be verbose'

    const persistedA = conversationKey(turn1Persist, 'model-A', ctxA)
    const hitA = conversationKey(turn2Query, 'model-A', ctxA)
    const missTools = conversationKey(turn2Query, 'model-A', ctxMoreTools)
    const missSystem = conversationKey(turn2Query, 'model-A', ctxNewSystem)

    expect(hitA.key).toBe(persistedA.key)
    expect(hitA.key).not.toBe(withoutCtx.key)
    expect(missTools.key).not.toBe(persistedA.key)
    expect(missSystem.key).not.toBe(persistedA.key)
    expect(missTools.key).not.toBe(missSystem.key)
  })
})

describe('estimateCachedTokens', () => {
  it('estimates from character reuse ratio and honours reported prompt tokens', () => {
    // 750 of 1000 chars reused -> 75% of 100 reported tokens cached.
    expect(estimateCachedTokens(1000, 250, 100)).toBe(75)
    // No reported tokens: ceil(1000/4)=250 total, 75% -> 187.
    expect(estimateCachedTokens(1000, 250)).toBe(187)
    expect(estimateCachedTokens(1000, 1000, 100)).toBe(0)
    expect(estimateCachedTokens(0, 0, 100)).toBe(0)
  })
})

describe('ConversationRegistry', () => {
  function registry() {
    return new ConversationRegistry({ cacheDir: root, accountKey: 'acct-1', clock, randomBytes: (n) => Buffer.alloc(n, 7) })
  }

  const record = (conversationId: string): ConversationRecord => ({
    conversationId,
    prefixCount: 1,
    createdAtMs: now,
    updatedAtMs: now,
  })

  it('round-trips a record with atomic .part + rename writes', async () => {
    const store = registry()
    await store.put('key-1', record('conv-1'))
    expect((await store.get('key-1'))?.conversationId).toBe('conv-1')
    expect(await readdir(store.directory)).toEqual(['key-1.json'])
  })

  it('get() returns undefined after TTL and deletes the expired file', async () => {
    const store = registry()
    await store.put('key-1', record('conv-1'))
    now += CONVERSATION_TTL_MS + 1
    expect(await store.get('key-1')).toBeUndefined()
    expect(await readdir(store.directory)).toEqual([])
  })

  it('get() heals corrupt JSON by deleting the file', async () => {
    const store = registry()
    await store.put('key-1', record('conv-1'))
    await writeFile(join(store.directory, 'key-1.json'), '{not-json', 'utf8')
    expect(await store.get('key-1')).toBeUndefined()
    expect(await readdir(store.directory)).toEqual([])
  })

  it('delete() tolerates ENOENT', async () => {
    const store = registry()
    await expect(store.delete('missing')).resolves.toBeUndefined()
  })

  it('prune() evicts expired/over-cap records, calls onEvict, and removes .part files', async () => {
    const store = registry()
    for (let i = 0; i < CONVERSATION_MAX_ENTRIES + 3; i += 1) {
      now += 1
      await store.put(`key-${i}`, record(`conv-${i}`))
    }
    // Stray .part file from a crashed write.
    await writeFile(join(store.directory, 'orphan.json.abcdef.part'), 'half', 'utf8')

    const evicted: string[] = []
    await store.prune((r) => { evicted.push(r.conversationId) })

    expect(evicted).toHaveLength(3)
    expect(await readdir(store.directory)).toHaveLength(CONVERSATION_MAX_ENTRIES)
    expect(await readdir(store.directory)).not.toContain('orphan.json.abcdef.part')
  })

  it('prune() still deletes local files when onEvict throws', async () => {
    const store = registry()
    await store.put('key-1', record('conv-1'))
    now += CONVERSATION_TTL_MS + 1
    await expect(store.prune(() => { throw new Error('server down') })).resolves.toBeUndefined()
    expect(await readdir(store.directory)).toEqual([])
  })
})
