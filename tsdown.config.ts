import { defineConfig } from 'tsdown'

const neverBundle = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-llm-pi-ai',
  '@earendil-works/pi-ai',
]

const clientExternals = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'dsh-client-store',
  'dsh-client-ui-slots',
  'dsh-client-ui-primitives',
  'dsh-client-ui-dockkit',
]

export default defineConfig([
  {
    entry: { index: 'src/index.ts', bin: 'src/bin.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node22',
    dts: true,
    clean: true,
    outDir: 'lib',
    outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
    // `@deepseek-ai/cosmokit` is a transitive helper of schemastery that gets
    // inlined and tree-shaken; it is not an external runtime import. Silence
    // tsdown's generic bundled-dependency hint for that known helper.
    deps: { neverBundle, onlyBundle: false },
  },
  {
    entry: { client: 'src/client/index.tsx' },
    format: ['cjs'],
    platform: 'browser',
    target: 'es2022',
    dts: false,
    clean: false,
    outDir: 'lib',
    deps: { neverBundle: clientExternals },
    outputOptions: {
      banner: 'window.__ModuleLoader__.load({ id: "dsh-connect-doubao", factory: (require) => {',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
      entryFileNames: 'client.js',
      exports: 'named',
    },
  },
])
