import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CORE_AUTH_COOKIES,
  DoubaoCredentialStore,
  DoubaoNotSignedInError,
  DoubaoVaultError,
  REQUIRED_COOKIES,
  VAULT_ERROR_MESSAGES,
  createInMemoryCipher,
  doubaoAccountId,
  formatCookieHeader,
  parseCookieHeader,
  parseSidGuardExpiry,
  type CredentialCipher,
} from '../src/auth'
import type { DoubaoCredential } from '../src/types'

const dirs: string[] = []
async function tempVault(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'doubao-auth-test-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function credential(overrides: Partial<DoubaoCredential> = {}): DoubaoCredential {
  const cookies = {
    sessionid: 's1', sessionid_ss: 's2', sid_tt: 's3', uid_tt: 'u1',
    sid_guard: 'abc|1700000000|3600|x', ttwid: 't', odin_tt: 'o',
    passport_csrf_token: 'c', s_v_web_id: 'v',
  }
  return {
    accountId: doubaoAccountId('u1'),
    uid: 'u1',
    source: 'web',
    cookies,
    cookieHeader: formatCookieHeader(cookies),
    issuedAtMs: 1700000000000,
    provenance: 'test',
    ...overrides,
  }
}

describe('auth helpers', () => {
  it('derives a stable 24-hex opaque account id', () => {
    const id = doubaoAccountId('u1')
    expect(id).toMatch(/^[0-9a-f]{24}$/)
    expect(id).toBe(doubaoAccountId('u1'))
    expect(id).not.toBe(doubaoAccountId('u2'))
  })

  it('round-trips cookie headers', () => {
    const map = parseCookieHeader(' a=1 ; b=two=three; c= ;bad; sessionid=s1')
    expect(map).toEqual({ a: '1', b: 'two=three', c: '', sessionid: 's1' })
    expect(parseCookieHeader(formatCookieHeader({ a: '1', b: '2', sessionid: 's' }))).toEqual({ a: '1', b: '2', sessionid: 's' })
  })

  it('parses sid_guard absolute expiry', () => {
    expect(parseSidGuardExpiry('abc|1700000000|3600|x')).toBe(1700003600000)
    expect(parseSidGuardExpiry('bad')).toBeUndefined()
    expect(parseSidGuardExpiry(undefined)).toBeUndefined()
  })

  it('defines the core and required cookie sets', () => {
    expect(CORE_AUTH_COOKIES).toEqual(['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt'])
    expect(REQUIRED_COOKIES).toHaveLength(9)
  })
})

describe('parseCookieHeader (browser DevTools paste)', () => {
  it('strips the Cookie: prefix, quotes and newlines, and keeps multi-key values', () => {
    const raw = 'Cookie: "sessionid=abc123; sid_guard=guard%7C1700000000%7C86400; ttwid=t=1; s_v_web_id=v1"\r\n'
    expect(parseCookieHeader(raw)).toEqual({
      sessionid: 'abc123',
      sid_guard: 'guard%7C1700000000%7C86400',
      ttwid: 't=1',
      s_v_web_id: 'v1',
    })
  })

  it('accepts case/colon variants and a single-quoted paste', () => {
    expect(parseCookieHeader("cookie:'sid_guard=only-guard'")).toEqual({ sid_guard: 'only-guard' })
    expect(parseCookieHeader('  COOKIE : sessionid=abc \n')).toEqual({ sessionid: 'abc' })
    expect(parseCookieHeader('sid_guard="quoted-value"; foo=bar')).toEqual({ sid_guard: 'quoted-value', foo: 'bar' })
  })

  it('rejects headers without a non-empty sessionid / sid_guard with a readable error', () => {
    for (const raw of ['', 'foo=bar; baz=1', 'sessionid=; foo=1', 'Cookie: sid_guard= ; sessionid=  ', 'sessionid']) {
      let caught: unknown
      try { parseCookieHeader(raw) } catch (error) { caught = error }
      expect(caught).toBeInstanceOf(DoubaoVaultError)
      expect((caught as DoubaoVaultError).code).toBe('COOKIE_HEADER_INVALID')
      expect((caught as Error).message).toBe(VAULT_ERROR_MESSAGES.cookieHeaderInvalid)
      expect((caught as Error).message).toMatch(/sessionid/)
      expect((caught as Error).message).toMatch(/sid_guard/)
    }
  })
})

