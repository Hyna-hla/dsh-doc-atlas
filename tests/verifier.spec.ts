// tests/verifier.spec.ts — Comprehensive deterministic tests for indexing, 5-stage gates, sandbox & layout
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import {
  assertObjectJsonSchema,
  assertSupportedJsonSchema,
  validateJsonSchemaValue,
  type ToolDefinition,
  type ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import {
  collectAtlasSourceFiles,
  computeAtlasLayout,
  traceCausalChain,
} from '../src/client/layout.ts'
import {
  buildBrokenAnchorsPrompt,
  buildNodesFollowupPrompt,
  renderAtlasMarkdownBrief,
  renderAtlasMermaid,
  renderStandaloneAtlasHtml,
} from '../src/client/markdown-export.ts'
import {
  AtlasOpenRegistry,
  inspectAndHealArtifact,
  projectSessionNamespacePath,
  registerAtlasRoutes,
  registerDocAtlasTools,
  resolveSafeWorkspacePath,
  resolveSessionWorkspaceRoot,
} from '../src/host/index.ts'
import { indexSourceDocument } from '../src/host/indexer.ts'
import { discoverBundledSkills, resolvePackagedSkillsDir } from '../src/host/plugin-skills.ts'
import { verifyAtlasGraph, type AtlasGraphInput } from '../src/host/verifier.ts'

const SAMPLE_CONTRACT = [
  '# 技术委托开发合同（节选）',
  '',
  '第一条 交付周期与验收',
  '乙方应于 2026 年 12 月 20 日前提交全部可编译源码及',
  '配套自动化部署手册，经「初验合格」后进入试运行。',
  '甲方自收到交付物之日起 15 个工作日内完成验收；逾期未提出书面异议视为「终验付款」条件达成。',
  '',
  '第二条 违约金与赔付不对等条款',
  '若乙方延迟交付超过 5 个自然日，每逾期一日按合同总额的 3% 支付违约金，累计上限为合同总额的 30%。',
  '甲方延期支付进度款超过 30 日的，双方另行友好协商解决，甲方不承担逾期利息。',
  '',
  '第三条 知识产权归属',
  '项目全量定制代码的著作权自尾款结清之日起归甲方独占所有，乙方保留通用底层工具库署名权。',
].join('\n')

function deepFreeze<T extends object>(obj: T): T {
  Object.freeze(obj)
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val as object)
    }
  }
  return obj
}

