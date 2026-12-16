import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const CLIENT_BUNDLE = resolve(process.cwd(), 'lib/client.js')
const HOST_REGISTERED = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'dsh-client-store',
  'dsh-client-ui-slots',
  'dsh-client-ui-primitives',
  'dsh-client-ui-dockkit',
])

function readBundle(): string {
  return readFileSync(CLIENT_BUNDLE, 'utf8')
}

describe('client bundle format', () => {
  it('uses the browser module loader wrapper and the required footer', () => {
    const source = readBundle()
    expect(source.split(/\r?\n/u)[0]).toBe('window.__ModuleLoader__.load({')
    expect(source).toContain('id: "dsh-connect-doubao"')
    expect(source).toContain('factory: (require) => {')
    expect(source.trimEnd()).toMatch(/return module\.exports;\s*\}\s*\}\);\s*$/u)
  })

  it('has no top-level import, dynamic import, or process.env.NODE_ENV', () => {
    const source = readBundle()
    expect(source).not.toMatch(/^\s*import\s/u)
    expect(source).not.toMatch(/\bimport\s*\(/u)
    expect(source).not.toContain('process.env.NODE_ENV')
  })

  it('only requires host-registered modules', () => {
    const source = readBundle()
    const targets = [...source.matchAll(/\brequire\(\s*(['"])([^'"]+)\1\s*\)/gu)].map((match) => match[2])
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) expect(HOST_REGISTERED.has(target), target).toBe(true)
  })
})
