/**
 * Pure shared data contracts and constants for dsh-doc-atlas.
 * Must stay 100% free of Node.js imports so the browser bundle remains pure.
 */

export const ATLAS_EXT = 'dshatlas' as const
export const ATLAS_DOT_EXT = '.dshatlas' as const
export const DEFAULT_ARTIFACT_DIR = '.dsh-atlas' as const

/** Elastic character-count bounds (Unicode code points after trim). */
export const TITLE_LEN_MIN = 4
export const TITLE_LEN_MAX = 40
export const LABEL_LEN_MIN = 3
export const LABEL_LEN_MAX = 20
export const SUMMARY_LEN_MIN = 12
export const SUMMARY_LEN_MAX = 96
export const RELATION_LEN_MIN = 2
export const RELATION_LEN_MAX = 14

/** Maximum line span a single SourceAnchor may claim (prevents L1-L999 wildcard bypass). */
export const MAX_ANCHOR_LINE_SPAN = 25

/** Minimum normalized quote characters (after stripping whitespace/punctuation). */
export const MIN_NORMALIZED_QUOTE_CHARS = 8

/** Neighborhood window (±N lines) for tight line-span auto-snapping. */
export const AUTO_SNAP_WINDOW_LINES = 3

export type NodeCategory =
  | 'entry'
  | 'core'
  | 'risk'
  | 'conflict'
  | 'requirement'
  | 'dependency'

export type EvidenceType = 'explicit' | 'derived'

export interface SourceAnchor {
  /**
   * Optional workspace-relative file path when a graph spans multiple files
   * (e.g. Spec vs Code audit or multi-module call chain). Defaults to `graph.sourceFile`.
   */
  file?: string
  /** 4-hex SHA-256 prefix of the owning chunk (canonicalized on commit). */
  chunkFp: string
  /** 1-based inclusive start line in the anchor's source file. */
  startLine: number
  /** 1-based inclusive end line in the anchor's source file. */
  endLine: number
  /** Verbatim substring copied from the anchor's source file. */
  exactQuote: string
}

export interface AtlasNode {
  id: string
  label: string
  category: NodeCategory
  evidenceType: EvidenceType
  summary: string
  anchors: SourceAnchor[]
}

export interface AtlasEdge {
  from: string
  to: string
  relation: string
}

export interface AtlasGraphInput {
  title: string
  /** Primary workspace-relative source file (also default `file` for anchors omitting `file`). */
  sourceFile: string
  nodes: AtlasNode[]
  edges: AtlasEdge[]
}

export interface AtlasArtifact extends AtlasGraphInput {
  /** SHA-256 of the primary `sourceFile` (backward-compatible single-file fingerprint). */
  docSha256: string
  /** Per-file SHA-256 map covering `sourceFile` and every cross-file `anchor.file`. */
  sourceHashes?: Record<string, string>
  generatedAt: string
}

export type VerificationErrorCode =
  | 'EMPTY_GRAPH'
  | 'DUPLICATE_NODE_ID'
  | 'DANGLING_EDGE'
  | 'SELF_LOOP_EDGE'
  | 'PLACEHOLDER_TEXT'
  | 'FIELD_LENGTH_OUT_OF_RANGE'
  | 'INSUFFICIENT_DERIVED_ANCHORS'
  | 'DUPLICATE_DERIVED_ANCHORS'
  | 'MISSING_SOURCE_FILE'
  | 'LINE_OUT_OF_RANGE'
  | 'SPAN_TOO_WIDE'
  | 'QUOTE_TOO_SHORT'
  | 'QUOTE_NOT_FOUND_IN_SOURCE'
  | 'AI_SMELL_DETECTED'

export interface VerificationFailure {
  nodeId: string
  code: VerificationErrorCode
  message: string
  actualSourceExcerpt?: string
}

/** Per-anchor outcome produced by deterministic drift inspection (`atlas_sync_drift`). */
export type AnchorDriftStatus = 'SYNCED' | 'SHIFTED' | 'BROKEN' | 'SOURCE_MISSING'

export interface BrokenAnchorDetail {
  nodeId: string
  nodeLabel: string
  file: string
  oldStartLine: number
  oldEndLine: number
  exactQuote: string
  reason: 'QUOTE_MODIFIED_OR_DELETED' | 'AMBIGUOUS_MULTIPLE_MATCHES' | 'SOURCE_FILE_MISSING'
  currentNeighborhoodExcerpt?: string
}

export interface ArtifactDriftReport {
  artifactPath: string
  title: string
  overallStatus: 'SYNCED' | 'AUTO_HEALED' | 'DRIFT_DETECTED' | 'NEEDS_MODEL_UPDATE'
  totalAnchors: number
  syncedAnchors: number
  shiftedAnchors: number
  brokenAnchors: BrokenAnchorDetail[]
}
