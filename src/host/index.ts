// src/host/index.ts — Host Half entry: 3 deterministic tools + multi-file gates + zero-token drift heal + auto-open hub
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  ATLAS_DOT_EXT,
  DEFAULT_ARTIFACT_DIR,
  type ArtifactDriftReport,
  type AtlasArtifact,
  type AtlasGraphInput,
} from '../shared/protocol.ts'
import { inspectAndHealArtifact, listWorkspaceAtlasRelPaths } from './drift.ts'
import { withDshGoCard } from './dsh-go-card.ts'
import { AtlasOpenRegistry, registerAtlasRoutes } from './hub-route.ts'
import { indexSourceDocument } from './indexer.ts'
import { registerPackagedSkills } from './plugin-skills.ts'
import {
  projectSessionNamespacePath,
  readWorkspaceTextFile,
  resolveSafeWorkspacePath,
  writeWorkspaceTextFile,
} from './session-fs.ts'
import { normalizeRelFileKey, verifyAtlasGraph } from './verifier.ts'

export { inspectAndHealArtifact } from './drift.ts'
export { AtlasOpenRegistry, registerAtlasRoutes } from './hub-route.ts'
export { projectSessionNamespacePath, resolveSafeWorkspacePath } from './session-fs.ts'

export const name = 'dsh-doc-atlas'
export const inject: readonly string[] = []

const HOST_TOOLS_MOUNTED = Symbol.for('dsh-doc-atlas.host.tools.mounted')

export interface DocAtlasHostConfig {
  workspaceRoot?: string
  artifactDir?: string
}

interface WorkingDirectoryServiceFace {
  get(session: unknown): string | undefined
}

export function resolveSessionWorkspaceRoot(
  ctx: Context,
  exec: Pick<ToolRunContext, 'agent'>,
  config: DocAtlasHostConfig
): string {
  if (config.workspaceRoot && config.workspaceRoot.trim().length > 0) {
    return config.workspaceRoot
  }

  const session = exec.agent?.session as { header?: { cwd?: string } } | undefined
  if (session) {
    const wdService = (ctx.get as (key: string) => unknown)('workingDirectory') as
      | WorkingDirectoryServiceFace
      | undefined
    const committed = wdService?.get(session)
    if (committed && committed.trim().length > 0) {
      return committed
    }
    const headerCwd = session.header?.cwd
    if (headerCwd && headerCwd.trim().length > 0) {
      return headerCwd
    }
  }

  return process.cwd()
}

export function buildArtifactRelPath(
  artifactDir: string,
  sourceRelPath: string,
  customOutputFile?: string
): string {
  if (customOutputFile && customOutputFile.trim().length > 0) {
    const cleaned = customOutputFile
      .trim()
      .replace(/\\/g, '/')
      .replace(/\.(?:dshatlas|atlas\.json|atlas|json)$/i, '')
    return `${cleaned}${ATLAS_DOT_EXT}`
  }

  const baseName = path.basename(sourceRelPath, path.extname(sourceRelPath))
  const safeSlug =
    baseName.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '') || 'document'
  return path.posix.join(artifactDir.replace(/\\/g, '/'), `${safeSlug}${ATLAS_DOT_EXT}`)
}

