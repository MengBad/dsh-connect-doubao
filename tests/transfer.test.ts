import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DoubaoCredentialStore,
  createInMemoryCipher,
  doubaoAccountId,
} from '../src/auth'
import {
  TRANSFER_BODY_LIMIT,
  TRANSFER_FORMAT,
  TRANSFER_VERSION,
  exportTransferBundle,
  mergeTransferRecords,
  parseTransferFile,
  previewTransferFile,
} from '../src/transfer'
import type { DoubaoCredential } from '../src/types'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function credential(uid: string): DoubaoCredential {
  return {
    accountId: doubaoAccountId(uid),
    uid,
    nickname: `nick-${uid}`,
    source: 'web',
    cookies: { sessionid: `s-${uid}`, uid_tt: uid, secret_token: 'SENSITIVE' },
    cookieHeader: `sessionid=s-${uid}; uid_tt=${uid}`,
    fingerprint: { userAgent: 'UA', referer: 'https://www.doubao.com/', query: {} },
    issuedAtMs: 1700000000000,
    expiresAtMs: 1700003600000,
    provenance: 'test',
  }
}

describe('transfer bundle', () => {
  it('exports with the fixed format/version and 64 MiB body limit', () => {
    const bundle = exportTransferBundle([credential('u1')], 123)
    expect(bundle).toMatchObject({ format: TRANSFER_FORMAT, version: TRANSFER_VERSION, exportedAtMs: 123 })
    expect(bundle.accounts[0].cookies.sessionid).toBe('s-u1')
    expect(TRANSFER_BODY_LIMIT).toBe(64 * 1024 * 1024)
  })

  it('parses a JSON string and validates format/version/source', () => {
    const bundle = exportTransferBundle([credential('u1')])
    expect(parseTransferFile(JSON.stringify(bundle)).accounts).toHaveLength(1)
    expect(() => parseTransferFile('')).toThrow(/empty/)
    expect(() => parseTransferFile('{bad')).toThrow(/valid JSON/)
    expect(() => parseTransferFile({ ...bundle, format: 'other' })).toThrow(/format/)
    expect(() => parseTransferFile({ ...bundle, version: 99 })).toThrow(/version/)
    const bad = { ...bundle, accounts: [{ ...bundle.accounts[0], source: 'hacker' }] }
    expect(() => parseTransferFile(bad)).toThrow(/source/)
  })

  it('preview never leaks any cookie value', () => {
    const bundle = exportTransferBundle([credential('u1')])
    const preview = previewTransferFile(JSON.stringify(bundle))
    expect(preview).toHaveLength(1)
    expect(preview[0]).toMatchObject({ accountId: doubaoAccountId('u1'), cookieCount: 3, hasFingerprint: true })
    expect(JSON.stringify(preview)).not.toContain('SENSITIVE')
    expect(JSON.stringify(preview)).not.toContain('sessionid')
  })

  it('merges records into the vault, counting imported/updated/skipped', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doubao-transfer-test-'))
    dirs.push(dir)
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    const bundle = exportTransferBundle([credential('u1'), credential('u2')])
    const first = await mergeTransferRecords(store, JSON.stringify(bundle))
    expect(first).toMatchObject({ imported: 2, updated: 0, skipped: 0, errors: [] })
    const second = await mergeTransferRecords(store, JSON.stringify(bundle))
    expect(second).toMatchObject({ imported: 0, updated: 2 })
    expect((await store.accounts())).toHaveLength(2)
    expect((await store.credentialFor(doubaoAccountId('u1')))?.cookies.secret_token).toBe('SENSITIVE')

    const emptyCookies = { ...bundle, accounts: [{ ...bundle.accounts[0], cookies: {} }] }
    const third = await mergeTransferRecords(store, emptyCookies)
    expect(third.skipped).toBe(1)
  })
})
