// src/host/verifier.ts — Multi-file deterministic grounding & anti-AI-smell verification engine
import {
  AUTO_SNAP_WINDOW_LINES,
  MAX_ANCHOR_LINE_SPAN,
  MIN_NORMALIZED_QUOTE_CHARS,
  type AtlasGraphInput,
  type SourceAnchor,
  type VerificationFailure,
} from '../shared/protocol.ts'
import {
  indexSourceDocument,
  normalizeForMatch,
  shortFp,
  type IndexedChunk,
  type IndexedDocument,
} from './indexer.ts'
import { lintGraphProse } from './prose-lint.ts'

export type { AtlasGraphInput, SourceAnchor, VerificationFailure } from '../shared/protocol.ts'
export { shortFp } from './indexer.ts'

const BANNED_PLACEHOLDERS = /^(todo|tbd|n\/a|wip|\.{2,}|待补充|待定|略|示例节点|占位|测试节点)$/i

interface NormalizedLineRange {
  normText: string
  /** Maps each character index in `normText` back to its exact 1-based source line number. */
  charToLine: number[]
}

export function buildNormalizedRange(
  lines: readonly string[],
  startLine: number,
  endLine: number
): NormalizedLineRange {
  let normText = ''
  const charToLine: number[] = []

  for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
    const rawLine = lines[lineNo - 1] ?? ''
    for (const ch of rawLine) {
      const normCh = normalizeForMatch(ch)
      if (normCh.length > 0) {
        for (let k = 0; k < normCh.length; k++) {
          normText += normCh[k]
          charToLine.push(lineNo)
        }
      }
    }
  }

  return { normText, charToLine }
}

