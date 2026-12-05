// tests/manifest.spec.ts — Marketplace compliance, real DSH CSS token whitelist & bundle purity gates
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readText = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8')

/**
 * Authoritative whitelist of real DSH Web semantic tokens (verified against
 * `dsh-better-sidebar@0.33.0` and DSH Web theme stylesheets). Any invented
 * CSS custom property (such as `--dsw-alias-bg-elevated` or `--ds-primary`)
 * fails this test immediately.
 */
const ALLOWED_DSH_CSS_TOKENS = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3',
  '--dsw-alias-bg-mask-1',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-border-l3',
  '--dsw-alias-border-l4',
  '--dsw-alias-brand-primary',
  '--dsw-alias-accent',
  '--dsw-alias-accent-ink',
  '--dsw-alias-accent-soft',
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-interactive-bg-active',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-dimmed',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-alias-state-warn-tertiary',
  '--dsw-alias-state-warn-label',
  '--dsw-alias-state-success-primary',
  '--dsw-font-family',
  '--dsw-font-mono',
  '--ds-font-family-code',
  '--ds-ease-in-out',
  '--ds-transition-duration-slow',
])

interface PackageManifest {
  name: string
  version: string
  license?: string
  type?: string
  main?: string
  files?: string[]
  exports?: Record<string, unknown>
  engines?: Record<string, string>
  dsh?: {
    manifestVersion?: number
    bundle?: { patch?: string }
    client?: { platform?: string; inject?: string[] } | string
  }
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  scripts?: Record<string, string>
}