describe('DoubaoCredentialStore', () => {
  it('throws when no account is signed in', async () => {
    const store = new DoubaoCredentialStore({ vaultDir: await tempVault(), cipher: createInMemoryCipher() })
    await expect(store.resolve()).rejects.toBeInstanceOf(DoubaoNotSignedInError)
    expect(await store.status()).toMatchObject({ loggedIn: false, accountCount: 0 })
  })

  it('saves, deduplicates, seals cookies and resolves by selection', async () => {
    const dir = await tempVault()
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    const c = credential()
    const summary = await store.saveCredential(c)
    expect(summary).toMatchObject({ accountId: c.accountId, source: 'web', active: true })
    await store.saveCredential({ ...c, nickname: 'renamed' })
    expect((await store.accounts()).filter((a) => a.accountId === c.accountId)).toHaveLength(1)
    const resolved = await store.resolve()
    expect(resolved.nickname).toBe('renamed')
    // index.json metadata only — no plaintext cookie values
    const { readFile } = await import('node:fs/promises')
    const indexText = await readFile(join(dir, 'index.json'), 'utf8')
    expect(indexText).not.toContain('sessionid')
    expect(indexText).not.toContain('s1')
  })

  it('keeps per-request override separate from the persisted selection', async () => {
    const store = new DoubaoCredentialStore({ vaultDir: await tempVault(), cipher: createInMemoryCipher() })
    const a = credential()
    const b = credential({ uid: 'u2', accountId: doubaoAccountId('u2'), cookies: { ...a.cookies, uid_tt: 'u2' }, source: 'import' })
    await store.saveCredential(a)
    await store.saveCredential(b)
    store.selectAccount(b.accountId)
    expect(store.selectedAccountId()).toBe(b.accountId)
    store.setActiveOverride(a.accountId)
    expect((await store.resolve()).accountId).toBe(a.accountId)
    expect((await store.accounts()).find((x) => x.accountId === a.accountId)?.active).toBe(true)
    store.setActiveOverride(undefined)
    expect((await store.resolve()).accountId).toBe(b.accountId)
    expect(store.selectedAccountId()).toBe(b.accountId)
  })

  it('merges Set-Cookie updates atomically', async () => {
    const store = new DoubaoCredentialStore({ vaultDir: await tempVault(), cipher: createInMemoryCipher() })
    const c = credential()
    await store.saveCredential(c)
    await store.applySetCookies(c.accountId, ['sessionid=s-new; Path=/', 'obsolete=1; Max-Age=0'])
    const updated = await store.credentialFor(c.accountId)
    expect(updated?.cookies.sessionid).toBe('s-new')
    expect(updated?.cookies.obsolete).toBeUndefined()
    expect(updated?.lastRefreshAtMs).toBeDefined()
  })

  it('serializes credentialForUse renewals', async () => {
    let calls = 0
    const store = new DoubaoCredentialStore({
      vaultDir: await tempVault(),
      cipher: createInMemoryCipher(),
      now: () => 1700000000000,
    })
    const c = credential({ expiresAtMs: 1700000000000 + 60_000 }) // within 5m margin
    await store.saveCredential(c)
    store.setRenewer(c.accountId, async () => {
      calls += 1
      return ['sessionid=refreshed']
    })
    await Promise.all([store.credentialForUse(c.accountId), store.credentialForUse(c.accountId)])
    expect(calls).toBe(1)
    expect((await store.credentialFor(c.accountId))?.cookies.sessionid).toBe('refreshed')
  })

  it('removes accounts and logs out only its own vault', async () => {
    const dir = await tempVault()
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    await store.saveCredential(credential())
    expect(await store.removeAccount(doubaoAccountId('u1'))).toBe(true)
    expect(await store.removeAccount(doubaoAccountId('u1'))).toBe(false)
    await store.saveCredential(credential())
    const result = await store.logout()
    expect(result.removed).toHaveLength(1)
    expect((await store.status()).accountCount).toBe(0)
  })
})

