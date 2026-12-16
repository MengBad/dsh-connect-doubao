import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, type Mock } from 'vitest'
import {
  CLEANUP_GIVE_UP_MS,
  CLEANUP_MAX_RECORDS,
  ConversationLease,
  IM_CMD_DELETE,
  IM_CMD_RECENT,
  LIVE_PID_GRACE_MS,
  TEMP_CONVERSATION_TYPE,
  deleteConversation,
  findOwnedConversation,
  type ConversationAck,
  type ConversationLeaseRecord,
  type ImRequest,
} from '../src/conversation-lease'

let root: string
let now: number
let calls: Array<{ path: string; body: Record<string, unknown>; timeoutMs?: number }>
let imRequest: Mock<ImRequest>

const clock = () => now

function record(overrides: Partial<ConversationLeaseRecord> = {}): ConversationLeaseRecord {
  return {
    localId: 'local-1',
    localConversationId: 'local_conv_1',
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides,
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'doubao-lease-'))
  now = 1_700_000_000_000
  calls = []
  imRequest = (async (path: string, body: Record<string, unknown>, timeoutMs?: number) => {
    calls.push({ path, body, timeoutMs })
    if (path === '/im/chain/recent_conv') {
      return { conversations: [{ conversation_id: 'server-owned-1', local_conversation_id: 'local_conv_1' }] }
    }
    return { code: 0 }
  }) as Mock<ImRequest>
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function lease(overrides: Partial<ConstructorParameters<typeof ConversationLease>[0]> = {}) {
  return new ConversationLease({
    cacheDir: root,
    accountKey: 'acct-1',
    imRequest,
    clock,
    isProcessAlive: () => false,
    randomBytes: (n) => Buffer.alloc(n, 3),
    ...overrides,
  })
}

/** Write a lease placeholder verbatim (track() would overwrite timestamps). */
async function writeLease(mgr: ConversationLease, data: ConversationLeaseRecord): Promise<void> {
  await mkdir(mgr.directory, { recursive: true })
  await writeFile(join(mgr.directory, `${data.localId}.json`), JSON.stringify(data), 'utf8')
}

describe('deleteConversation / findOwnedConversation', () => {
  it('deleteConversation posts cmd 4171 with conversation_type 3', async () => {
    expect(await deleteConversation(imRequest, 'conv-1')).toBe(true)
    expect(calls[0]).toMatchObject({
      path: '/im/conversation/batch_del_user_conv',
      body: {
        cmd: IM_CMD_DELETE,
        conversation_type: TEMP_CONVERSATION_TYPE,
        conversation_ids: ['conv-1'],
      },
    })
  })

  it('deleteConversation swallows transport errors', async () => {
    const failing = (async () => { throw new Error('offline') }) as ImRequest
    expect(await deleteConversation(failing, 'conv-1')).toBe(false)
  })

  it('findOwnedConversation claims only local id + bot id match', async () => {
    imRequest = (async (path, body) => {
      calls.push({ path, body })
      return {
        conversations: [
          { conversation_id: 'user-chat', local_conversation_id: 'someone-else' },
          { conversation_id: 'server-owned-1', local_conversation_id: 'local_conv_1' },
        ],
      }
    }) as Mock<ImRequest>
    expect(await findOwnedConversation(imRequest, record(), { maxPages: 1 })).toBe('server-owned-1')
    expect(calls[0].body).toMatchObject({ cmd: IM_CMD_RECENT, conversation_type: TEMP_CONVERSATION_TYPE })
  })
})

