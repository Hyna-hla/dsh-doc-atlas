import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsdown'

const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { name: string; version: string }

const CLIENT_EXTERNALS: (string | RegExp)[] = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  /^@deepseek-ai\//,
  'dsh-better-sidebar',
  /^dsh-better-sidebar\//,
]

export default defineConfig([
  // 1. Host Half: Node.js ESM bundle (tools, chunk indexer, anti-hallucination & anti-AI-smell gates, packaged skill provider)
  {
    entry: { host: 'src/host/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'node20',
    clean: false,
    dts: false,
    sourcemap: false,
    deps: {
      neverBundle: [
        /^node:/,
        /^@deepseek-ai\//,
        'dsh-better-sidebar',
        /^dsh-better-sidebar\//,
      ],
    },
    outExtensions: () => ({ js: '.js' }),
  },

  // 2. Client Half: Browser lazy-CJS factory registered via window.__ModuleLoader__.load
  {
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    clean: false,
    dts: false,
    sourcemap: false,
    deps: {
      neverBundle: CLIENT_EXTERNALS,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.MODE': JSON.stringify('production'),
      'import.meta.env': JSON.stringify({ MODE: 'production', PROD: true, DEV: false }),
      __PLUGIN_VERSION__: JSON.stringify(pkg.version),
    },
    outExtensions: () => ({ js: '.js' }),
    outputOptions: {
      banner: `window.__ModuleLoader__.load({\n  id: ${JSON.stringify(pkg.name)},\n  factory: (require) => {`,
      intro: 'var module = { exports: {} };\nvar exports = module.exports;',
      footer: 'return module.exports;\n  }\n});',
    },
  },
])