describe('DoubaoCredentialStore readable vault errors', () => {
  async function seal(dir: string, accountId: string, plaintext: string, cipher: CredentialCipher = createInMemoryCipher()): Promise<void> {
    await writeFile(join(dir, `${accountId}.dpapi`), await cipher.protect(plaintext), 'utf8')
  }

  it('1/4 ENOENT → actionable Chinese "not found" message', async () => {
    const dir = await tempVault()
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    const id = doubaoAccountId('missing')
    const error = await store.requireCredential(id).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DoubaoVaultError)
    expect((error as DoubaoVaultError).code).toBe('CREDENTIAL_NOT_FOUND')
    expect((error as Error).message).toBe('本地保管库中未找到该账号凭据，请在 设置 → 豆包 重新扫码或粘贴 Cookie 登录')
    expect((error as Error).message).toBe(VAULT_ERROR_MESSAGES.credentialNotFound)
    expect(await store.credentialFor(id)).toBeUndefined()
    // Indexed account whose file vanished: resolve() surfaces the same readable failure.
    await writeFile(join(dir, 'index.json'), JSON.stringify({
      version: 1,
      accounts: [{ accountId: id, uid: 'missing', source: 'web', issuedAtMs: 1, provenance: 'test' }],
    }), 'utf8')
    const fresh = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    const resolved = await fresh.resolve().catch((e: unknown) => e)
    expect(resolved).toBeInstanceOf(DoubaoVaultError)
    expect((resolved as Error).message).toBe(VAULT_ERROR_MESSAGES.credentialNotFound)
  })

  it('2/4 DPAPI/cipher failure → actionable Chinese "decrypt failed" message', async () => {
    const dir = await tempVault()
    const id = doubaoAccountId('u-decrypt')
    const broken: CredentialCipher = {
      protect: (plaintext) => Buffer.from(plaintext, 'utf8').toString('base64'),
      unprotect: () => { throw new Error('CryptographicException: key not valid for use in specified state') },
    }
    await seal(dir, id, 'irrelevant', broken)
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: broken })
    const error = await store.requireCredential(id).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DoubaoVaultError)
    expect((error as DoubaoVaultError).code).toBe('CREDENTIAL_DECRYPT_FAILED')
    expect((error as Error).message).toBe('凭据解密失败（可能是换机或系统凭据已失效），请移除该账号后重新登录')
    expect((error as Error).message).toBe(VAULT_ERROR_MESSAGES.credentialDecryptFailed)
    expect(await store.credentialFor(id)).toBeUndefined()
  })

  it('3/4 corrupt JSON → actionable Chinese "file corrupted" message', async () => {
    const dir = await tempVault()
    const id = doubaoAccountId('u-corrupt')
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    await seal(dir, id, '{"accountId":"x", not-json')
    const error = await store.requireCredential(id).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DoubaoVaultError)
    expect((error as DoubaoVaultError).code).toBe('CREDENTIAL_CORRUPT')
    expect((error as Error).message).toBe('凭据文件已损坏，请移除该账号后重新登录')
    expect((error as Error).message).toBe(VAULT_ERROR_MESSAGES.credentialCorrupt)
    // Valid JSON that is not a credential object is corrupt as well.
    await seal(dir, id, 'null')
    const nonObject = await store.requireCredential(id).catch((e: unknown) => e)
    expect(nonObject).toBeInstanceOf(DoubaoVaultError)
    expect((nonObject as DoubaoVaultError).code).toBe('CREDENTIAL_CORRUPT')
  })

  it('4/4 missing critical login cookies → actionable Chinese "missing Cookie" message', async () => {
    const dir = await tempVault()
    const id = doubaoAccountId('u-nocookie')
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    const noLogin = credential({
      accountId: id,
      uid: 'u-nocookie',
      cookies: { ttwid: 't', foo: 'bar' },
      cookieHeader: 'ttwid=t; foo=bar',
    })
    await seal(dir, id, JSON.stringify(noLogin))
    const error = await store.requireCredential(id).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DoubaoVaultError)
    expect((error as DoubaoVaultError).code).toBe('CREDENTIAL_MISSING_COOKIES')
    expect((error as Error).message).toBe('凭据缺少必要登录 Cookie，请重新登录')
    expect((error as Error).message).toBe(VAULT_ERROR_MESSAGES.credentialMissingCookies)
    // Either critical cookie alone is accepted (sessionid OR sid_guard).
    await seal(dir, id, JSON.stringify(credential({ accountId: id, uid: 'u-nocookie', cookies: { sessionid: 'only-sid' }, cookieHeader: 'sessionid=only-sid' })))
    expect((await store.requireCredential(id)).cookies.sessionid).toBe('only-sid')
    await seal(dir, id, JSON.stringify(credential({ accountId: id, uid: 'u-nocookie', cookies: { sid_guard: 'only-guard' }, cookieHeader: 'sid_guard=only-guard' })))
    expect((await store.requireCredential(id)).cookies.sid_guard).toBe('only-guard')
  })

  it('resolve() skips a broken account while another stored credential is usable', async () => {
    const dir = await tempVault()
    const store = new DoubaoCredentialStore({ vaultDir: dir, cipher: createInMemoryCipher() })
    const a = credential()
    const b = credential({ uid: 'u2', accountId: doubaoAccountId('u2'), cookies: { ...a.cookies, uid_tt: 'u2' }, source: 'import' })
    await store.saveCredential(a)
    await store.saveCredential(b)
    await seal(dir, b.accountId, '{broken json')
    store.selectAccount(b.accountId)
    expect((await store.resolve()).accountId).toBe(a.accountId)
  })
})
