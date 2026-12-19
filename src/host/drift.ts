// src/host/drift.ts — Deterministic zero-token line re-anchoring & drift inspector
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import {
  ATLAS_DOT_EXT,
  type ArtifactDriftReport,
  type AtlasArtifact,
  type BrokenAnchorDetail,
} from '../shared/protocol.ts'
import { indexSourceDocument, normalizeForMatch } from './indexer.ts'
import {
  buildNormalizedRange,
  formatNumberedExcerpt,
  normalizeRelFileKey,
  resolveCanonicalChunkFp,
} from './verifier.ts'

export interface InspectDriftResult {
  report: ArtifactDriftReport
  /** Non-null when `autoHeal` updated shifted line numbers or refreshed hashes cleanly. */
  healedArtifact: AtlasArtifact | null
}

/**
 * Line ranges are the unit of identity. Keep overlapping matches on distinct
 * lines, but collapse repeated words that resolve to the very same range.
 */
function matchingRanges(
  { normText: haystack, charToLine }: ReturnType<typeof buildNormalizedRange>,
  needle: string
): number[] {
  const positions: number[] = []
  if (needle.length === 0) return positions
  let fromIndex = 0
  while (fromIndex <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, fromIndex)
    if (idx === -1) break
    const previous = positions.at(-1)
    if (
      previous === undefined ||
      charToLine[previous] !== charToLine[idx] ||
      charToLine[previous + needle.length - 1] !== charToLine[idx + needle.length - 1]
    ) {
      positions.push(idx)
    }
    fromIndex = idx + 1
  }
  return positions
}

/**
 * Deterministically inspect every `SourceAnchor` in an `AtlasArtifact` against current
 * workspace file contents. When lines shifted due to edits elsewhere in the file,
 * `autoHeal: true` re-snaps `[startLine, endLine]` + `chunkFp` + `sourceHashes` in
 * milliseconds with zero LLM token cost.
 */
