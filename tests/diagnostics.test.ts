import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TurnTimingTracker,
  dumpRedactedDiagnostic,
  formatSlowSummary,
} from '../src/diagnostics'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'doubao-diag-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('dumpRedactedDiagnostic', () => {
  it('writes a fully redacted JSON file atomically (no tmp leftovers)', async () => {
    const written = await dumpRedactedDiagnostic(dir, {
      event: 'upstream-error',
      status: 400,
      nested: {
        cookie: 'cookie: sessionid=SECRET_SESSION_VALUE; sid_guard=SECRET_GUARD',
        authorization: 'Bearer SECRET_BEARER_TOKEN',
        jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SECRET_SIGNATURE',
        list: ['token=SECRET_QUERY_VALUE'],
        count: 3,
      },
    }, 20, { now: () => 1_700_000_000_000, randomBytes: () => new Uint8Array(6).fill(0xab) })

    expect(written).toBeDefined()
    const names = await readdir(dir)
    expect(names).toHaveLength(1)
    expect(names[0]).toMatch(/^diag-.*\.json$/)
    const raw = await readFile(written as string, 'utf8')
    expect(raw).not.toContain('SECRET_SESSION_VALUE')
    expect(raw).not.toContain('SECRET_GUARD')
    expect(raw).not.toContain('SECRET_BEARER_TOKEN')
    expect(raw).not.toContain('SECRET_SIGNATURE')
    expect(raw).not.toContain('SECRET_QUERY_VALUE')
    expect(raw).toContain('[redacted')
    expect(raw).toContain('"status": 400')
    const parsed = JSON.parse(raw) as Record<string, any>
    expect(parsed.recordedAtMs).toBe(1_700_000_000_000)
    expect(parsed.nested.count).toBe(3)
  })

  it('rotates to keep only the newest 20 diagnostics', async () => {
    const base = 1_700_000_000_000
    // Pre-seed 20 old files with ascending mtimes (old-00 is the oldest).
    for (let i = 0; i < 20; i += 1) {
      const file = join(dir, `diag-old-${String(i).padStart(2, '0')}.json`)
      await writeFile(file, JSON.stringify({ i }), 'utf8')
      const seconds = (base - 1_000_000 + i * 1000) / 1000
      await utimes(file, seconds, seconds)
    }
    const written = await dumpRedactedDiagnostic(dir, { event: 'newest' }, 20, {
      now: () => base,
      randomBytes: () => new Uint8Array(6).fill(0xcd),
    })
    expect(written).toBeDefined()
    // Force newest entry mtime ahead of the seeded ones (write clock).
    const seconds = (base + 5000) / 1000
    await utimes(written as string, seconds, seconds)
    // One more dump triggers rotation against the 21 files present.
    const second = await dumpRedactedDiagnostic(dir, { event: 'newer' }, 20, {
      now: () => base + 1000,
      randomBytes: () => new Uint8Array(6).fill(0xef),
    })
    expect(second).toBeDefined()
    const names = await readdir(dir)
    expect(names).toHaveLength(20)
    const newestName = (written as string).split(/[\\/]/u).pop() as string
    expect(names).toContain(newestName)
    const secondName = (second as string).split(/[\\/]/u).pop() as string
    expect(names).toContain(secondName)
    // The oldest seeded file must have been rotated away.
    expect(names).not.toContain('diag-old-00.json')
  })

  it('fails soft: an IO error returns undefined instead of throwing', async () => {
    const failing = {
      mkdir: async () => { throw new Error('disk full') },
      readdir: async () => [],
      stat: async () => ({ mtimeMs: 0 }),
      unlink: async () => undefined,
      writeFile: async () => undefined,
      rename: async () => undefined,
    }
    await expect(dumpRedactedDiagnostic(dir, { event: 'x' }, 20, { fs: failing })).resolves.toBeUndefined()
  })
})

describe('TurnTimingTracker + formatSlowSummary', () => {
  function fakeClock() {
    let now = 0
    return { now: () => now, advance: (ms: number) => { now += ms } }
  }

  it('records the first observation of each hop', () => {
    const clock = fakeClock()
    const tracker = new TurnTimingTracker(clock.now)
    clock.advance(100)
    tracker.mark('sessionReadyMs')
    tracker.mark('sessionReadyMs') // must not overwrite the first observation
    clock.advance(300)
    tracker.mark('upstreamHeadersMs')
    clock.advance(500)
    tracker.mark('upstreamFirstDeltaMs')
    clock.advance(200)
    const timings = tracker.finish()
    expect(timings).toEqual({
      sessionReadyMs: 100,
      upstreamHeadersMs: 400,
      upstreamFirstDeltaMs: 900,
      totalMs: 1100,
    })
  })

  it('formats a slow summary only when total >= 10s', () => {
    const slowClock = fakeClock()
    const slow = new TurnTimingTracker(slowClock.now)
    slowClock.advance(1500)
    slow.mark('sessionReadyMs')
    slowClock.advance(2500)
    slow.mark('upstreamHeadersMs')
    slowClock.advance(3000)
    slow.mark('upstreamFirstDeltaMs')
    slowClock.advance(6500)
    const slowTimings = slow.finish()
    expect(slowTimings.totalMs).toBe(13_500)
    const summary = formatSlowSummary(slowTimings)
    expect(summary).toContain('slow turn total=13500ms')
    expect(summary).toContain('sessionReady=1500ms')
    expect(summary).toContain('upstreamHeaders=4000ms')
    expect(summary).toContain('firstDelta=7000ms')

    const fastClock = fakeClock()
    const fast = new TurnTimingTracker(fastClock.now)
    fastClock.advance(300)
    fast.mark('sessionReadyMs')
    fastClock.advance(300)
    fast.mark('upstreamHeadersMs')
    fastClock.advance(200)
    const fastTimings = fast.finish()
    expect(fastTimings.totalMs).toBe(800)
    expect(formatSlowSummary(fastTimings)).toBeUndefined()
  })

  it('threshold boundary: 9999ms is not slow, 10000ms is', () => {
    expect(formatSlowSummary({ totalMs: 9_999 })).toBeUndefined()
    expect(formatSlowSummary({ totalMs: 10_000 })).toContain('slow turn total=10000ms')
  })
})

describe('Error redaction', () => {
  it('keeps the Error shape while redacting secrets in its message', async () => {
    const written = await dumpRedactedDiagnostic(dir, {
      event: 'boom',
      error: new TypeError('Authorization: Bearer SECRET_ERR_TOKEN'),
    }, 20, { now: () => 1_700_000_000_000, randomBytes: () => new Uint8Array(6).fill(0xcd) })

    expect(written).toBeDefined()
    const raw = await readFile(written as string, 'utf8')
    expect(raw).not.toContain('SECRET_ERR_TOKEN')
    const doc = JSON.parse(raw) as { error?: { name?: string; message?: string } }
    expect(doc.error?.name).toBe('TypeError')
    expect(doc.error?.message).toContain('[redacted')
  })
})