describe('dsh-doc-atlas 插件市场合规、真实皮肤变量白名单与构建纯度门禁', () => {
  const pkg = JSON.parse(readText('package.json')) as PackageManifest

  it('1. 供应链安全门禁：禁止包含 install 期生命周期钩子脚本', () => {
    const forbiddenHooks = ['preinstall', 'install', 'postinstall', 'prepare']
    const scripts = pkg.scripts ?? {}
    for (const hook of forbiddenHooks) {
      assert.equal(
        hook in scripts,
        false,
        `package.json scripts 严禁包含 "${hook}" 钩子，否则触发 pnpm 10+ 拦截与市场拒审`
      )
    }
  })

  it('2. Cordis 单例与 React 18 对等依赖门禁：严禁裸 cordis/schemastery 与 React 19 类型漂移', () => {
    const allDeps = {
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
    }
    assert.equal('cordis' in allDeps, false, '禁止声明裸 cordis，必须使用 @deepseek-ai/cordis')
    assert.equal('schemastery' in allDeps, false, '禁止声明裸 schemastery')
    assert.ok(pkg.peerDependencies?.['@deepseek-ai/cordis'], '必须在 peerDependencies 声明 @deepseek-ai/cordis')
    assert.equal(
      pkg.peerDependenciesMeta?.['dsh-better-sidebar']?.optional,
      true,
      'dsh-better-sidebar 必须标记为 optional peerDependency'
    )
    const reactTypes = pkg.devDependencies?.['@types/react'] ?? ''
    assert.match(reactTypes, /^[~^]?18\./, '@types/react 必须锁定为 React 18 以对齐宿主与侧边栏底座')
  })

  it('3. DSH 双半区身份凭证：dsh.bundle.patch、dsh.client 与 exports 必须成对合规', () => {
    assert.equal(pkg.type, 'module')
    assert.ok(pkg.engines?.dsh, '必须显式声明 engines.dsh 宿主版本范围')
    assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
    assert.equal(existsSync(path.join(ROOT, 'cordis.patch.yml')), true)

    assert.equal(typeof pkg.dsh?.client === 'object' && pkg.dsh.client !== null, true)
    if (typeof pkg.dsh?.client === 'object' && pkg.dsh.client !== null) {
      assert.equal(pkg.dsh.client.platform, 'web')
    }
    assert.equal(pkg.exports?.['./client'], './lib/client.js')
    assert.equal(pkg.exports?.['./package.json'], './package.json')

    for (const requiredEntry of ['lib', 'skills', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md']) {
      assert.ok(pkg.files?.includes(requiredEntry), `package.json files 白名单缺少 "${requiredEntry}"`)
    }
    assert.equal(existsSync(path.join(ROOT, 'icon.svg')), true, '缺少插件图标 icon.svg')
    assert.equal(existsSync(path.join(ROOT, 'locale', 'zh.json')), true, '缺少 locale/zh.json')
    assert.equal(existsSync(path.join(ROOT, 'locale', 'en.json')), true, '缺少 locale/en.json')
  })

  it('4. cordis.patch.yml 挂载一致性与防自递归爆栈守卫校验', () => {
    const patchYaml = readText('cordis.patch.yml')
    assert.match(patchYaml, /^-\s*insert:/m)
    assert.ok(
      patchYaml.includes(`name: '${pkg.name}'`) ||
        patchYaml.includes(`name: "${pkg.name}"`) ||
        patchYaml.includes(`name: ${pkg.name}`),
      'cordis.patch.yml 挂载模块名必须与 package.json#name 一致'
    )
    // 防止 options.id === '<self>' && !e.disabled 引发 Entry#disabled getter 无限递归爆栈
    for (const line of patchYaml.split(/\r?\n/)) {
      if (line.includes('disabled:') && line.includes('.disabled')) {
        assert.match(
          line,
          /\.options\.id\s*!==/,
          '任何在 disabled !!js 表达式内访问 e.disabled 的守卫都必须先通过 e.options.id !== <self> 短路排除自身！'
        )
      }
    }
  })

  it('5. 内置技能与雷达文档合规：SKILL.md frontmatter 及 README 章节完整', () => {
    const skillPath = path.join(ROOT, 'skills', 'doc-atlas', 'SKILL.md')
    assert.equal(existsSync(skillPath), true, '缺少 skills/doc-atlas/SKILL.md')

    const rawSkill = readFileSync(skillPath, 'utf8')
    const fmMatch = rawSkill.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    assert.ok(fmMatch, 'SKILL.md 顶部必须包含 YAML frontmatter')
    assert.match(fmMatch[1]!, /^name:\s*doc-atlas\s*$/m)
    assert.ok(rawSkill.includes('atlas_index_source') && rawSkill.includes('atlas_commit_graph'))

    const readme = readText('README.md')
    assert.ok(readme.includes('## Model Experience'), 'README.md 需包含 Model Experience 章节以通过雷达精选审核')
    assert.ok(readme.includes('## Known Limitations'), 'README.md 需包含 Known Limitations 章节以通过雷达精选审核')
  })

  it('6. 严格皮肤变量白名单门禁：零硬编码色值且所有 --ds* 变量必须真实存在于宿主', () => {
    const clientDir = path.join(ROOT, 'src', 'client')
    const files = readdirSync(clientDir).filter((f) => /\.(tsx?|css)$/.test(f))
    assert.ok(files.length > 0)

    for (const file of files) {
      const content = readFileSync(path.join(clientDir, file), 'utf8')
      const hexMatches = content.match(/#[0-9a-fA-F]{3,8}\b/g)
      const rgbMatches = content.match(/\b(?:rgba?|hsla?)\s*\(/g)
      assert.equal(
        hexMatches,
        null,
        `src/client/${file} 发现硬编码十六进制色值 (${hexMatches?.join(', ')})`
      )
      assert.equal(
        rgbMatches,
        null,
        `src/client/${file} 发现硬编码 rgb/hsl 颜色函数 (${rgbMatches?.join(', ')})`
      )

      const customProps = content.match(/--ds[a-z0-9-]*/g) ?? []
      for (const token of customProps) {
        assert.equal(
          ALLOWED_DSH_CSS_TOKENS.has(token),
          true,
          `src/client/${file} 使用了未在真实 DSH 宿主验证通过的虚构 CSS 变量 "${token}"`
        )
      }
    }
  })

  it('7. 构建产物纯度门禁：校验 __ModuleLoader__ 闭包、零 Node 内置泄漏与零跨插件值引用', (t) => {
    const hostBundle = path.join(ROOT, 'lib', 'host.js')
    const clientBundle = path.join(ROOT, 'lib', 'client.js')

    if (!existsSync(hostBundle) || !existsSync(clientBundle)) {
      t.skip('尚未生成 lib/ 构建产物，跳过产物纯度检查')
      return
    }

    const clientCode = readFileSync(clientBundle, 'utf8')

    assert.ok(
      clientCode.startsWith('window.__ModuleLoader__.load({') &&
        clientCode.includes(`id: ${JSON.stringify(pkg.name)}`),
      'lib/client.js 必须由 window.__ModuleLoader__.load 包裹且 id 严格等于包名'
    )
    assert.ok(
      clientCode.trimEnd().endsWith('});') && clientCode.includes('return module.exports;'),
      'lib/client.js 尾部必须闭合工厂并返回 module.exports'
    )
    assert.equal(
      /\bnode:[a-z0-9_/]+/i.test(clientCode),
      false,
      'lib/client.js 严禁混入 node:* 协议内置模块'
    )
    assert.equal(
      /\brequire\(\s*["'](?:fs|path|crypto|child_process|os|net|http|url)["']\s*\)/.test(clientCode),
      false,
      'lib/client.js 严禁混入裸 Node 内置模块 require'
    )
    assert.equal(
      /\bprocess\.env\b/.test(clientCode),
      false,
      'lib/client.js 严禁残留未静态替换的 process.env'
    )
    assert.equal(
      clientCode.includes('dsh-better-sidebar'),
      false,
      'lib/client.js 严禁残留 dsh-better-sidebar 运行时模块导入（应全部擦除为纯类型）'
    )
  })
})
