import { describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  run,
  main,
  safeMessage,
  DOUBAO_ROUTE_PATHS,
  DOUBAO_VAULT_DIRNAME,
  DOUBAO_DIAGNOSTICS_DIRNAME,
  type DoubaoBinDeps,
} from '../src/bin'

/** Silence stdout/stderr while capturing what was written. */
function capture(): { out: string[]; err: string[]; restore: () => void } {
  const out: string[] = []
  const err: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    out.push(String(chunk)); return true
  }) as never)
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    err.push(String(chunk)); return true
  }) as never)
  return {
    out, err,
    restore: () => { vi.restoreAllMocks() },
  }
}

const doctorReport = {
  schemaVersion: 1,
  package: 'dsh-connect-doubao',
  version: '2.0.0',
  installed: true,
  vault: { path: '/vault', present: true },
  credentials: { complete: true, count: 2 },
  accounts: 2,
  routes: ['/usage'],
  hints: [],
}
const statusReport = {
  schemaVersion: 1,
  package: 'dsh-connect-doubao',
  loggedIn: true,
  accountCount: 2,
  activeAccountId: 'a1',
  vaultPresent: true,
  hints: [],
}

function injected(): DoubaoBinDeps {
  return {
    vaultDir: '/test/vault',
    doctor: async () => doctorReport,
    status: async () => statusReport,
    logout: async (confirm) => ({ dryRun: !confirm, confirmed: confirm, target: '/test/vault', removed: confirm ? ['/test/vault'] : [] }),
  }
}

describe('safeMessage', () => {
  it('redacts token-like strings', () => {
    expect(safeMessage('oops token=secret123 eyJhbGciOi.x.y')).not.toContain('secret123')
    expect(safeMessage(new Error('code=abc'))).toContain('code=[redacted]')
  })
})

describe('main compatibility shim', () => {
  it('still answers the version and plugin id', () => {
    expect(main(['--version'])).toBe('2.0.0')
    expect(main([])).toBe('dsh-connect-doubao')
  })
})