export async function inspectAndHealArtifact(
  artifactPath: string,
  readonlyArtifact: AtlasArtifact,
  readSourceByRelPath: (relFile: string) => Promise<string | null>,
  options: { autoHeal?: boolean } = {}
): Promise<InspectDriftResult> {
  const autoHeal = options.autoHeal ?? true
  const working: AtlasArtifact = structuredClone(readonlyArtifact)
  const primaryFile = normalizeRelFileKey(working.sourceFile)
  working.sourceFile = primaryFile

  // Cache indexed live files per relative path
  const docCache = new Map<
    string,
    {
      docSha256: string
      lines: string[]
      chunks: ReturnType<typeof indexSourceDocument>['chunks']
      fullRange: ReturnType<typeof buildNormalizedRange>
    } | null
  >()

  const getIndexedFile = async (relFile: string) => {
    const norm = normalizeRelFileKey(relFile)
    if (docCache.has(norm)) return docCache.get(norm)!
    const raw = await readSourceByRelPath(norm)
    if (raw === null) {
      docCache.set(norm, null)
      return null
    }
    const indexed = indexSourceDocument(raw)
    const lines = indexed.normalizedContent.split('\n')
    const fullRange = buildNormalizedRange(lines, 1, lines.length)
    const entry = {
      docSha256: indexed.docSha256,
      lines,
      chunks: indexed.chunks,
      fullRange,
    }
    docCache.set(norm, entry)
    return entry
  }

  // Ensure primary file is probed
  await getIndexedFile(primaryFile)

  let totalAnchors = 0
  let syncedAnchors = 0
  let shiftedAnchors = 0
  let mutated = false
  const brokenAnchors: BrokenAnchorDetail[] = []

  for (const node of working.nodes) {
    for (const anchor of node.anchors) {
      totalAnchors += 1
      const targetFile =
        anchor.file && anchor.file.trim().length > 0
          ? normalizeRelFileKey(anchor.file)
          : primaryFile
      const liveDoc = await getIndexedFile(targetFile)

      if (!liveDoc) {
        brokenAnchors.push({
          nodeId: node.id,
          nodeLabel: node.label,
          file: targetFile,
          oldStartLine: anchor.startLine,
          oldEndLine: anchor.endLine,
          exactQuote: anchor.exactQuote,
          reason: 'SOURCE_FILE_MISSING',
        })
        continue
      }

      const normQuote = normalizeForMatch(anchor.exactQuote)
      if (normQuote.length === 0) {
        brokenAnchors.push({
          nodeId: node.id,
          nodeLabel: node.label,
          file: targetFile,
          oldStartLine: anchor.startLine,
          oldEndLine: anchor.endLine,
          exactQuote: anchor.exactQuote,
          reason: 'QUOTE_MODIFIED_OR_DELETED',
        })
        continue
      }

      const { lines, chunks, fullRange } = liveDoc

      // 1. Check if the exact declared [startLine, endLine] still matches tightly
      if (anchor.startLine >= 1 && anchor.endLine <= lines.length && anchor.startLine <= anchor.endLine) {
        const currentSpan = buildNormalizedRange(lines, anchor.startLine, anchor.endLine)
        const localMatches = matchingRanges(currentSpan, normQuote)
        if (localMatches.length > 1) {
          brokenAnchors.push({
            nodeId: node.id,
            nodeLabel: node.label,
            file: targetFile,
            oldStartLine: anchor.startLine,
            oldEndLine: anchor.endLine,
            exactQuote: anchor.exactQuote,
            reason: 'AMBIGUOUS_MULTIPLE_MATCHES',
          })
          continue
        }
        const exactIdx = localMatches[0]
        if (exactIdx !== undefined) {
          const tightStart = currentSpan.charToLine[exactIdx]!
          const tightEnd = currentSpan.charToLine[exactIdx + normQuote.length - 1]!
          const freshFp = resolveCanonicalChunkFp(chunks, lines, tightStart, tightEnd)
          if (tightStart === anchor.startLine && tightEnd === anchor.endLine) {
            syncedAnchors += 1
            if (autoHeal && anchor.chunkFp !== freshFp) {
              anchor.chunkFp = freshFp
              mutated = true
            }
            continue
          }
          // Shrunk within existing span -> counts as shifted/tightened
          shiftedAnchors += 1
          if (autoHeal) {
            anchor.startLine = tightStart
            anchor.endLine = tightEnd
            anchor.chunkFp = freshFp
            mutated = true
          }
          continue
        }
      }

      // 2. Quote moved outside declared lines -> search full document for unambiguous re-anchor
      const allMatches = matchingRanges(fullRange, normQuote)
      if (allMatches.length === 0) {
        const excerptStart = Math.max(1, Math.min(lines.length, anchor.startLine - 3))
        const excerptEnd = Math.max(excerptStart, Math.min(lines.length, anchor.endLine + 3))
        brokenAnchors.push({
          nodeId: node.id,
          nodeLabel: node.label,
          file: targetFile,
          oldStartLine: anchor.startLine,
          oldEndLine: anchor.endLine,
          exactQuote: anchor.exactQuote,
          reason: 'QUOTE_MODIFIED_OR_DELETED',
          currentNeighborhoodExcerpt:
            lines.length > 0 ? formatNumberedExcerpt(lines, excerptStart, excerptEnd, 280) : undefined,
        })
        continue
      }

      // Disambiguate: single match wins outright; multiple matches succeed only if exactly one sits within ±35 lines
      let chosenIdx: number | undefined
      if (allMatches.length === 1) {
        chosenIdx = allMatches[0]
      } else {
        const nearby = allMatches.filter((charIdx) => {
          const ln = fullRange.charToLine[charIdx] ?? 0
          return Math.abs(ln - anchor.startLine) <= 35
        })
        if (nearby.length === 1) {
          chosenIdx = nearby[0]
        }
      }

      if (chosenIdx === undefined) {
        brokenAnchors.push({
          nodeId: node.id,
          nodeLabel: node.label,
          file: targetFile,
          oldStartLine: anchor.startLine,
          oldEndLine: anchor.endLine,
          exactQuote: anchor.exactQuote,
          reason: 'AMBIGUOUS_MULTIPLE_MATCHES',
        })
        continue
      }

      const newStart = fullRange.charToLine[chosenIdx]!
      const newEnd = fullRange.charToLine[chosenIdx + normQuote.length - 1]!
      const newFp = resolveCanonicalChunkFp(chunks, lines, newStart, newEnd)
      shiftedAnchors += 1
      if (autoHeal) {
        anchor.startLine = newStart
        anchor.endLine = newEnd
        anchor.chunkFp = newFp
        mutated = true
      }
    }
  }

  // Recompute authoritative hashes when zero anchors are broken
  const freshHashes: Record<string, string> = {}
  let hashChanged = false
  for (const [fileKey, doc] of docCache.entries()) {
    if (doc) {
      freshHashes[fileKey] = doc.docSha256
      if (working.sourceHashes?.[fileKey] !== doc.docSha256) {
        hashChanged = true
      }
    }
  }
  const primaryLive = docCache.get(primaryFile)
  if (primaryLive && working.docSha256 !== primaryLive.docSha256) {
    hashChanged = true
  }

  let overallStatus: ArtifactDriftReport['overallStatus']
  let healedArtifact: AtlasArtifact | null = null

  if (brokenAnchors.length > 0) {
    overallStatus = 'NEEDS_MODEL_UPDATE'
  } else if (shiftedAnchors > 0 || hashChanged) {
    if (autoHeal) {
      if (primaryLive) working.docSha256 = primaryLive.docSha256
      working.sourceHashes = freshHashes
      if (mutated || hashChanged) {
        healedArtifact = working
      }
      overallStatus = 'AUTO_HEALED'
    } else {
      overallStatus = 'DRIFT_DETECTED'
    }
  } else {
    overallStatus = 'SYNCED'
  }

  return {
    report: {
      artifactPath,
      title: working.title,
      overallStatus,
      totalAnchors,
      syncedAnchors,
      shiftedAnchors,
      brokenAnchors,
    },
    healedArtifact,
  }
}

/** Discover all `*.dshatlas` relative paths inside `<workspaceRoot>/<artifactDir>`. */
export async function listWorkspaceAtlasRelPaths(
  workspaceRoot: string,
  artifactDir: string
): Promise<string[]> {
  const absDir = path.resolve(workspaceRoot, artifactDir)
  let entries
  try {
    entries = await readdir(absDir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }

  const out: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith(ATLAS_DOT_EXT)) {
      const rel = path.posix.join(artifactDir.replace(/\\/g, '/'), entry.name)
      out.push(rel)
    }
  }
  return out
}