describe('dsh-doc-atlas 切片索引、五重反幻觉与去 AI 腔门禁', () => {
  it('1. CRLF 与 LF 换行符应产出完全一致的 docSha256 与 4 位切片指纹', () => {
    const lfIndexed = indexSourceDocument(SAMPLE_CONTRACT)
    const crlfIndexed = indexSourceDocument(SAMPLE_CONTRACT.replace(/\n/g, '\r\n'))

    assert.equal(crlfIndexed.totalLines, 13)
    assert.equal(crlfIndexed.docSha256, lfIndexed.docSha256)
    assert.equal(crlfIndexed.chunks.length, 4)
    assert.deepEqual(
      crlfIndexed.chunks.map((c) => c.chunkFp),
      lfIndexed.chunks.map((c) => c.chunkFp)
    )
    assert.match(lfIndexed.chunks[1]!.chunkFp, /^[0-9a-f]{4}$/)
  })

  it('2. 正常逐字锚定、跨段异源双锚点与平实人话应一次性通过并自动对齐权威 chunkFp', () => {
    const indexed = indexSourceDocument(SAMPLE_CONTRACT)
    const input: AtlasGraphInput = {
      title: '技术开发合同核心风险拆解',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_delivery',
          label: '12月20日源码交付死线',
          category: 'requirement',
          evidenceType: 'explicit',
          summary: '乙方须在 12 月 20 日前交齐源码与部署手册，甲方默示验收期为 15 个工作日。',
          anchors: [
            {
              chunkFp: '0000', // 即使模型误填指纹，核验通过后也应被规范化回填为真实切片指纹
              startLine: 4,
              endLine: 5,
              exactQuote: '乙方应于 2026 年 12 月 20 日前提交全部可编译源码及配套自动化部署手册',
            },
          ],
        },
        {
          id: 'n_penalty_gap',
          label: '违约赔付严重单边失衡',
          category: 'risk',
          evidenceType: 'derived',
          summary: '乙方迟交超 5 天最高赔合同额 30%；甲方拖欠进度款超 30 天却免除一切逾期利息。',
          anchors: [
            {
              chunkFp: indexed.chunks[2]!.chunkFp,
              startLine: 9,
              endLine: 9,
              exactQuote: '每逾期一日按合同总额的 3% 支付违约金，累计上限为合同总额的 30%。',
            },
            {
              chunkFp: indexed.chunks[2]!.chunkFp,
              startLine: 10,
              endLine: 10,
              exactQuote: '双方另行友好协商解决，甲方不承担逾期利息。',
            },
          ],
        },
      ],
      edges: [
        {
          from: 'n_delivery',
          to: 'n_penalty_gap',
          relation: '逾期超5天触发',
        },
      ],
    }

    const res = verifyAtlasGraph(SAMPLE_CONTRACT, input)
    assert.equal(res.ok, true)
    if (res.ok) {
      assert.equal(res.docSha256, indexed.docSha256)
      assert.equal(res.normalizedGraph.nodes[0]!.anchors[0]!.chunkFp, indexed.chunks[1]!.chunkFp)
    }
  })

  it('3. 面对冻结入参（Object.freeze）且跨两行的引文被误报为单行偏移时，应精确吸附到紧致跨行区间', () => {
    const frozenInput = deepFreeze<AtlasGraphInput>({
      title: '交付物跨行引文吸附核对',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_crossline',
          label: '源码与手册须同步初验',
          category: 'core',
          evidenceType: 'explicit',
          summary: '源码与自动化部署手册必须一并提交并通过初验合格，才可进入试运行阶段。',
          anchors: [
            {
              chunkFp: 'ffff',
              startLine: 3, // 真实跨第 4-5 两行，此处故意报成单行 L3-L3
              endLine: 3,
              exactQuote: '提交全部可编译源码及配套自动化部署手册',
            },
          ],
        },
      ],
      edges: [],
    })

    const res = verifyAtlasGraph(SAMPLE_CONTRACT, frozenInput)
    assert.equal(res.ok, true)
    if (res.ok) {
      assert.equal(res.normalizedGraph.nodes[0]!.anchors[0]!.startLine, 4)
      assert.equal(res.normalizedGraph.nodes[0]!.anchors[0]!.endLine, 5)
      // 原始冻结对象未被改动
      assert.equal(frozenInput.nodes[0]!.anchors[0]!.startLine, 3)
    }
  })

  it('4. 偷懒申报超宽全文行区间（>25行）时应触发 SPAN_TOO_WIDE 拦截', () => {
    const fortyLineDoc = Array.from({ length: 40 }, (_, i) =>
      i === 19 ? '关键违约条款：乙方逾期超过十日甲方有权单方解除合同。' : `第 ${i + 1} 行常规背景说明文本。`
    ).join('\n')

    const input: AtlasGraphInput = {
      title: '长合同全文通配拦截测试',
      sourceFile: 'docs/long.md',
      nodes: [
        {
          id: 'n_wide',
          label: '逾期十日单方解除权',
          category: 'risk',
          evidenceType: 'explicit',
          summary: '乙方逾期超过 10 日时，甲方可直接行使合同单方解除权。',
          anchors: [
            {
              chunkFp: '1234',
              startLine: 1,
              endLine: 35,
              exactQuote: '乙方逾期超过十日甲方有权单方解除合同',
            },
          ],
        },
      ],
      edges: [],
    }

    const res = verifyAtlasGraph(fortyLineDoc, input)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.errors[0]?.code, 'SPAN_TOO_WIDE')
    }
  })

  it('5. 模型意译篡改原文时应触发 QUOTE_NOT_FOUND_IN_SOURCE 并附带编号真实原文回喂', () => {
    const input: AtlasGraphInput = {
      title: '违约条款幻觉拦截核验',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_fake',
          label: '甲方逾期按日万五赔付',
          category: 'risk',
          evidenceType: 'explicit',
          summary: '甲方一旦拖欠款项超过三十天，必须按日万分之五支付滞纳金。',
          anchors: [
            {
              chunkFp: '0000',
              startLine: 9,
              endLine: 10,
              exactQuote: '甲方延期付款超过30日需按日万分之五支付滞纳金',
            },
          ],
        },
      ],
      edges: [],
    }

    const res = verifyAtlasGraph(SAMPLE_CONTRACT, input)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.errors[0]?.code, 'QUOTE_NOT_FOUND_IN_SOURCE')
      assert.ok(res.errors[0]?.actualSourceExcerpt?.includes('L010:'))
      assert.ok(res.errors[0]?.actualSourceExcerpt?.includes('甲方不承担逾期利息'))
    }
  })

  it('6. 应拦截悬空边（DANGLING_EDGE）、自环边（SELF_LOOP_EDGE）与未完成占位符（PLACEHOLDER_TEXT）', () => {
    const input: AtlasGraphInput = {
      title: '合同拓扑与占位符校验',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_todo',
          label: '待补充',
          category: 'core',
          evidenceType: 'explicit',
          summary: '这是一段符合字数下限要求的正常诊断摘要文本内容。',
          anchors: [
            {
              chunkFp: '1111',
              startLine: 13,
              endLine: 13,
              exactQuote: '项目全量定制代码的著作权自尾款结清之日起归甲方独占所有',
            },
          ],
        },
      ],
      edges: [
        { from: 'n_todo', to: 'ghost_node', relation: '前置依赖' },
        { from: 'n_todo', to: 'n_todo', relation: '自我循环' },
      ],
    }

    const res = verifyAtlasGraph(SAMPLE_CONTRACT, input)
    assert.equal(res.ok, false)
    if (!res.ok) {
      const codes = new Set(res.errors.map((e) => e.code))
      assert.ok(codes.has('DANGLING_EDGE'))
      assert.ok(codes.has('SELF_LOOP_EDGE'))
      assert.ok(codes.has('PLACEHOLDER_TEXT'))
    }
  })

  it('7. derived 节点仅单锚点或把同一锚点复制两遍充数时应精准拦截', () => {
    const duplicateDerived: AtlasGraphInput = {
      title: '跨段推导克隆锚点防作弊',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_dup',
          label: '著作权与尾款绑定死锁',
          category: 'risk',
          evidenceType: 'derived',
          summary: '著作权转移以尾款结清为前提，但甲方延期付款又无利息约束。',
          anchors: [
            {
              chunkFp: 'aaaa',
              startLine: 13,
              endLine: 13,
              exactQuote: '项目全量定制代码的著作权自尾款结清之日起归甲方独占所有',
            },
            {
              chunkFp: 'aaaa',
              startLine: 13,
              endLine: 13,
              exactQuote: '项目全量定制代码的著作权自尾款结清之日起归甲方独占所有。',
            },
          ],
        },
      ],
      edges: [],
    }

    const res = verifyAtlasGraph(SAMPLE_CONTRACT, duplicateDerived)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.ok(res.errors.some((e) => e.code === 'DUPLICATE_DERIVED_ANCHORS'))
    }
  })

  it('8. 去 AI 腔门禁必须能穿透中文逗号拦截「不是 A，而是 B」与「不仅 A，更 B」句式', () => {
    const input: AtlasGraphInput = {
      title: '岗位职责真实负担拆解',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_not_a_but_b',
          label: '交付义务定义偏差',
          category: 'core',
          evidenceType: 'explicit',
          // 不含任何黑话，纯测带中文逗号的「不是……，而是……」句式
          summary: '这不是一项单纯的代码编写任务，而是需要连带承担部署手册与试运行保障的完整交付。',
          anchors: [
            {
              chunkFp: '1111',
              startLine: 4,
              endLine: 5,
              exactQuote: '乙方应于 2026 年 12 月 20 日前提交全部可编译源码及配套自动化部署手册',
            },
          ],
        },
        {
          id: 'n_not_only',
          label: '违约罚则双重挤压',
          category: 'risk',
          evidenceType: 'explicit',
          // 不含任何黑话，纯测带中文逗号的「不仅……，更……」句式
          summary: '该条款不仅严格限定了五天宽限期，更设定了高达合同总额百分之三十的赔偿上限。',
          anchors: [
            {
              chunkFp: '2222',
              startLine: 9,
              endLine: 9,
              exactQuote: '每逾期一日按合同总额的 3% 支付违约金，累计上限为合同总额的 30%。',
            },
          ],
        },
      ],
      edges: [{ from: 'n_not_a_but_b', to: 'n_not_only', relation: '全方位赋能' }],
    }

    const res = verifyAtlasGraph(SAMPLE_CONTRACT, input)
    assert.equal(res.ok, false)
    if (!res.ok) {
      const smellOwners = new Set(
        res.errors.filter((e) => e.code === 'AI_SMELL_DETECTED').map((e) => e.nodeId)
      )
      assert.ok(smellOwners.has('n_not_a_but_b'), '应拦截带逗号的「不是…，而是…」')
      assert.ok(smellOwners.has('n_not_only'), '应拦截带逗号的「不仅…，更…」')
      assert.ok(smellOwners.has('n_not_a_but_b->n_not_only'), '应拦截无原文依据的黑话')
    }
  })

  it('9. 豁免机制：原文自带黑话及原文专有引号术语不应被误杀', () => {
    const res = verifyAtlasGraph(SAMPLE_CONTRACT, {
      title: '验收节点专有术语引用核验',
      sourceFile: 'docs/contract.md',
      nodes: [
        {
          id: 'n_terms',
          label: '两阶段验收节点衔接',
          category: 'requirement',
          evidenceType: 'explicit',
          // 「初验合格」与「终验付款」均真实存在于 SAMPLE_CONTRACT 原文第 5-6 行
          summary: '交付物须先通过「初验合格」进入试运行，满 15 个工作日无书面异议即触发「终验付款」。',
          anchors: [
            {
              chunkFp: '5555',
              startLine: 5,
              endLine: 6,
              exactQuote: '经「初验合格」后进入试运行。甲方自收到交付物之日起 15 个工作日内完成验收',
            },
          ],
        },
      ],
      edges: [],
    })

    assert.equal(res.ok, true)
  })

  it('10. 会话工作区动态解析、沙箱越界/软链接拦截与工具端到端落盘 (.dshatlas)', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'atlas-workspace-'))
    const outsideRoot = await mkdtemp(path.join(os.tmpdir(), 'atlas-outside-'))

    try {
      const secretFile = path.join(outsideRoot, 'secret.txt')
      await writeFile(secretFile, 'TOP_SECRET_OUTSIDE_WORKSPACE', 'utf8')
      const contractPath = path.join(tmpRoot, 'contract.md')
      await writeFile(contractPath, SAMPLE_CONTRACT, 'utf8')

      // 10.1 验证 .. 路径穿越拦截
      await assert.rejects(
        () => resolveSafeWorkspacePath(tmpRoot, '../atlas-outside/secret.txt', 'read'),
        /路径越界拦截/
      )

      // 10.2 验证符号链接逃逸拦截（若当前系统权限允许创建文件软链接）
      const linkPath = path.join(tmpRoot, 'evil-link.md')
      let symlinkCreated = false
      try {
        await symlink(secretFile, linkPath, 'file')
        symlinkCreated = true
      } catch {
        // Windows 未开启开发者模式时可能无 symlink 权限，跳过软链分支
      }
      if (symlinkCreated) {
        await assert.rejects(
          () => resolveSafeWorkspacePath(tmpRoot, 'evil-link.md', 'read'),
          /路径越界拦截/
        )
      }

      // 10.3 验证从 exec.agent.session + workingDirectory 动态解析会话目录（而非 process.cwd()）
      const fakeCtx = {
        get: (key: string) =>
          key === 'workingDirectory' ? { get: () => tmpRoot } : undefined,
        tools: {
          registered: new Map<string, ToolDefinition>(),
          register(def: ToolDefinition) {
            this.registered.set(def.name, def)
            return () => {
              this.registered.delete(def.name)
            }
          },
        },
      }
      const fakeExec = {
        agent: { session: { header: { cwd: outsideRoot } } },
        signal: new AbortController().signal,
      } as unknown as ToolRunContext

      assert.equal(resolveSessionWorkspaceRoot(fakeCtx as unknown as Context, fakeExec, {}), tmpRoot)

      // 10.4 端到端运行 atlas_index_source -> atlas_commit_graph 生成 .dshatlas
      registerDocAtlasTools(fakeCtx as unknown as Context)
      const indexTool = fakeCtx.tools.registered.get('atlas_index_source')!
      const commitTool = fakeCtx.tools.registered.get('atlas_commit_graph')!

      assert.equal(indexTool.isConcurrencySafe?.({ sourceFile: 'contract.md' }), true)

      const indexOut = (await indexTool.execute({ sourceFile: 'contract.md' }, fakeExec)) as {
        chunkCount: number
        chunks: Array<{ chunkFp: string }>
      }
      assert.equal(indexOut.chunkCount, 4)

      const commitOut = (await commitTool.execute(
        {
          title: '委托开发合同关键风险图谱',
          sourceFile: 'contract.md',
          nodes: [
            {
              id: 'n1',
              label: '尾款结清才移交著作权',
              category: 'core',
              evidenceType: 'explicit',
              summary: '全量定制代码著作权自尾款结清之日起才归甲方独占，乙方保留底层库署名权。',
              anchors: [
                {
                  chunkFp: indexOut.chunks[3]!.chunkFp,
                  startLine: 13,
                  endLine: 13,
                  exactQuote: '项目全量定制代码的著作权自尾款结清之日起归甲方独占所有',
                },
              ],
            },
          ],
          edges: [],
        },
        fakeExec
      )) as { status: string; artifactPath: string }

      assert.equal(commitOut.status, 'COMMITTED')
      assert.equal(commitOut.artifactPath, '.dsh-atlas/contract.dshatlas')

      const savedArtifact = JSON.parse(
        await readFile(path.join(tmpRoot, commitOut.artifactPath), 'utf8')
      ) as { docSha256: string; nodes: unknown[] }
      assert.equal(savedArtifact.docSha256.length, 64)
      assert.equal(savedArtifact.nodes.length, 1)
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
      await rm(outsideRoot, { recursive: true, force: true })
    }
  })

  it('11. 内置技能发现器与防环污染拓扑布局计算应稳定可靠', () => {
    const skillsDir = resolvePackagedSkillsDir()
    assert.ok(skillsDir, '应能解析包内 skills 目录')
    const skills = discoverBundledSkills(skillsDir!)
    assert.equal(skills.length, 1)
    assert.equal(skills[0]?.name, 'doc-atlas')

    // 含环拓扑 A -> B -> A 且 B -> C，验证节点坐标合法无 NaN
    const layout = computeAtlasLayout(
      [
        {
          id: 'a',
          label: '起点A',
          category: 'requirement',
          evidenceType: 'explicit',
          summary: '测试节点摘要长度满足要求。',
          anchors: [],
        },
        {
          id: 'b',
          label: '环节点B',
          category: 'core',
          evidenceType: 'explicit',
          summary: '测试节点摘要长度满足要求。',
          anchors: [],
        },
        {
          id: 'c',
          label: '下游节点C',
          category: 'risk',
          evidenceType: 'explicit',
          summary: '测试节点摘要长度满足要求。',
          anchors: [],
        },
      ],
      [
        { from: 'a', to: 'b', relation: '触发' },
        { from: 'b', to: 'a', relation: '反馈' },
        { from: 'b', to: 'c', relation: '传导风险' },
      ]
    )
    assert.equal(layout.positioned.size, 3)
    for (const pos of layout.positioned.values()) {
      assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y))
    }

    // 验证多跳上下游因果追踪与 Markdown 简报导出
    const trace = traceCausalChain('b', [
      { from: 'root', to: 'b', relation: '前置' },
      { from: 'b', to: 'mid', relation: '触发' },
      { from: 'mid', to: 'leaf', relation: '放大风险' },
    ])
    assert.equal(trace.upstreamIds.has('root'), true)
    assert.equal(trace.downstreamIds.has('mid'), true)
    assert.equal(trace.downstreamIds.has('leaf'), true)

    const md = renderAtlasMarkdownBrief({
      title: '测试简报导出',
      sourceFile: 'docs/spec.md',
      docSha256: 'abcdef1234567890',
      generatedAt: '2026-12-05T00:00:00.000Z',
      nodes: [
        {
          id: 'n1',
          label: '核心结论节点',
          category: 'risk',
          evidenceType: 'explicit',
          summary: '乙方逾期交付需承担百分之三十违约赔偿上限。',
          anchors: [{ chunkFp: '1a2b', startLine: 8, endLine: 9, exactQuote: '累计上限为合同总额的 30%' }],
        },
      ],
      edges: [],
    })
    assert.ok(md.includes('## 风险红线 (Risk)'))
    assert.ok(md.includes('`docs/spec.md:L8-L9`'))
  })

  it('12. 跨插件兼容：支持 Markdown 粗体/反引号原文匹配、二进制文件拦截与 Schema 合规校验', async () => {
    const mdFormattedDoc = [
      '# 架构约束说明',
      '系统必须通过 **幂等令牌** 与 `realpath` 双重校验，严禁越权写入宿主机目录。',
    ].join('\n')

    // 模型摘录时去除了 Markdown 的 ** 与 ` 符号，仍应精确通过逐字核验
    const mdVerdict = verifyAtlasGraph(mdFormattedDoc, {
      title: '架构安全边界核验',
      sourceFile: 'arch.md',
      nodes: [
        {
          id: 'n_md',
          label: '幂等与真实路径双重门禁',
          category: 'requirement',
          evidenceType: 'explicit',
          summary: '写入操作必须同时通过幂等令牌与 realpath 真实路径校验，杜绝越权写盘。',
          anchors: [
            {
              chunkFp: '0000',
              startLine: 2,
              endLine: 2,
              exactQuote: '系统必须通过幂等令牌与 realpath 双重校验，严禁越权写入宿主机目录',
            },
          ],
        },
      ],
      edges: [],
    })
    assert.equal(mdVerdict.ok, true)

    // 验证 WSL UNC 与 ds-harness-remote 远端镜像 POSIX 路径投影
    const wslProjected = projectSessionNamespacePath(
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
      '/home/dev/repo/docs/jd.md',
      'win32'
    )
    assert.equal(wslProjected, '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo\\docs\\jd.md')

    const mirrorTmp = await mkdtemp(path.join(os.tmpdir(), 'atlas-mirror-'))
    try {
      const fakeMirrorRoot = path.join(mirrorTmp, '.dsh', 'remote-workspaces', 'prod-box', 'app')
      await writeFile(
        path.join(mirrorTmp, 'bin.dat'),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a])
      )
      await import('node:fs/promises').then((fs) => fs.mkdir(fakeMirrorRoot, { recursive: true }))
      await writeFile(
        path.join(fakeMirrorRoot, '.dsh-remote-meta.json'),
        JSON.stringify({ remotePath: '/srv/app' }),
        'utf8'
      )

      const remoteProjected = projectSessionNamespacePath(
        fakeMirrorRoot,
        '/srv/app/docs/api.md',
        'win32'
      )
      assert.equal(remoteProjected, path.win32.resolve(fakeMirrorRoot, 'docs\\api.md'))
      // 镜像外的远端系统路径严禁被错误映射进本地镜像目录
      assert.equal(projectSessionNamespacePath(fakeMirrorRoot, '/etc/passwd', 'win32'), '/etc/passwd')
    } finally {
      await rm(mirrorTmp, { recursive: true, force: true })
    }
  })

  it('13. 跨插件兼容：ctx.fs 沙箱读写代理、逆序重复挂载幂等防撞与 dsh-Go 移动端卡片协议', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'atlas-fs-compat-'))
    try {
      await writeFile(path.join(tmpDir, 'jd.md'), SAMPLE_CONTRACT, 'utf8')
      await writeFile(path.join(tmpDir, 'binary.md'), 'hello\u0000world', 'utf8')

      const observedReads: string[] = []
      const observedWrites: string[] = []

      const rootState = {}
      const fakeToolsMap = new Map<string, ToolDefinition>()
      const fakeCtx = {
        root: rootState,
        get: (key: string) => {
          if (key === 'workingDirectory') return { get: () => tmpDir }
          if (key === 'fs') {
            return {
              resolve: async (p: string) => ({ abs: p }),
              readText: async (target: { abs: string }) => {
                observedReads.push(target.abs)
                return readFile(target.abs, 'utf8')
              },
              writeText: async (target: { abs: string }, content: string) => {
                observedWrites.push(target.abs)
                await writeFile(target.abs, content, 'utf8')
                return {}
              },
            }
          }
          return undefined
        },
        tools: {
          get: (name: string) => fakeToolsMap.get(name),
          register(def: ToolDefinition) {
            if (fakeToolsMap.has(def.name)) {
              throw new Error(`duplicate tool registration: ${def.name}`)
            }
            fakeToolsMap.set(def.name, def)
            return () => {
              fakeToolsMap.delete(def.name)
            }
          },
        },
      }

      // 第一次挂载成功；模拟聚合包逆序第二次挂载时应幂等退让，绝不抛 duplicate 异常
      const disposeFirst = registerDocAtlasTools(fakeCtx as unknown as Context)
      const disposeDuplicate = registerDocAtlasTools(fakeCtx as unknown as Context)
      disposeDuplicate()
      assert.equal(fakeToolsMap.size, 3)

      const indexTool = fakeToolsMap.get('atlas_index_source')!
      const commitTool = fakeToolsMap.get('atlas_commit_graph')!
      const syncTool = fakeToolsMap.get('atlas_sync_drift')!

      // 用 @deepseek-ai/dsh-tools 官方 JSON Schema 校验器核验全部 3 个工具的参数与输出 Schema 100% 合规（兼容 Code Mode）
      assertObjectJsonSchema(indexTool.parameters)
      assertSupportedJsonSchema(indexTool.output.schema)
      assertObjectJsonSchema(commitTool.parameters)
      assertSupportedJsonSchema(commitTool.output.schema)
      assertObjectJsonSchema(syncTool.parameters)
      assertSupportedJsonSchema(syncTool.output.schema)

      const fakeExec = {
        agent: { session: { header: { cwd: tmpDir } } },
        signal: new AbortController().signal,
      } as unknown as ToolRunContext

      // 二进制 NUL 文件应被干净拦截
      await assert.rejects(
        () => indexTool.execute({ sourceFile: 'binary.md' }, fakeExec),
        /二进制 NUL/
      )

      const idxVal = await indexTool.execute({ sourceFile: 'jd.md' }, fakeExec)
      assert.equal(validateJsonSchemaValue(indexTool.output.schema, idxVal).length, 0)
      assert.equal(observedReads.length, 2) // binary.md + jd.md 均经由 ctx.fs 读取

      const idxMeta = indexTool.output.presentationMeta?.({ sourceFile: 'jd.md' }, idxVal as never) as Record<
        string,
        unknown
      >
      assert.ok(idxMeta?.['dsh-go/view'], 'presentationMeta 应包含 dsh-Go 移动端原生视图树')
      assert.ok(Buffer.byteLength(JSON.stringify(idxMeta), 'utf8') < 7680)

      const commitVal = await commitTool.execute(
        {
          title: '跨插件沙箱写盘协同验证',
          sourceFile: 'jd.md',
          nodes: [
            {
              id: 'n1',
              label: '15个工作日默示验收',
              category: 'requirement',
              evidenceType: 'explicit',
              summary: '甲方收到交付物 15 个工作日内未提书面异议即视为终验付款条件达成。',
              anchors: [
                {
                  chunkFp: '0000',
                  startLine: 6,
                  endLine: 6,
                  exactQuote: '甲方自收到交付物之日起 15 个工作日内完成验收',
                },
              ],
            },
          ],
          edges: [],
        },
        fakeExec
      )
      assert.equal(validateJsonSchemaValue(commitTool.output.schema, commitVal).length, 0)
      assert.equal(observedWrites.length, 1, '产物落盘应经由 ctx.fs.writeText 触发 fs/observed 生态事件')

      const commitMeta = commitTool.output.presentationMeta?.(
        { title: '跨插件沙箱写盘协同验证' } as never,
        commitVal as never
      ) as Record<string, unknown>
      assert.ok(commitMeta?.['dsh-go/view'])

      disposeFirst()
      assert.equal(fakeToolsMap.size, 0)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('14. 跨文件多源核验：支持 Spec vs Code 跨文件 conflict 节点并强制异源双锚点门禁', () => {
    const specDoc = [
      '# 计费网关规格书',
      '1. 单笔退款重试上限严格限制为 3 次，超过 3 次必须转入人工死信队列。',
      '2. 退款请求超时时间固定为 2000ms。',
    ].join('\n')

    const codeDoc = [
      'export interface RefundConfig {',
      '  timeoutMs: number',
      '}',
      'export async function runRefundJob() {',
      '  const MAX_REFUND_RETRIES = 10 // 临时调大重试次数',
      '  return MAX_REFUND_RETRIES',
      '}',
    ].join('\n')

    // 14.1 conflict 节点若仅给 1 个锚点，必须被 INSUFFICIENT_DERIVED_ANCHORS 拦截
    const singleAnchorConflict = verifyAtlasGraph(
      { 'docs/spec.md': specDoc, 'src/refund.ts': codeDoc },
      {
        title: '退款规格与代码实现一致性审计',
        sourceFile: 'docs/spec.md',
        nodes: [
          {
            id: 'c_retry',
            label: '重试上限代码违背规格',
            category: 'conflict',
            evidenceType: 'explicit',
            summary: '规格书限定重试上限为 3 次，但 refund.ts 硬编码放大到了 10 次。',
            anchors: [
              {
                file: 'src/refund.ts',
                chunkFp: '0000',
                startLine: 5,
                endLine: 5,
                exactQuote: 'const MAX_REFUND_RETRIES = 10',
              },
            ],
          },
        ],
        edges: [],
      }
    )
    assert.equal(singleAnchorConflict.ok, false)
    if (!singleAnchorConflict.ok) {
      assert.ok(singleAnchorConflict.errors.some((e) => e.code === 'INSUFFICIENT_DERIVED_ANCHORS'))
    }

    // 14.2 同时给出 docs/spec.md 与 src/refund.ts 两处逐字锚点时，核验通过并生成多文件 sourceHashes
    const validCrossFile = verifyAtlasGraph(
      { 'docs/spec.md': specDoc, 'src/refund.ts': codeDoc },
      {
        title: '退款网关规格与实现偏差图谱',
        sourceFile: 'docs/spec.md',
        nodes: [
          {
            id: 'e_entry',
            label: '退款异步任务入口',
            category: 'entry',
            evidenceType: 'explicit',
            summary: '由 runRefundJob 启动单笔退款执行流程并读取本地重试配置常量。',
            anchors: [
              {
                file: 'src/refund.ts',
                chunkFp: '0000',
                startLine: 4,
                endLine: 4,
                exactQuote: 'export async function runRefundJob()',
              },
            ],
          },
          {
            id: 'c_retry',
            label: '重试次数违背3次红线',
            category: 'conflict',
            evidenceType: 'derived',
            summary: '规格书要求最多重试 3 次转死信队列，但代码 MAX_REFUND_RETRIES 设为了 10 次。',
            anchors: [
              {
                file: 'docs/spec.md',
                chunkFp: '0000',
                startLine: 2,
                endLine: 2,
                exactQuote: '单笔退款重试上限严格限制为 3 次，超过 3 次必须转入人工死信队列',
              },
              {
                file: 'src/refund.ts',
                chunkFp: '0000',
                startLine: 5,
                endLine: 5,
                exactQuote: 'const MAX_REFUND_RETRIES = 10',
              },
            ],
          },
        ],
        edges: [{ from: 'e_entry', to: 'c_retry', relation: '读取超标常量' }],
      }
    )

    assert.equal(validCrossFile.ok, true)
    if (validCrossFile.ok) {
      assert.equal(Object.keys(validCrossFile.sourceHashes).length, 2)
      assert.equal(collectAtlasSourceFiles(validCrossFile.normalizedGraph).length, 2)
    }
  })

  it('15. 零 Token 行号漂移自愈（atlas_sync_drift）：代码前插 15 行自动重吸附，改写引文精准报 BROKEN', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'atlas-drift-heal-'))
    try {
      const initialCode = [
        'export function verifyToken(raw: string) {',
        '  if (!raw.startsWith("Bearer ")) throw new Error("Missing prefix")',
        '  const ttlSeconds = 3600',
        '  return { raw, ttlSeconds }',
        '}',
      ].join('\n')

      await writeFile(path.join(tmpDir, 'auth.ts'), initialCode, 'utf8')

      const fakeTools = new Map<string, ToolDefinition>()
      const fakeCtx = {
        root: {},
        get: (key: string) => (key === 'workingDirectory' ? { get: () => tmpDir } : undefined),
        tools: {
          get: (n: string) => fakeTools.get(n),
          register(def: ToolDefinition) {
            fakeTools.set(def.name, def)
            return () => fakeTools.delete(def.name)
          },
        },
      }
      const fakeExec = {
        agent: { session: { id: 'sess-1', header: { cwd: tmpDir } } },
        signal: new AbortController().signal,
      } as unknown as ToolRunContext

      registerDocAtlasTools(fakeCtx as unknown as Context)
      const commitTool = fakeTools.get('atlas_commit_graph')!
      const syncTool = fakeTools.get('atlas_sync_drift')!

      const committed = (await commitTool.execute(
        {
          title: '鉴权令牌校验链路图谱',
          sourceFile: 'auth.ts',
          nodes: [
            {
              id: 'n_ttl',
              label: '令牌固定1小时有效期',
              category: 'core',
              evidenceType: 'explicit',
              summary: 'verifyToken 校验前缀后固定赋予令牌 3600 秒存活时间且无滑动续期。',
              anchors: [
                {
                  chunkFp: '0000',
                  startLine: 3,
                  endLine: 3,
                  exactQuote: 'const ttlSeconds = 3600',
                },
              ],
            },
          ],
          edges: [],
        },
        fakeExec
      )) as { status: string; artifactPath: string }
      assert.equal(committed.status, 'COMMITTED')

      // 场景 A：在 auth.ts 顶部插入 15 行注释/导入，原第 3 行平移至第 18 行
      const prefixLines = Array.from({ length: 15 }, (_, i) => `// header comment line ${i + 1}`)
      await writeFile(path.join(tmpDir, 'auth.ts'), [...prefixLines, initialCode].join('\n'), 'utf8')

      // 先测试只读检测（autoHeal: false）
      const dryCheck = await inspectAndHealArtifact(
        committed.artifactPath,
        JSON.parse(await readFile(path.join(tmpDir, committed.artifactPath), 'utf8')),
        async (rel) => readFile(path.join(tmpDir, rel), 'utf8'),
        { autoHeal: false }
      )
      assert.equal(dryCheck.report.overallStatus, 'DRIFT_DETECTED')
      assert.equal(dryCheck.report.shiftedAnchors, 1)

      // Three adjacent copies contain two overlapping two-line quotes.
      const probe = async (text: string, startLine: number, endLine: number) => {
        const sample = JSON.parse(await readFile(path.join(tmpDir, committed.artifactPath), 'utf8'))
        Object.assign(sample.nodes[0].anchors[0], { exactQuote: 'alpha alpha', startLine, endLine })
        return inspectAndHealArtifact(committed.artifactPath, sample, async () => text)
      }
      for (const [start, end] of [[1, 3], [4, 4]] as const) {
        const result = await probe('alpha\nalpha\nalpha\nend', start, end)
        assert.equal(result.report.brokenAnchors[0]?.reason, 'AMBIGUOUS_MULTIPLE_MATCHES')
        assert.equal(result.healedArtifact, null)
      }
      const sameLine = await probe('alpha alpha alpha\nend', 2, 2)
      assert.equal(sameLine.healedArtifact?.nodes[0]?.anchors[0]?.startLine, 1)

      // 执行 atlas_sync_drift 零 Token 自动校准写回
      const syncOut = (await syncTool.execute({}, fakeExec)) as {
        scannedCount: number
        healedCount: number
        needsModelUpdateCount: number
        reports: Array<{ overallStatus: string; shiftedAnchors: number }>
      }
      assert.equal(validateJsonSchemaValue(syncTool.output.schema, syncOut).length, 0)
      assert.equal(syncOut.scannedCount, 1)
      assert.equal(syncOut.healedCount, 1)
      assert.equal(syncOut.needsModelUpdateCount, 0)
      assert.equal(syncOut.reports[0]?.overallStatus, 'AUTO_HEALED')

      const healedJson = JSON.parse(
        await readFile(path.join(tmpDir, committed.artifactPath), 'utf8')
      ) as { nodes: Array<{ anchors: Array<{ startLine: number; endLine: number }> }> }
      assert.equal(healedJson.nodes[0]?.anchors[0]?.startLine, 18)
      assert.equal(healedJson.nodes[0]?.anchors[0]?.endLine, 18)

      // 场景 B：直接把源码中的 3600 改为 7200，原引文彻底失效 -> 报告 NEEDS_MODEL_UPDATE
      await writeFile(
        path.join(tmpDir, 'auth.ts'),
        [...prefixLines, initialCode.replace('3600', '7200')].join('\n'),
        'utf8'
      )
      const brokenOut = (await syncTool.execute({}, fakeExec)) as {
        needsModelUpdateCount: number
        reports: Array<{ overallStatus: string; brokenAnchors: Array<{ reason: string }> }>
      }
      assert.equal(brokenOut.needsModelUpdateCount, 1)
      assert.equal(brokenOut.reports[0]?.overallStatus, 'NEEDS_MODEL_UPDATE')
      assert.equal(brokenOut.reports[0]?.brokenAnchors[0]?.reason, 'QUOTE_MODIFIED_OR_DELETED')
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('16. 安全围栏路由（/doc-atlas）与零点击自动弹窗注册表（AtlasOpenRegistry）验证', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'atlas-route-'))
    try {
      await writeFile(
        path.join(tmpDir, 'doc.md'),
        '# 接口说明\n请求超时上限固定为 5000 毫秒，超时立即熔断。',
        'utf8'
      )

      const registry = new AtlasOpenRegistry()
      let registeredHandler:
        | ((req: unknown, res: unknown) => Promise<void> | void)
        | undefined
      let allowAdmission = false

      const fakeWebCtx = {
        inject: () => {},
        get: (key: string) => {
          if (key === 'webServer') {
            return {
              register(route: { handler: (req: unknown, res: unknown) => Promise<void> | void }) {
                registeredHandler = route.handler
                return () => {
                  registeredHandler = undefined
                }
              },
            }
          }
          if (key === 'connection') {
            return {
              requestRejection: () => (allowAdmission ? undefined : (403 as const)),
            }
          }
          if (key === 'workingDirectory') {
            return { get: () => tmpDir }
          }
          return undefined
        },
      }

      registerAtlasRoutes(fakeWebCtx as unknown as Context, registry, { workspaceRoot: tmpDir })
      assert.ok(registeredHandler, '应向 webServer 注册 /doc-atlas 路由处理器')

      const invokeRoute = async (method: string, url: string, bodyObj?: unknown) => {
        let status = 200
        let rawBody = ''
        const bodyText = bodyObj !== undefined ? JSON.stringify(bodyObj) : ''
        const req = {
          method,
          url,
          headers: {},
          async *[Symbol.asyncIterator]() {
            if (bodyText) yield Buffer.from(bodyText, 'utf8')
          },
        }
        const res = {
          headersSent: false,
          writeHead(s: number) {
            status = s
            this.headersSent = true
          },
          end(b?: string) {
            rawBody = b ?? ''
          },
        }
        await registeredHandler!(req, res)
        return { status, json: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null }
      }

      // 16.1 未通过宿主鉴权围栏的请求必须 403 拒绝
      const denied = await invokeRoute('GET', '/doc-atlas/open?sessionId=s1')
      assert.equal(denied.status, 403)

      // 16.2 通过鉴权后，长轮询立即接收 enqueue 推送的自动弹窗事件
      allowAdmission = true
      const pollPromise = invokeRoute('GET', '/doc-atlas/open?sessionId=s1')
      const enqueueResult = registry.enqueue('s1', '.dsh-atlas/doc.dshatlas', '接口超时熔断图谱')
      assert.equal(enqueueResult.delivered, true)
      const pollResp = await pollPromise
      assert.equal(pollResp.status, 200)
      assert.equal(
        ((pollResp.json?.['value'] as { event?: { artifactPath?: string } })?.event)?.artifactPath,
        '.dsh-atlas/doc.dshatlas'
      )

      // 16.3 Hub list 空目录应返回空数组
      const listResp = await invokeRoute('POST', '/doc-atlas/api', {
        action: 'list',
        sessionId: 's1',
      })
      assert.equal(listResp.status, 200)
      assert.deepEqual((listResp.json?.['value'] as { items?: unknown[] })?.items, [])

      registry.dispose()
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('17. 多格式无损导出（离线单文件交互 HTML / Mermaid）与双向回填对话 Prompt 生成', () => {
    const artifact = {
      title: '跨模块鉴权与计费冲突图谱',
      sourceFile: 'docs/spec.md',
      docSha256: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      generatedAt: '2026-12-05T00:00:00.000Z',
      nodes: [
        {
          id: 'n_entry',
          label: '网关鉴权中间件入口',
          category: 'entry' as const,
          evidenceType: 'explicit' as const,
          summary: '拦截所有外部支付请求并解析 Bearer 会话令牌。',
          anchors: [
            {
              file: 'src/gateway.ts',
              chunkFp: 'a1b2',
              startLine: 12,
              endLine: 14,
              exactQuote: 'export function authMiddleware(req, res)',
            },
          ],
        },
        {
          id: 'n_conflict',
          label: '超时阈值前后端矛盾',
          category: 'conflict' as const,
          evidenceType: 'derived' as const,
          summary: '规格书规定支付网关超时 2 秒，但 gateway.ts 实际写死为 15 秒。',
          anchors: [
            {
              file: 'docs/spec.md',
              chunkFp: 'c3d4',
              startLine: 8,
              endLine: 8,
              exactQuote: '支付网关超时严格设为 2000ms',
            },
            {
              file: 'src/gateway.ts',
              chunkFp: 'e5f6',
              startLine: 29,
              endLine: 29,
              exactQuote: 'const GATEWAY_TIMEOUT_MS = 15000',
            },
          ],
        },
      ],
      edges: [{ from: 'n_entry', to: 'n_conflict', relation: '沿用错误超时' }],
    }

    const mermaid = renderAtlasMermaid(artifact)
    assert.match(mermaid, /^flowchart LR/m)
    assert.ok(mermaid.includes(':::conflict'))
    assert.ok(mermaid.includes('-->|"沿用错误超时"|'))

    const html = renderStandaloneAtlasHtml(artifact)
    assert.ok(html.startsWith('<!DOCTYPE html>'))
    assert.ok(html.includes('color-scheme: light dark'))
    assert.equal(/<script[^>]+src=/i.test(html), false, '离线 HTML 严禁依赖外部 CDN 脚本')
    assert.ok(html.includes('网关鉴权中间件入口'))

    const fixPrompt = buildNodesFollowupPrompt(
      artifact,
      [artifact.nodes[1]!],
      'fix',
      'zh',
      '.dsh-atlas/spec.dshatlas'
    )
    assert.ok(fixPrompt.includes('@docs/spec.md'))
    assert.ok(fixPrompt.includes('@src/gateway.ts'))
    assert.ok(fixPrompt.includes('atlas_sync_drift'))

    const brokenPrompt = buildBrokenAnchorsPrompt(
      {
        artifactPath: '.dsh-atlas/spec.dshatlas',
        title: artifact.title,
        overallStatus: 'NEEDS_MODEL_UPDATE',
        totalAnchors: 2,
        syncedAnchors: 1,
        shiftedAnchors: 0,
        brokenAnchors: [
          {
            nodeId: 'n_conflict',
            nodeLabel: '超时阈值前后端矛盾',
            file: 'src/gateway.ts',
            oldStartLine: 29,
            oldEndLine: 29,
            exactQuote: 'const GATEWAY_TIMEOUT_MS = 15000',
            reason: 'QUOTE_MODIFIED_OR_DELETED',
          },
        ],
      },
      'zh'
    )
    assert.ok(brokenPrompt.includes('@.dsh-atlas/spec.dshatlas'))
    assert.ok(brokenPrompt.includes('@src/gateway.ts'))
  })
})