describe('run', () => {
  it('prints help with no subcommand and exits 0', async () => {
    const c = capture()
    const code = await run([])
    c.restore()
    expect(code).toBe(0)
    expect(c.out.join('')).toContain('doctor|status|logout')
  })

  it('rejects an unknown subcommand with a non-zero exit', async () => {
    const c = capture()
    const code = await run(['explode'])
    c.restore()
    expect(code).toBe(1)
    expect(c.err.join('')).toContain('expected doctor, status, or logout')
  })

  it('rejects invalid flags', async () => {
    const c = capture()
    expect(await run(['doctor', '--bogus'], injected())).toBe(1)
    expect(await run(['status', '--confirm'], injected())).toBe(1)
    expect(await run(['logout', '--json'], injected())).toBe(1)
    c.restore()
    expect(c.err.join('')).toContain('invalid options')
  })

  it('doctor --json emits a secret-free document and exits 0 when healthy', async () => {
    const c = capture()
    const code = await run(['doctor', '--json'], injected())
    c.restore()
    expect(code).toBe(0)
    const doc = JSON.parse(c.out.join(''))
    expect(doc.schemaVersion).toBe(1)
    expect(doc.package).toBe('dsh-connect-doubao')
    expect(doc.accounts).toBe(2)
    expect(JSON.stringify(doc)).not.toContain('sessionid=')
  })

  it('status --json reflects the login state', async () => {
    const c = capture()
    const code = await run(['status', '--json'], injected())
    c.restore()
    expect(code).toBe(0)
    const doc = JSON.parse(c.out.join(''))
    expect(doc.loggedIn).toBe(true)
    expect(doc.activeAccountId).toBe('a1')
  })

  it('status exits 1 when signed out', async () => {
    const deps = injected()
    deps.status = async () => ({ ...statusReport, loggedIn: false })
    const c = capture()
    const code = await run(['status'], deps)
    c.restore()
    expect(code).toBe(1)
  })

  it('logout is a dry-run by default', async () => {
    const c = capture()
    const code = await run(['logout'], injected())
    c.restore()
    expect(code).toBe(0)
    expect(c.out.join('')).toContain('dry-run')
    expect(c.out.join('')).toContain('/test/vault')
    // The default vault name is asserted here so the convention stays pinned.
    expect(DOUBAO_VAULT_DIRNAME).toBe('.doubao-vault')
  })

  it('logout actually removes only with --confirm', async () => {
    const logoutSpy = vi.fn(async (confirm: boolean) => ({
      dryRun: !confirm, confirmed: confirm, target: '/test/vault', removed: confirm ? ['/test/vault'] : [],
    }))
    const deps = injected()
    deps.logout = logoutSpy
    const c = capture()
    const code = await run(['logout', '--confirm'], deps)
    c.restore()
    expect(code).toBe(0)
    expect(logoutSpy).toHaveBeenCalledWith(true)
    expect(c.out.join('')).toContain('removed')
  })

  it('reports a thrown diagnostics error without leaking secrets and exits 1', async () => {
    const deps = injected()
    deps.doctor = async () => { throw new Error('token=leak123') }
    const c = capture()
    const code = await run(['doctor', '--json'], deps)
    c.restore()
    expect(code).toBe(1)
    expect(c.err.join('')).not.toContain('leak123')
  })

  it('resolves the default vault under DSH_HOME, never relative to cwd', async () => {
    const previous = process.env.DSH_HOME
    const temp = await mkdtemp(join(tmpdir(), 'doubao-bin-home-'))
    process.env.DSH_HOME = temp
    try {
      const expected = join(temp, DOUBAO_VAULT_DIRNAME)
      const doctor = capture()
      const doctorCode = await run(['doctor', '--json'])
      doctor.restore()
      expect(doctorCode).toBe(0)
      expect(JSON.parse(doctor.out.join('')).vault).toEqual({ path: expected, present: false })

      const status = capture()
      const statusCode = await run(['status', '--json'])
      status.restore()
      expect(statusCode).toBe(0)
      expect(JSON.parse(status.out.join('')).vaultPresent).toBe(false)

      const logout = capture()
      const logoutCode = await run(['logout'])
      logout.restore()
      expect(logoutCode).toBe(0)
      expect(logout.out.join('')).toContain(`would remove ${expected}`)
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await rm(temp, { recursive: true, force: true })
    }
  })

  it('doctor reports all 14 configured routes including the three write routes', async () => {
    const previous = process.env.DSH_HOME
    const temp = await mkdtemp(join(tmpdir(), 'doubao-bin-routes-'))
    process.env.DSH_HOME = temp
    try {
      const c = capture()
      const code = await run(['doctor', '--json'])
      c.restore()
      expect(code).toBe(0)
      const doc = JSON.parse(c.out.join(''))
      expect(doc.routes).toHaveLength(14)
      expect(doc.routes).toEqual(DOUBAO_ROUTE_PATHS)
      expect(doc.routes).toEqual(expect.arrayContaining([
        '/plugins/dsh-connect-doubao/checkin/launch',
        '/plugins/dsh-connect-doubao/verify/open',
        '/plugins/dsh-connect-doubao/auth/cookie',
      ]))
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await rm(temp, { recursive: true, force: true })
    }
  })

  it('diagnostics reports 暂无诊断记录 for a missing or empty directory', async () => {
    const previous = process.env.DSH_HOME
    const temp = await mkdtemp(join(tmpdir(), 'doubao-bin-diag-empty-'))
    process.env.DSH_HOME = temp
    try {
      const missing = capture()
      const missingCode = await run(['diagnostics'])
      missing.restore()
      expect(missingCode).toBe(0)
      expect(missing.out.join('')).toContain('暂无诊断记录')

      await mkdir(join(temp, DOUBAO_DIAGNOSTICS_DIRNAME), { recursive: true })
      const empty = capture()
      const emptyCode = await run(['diagnostics', '--json'])
      empty.restore()
      expect(emptyCode).toBe(0)
      const doc = JSON.parse(empty.out.join(''))
      expect(doc.present).toBe(true)
      expect(doc.entries).toEqual([])
      expect(doc.hints).toContain('暂无诊断记录')
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await rm(temp, { recursive: true, force: true })
    }
  })

  it('diagnostics lists recent files with mtime and size without content leakage', async () => {
    const previous = process.env.DSH_HOME
    const temp = await mkdtemp(join(tmpdir(), 'doubao-bin-diag-files-'))
    const dir = join(temp, DOUBAO_DIAGNOSTICS_DIRNAME)
    await mkdir(dir, { recursive: true })
    const older = join(dir, 'diag-2026-01-01T00-00-00-000Z-aaaa.json')
    const newer = join(dir, 'diag-2026-01-02T00-00-00-000Z-bbbb.json')
    await writeFile(older, '{"token":"SECRET_OLD"}')
    await writeFile(newer, '{"token":"SECRET_NEW"}')
    const oldTime = new Date('2026-01-01T00:00:00Z')
    const newTime = new Date('2026-01-02T00:00:00Z')
    await utimes(older, oldTime, oldTime)
    await utimes(newer, newTime, newTime)
    process.env.DSH_HOME = temp
    try {
      const jsonCapture = capture()
      const jsonCode = await run(['diagnostics', '--json'])
      jsonCapture.restore()
      expect(jsonCode).toBe(0)
      const doc = JSON.parse(jsonCapture.out.join(''))
      expect(doc.present).toBe(true)
      expect(doc.entries).toHaveLength(2)
      expect(doc.entries.map((entry: { name: string }) => entry.name)).toEqual([
        'diag-2026-01-02T00-00-00-000Z-bbbb.json',
        'diag-2026-01-01T00-00-00-000Z-aaaa.json',
      ])
      expect(doc.entries[0].mtimeMs).toBeGreaterThan(doc.entries[1].mtimeMs)
      expect(doc.entries[0].size).toBeGreaterThan(0)
      expect(jsonCapture.out.join('')).not.toContain('SECRET_NEW')
      expect(jsonCapture.out.join('')).not.toContain('SECRET_OLD')

      const textCapture = capture()
      const textCode = await run(['diagnostics'])
      textCapture.restore()
      expect(textCode).toBe(0)
      expect(textCapture.out.join('')).toContain('diag-2026-01-02T00-00-00-000Z-bbbb.json')
      expect(textCapture.out.join('')).toContain(' B')
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await rm(temp, { recursive: true, force: true })
    }
  })
})