export function formatNumberedExcerpt(
  lines: readonly string[],
  startLine: number,
  endLine: number,
  maxChars = 340
): string {
  const formatted: string[] = []
  for (let ln = startLine; ln <= endLine; ln++) {
    formatted.push(`L${String(ln).padStart(3, '0')}: ${lines[ln - 1] ?? ''}`)
  }
  const joined = formatted.join('\n')
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars)}…`
}

export function resolveCanonicalChunkFp(
  chunks: readonly IndexedChunk[],
  lines: readonly string[],
  startLine: number,
  endLine: number
): string {
  let bestChunk: IndexedChunk | undefined
  let bestOverlap = 0

  for (const chunk of chunks) {
    const overlapStart = Math.max(chunk.startLine, startLine)
    const overlapEnd = Math.min(chunk.endLine, endLine)
    const overlap = overlapEnd - overlapStart + 1
    if (overlap > bestOverlap) {
      bestOverlap = overlap
      bestChunk = chunk
    }
  }

  if (bestChunk !== undefined) {
    return bestChunk.chunkFp
  }
  return shortFp(lines.slice(startLine - 1, endLine).join('\n'))
}

export function normalizeRelFileKey(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

export type VerifyResult =
  | {
      ok: true
      docSha256: string
      sourceHashes: Record<string, string>
      normalizedGraph: AtlasGraphInput
    }
  | { ok: false; errors: VerificationFailure[] }

/**
 * Verify an `AtlasGraphInput` against either a single raw source string (backward-compatible)
 * or a map of `{ [relFilePath]: rawSourceContent }` for multi-file architecture & spec-vs-code atlases.
 */
export function verifyAtlasGraph(
  sourceContentOrMap: string | Readonly<Record<string, string>>,
  readonlyInput: AtlasGraphInput
): VerifyResult {
  // Deep-clone before mutation: @deepseek-ai/dsh-tools freezes tool `args` recursively.
  const input: AtlasGraphInput = structuredClone(readonlyInput)
  const primaryFile = normalizeRelFileKey(input.sourceFile)
  input.sourceFile = primaryFile

  const indexedByFile = new Map<string, IndexedDocument & { lines: string[] }>()
  if (typeof sourceContentOrMap === 'string') {
    const idx = indexSourceDocument(sourceContentOrMap)
    indexedByFile.set(primaryFile, { ...idx, lines: idx.normalizedContent.split('\n') })
  } else {
    for (const [k, raw] of Object.entries(sourceContentOrMap)) {
      const normKey = normalizeRelFileKey(k)
      const idx = indexSourceDocument(raw)
      indexedByFile.set(normKey, { ...idx, lines: idx.normalizedContent.split('\n') })
    }
  }

  const primaryDoc = indexedByFile.get(primaryFile)
  if (!primaryDoc) {
    return {
      ok: false,
      errors: [
        {
          nodeId: 'graph.sourceFile',
          code: 'MISSING_SOURCE_FILE',
          message: `未加载主源文档 "${primaryFile}" 的原文内容。`,
        },
      ],
    }
  }

  const errors: VerificationFailure[] = []

  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    return {
      ok: false,
      errors: [
        {
          nodeId: 'graph.nodes',
          code: 'EMPTY_GRAPH',
          message: '图谱至少需要包含 1 个有效诊断节点（nodes 不能为空数组）。',
        },
      ],
    }
  }

  // Gate 1: Unique node IDs & edge topology integrity (no dangling endpoints, no self-loops)
  const nodeIdSet = new Set<string>()
  for (const node of input.nodes) {
    const trimmedId = node.id.trim()
    node.id = trimmedId
    if (trimmedId.length === 0 || nodeIdSet.has(trimmedId)) {
      errors.push({
        nodeId: trimmedId || '(empty)',
        code: 'DUPLICATE_NODE_ID',
        message: `节点 ID "${trimmedId}" 重复或为空，每个节点必须具备唯一短 ID。`,
      })
    }
    nodeIdSet.add(trimmedId)
  }

  for (const edge of input.edges) {
    edge.from = edge.from.trim()
    edge.to = edge.to.trim()
    edge.relation = edge.relation.trim()

    if (!nodeIdSet.has(edge.from) || !nodeIdSet.has(edge.to)) {
      errors.push({
        nodeId: `${edge.from}->${edge.to}`,
        code: 'DANGLING_EDGE',
        message: `连线引用了不存在的节点 ID（from="${edge.from}", to="${edge.to}"）。`,
      })
      continue
    }
    if (edge.from === edge.to) {
      errors.push({
        nodeId: `${edge.from}->${edge.to}`,
        code: 'SELF_LOOP_EDGE',
        message: `禁止节点连向自身的自环连线（"${edge.from}" -> "${edge.to}"），请改为真实上下游节点关系或移除该边。`,
      })
    }
    if (BANNED_PLACEHOLDERS.test(edge.relation)) {
      errors.push({
        nodeId: `${edge.from}->${edge.to}`,
        code: 'PLACEHOLDER_TEXT',
        message: `连线 "${edge.from}->${edge.to}" 的 relation 含有未完成占位文本。`,
      })
    }
  }

  if (BANNED_PLACEHOLDERS.test(input.title.trim())) {
    errors.push({
      nodeId: 'graph.title',
      code: 'PLACEHOLDER_TEXT',
      message: '图谱标题含有未完成的占位文本，请填写真实分析主题。',
    })
  }
  input.title = input.title.trim()

  for (const node of input.nodes) {
    node.label = node.label.trim()
    node.summary = node.summary.trim()

    // Gate 2: Placeholder check
    if (BANNED_PLACEHOLDERS.test(node.label) || BANNED_PLACEHOLDERS.test(node.summary)) {
      errors.push({
        nodeId: node.id,
        code: 'PLACEHOLDER_TEXT',
        message: `节点 "${node.id}" 含有未完成的占位文本（如 TODO / 待补充），请填写真实诊断结论或删除该节点。`,
      })
      continue
    }

    // `conflict` category inherently represents a multi-clause / cross-file contradiction -> enforce >= 2 anchors
    const requiresMultiAnchor = node.evidenceType === 'derived' || node.category === 'conflict'
    if (node.category === 'conflict') {
      node.evidenceType = 'derived'
    }
    const minAnchors = requiresMultiAnchor ? 2 : 1

    if (!Array.isArray(node.anchors) || node.anchors.length < minAnchors) {
      errors.push({
        nodeId: node.id,
        code: 'INSUFFICIENT_DERIVED_ANCHORS',
        message: requiresMultiAnchor
          ? `节点 "${node.id}" 属于跨处推导/冲突节点（${node.category}），至少需要绑定 2 处不同位置或不同文件的原文锚点支撑。`
          : `节点 "${node.id}" 缺少原文锚点（anchors）。`,
      })
      continue
    }

    let validAnchorsOnNode = 0

    // Gate 4: Per-file line-bounds check, wildcard-span guard, verbatim quote match & tight Auto-Snap
    for (const anchor of node.anchors) {
      anchor.exactQuote = anchor.exactQuote.trim()
      const targetFile =
        anchor.file && anchor.file.trim().length > 0
          ? normalizeRelFileKey(anchor.file)
          : primaryFile

      // Omit redundant `anchor.file` when identical to `primaryFile` to keep JSON compact
      if (targetFile === primaryFile) {
        delete anchor.file
      } else {
        anchor.file = targetFile
      }

      const targetDoc = indexedByFile.get(targetFile)
      if (!targetDoc) {
        errors.push({
          nodeId: node.id,
          code: 'MISSING_SOURCE_FILE',
          message: `锚点引用的源文档 "${targetFile}" 不存在或未加载，请核对工作区相对路径。`,
        })
        continue
      }

      const { lines, chunks } = targetDoc

      if (
        !Number.isInteger(anchor.startLine) ||
        !Number.isInteger(anchor.endLine) ||
        anchor.startLine < 1 ||
        anchor.endLine > lines.length ||
        anchor.startLine > anchor.endLine
      ) {
        errors.push({
          nodeId: node.id,
          code: 'LINE_OUT_OF_RANGE',
          message: `文件 "${targetFile}" 的锚点行号 L${anchor.startLine}-L${anchor.endLine} 超出有效范围（共 ${lines.length} 行）。`,
        })
        continue
      }

      if (anchor.endLine - anchor.startLine + 1 > MAX_ANCHOR_LINE_SPAN) {
        errors.push({
          nodeId: node.id,
          code: 'SPAN_TOO_WIDE',
          message: `文件 "${targetFile}" 锚点跨度 L${anchor.startLine}-L${anchor.endLine} 过大（单锚点上限 ${MAX_ANCHOR_LINE_SPAN} 行），请定位到具体段落或函数行号。`,
        })
        continue
      }

      const normQuote = normalizeForMatch(anchor.exactQuote)
      if (normQuote.length < MIN_NORMALIZED_QUOTE_CHARS) {
        errors.push({
          nodeId: node.id,
          code: 'QUOTE_TOO_SHORT',
          message: `锚点 exactQuote 过短（去标点空白后需不少于 ${MIN_NORMALIZED_QUOTE_CHARS} 个有效字符），请逐字截取完整关键语句或代码行。`,
        })
        continue
      }

      const exactRange = buildNormalizedRange(lines, anchor.startLine, anchor.endLine)
      let matchIdx = exactRange.normText.indexOf(normQuote)
      let activeMap = exactRange.charToLine

      if (matchIdx === -1) {
        const winStart = Math.max(1, anchor.startLine - AUTO_SNAP_WINDOW_LINES)
        const winEnd = Math.min(lines.length, anchor.endLine + AUTO_SNAP_WINDOW_LINES)
        const windowRange = buildNormalizedRange(lines, winStart, winEnd)
        matchIdx = windowRange.normText.indexOf(normQuote)
        activeMap = windowRange.charToLine
      }

      if (matchIdx !== -1) {
        const tightStart = activeMap[matchIdx]!
        const tightEnd = activeMap[matchIdx + normQuote.length - 1]!
        anchor.startLine = tightStart
        anchor.endLine = tightEnd
        anchor.chunkFp = resolveCanonicalChunkFp(chunks, lines, tightStart, tightEnd)
        validAnchorsOnNode += 1
      } else {
        const winStart = Math.max(1, anchor.startLine - AUTO_SNAP_WINDOW_LINES)
        const winEnd = Math.min(lines.length, anchor.endLine + AUTO_SNAP_WINDOW_LINES)
        errors.push({
          nodeId: node.id,
          code: 'QUOTE_NOT_FOUND_IN_SOURCE',
          message: `在 "${targetFile}" 的 L${anchor.startLine}-L${anchor.endLine}（及上下 ${AUTO_SNAP_WINDOW_LINES} 行窗口）内未找到逐字引文 "${anchor.exactQuote}"。严禁意译或改写，请对照下方真实行号逐字截取：`,
          actualSourceExcerpt: `[${targetFile}]\n${formatNumberedExcerpt(lines, winStart, winEnd)}`,
        })
      }
    }

    // Gate 3b: Ensure `derived` / `conflict` nodes cite genuinely distinct locations or quotes
    if (requiresMultiAnchor && validAnchorsOnNode >= 2) {
      const distinctLocations = new Set(
        node.anchors.map((a) => `${a.file ?? primaryFile}:${a.startLine}:${a.endLine}`)
      )
      const distinctFilePlusQuote = new Set(
        node.anchors.map((a) => `${a.file ?? primaryFile}::${normalizeForMatch(a.exactQuote)}`)
      )
      if (distinctLocations.size < 2 || distinctFilePlusQuote.size < 2) {
        errors.push({
          nodeId: node.id,
          code: 'DUPLICATE_DERIVED_ANCHORS',
          message: `节点 "${node.id}"（${node.category} / derived）提供的多个锚点指向同一文件的同一处原句。请绑定至少 2 处不同位置或跨文件的真实引文证据。`,
        })
      }
    }
  }

  // Gate 5: Combine all referenced documents' normalized text for buzzword & term exemptions
  const combinedSourceCorpus = Array.from(indexedByFile.values())
    .map((d) => d.normalizedContent)
    .join('\n\n')
  errors.push(...lintGraphProse(combinedSourceCorpus, input))

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  const sourceHashes: Record<string, string> = {}
  sourceHashes[primaryFile] = primaryDoc.docSha256
  for (const node of input.nodes) {
    for (const anchor of node.anchors) {
      const f = anchor.file ?? primaryFile
      const doc = indexedByFile.get(f)
      if (doc) {
        sourceHashes[f] = doc.docSha256
      }
    }
  }

  return {
    ok: true,
    docSha256: primaryDoc.docSha256,
    sourceHashes,
    normalizedGraph: input,
  }
}