describe('ConversationLease', () => {
  it('release() removes only the local placeholder, never the server session', async () => {
    const mgr = lease()
    await mgr.track(record())
    await mgr.release('local-1')
    expect(calls).toEqual([])
    expect(await readdir(mgr.directory)).toEqual([])
  })

  it('finish() deletes the server session and tolerates ENOENT on the local file', async () => {
    const mgr = lease()
    await mgr.track(record())
    await mgr.finish('local-1', 'conv-1')
    expect(calls).toHaveLength(1)
    expect(calls[0].body).toMatchObject({ cmd: IM_CMD_DELETE, conversation_ids: ['conv-1'] })
    expect(await readdir(mgr.directory)).toEqual([])
    // Second finish with no file -> no throw.
    await expect(mgr.finish('local-1', 'conv-1')).resolves.toBeUndefined()
  })

  it('observeAck() recognises reused conversation ownership even with the first-turn local id', () => {
    const mgr = lease()
    const ack: ConversationAck = {
      conversation_id: 'reused-conv',
      local_conversation_id: 'local_conv_first_turn',
      reused: true,
    }
    const result = mgr.observeAck(ack)
    expect(result).toMatchObject({
      conversationId: 'reused-conv',
      localConversationId: 'local_conv_first_turn',
      reused: true,
    })
    // Explicit local id also works.
    expect(mgr.observeAck(ack, 'explicit-local')?.localId).toBe('explicit-local')
  })

  it('begin() skips live PIDs inside the grace window', async () => {
    const mgr = lease({ isProcessAlive: () => true })
    await mgr.track(record({ pid: process.pid }))
    await mgr.begin()
    expect(calls).toEqual([])
    expect(await readdir(mgr.directory)).toHaveLength(1)
  })

  it('begin() gives up on 7-day-old records locally without any network call', async () => {
    const mgr = lease()
    await writeLease(mgr, record({
      createdAtMs: now - CLEANUP_GIVE_UP_MS - 1,
      updatedAtMs: now - CLEANUP_GIVE_UP_MS - 1,
    }))
    await mgr.begin()
    expect(calls).toEqual([])
    expect(await readdir(mgr.directory)).toEqual([])
  })

  it('begin() cleans at most CLEANUP_MAX_RECORDS and deletes claimed server sessions', async () => {
    const mgr = lease()
    for (let i = 0; i < CLEANUP_MAX_RECORDS + 2; i += 1) {
      await mgr.track(record({ localId: `local-${i}`, localConversationId: `local_conv_${i}` }))
    }
    await mgr.begin()
    // Deletions = claimed conversations; older records beyond budget are untouched.
    const deletes = calls.filter((call) => call.path === '/im/conversation/batch_del_user_conv')
    expect(deletes.length).toBeGreaterThan(0)
    expect(deletes.length).toBeLessThanOrEqual(CLEANUP_MAX_RECORDS)
    expect((await readdir(mgr.directory)).length).toBe(2)
  })

  it('begin() skips stale live PIDs past the grace window', async () => {
    const mgr = lease({ isProcessAlive: () => true })
    await writeLease(mgr, record({ pid: process.pid, updatedAtMs: now - LIVE_PID_GRACE_MS - 1 }))
    await mgr.begin()
    // Stale PID is no longer protected -> network cleanup runs.
    expect(calls.length).toBeGreaterThan(0)
  })

  it('begin() stops after CLEANUP_BUDGET_MS and leaves untouched records alone', async () => {
    // First now() call seeds `started`; the very next budget check sees
    // started + 3001 >= 3000 and breaks before touching any record.
    let ticks = 0
    const exhaustedClock = () => (++ticks === 1 ? now : now + 3_001)
    const mgr = lease({ clock: exhaustedClock })
    await writeLease(mgr, record({ localId: 'local-a', localConversationId: 'conv-a' }))
    await writeLease(mgr, record({ localId: 'local-b', localConversationId: 'conv-b' }))
    await mgr.begin()
    expect(calls).toEqual([])
    expect((await readdir(mgr.directory)).sort()).toEqual(['local-a.json', 'local-b.json'])
  })

  it('begin() heals corrupt JSON files', async () => {
    const mgr = lease()
    await mgr.track(record())
    await writeFile(join(mgr.directory, 'local-1.json'), '{broken', 'utf8')
    await mgr.begin()
    expect(await readdir(mgr.directory)).toEqual([])
  })
})