export function registerDocAtlasTools(
  ctx: Context,
  config: DocAtlasHostConfig = {},
  openRegistry?: AtlasOpenRegistry
): () => void {
  const rootCarrier = ((ctx as unknown as { root?: object }).root ?? ctx) as Record<symbol, boolean>
  const existingTool =
    typeof ctx.tools.get === 'function' ? ctx.tools.get('atlas_index_source') : undefined
  if (rootCarrier[HOST_TOOLS_MOUNTED] === true || existingTool !== undefined) {
    ctx.logger?.warn?.(
      '[dsh-doc-atlas] tools already registered in this host tree; skipping duplicate mount'
    )
    return () => {}
  }
  rootCarrier[HOST_TOOLS_MOUNTED] = true

  const artifactDir = config.artifactDir ?? DEFAULT_ARTIFACT_DIR

  // ============================================================================
  // Tool 1: atlas_index_source — Concurrent-safe document chunk & fingerprint indexer
  // ============================================================================
  const disposeIndex = ctx.tools.register(
    defineTool({
      name: 'atlas_index_source',
      description:
        '读取当前会话工作区内的源码或文档，切分为带 1-based 行号区间与 4 位 SHA-256 指纹的原文坐标池。支持对多份文件并发调用（构建跨文件调用链或「需求 vs 代码」冲突图谱前必须先索引）。',
      timeoutMs: 15_000,
      isConcurrencySafe: () => true,
      parameters: {
        sourceFile: {
          type: 'string',
          required: true,
          description: '工作区内的源文档或代码相对路径（如 src/auth/token.ts、docs/spec.md）',
        },
        maxCharsPerChunk: {
          type: 'integer',
          description: '单个切片最大字符数上限（范围 150-2000，默认 600）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sourceFile: { type: 'string', required: true },
            totalLines: { type: 'integer', required: true },
            docSha256: { type: 'string', required: true },
            chunkCount: { type: 'integer', required: true },
            chunks: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  chunkFp: { type: 'string', required: true },
                  startLine: { type: 'integer', required: true },
                  endLine: { type: 'integer', required: true },
                  text: { type: 'string', required: true },
                },
              },
            },
          },
        },
        presentationMeta: (_args, value) =>
          withDshGoCard(
            {
              sourceFile: value.sourceFile,
              totalLines: value.totalLines,
              chunkCount: value.chunkCount,
              docFp: value.docSha256.slice(0, 8),
            },
            () => ({
              type: 'stack',
              title: `原文坐标池 · ${value.sourceFile}`,
              children: [
                {
                  type: 'row',
                  children: [
                    { type: 'metric', label: '总行数', value: String(value.totalLines) },
                    { type: 'metric', label: '指纹切片', value: String(value.chunkCount) },
                    { type: 'metric', label: 'SHA-256', value: value.docSha256.slice(0, 8) },
                  ],
                },
              ],
            })
          ),
        render: (_args, value) => {
          const header = [
            `[ATLAS_INDEX_OK] 文件: ${value.sourceFile} | 总行数: ${value.totalLines} | 切片数: ${value.chunkCount} | 文档指纹: ${value.docSha256.slice(0, 12)}`,
            `请从坐标池逐字截取 exactQuote（跨文件建图时可在 SourceAnchor.file 指定文件名），调用 atlas_commit_graph 提交 .dshatlas 图谱：`,
            '---',
          ].join('\n')

          const body = value.chunks
            .map(
              (c) =>
                `[L${String(c.startLine).padStart(3, '0')}-L${String(c.endLine).padStart(3, '0')} | fp:${c.chunkFp}]\n${c.text}`
            )
            .join('\n\n')

          return [{ type: 'text', text: `${header}\n${body}` }]
        },
      },
      presentCall: (args) => ({
        card: 'generic',
        kind: 'read',
        title: `建立原文锚点切片池 · ${args.sourceFile}`,
        locations: [{ path: args.sourceFile }],
      }),
      presentResult: (args, result) => {
        if (result.isError) return undefined
        const meta = result.meta as
          | { sourceFile?: string; totalLines?: number; chunkCount?: number; docFp?: string }
          | undefined
        if (!meta?.chunkCount) return undefined
        return {
          card: 'generic',
          title: `已建立切片池 · ${meta.sourceFile ?? args.sourceFile}（${meta.totalLines} 行 / ${meta.chunkCount} 切片）`,
          content: [
            {
              type: 'text',
              text: `源文档 SHA-256 前缀 \`${meta.docFp}\`，共切分 ${meta.chunkCount} 个带指纹原文块。`,
            },
          ],
        }
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const workspaceRoot = resolveSessionWorkspaceRoot(ctx, exec, config)
        const { abs, rel } = await resolveSafeWorkspacePath(workspaceRoot, args.sourceFile, 'read')
        const maxChars = Math.min(2000, Math.max(150, args.maxCharsPerChunk ?? 600))
        const rawContent = await readWorkspaceTextFile(ctx, abs, workspaceRoot, exec.signal)
        const indexed = indexSourceDocument(rawContent, maxChars)

        return {
          sourceFile: rel,
          totalLines: indexed.totalLines,
          docSha256: indexed.docSha256,
          chunkCount: indexed.chunks.length,
          chunks: indexed.chunks,
        }
      },
    })
  )

  // ============================================================================
  // Tool 2: atlas_commit_graph — Multi-file 5-gate verification + auto-open push
  // ============================================================================
  const disposeCommit = ctx.tools.register(
    defineTool({
      name: 'atlas_commit_graph',
      description:
        '提交单文件或跨文件交互诊断图谱并执行五重确定性门禁（拓扑/自环核验、占位符拦截、derived/conflict 跨处异源双锚点去重、逐字引文精确行吸附、去 AI 腔扫描）。通过后落盘 .dshatlas 并在侧边栏自动弹出交互视图。',
      timeoutMs: 25_000,
      parameters: {
        title: {
          type: 'string',
          required: true,
          description: '图谱总标题（4-40 字，直白点明架构/合同/对比对象与定性，严禁套话）',
        },
        sourceFile: {
          type: 'string',
          required: true,
          description: '主源文档工作区相对路径（单文件图谱的源文件，或跨文件图谱的主入口/主规格书）',
        },
        outputFile: {
          type: 'string',
          description: '可选，自定义输出的 .dshatlas 相对路径；默认写入 .dsh-atlas/<主文件名>.dshatlas',
        },
        nodes: {
          type: 'array',
          required: true,
          description: '图谱节点列表（建议控制在 5 至 18 个高价值节点）',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true, description: '节点唯一短 ID，如 entry_1、conflict_1' },
              label: {
                type: 'string',
                required: true,
                description: '3-20 字精炼标题，直接点明模块/条款与定性，禁用公文腔',
              },
              category: {
                type: 'string',
                required: true,
                enum: ['entry', 'core', 'risk', 'conflict', 'requirement', 'dependency'],
                description:
                  'entry(入口/触发源) | core(核心逻辑/结论) | requirement(规格/硬门槛) | dependency(外部依赖) | risk(单点风险/负债) | conflict(跨文件或前后条款冲突，强制 >=2 处锚点)',
              },
              evidenceType: {
                type: 'string',
                required: true,
                enum: ['explicit', 'derived'],
                description: 'explicit(单处直述，>=1 个锚点) | derived(跨处推导/对比，强制 >=2 个不同锚点)',
              },
              summary: {
                type: 'string',
                required: true,
                description: '12-96 字具体诊断结论，保留函数名、硬数值与触发后果，禁用「不是…而是…」「赋能」等模具',
              },
              anchors: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    file: {
                      type: 'string',
                      description: '可选，跨文件建图时该锚点所属的工作区相对路径；省略则默认使用顶层 sourceFile',
                    },
                    chunkFp: { type: 'string', required: true, description: '切片 4 位指纹，如 9f3a' },
                    startLine: { type: 'integer', required: true, description: '1-based 起始行号' },
                    endLine: { type: 'integer', required: true, description: '1-based 结束行号' },
                    exactQuote: {
                      type: 'string',
                      required: true,
                      description: '必须从对应源文件逐字原样截取的连续语句或代码（去标点不少于 8 字符）',
                    },
                  },
                },
              },
            },
          },
        },
        edges: {
          type: 'array',
          required: true,
          description: '有向因果或调用连线列表（无连线时传 []，禁止自环边）',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              from: { type: 'string', required: true, description: '起点节点 ID' },
              to: { type: 'string', required: true, description: '终点节点 ID（不得等于起点）' },
              relation: {
                type: 'string',
                required: true,
                description: '2-14 字强动词短语，如「无锁并发覆盖」「违背规格上限」「超时触发」',
              },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: {
              type: 'string',
              required: true,
              enum: ['COMMITTED', 'VERIFICATION_FAILED'],
            },
            artifactPath: { type: 'string', required: true },
            docSha256: { type: 'string', required: true },
            fileCount: { type: 'integer', required: true },
            nodeCount: { type: 'integer', required: true },
            edgeCount: { type: 'integer', required: true },
            autoOpened: { type: 'boolean', required: true },
            errors: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  nodeId: { type: 'string', required: true },
                  code: { type: 'string', required: true },
                  message: { type: 'string', required: true },
                  actualSourceExcerpt: { type: 'string', required: true },
                },
              },
            },
          },
        },
        presentationMeta: (args, value) =>
          withDshGoCard(
            {
              status: value.status,
              artifactPath: value.artifactPath,
              fileCount: value.fileCount,
              nodeCount: value.nodeCount,
              edgeCount: value.edgeCount,
              autoOpened: value.autoOpened,
              errorCount: value.errors.length,
            },
            () => {
              const safeNodes = Array.isArray(args?.nodes) ? args.nodes : []
              return value.status === 'COMMITTED'
                ? {
                    type: 'stack',
                    title: `${args?.title ?? 'Doc-Atlas'} · 已核验落盘`,
                    children: [
                      {
                        type: 'row',
                        children: [
                          { type: 'metric', label: '覆盖文件', value: String(value.fileCount) },
                          { type: 'metric', label: '诊断节点', value: String(value.nodeCount) },
                          {
                            type: 'metric',
                            label: '风险/冲突',
                            value: String(
                              safeNodes.filter(
                                (n) => n.category === 'risk' || n.category === 'conflict'
                              ).length
                            ),
                          },
                        ],
                      },
                      ...safeNodes.slice(0, 6).map((n) => ({
                        type: 'text' as const,
                        text: `[${n.category.toUpperCase()}] ${n.label}：${n.summary}`,
                        tone: (
                          n.category === 'risk' || n.category === 'conflict' ? 'danger' : 'default'
                        ) as 'danger' | 'default',
                      })),
                      {
                        type: 'text',
                        text: `产物：${value.artifactPath}`,
                        tone: 'muted',
                      },
                    ],
                  }
                : {
                    type: 'stack',
                    title: `门禁拦截 ${value.errors.length} 处问题 · 自愈重写中`,
                    children: value.errors.slice(0, 4).map((err) => ({
                      type: 'text' as const,
                      text: `[${err.code}] ${err.nodeId}: ${err.message}`,
                      tone: 'warning' as const,
                    })),
                  }
            }
          ),
        render: (_args, value) => {
          if (value.status === 'COMMITTED') {
            return [
              {
                type: 'text',
                text: `[ATLAS_COMMITTED] 诊断图谱已通过五重门禁并写入 ${value.artifactPath}（覆盖 ${value.fileCount} 份源文件、${value.nodeCount} 个节点、${value.edgeCount} 条连线${value.autoOpened ? '，已自动推送侧边栏打开' : ''}）。`,
              },
            ]
          }

          const errDetails = value.errors
            .map((e, idx) => {
              const excerptBlock = e.actualSourceExcerpt
                ? `\n   ├─ 邻域真实带行号原文参考：\n   │  ${e.actualSourceExcerpt.replace(/\n/g, '\n   │  ')}`
                : ''
              return `${idx + 1}. [${e.code}] 目标(${e.nodeId}): ${e.message}${excerptBlock}`
            })
            .join('\n')

          return [
            {
              type: 'text',
              text: `[VERIFICATION_FAILED] 共拦截 ${value.errors.length} 处引文幻觉或 AI 腔问题，文件未写盘。请按下方提示原地修正后重新调用 atlas_commit_graph（无原文依据的节点请直接删除）：\n\n${errDetails}`,
            },
          ]
        },
      },
      presentCall: (args) => ({
        card: 'generic',
        kind: 'edit',
        title: `核验并生成交互图谱 · ${args.title}`,
        locations: [{ path: args.sourceFile }],
      }),
      presentResult: (args, result) => {
        if (result.isError) return undefined
        const meta = result.meta as
          | {
              status?: 'COMMITTED' | 'VERIFICATION_FAILED'
              artifactPath?: string
              fileCount?: number
              nodeCount?: number
              edgeCount?: number
              errorCount?: number
            }
          | undefined
        if (!meta?.status) return undefined
        if (meta.status === 'COMMITTED') {
          return {
            card: 'generic',
            title: `图谱核验通过 · ${meta.artifactPath}（${meta.fileCount ?? 1} 文件 / ${meta.nodeCount} 节点 / ${meta.edgeCount} 连线）`,
            content: [
              {
                type: 'text',
                text: `已生成可验证交互图谱 \`${meta.artifactPath}\`（主源文档：\`${args.sourceFile}\`）。支持点击卡片跨文件定位原文、勾选节点反哺对话修改或一键导出独立 HTML。`,
              },
            ],
          }
        }
        return {
          card: 'generic',
          title: `门禁拦截 ${meta.errorCount ?? 0} 处问题 · 正在触发模型自愈重写`,
        }
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const workspaceRoot = resolveSessionWorkspaceRoot(ctx, exec, config)
        const primaryResolved = await resolveSafeWorkspacePath(workspaceRoot, args.sourceFile, 'read')

        // Collect all referenced source files (primary + optional per-anchor `file`)
        const sourceMap: Record<string, string> = {}
        sourceMap[primaryResolved.rel] = await readWorkspaceTextFile(
          ctx,
          primaryResolved.abs,
          workspaceRoot,
          exec.signal
        )

        const extraErrors: Array<{
          nodeId: string
          code: string
          message: string
          actualSourceExcerpt: string
        }> = []

        for (const node of args.nodes) {
          for (const anchor of node.anchors) {
            if (!anchor.file || anchor.file.trim() === '') continue
            const normCandidate = normalizeRelFileKey(anchor.file)
            if (normCandidate in sourceMap) continue
            try {
              const resolvedExtra = await resolveSafeWorkspacePath(workspaceRoot, anchor.file, 'read')
              sourceMap[resolvedExtra.rel] = await readWorkspaceTextFile(
                ctx,
                resolvedExtra.abs,
                workspaceRoot,
                exec.signal
              )
              anchor.file = resolvedExtra.rel
            } catch (err) {
              extraErrors.push({
                nodeId: node.id,
                code: 'MISSING_SOURCE_FILE',
                message: err instanceof Error ? err.message : `无法读取跨文件锚点 "${anchor.file}"`,
                actualSourceExcerpt: '',
              })
            }
          }
        }

        if (extraErrors.length > 0) {
          return {
            status: 'VERIFICATION_FAILED' as const,
            artifactPath: '',
            docSha256: '',
            fileCount: 0,
            nodeCount: 0,
            edgeCount: 0,
            autoOpened: false,
            errors: extraErrors,
          }
        }

        const graphCandidate: AtlasGraphInput = {
          title: args.title,
          sourceFile: primaryResolved.rel,
          nodes: args.nodes as AtlasGraphInput['nodes'],
          edges: args.edges,
        }

        const verdict = verifyAtlasGraph(sourceMap, graphCandidate)

        if (!verdict.ok) {
          return {
            status: 'VERIFICATION_FAILED' as const,
            artifactPath: '',
            docSha256: '',
            fileCount: 0,
            nodeCount: 0,
            edgeCount: 0,
            autoOpened: false,
            errors: verdict.errors.map((err) => ({
              nodeId: err.nodeId,
              code: err.code,
              message: err.message,
              actualSourceExcerpt: err.actualSourceExcerpt ?? '',
            })),
          }
        }

        const targetRel = buildArtifactRelPath(artifactDir, primaryResolved.rel, args.outputFile)
        const outputResolved = await resolveSafeWorkspacePath(workspaceRoot, targetRel, 'write')

        const artifactPayload: AtlasArtifact = {
          ...verdict.normalizedGraph,
          docSha256: verdict.docSha256,
          sourceHashes: verdict.sourceHashes,
          generatedAt: new Date().toISOString(),
        }

        exec.signal.throwIfAborted()
        await writeWorkspaceTextFile(
          ctx,
          outputResolved.abs,
          workspaceRoot,
          `${JSON.stringify(artifactPayload, null, 2)}\n`,
          exec.signal
        )

        const sessionId = (exec.agent?.session as { id?: string } | undefined)?.id ?? ''
        const { delivered: autoOpened } =
          openRegistry && sessionId
            ? openRegistry.enqueue(sessionId, outputResolved.rel, verdict.normalizedGraph.title)
            : { delivered: false }

        return {
          status: 'COMMITTED' as const,
          artifactPath: outputResolved.rel,
          docSha256: verdict.docSha256,
          fileCount: Object.keys(verdict.sourceHashes).length,
          nodeCount: verdict.normalizedGraph.nodes.length,
          edgeCount: verdict.normalizedGraph.edges.length,
          autoOpened,
          errors: [],
        }
      },
    })
  )

  // ============================================================================
  // Tool 3: atlas_sync_drift — Zero-token line re-anchoring & living-doc patrol
  // ============================================================================
  const disposeSync = ctx.tools.register(
    defineTool({
      name: 'atlas_sync_drift',
      description:
        '巡检工作区内一个或全部 .dshatlas 图谱的原文锚点是否因代码/文档增删行发生漂移。默认开启 autoHeal：对仅发生行号平移的引文进行毫秒级「零 Token 自动重吸附校准」并更新哈希；仅把真正被改写或删改的失效节点（BROKEN）列出供局部更新。',
      timeoutMs: 20_000,
      parameters: {
        artifactPath: {
          type: 'string',
          description: '可选，指定单个 .dshatlas 相对路径；省略则自动扫描 .dsh-atlas/ 下全部图谱',
        },
        autoHeal: {
          type: 'boolean',
          description: '是否自动将平移后的精确行号与新哈希写回 .dshatlas 文件（默认 true）',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            scannedCount: { type: 'integer', required: true },
            healedCount: { type: 'integer', required: true },
            needsModelUpdateCount: { type: 'integer', required: true },
            reports: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  artifactPath: { type: 'string', required: true },
                  title: { type: 'string', required: true },
                  overallStatus: {
                    type: 'string',
                    required: true,
                    enum: ['SYNCED', 'AUTO_HEALED', 'DRIFT_DETECTED', 'NEEDS_MODEL_UPDATE'],
                  },
                  totalAnchors: { type: 'integer', required: true },
                  syncedAnchors: { type: 'integer', required: true },
                  shiftedAnchors: { type: 'integer', required: true },
                  brokenAnchors: {
                    type: 'array',
                    required: true,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        nodeId: { type: 'string', required: true },
                        nodeLabel: { type: 'string', required: true },
                        file: { type: 'string', required: true },
                        oldStartLine: { type: 'integer', required: true },
                        oldEndLine: { type: 'integer', required: true },
                        exactQuote: { type: 'string', required: true },
                        reason: { type: 'string', required: true },
                        currentNeighborhoodExcerpt: { type: 'string', required: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        presentationMeta: (_args, value) =>
          withDshGoCard(
            {
              scannedCount: value.scannedCount,
              healedCount: value.healedCount,
              needsModelUpdateCount: value.needsModelUpdateCount,
            },
            () => ({
              type: 'stack',
              title: `图谱漂移巡检 · 扫描 ${value.scannedCount} 份`,
              children: [
                {
                  type: 'row',
                  children: [
                    { type: 'metric', label: '扫描总数', value: String(value.scannedCount) },
                    { type: 'metric', label: '自动校准', value: String(value.healedCount) },
                    {
                      type: 'metric',
                      label: '需模型重审',
                      value: String(value.needsModelUpdateCount),
                    },
                  ],
                },
              ],
            })
          ),
        render: (_args, value) => {
          if (value.scannedCount === 0) {
            return [{ type: 'text', text: '[ATLAS_SYNC_EMPTY] 当前工作区尚未发现任何 .dshatlas 图谱产物。' }]
          }
          const lines = [
            `[ATLAS_SYNC_SUMMARY] 扫描图谱: ${value.scannedCount} | 零Token自动校准: ${value.healedCount} | 需局部重审: ${value.needsModelUpdateCount}`,
          ]
          for (const r of value.reports) {
            lines.push(
              `- ${r.artifactPath} (${r.title}): ${r.overallStatus} [对齐 ${r.syncedAnchors}/${r.totalAnchors}, 平移校准 ${r.shiftedAnchors}, 失效 ${r.brokenAnchors.length}]`
            )
            for (const b of r.brokenAnchors) {
              lines.push(
                `   ⚠ 失效节点 ${b.nodeId} (${b.nodeLabel}) @ ${b.file}:L${b.oldStartLine}-L${b.oldEndLine} [${b.reason}] 原引文: "${b.exactQuote}"`
              )
              if (b.currentNeighborhoodExcerpt) {
                lines.push(`      当前邻域代码/文本:\n      ${b.currentNeighborhoodExcerpt.replace(/\n/g, '\n      ')}`)
              }
            }
          }
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      presentCall: (args) => ({
        card: 'generic',
        kind: 'search',
        title: `巡检并自动校准图谱锚点 · ${args.artifactPath ?? '全工作区'}`,
      }),
      presentResult: (_args, result) => {
        if (result.isError) return undefined
        const meta = result.meta as
          | { scannedCount?: number; healedCount?: number; needsModelUpdateCount?: number }
          | undefined
        if (meta?.scannedCount === undefined) return undefined
        return {
          card: 'generic',
          title: `漂移巡检完成 · 扫描 ${meta.scannedCount} 份（自动校准 ${meta.healedCount ?? 0} 份 / 需更新 ${meta.needsModelUpdateCount ?? 0} 份）`,
        }
      },
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        const workspaceRoot = resolveSessionWorkspaceRoot(ctx, exec, config)
        const autoHeal = args.autoHeal ?? true

        const targetRels =
          args.artifactPath && args.artifactPath.trim() !== ''
            ? [(await resolveSafeWorkspacePath(workspaceRoot, args.artifactPath, 'read')).rel]
            : await listWorkspaceAtlasRelPaths(workspaceRoot, artifactDir)

        const readSafeOrNull = async (relFile: string): Promise<string | null> => {
          try {
            const safe = await resolveSafeWorkspacePath(workspaceRoot, relFile, 'read')
            return await readWorkspaceTextFile(ctx, safe.abs, workspaceRoot, exec.signal)
          } catch {
            return null
          }
        }

        const reports: Array<{
          artifactPath: string
          title: string
          overallStatus: ArtifactDriftReport['overallStatus']
          totalAnchors: number
          syncedAnchors: number
          shiftedAnchors: number
          brokenAnchors: Array<{
            nodeId: string
            nodeLabel: string
            file: string
            oldStartLine: number
            oldEndLine: number
            exactQuote: string
            reason: string
            currentNeighborhoodExcerpt: string
          }>
        }> = []

        let healedCount = 0
        let needsModelUpdateCount = 0

        for (const rel of targetRels) {
          exec.signal.throwIfAborted()
          const raw = await readSafeOrNull(rel)
          if (!raw) continue
          const parsed = JSON.parse(raw) as AtlasArtifact
          const { report, healedArtifact } = await inspectAndHealArtifact(
            rel,
            parsed,
            readSafeOrNull,
            { autoHeal }
          )

          if (healedArtifact && autoHeal) {
            const writeSafe = await resolveSafeWorkspacePath(workspaceRoot, rel, 'write')
            await writeWorkspaceTextFile(
              ctx,
              writeSafe.abs,
              workspaceRoot,
              `${JSON.stringify(healedArtifact, null, 2)}\n`,
              exec.signal
            )
            healedCount += 1
          } else if (report.overallStatus === 'AUTO_HEALED') {
            healedCount += 1
          }

          if (report.overallStatus === 'NEEDS_MODEL_UPDATE') {
            needsModelUpdateCount += 1
          }

          reports.push({
            artifactPath: report.artifactPath,
            title: report.title,
            overallStatus: report.overallStatus,
            totalAnchors: report.totalAnchors,
            syncedAnchors: report.syncedAnchors,
            shiftedAnchors: report.shiftedAnchors,
            brokenAnchors: report.brokenAnchors.map((b) => ({
              nodeId: b.nodeId,
              nodeLabel: b.nodeLabel,
              file: b.file,
              oldStartLine: b.oldStartLine,
              oldEndLine: b.oldEndLine,
              exactQuote: b.exactQuote,
              reason: b.reason,
              currentNeighborhoodExcerpt: b.currentNeighborhoodExcerpt ?? '',
            })),
          })
        }

        return {
          scannedCount: reports.length,
          healedCount,
          needsModelUpdateCount,
          reports,
        }
      },
    })
  )

  return () => {
    delete rootCarrier[HOST_TOOLS_MOUNTED]
    disposeSync()
    disposeCommit()
    disposeIndex()
  }
}

export function apply(ctx: Context, config: DocAtlasHostConfig = {}): void {
  const openRegistry = new AtlasOpenRegistry()
  ctx.effect(() => () => openRegistry.dispose())

  registerPackagedSkills(ctx)

  ctx.inject(['tools'], (scoped) => {
    scoped.effect(() => registerDocAtlasTools(scoped, config, openRegistry))
  })

  ctx.inject(['webServer'], (webScoped) => {
    webScoped.effect(() => registerAtlasRoutes(webScoped, openRegistry, config))
  })
}
