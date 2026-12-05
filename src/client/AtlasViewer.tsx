// src/client/AtlasViewer.tsx — Glass-skin safe, bi-directional interactive grounded diagram workbench
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type {
  ArtifactDriftReport,
  AtlasArtifact,
  NodeCategory,
} from '../shared/protocol.ts'
import {
  CARD_H,
  CARD_W,
  collectAtlasSourceFiles,
  computeAtlasLayout,
  traceCausalChain,
} from './layout.ts'
import { t, useAtlasLocale, type CopyKey } from './locales.ts'
import {
  buildBrokenAnchorsPrompt,
  buildNodesFollowupPrompt,
  renderAtlasMarkdownBrief,
  renderAtlasMermaid,
  renderStandaloneAtlasHtml,
} from './markdown-export.ts'

export { collectAtlasSourceFiles, computeAtlasLayout, traceCausalChain } from './layout.ts'

export interface AtlasViewerProps {
  rawJson?: string
  artifactPath?: string
  largeFile?: { size: number }
  onJumpToSource?: (sourceFile: string, startLine: number, endLine?: number) => void
  onOpenSourceFile?: (sourceFile: string) => void
  checkSourceSha256?: (sourceFile: string, signal: AbortSignal) => Promise<string | null>
  onReanchorArtifact?: () => Promise<{
    report: ArtifactDriftReport
    updatedRawJson: string
  } | null>
  onSendPromptToChat?: (promptText: string) => boolean
}

type ViewMode = 'graph' | 'list' | 'raw'
type DriftState = 'idle' | 'checking' | 'synced' | 'drifted'
type ReviewMark = 'pending' | 'verified' | 'flagged'

const CATEGORY_ORDER: readonly NodeCategory[] = [
  'conflict',
  'risk',
  'requirement',
  'entry',
  'core',
  'dependency',
]

const CATEGORY_CONFIG: Record<
  NodeCategory,
  { labelKey: CopyKey; badgeBg: string; accentBorder: string }
> = {
  conflict: {
    labelKey: 'catConflict',
    badgeBg:
      'color-mix(in srgb, var(--dsw-alias-state-error-primary) 26%, var(--dsw-alias-bg-layer-2))',
    accentBorder: 'var(--dsw-alias-state-error-primary)',
  },
  risk: {
    labelKey: 'catRisk',
    badgeBg:
      'color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, var(--dsw-alias-bg-layer-2))',
    accentBorder: 'var(--dsw-alias-state-error-primary)',
  },
  requirement: {
    labelKey: 'catRequirement',
    badgeBg:
      'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-layer-2))',
    accentBorder: 'var(--dsw-alias-state-warn-primary)',
  },
  entry: {
    labelKey: 'catEntry',
    badgeBg:
      'color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, var(--dsw-alias-bg-layer-2))',
    accentBorder: 'var(--dsw-alias-state-success-primary)',
  },
  core: {
    labelKey: 'catCore',
    badgeBg: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-2))',
    accentBorder: 'var(--dsw-alias-brand-primary)',
  },
  dependency: {
    labelKey: 'catDependency',
    badgeBg: 'color-mix(in srgb, var(--dsw-alias-accent) 15%, var(--dsw-alias-bg-layer-2))',
    accentBorder: 'var(--dsw-alias-border-l3)',
  },
}

function shortBaseName(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx === -1 ? filePath : filePath.slice(idx + 1)
}

function readPersistedReviews(storageKey: string): Record<string, ReviewMark> {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey)
    if (!raw) return {}
    const obj = JSON.parse(raw) as unknown
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
    return obj as Record<string, ReviewMark>
  } catch {
    return {}
  }
}

function writePersistedReviews(storageKey: string, map: Record<string, ReviewMark>): void {
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(map))
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export const AtlasViewer: React.FC<AtlasViewerProps> = ({
  rawJson,
  artifactPath,
  largeFile,
  onJumpToSource,
  onOpenSourceFile,
  checkSourceSha256,
  onReanchorArtifact,
  onSendPromptToChat,
}) => {
  const activeLang = useAtlasLocale()
  const rawUid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const arrowId = `atlas-arrow-${rawUid}`
  const arrowActiveId = `atlas-arrow-active-${rawUid}`

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const dragStateRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
    moved: boolean
  } | null>(null)

  const [localRawOverride, setLocalRawOverride] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('graph')
  const [activeCategory, setActiveCategory] = useState<'all' | NodeCategory>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => new Set())
  const [zoom, setZoom] = useState<number>(1)
  const [isDragging, setIsDragging] = useState(false)
  const [copiedKind, setCopiedKind] = useState<'md' | 'mermaid' | 'html' | null>(null)
  const [composerFeedback, setComposerFeedback] = useState<string | null>(null)
  const [driftState, setDriftState] = useState<DriftState>('idle')
  const [isReanchoring, setIsReanchoring] = useState(false)
  const [lastDriftReport, setLastDriftReport] = useState<ArtifactDriftReport | null>(null)
  const [reanchorNotice, setReanchorNotice] = useState<string | null>(null)

  // Clear local override whenever external `rawJson` updates (e.g. fs/observed reload)
  useEffect(() => {
    setLocalRawOverride(null)
    setLastDriftReport(null)
    setReanchorNotice(null)
  }, [rawJson])

  const effectiveRawJson = localRawOverride ?? rawJson

  const parsed = useMemo<{ data: AtlasArtifact | null; error: string | null }>(() => {
    if (!effectiveRawJson || !effectiveRawJson.trim()) {
      return { data: null, error: null }
    }
    try {
      const obj = JSON.parse(effectiveRawJson) as Partial<AtlasArtifact>
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.nodes) || !Array.isArray(obj.edges)) {
        return { data: null, error: 'Missing required nodes[] or edges[] array in .dshatlas JSON.' }
      }
      const cleanHashes =
        obj.sourceHashes && typeof obj.sourceHashes === 'object' && !Array.isArray(obj.sourceHashes)
          ? (obj.sourceHashes as Record<string, string>)
          : undefined
      return {
        data: {
          title: typeof obj.title === 'string' ? obj.title : 'Untitled Atlas',
          sourceFile: typeof obj.sourceFile === 'string' ? obj.sourceFile : '',
          docSha256: typeof obj.docSha256 === 'string' ? obj.docSha256 : '',
          sourceHashes: cleanHashes,
          generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : '',
          nodes: obj.nodes,
          edges: obj.edges,
        },
        error: null,
      }
    } catch (err) {
      return { data: null, error: err instanceof Error ? err.message : 'JSON parse error' }
    }
  }, [effectiveRawJson])

  const reviewStorageKey = useMemo(() => {
    const idPart = artifactPath || parsed.data?.title || 'default'
    return `dsh-doc-atlas:review:${idPart}`
  }, [artifactPath, parsed.data?.title])

  const [reviewMarks, setReviewMarks] = useState<Record<string, ReviewMark>>(() =>
    readPersistedReviews(reviewStorageKey)
  )

  useEffect(() => {
    setReviewMarks(readPersistedReviews(reviewStorageKey))
  }, [reviewStorageKey])

  const cycleReviewMark = useCallback(
    (nodeId: string) => {
      setReviewMarks((prev) => {
        const current = prev[nodeId] ?? 'pending'
        const next: ReviewMark =
          current === 'pending' ? 'verified' : current === 'verified' ? 'flagged' : 'pending'
        const updated = { ...prev, [nodeId]: next }
        writePersistedReviews(reviewStorageKey, updated)
        return updated
      })
    },
    [reviewStorageKey]
  )

  const togglePinNode = useCallback((nodeId: string) => {
    setPinnedIds((prev) => {
      const next = new Set(prev)
      if (next.has(nodeId)) {
        next.delete(nodeId)
      } else {
        next.add(nodeId)
      }
      return next
    })
  }, [])

  // Live single-file & multi-file SHA-256 drift verification
  useEffect(() => {
    const data = parsed.data
    if (!data || !checkSourceSha256) {
      setDriftState('idle')
      return
    }

    const expectedPairs: Array<[string, string]> =
      data.sourceHashes && Object.keys(data.sourceHashes).length > 0
        ? Object.entries(data.sourceHashes)
        : data.sourceFile && data.docSha256
          ? [[data.sourceFile, data.docSha256]]
          : []

    if (expectedPairs.length === 0) {
      setDriftState('idle')
      return
    }

    const ctrl = new AbortController()
    setDriftState('checking')

    Promise.all(
      expectedPairs.map(async ([fileRel, expectedSha]) => {
        const liveSha = await checkSourceSha256(fileRel, ctrl.signal)
        if (!liveSha) return 'unknown' as const
        return liveSha.toLowerCase() === expectedSha.toLowerCase()
          ? ('synced' as const)
          : ('drifted' as const)
      })
    )
      .then((verdicts) => {
        if (ctrl.signal.aborted) return
        if (verdicts.includes('drifted')) {
          setDriftState('drifted')
        } else if (verdicts.every((v) => v === 'synced')) {
          setDriftState('synced')
        } else {
          setDriftState('idle')
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setDriftState('idle')
      })

    return () => {
      ctrl.abort()
    }
  }, [parsed.data, checkSourceSha256])

  const referencedFiles = useMemo(
    () => (parsed.data ? collectAtlasSourceFiles(parsed.data) : []),
    [parsed.data]
  )
  const isMultiFile = referencedFiles.length > 1

  const filteredNodes = useMemo(() => {
    if (!parsed.data) return []
    const q = searchQuery.trim().toLowerCase()
    return parsed.data.nodes.filter((n) => {
      const catMatch = activeCategory === 'all' || n.category === activeCategory
      const textMatch =
        !q ||
        n.label.toLowerCase().includes(q) ||
        n.summary.toLowerCase().includes(q) ||
        n.anchors?.some(
          (a) =>
            a.exactQuote.toLowerCase().includes(q) ||
            (a.file && a.file.toLowerCase().includes(q))
        )
      return catMatch && textMatch
    })
  }, [parsed.data, activeCategory, searchQuery])

  const presentCategories = useMemo(() => {
    if (!parsed.data) return [] as NodeCategory[]
    const seen = new Set(parsed.data.nodes.map((n) => n.category))
    return CATEGORY_ORDER.filter((c) => seen.has(c))
  }, [parsed.data])

  const layout = useMemo(
    () => computeAtlasLayout(filteredNodes, parsed.data?.edges ?? []),
    [filteredNodes, parsed.data?.edges]
  )

  const orderedNodeIds = useMemo(() => Array.from(layout.positioned.keys()), [layout.positioned])

  const chainTrace = useMemo(() => {
    if (!selectedNodeId || !layout.positioned.has(selectedNodeId)) return null
    return traceCausalChain(selectedNodeId, layout.validEdges)
  }, [selectedNodeId, layout])

  const selectedNode = selectedNodeId ? (layout.positioned.get(selectedNodeId) ?? null) : null

  const verifiedCount = useMemo(() => {
    if (!parsed.data) return 0
    return parsed.data.nodes.filter((n) => reviewMarks[n.id] === 'verified').length
  }, [parsed.data, reviewMarks])

  const fitCanvasToViewport = useCallback(() => {
    const el = viewportRef.current
    if (!el || layout.width <= 0 || layout.height <= 0) {
      setZoom(1)
      return
    }
    const scaleX = (el.clientWidth - 16) / layout.width
    const scaleY = (el.clientHeight - 16) / layout.height
    const fitted = Math.max(0.55, Math.min(1.25, Math.round(Math.min(scaleX, scaleY) * 100) / 100))
    setZoom(fitted)
    el.scrollTo({ left: 0, top: 0 })
  }, [layout.width, layout.height])

  const handleCopyMarkdown = useCallback(async () => {
    if (!parsed.data || typeof navigator === 'undefined' || !navigator.clipboard) return
    const md = renderAtlasMarkdownBrief(parsed.data, activeLang === 'en' ? 'en' : 'zh')
    try {
      await navigator.clipboard.writeText(md)
      setCopiedKind('md')
      setTimeout(() => setCopiedKind(null), 1800)
    } catch {
      // Ignore clipboard permission denial
    }
  }, [parsed.data, activeLang])

  const handleCopyMermaid = useCallback(async () => {
    if (!parsed.data || typeof navigator === 'undefined' || !navigator.clipboard) return
    const mmd = renderAtlasMermaid(parsed.data)
    try {
      await navigator.clipboard.writeText(mmd)
      setCopiedKind('mermaid')
      setTimeout(() => setCopiedKind(null), 1800)
    } catch {
      // Ignore clipboard permission denial
    }
  }, [parsed.data])

  const handleExportHtml = useCallback(() => {
    if (!parsed.data || typeof document === 'undefined' || typeof Blob === 'undefined') return
    const html = renderStandaloneAtlasHtml(parsed.data)
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const slug =
      parsed.data.title.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '') ||
      'doc-atlas'
    const a = document.createElement('a')
    a.href = url
    a.download = `${slug}.atlas.html`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
    setCopiedKind('html')
    setTimeout(() => setCopiedKind(null), 1800)
  }, [parsed.data])

  const handleReanchorClick = useCallback(async () => {
    if (!onReanchorArtifact || isReanchoring) return
    setIsReanchoring(true)
    setReanchorNotice(null)
    try {
      const result = await onReanchorArtifact()
      if (!result) return
      setLastDriftReport(result.report)
      if (result.report.overallStatus === 'AUTO_HEALED') {
        setLocalRawOverride(result.updatedRawJson)
        setDriftState('synced')
        setReanchorNotice(t('reanchorSuccess', { count: result.report.shiftedAnchors }))
      } else if (result.report.overallStatus === 'SYNCED') {
        setDriftState('synced')
        setReanchorNotice(t('reanchorAlreadySynced'))
      } else if (result.report.brokenAnchors.length > 0) {
        setReanchorNotice(t('reanchorBrokenWarn', { count: result.report.brokenAnchors.length }))
      }
    } finally {
      setIsReanchoring(false)
    }
  }, [onReanchorArtifact, isReanchoring])

  const handleSendPinnedToChat = useCallback(
    (mode: 'fix' | 'ask') => {
      if (!parsed.data || !onSendPromptToChat) return
      const chosen = parsed.data.nodes.filter((n) => pinnedIds.has(n.id))
      if (chosen.length === 0) return
      const prompt = buildNodesFollowupPrompt(
        parsed.data,
        chosen,
        mode,
        activeLang === 'en' ? 'en' : 'zh',
        artifactPath
      )
      const ok = onSendPromptToChat(prompt)
      setComposerFeedback(ok ? t('sentToComposerToast') : t('composerUnavailable'))
      if (ok) {
        setPinnedIds(new Set())
      }
      setTimeout(() => setComposerFeedback(null), 2600)
    },
    [parsed.data, pinnedIds, onSendPromptToChat, activeLang, artifactPath]
  )

  const handleSendBrokenToChat = useCallback(() => {
    if (!lastDriftReport || !onSendPromptToChat || lastDriftReport.brokenAnchors.length === 0) {
      return
    }
    const prompt = buildBrokenAnchorsPrompt(lastDriftReport, activeLang === 'en' ? 'en' : 'zh')
    const ok = onSendPromptToChat(prompt)
    setComposerFeedback(ok ? t('sentToComposerToast') : t('composerUnavailable'))
    setTimeout(() => setComposerFeedback(null), 2600)
  }, [lastDriftReport, onSendPromptToChat, activeLang])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        if (e.key === 'Escape') {
          ;(e.target as HTMLElement).blur()
        }
        return
      }
      if (e.key === 'Escape') {
        setSelectedNodeId(null)
        return
      }
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && orderedNodeIds.length > 0) {
        e.preventDefault()
        const currIdx = selectedNodeId ? orderedNodeIds.indexOf(selectedNodeId) : -1
        const delta = e.key === 'ArrowRight' ? 1 : -1
        const nextIdx =
          currIdx === -1
            ? 0
            : (currIdx + delta + orderedNodeIds.length) % orderedNodeIds.length
        setSelectedNodeId(orderedNodeIds[nextIdx] ?? null)
      }
    },
    [orderedNodeIds, selectedNodeId]
  )

  if (largeFile) {
    return (
      <div
        style={{
          padding: '24px',
          color: 'var(--dsw-alias-label-primary)',
          background: 'var(--dsw-alias-bg-layer-1)',
          height: '100%',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-2)',
            fontSize: '13px',
            color: 'var(--dsw-alias-label-secondary)',
          }}
        >
          {t('largeFileNotice')}
        </div>
      </div>
    )
  }

  if (!parsed.data) {
    return (
      <div
        style={{
          padding: '24px',
          color: 'var(--dsw-alias-label-primary)',
          background: 'var(--dsw-alias-bg-layer-1)',
          height: '100%',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            padding: '20px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-2)',
          }}
        >
          <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>
            {parsed.error ? t('errorTitle') : t('emptyTitle')}
          </div>
          <div
            style={{
              fontSize: '12.5px',
              color: parsed.error
                ? 'var(--dsw-alias-state-error-primary)'
                : 'var(--dsw-alias-label-secondary)',
              lineHeight: 1.6,
            }}
          >
            {parsed.error ?? t('emptyGuide')}
          </div>
        </div>
      </div>
    )
  }

  const { data } = parsed

  const renderReviewBadge = (nodeId: string) => {
    const mark = reviewMarks[nodeId] ?? 'pending'
    const isVerified = mark === 'verified'
    const isFlagged = mark === 'flagged'
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          cycleReviewMark(nodeId)
        }}
        style={{
          cursor: 'pointer',
          fontSize: '10px',
          padding: '1px 6px',
          borderRadius: '4px',
          border: '1px solid var(--dsw-alias-border-l2)',
          background: isVerified
            ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, var(--dsw-alias-bg-layer-1))'
            : isFlagged
              ? 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-layer-1))'
              : 'var(--dsw-alias-bg-layer-1)',
          color: isVerified
            ? 'var(--dsw-alias-state-success-primary)'
            : isFlagged
              ? 'var(--dsw-alias-state-warn-primary)'
              : 'var(--dsw-alias-label-tertiary)',
          fontWeight: mark === 'pending' ? 400 : 600,
          colorScheme: 'inherit',
        }}
      >
        {isVerified
          ? t('reviewVerified')
          : isFlagged
            ? t('reviewFlagged')
            : t('reviewPending')}
      </button>
    )
  }

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        position: 'relative',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'var(--dsw-font-family, inherit)',
        colorScheme: 'inherit',
        outline: 'none',
        overflow: 'hidden',
      }}
    >
      {/* Drift warning & 1-click zero-token re-anchor banner */}
      {(driftState === 'drifted' || reanchorNotice) && (
        <div
          style={{
            padding: '7px 14px',
            fontSize: '12px',
            background:
              driftState === 'drifted'
                ? 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 15%, var(--dsw-alias-bg-layer-2))'
                : 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, var(--dsw-alias-bg-layer-2))',
            borderBottom: '1px solid var(--dsw-alias-border-l2)',
            color: 'var(--dsw-alias-label-primary)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {driftState === 'drifted' && (
              <span
                style={{
                  fontWeight: 600,
                  color: 'var(--dsw-alias-state-warn-primary)',
                }}
              >
                [{t('driftWarningBadge')}]
              </span>
            )}
            <span>{reanchorNotice ?? t('driftBanner')}</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {driftState === 'drifted' && onReanchorArtifact && (
              <button
                type="button"
                disabled={isReanchoring}
                onClick={handleReanchorClick}
                style={{
                  cursor: isReanchoring ? 'default' : 'pointer',
                  fontSize: '11.5px',
                  padding: '3px 9px',
                  borderRadius: '5px',
                  border: '1px solid var(--dsw-alias-brand-primary)',
                  background:
                    'color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-1))',
                  color: 'var(--dsw-alias-label-primary)',
                  fontWeight: 600,
                  colorScheme: 'inherit',
                }}
              >
                {isReanchoring ? t('reanchoringBtn') : t('reanchorBtn')}
              </button>
            )}
            {lastDriftReport &&
              lastDriftReport.brokenAnchors.length > 0 &&
              onSendPromptToChat && (
                <button
                  type="button"
                  onClick={handleSendBrokenToChat}
                  style={{
                    cursor: 'pointer',
                    fontSize: '11.5px',
                    padding: '3px 9px',
                    borderRadius: '5px',
                    border: '1px solid var(--dsw-alias-state-warn-primary)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    color: 'var(--dsw-alias-state-warn-primary)',
                    fontWeight: 600,
                    colorScheme: 'inherit',
                  }}
                >
                  {t('sendBrokenToChatBtn')}
                </button>
              )}
          </div>
        </div>
      )}

      {/* Composer toast strip */}
      {composerFeedback && (
        <div
          style={{
            padding: '5px 14px',
            fontSize: '11.5px',
            background:
              'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-2))',
            borderBottom: '1px solid var(--dsw-alias-border-l2)',
            color: 'var(--dsw-alias-brand-primary)',
            fontWeight: 600,
          }}
        >
          {composerFeedback}
        </div>
      )}

      {/* Header bar & controls */}
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--dsw-alias-border-l2)',
          background: 'var(--dsw-alias-bg-layer-2)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '14px', fontWeight: 600 }}>{data.title}</span>
              <span
                style={{
                  fontSize: '11px',
                  padding: '2px 7px',
                  borderRadius: '999px',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  color: 'var(--dsw-alias-label-secondary)',
                  background: 'var(--dsw-alias-bg-layer-1)',
                }}
                title={data.docSha256 ? `SHA-256: ${data.docSha256}` : undefined}
              >
                {t('badgeVerified')} ·{' '}
                {isMultiFile ? `${referencedFiles.length} ${t('filesUnit')} / ` : ''}
                {data.nodes.length} {t('nodesUnit')} / {data.edges.length} {t('edgesUnit')}
              </span>
              {verifiedCount > 0 && (
                <span
                  style={{
                    fontSize: '11px',
                    padding: '2px 7px',
                    borderRadius: '999px',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    color: 'var(--dsw-alias-state-success-primary)',
                    fontWeight: 600,
                  }}
                >
                  {t('reviewProgress', { done: verifiedCount, total: data.nodes.length })}
                </span>
              )}
              {driftState === 'synced' && (
                <span
                  style={{
                    fontSize: '11px',
                    padding: '2px 7px',
                    borderRadius: '999px',
                    background:
                      'color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, var(--dsw-alias-bg-layer-1))',
                    color: 'var(--dsw-alias-state-success-primary)',
                    fontWeight: 500,
                  }}
                >
                  ✓ {t('driftSynced')}
                </span>
              )}
              {driftState === 'checking' && (
                <span style={{ fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' }}>
                  {t('driftChecking')}
                </span>
              )}
            </div>

            <div
              style={{
                fontSize: '11.5px',
                color: 'var(--dsw-alias-label-secondary)',
                marginTop: '4px',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                flexWrap: 'wrap',
              }}
            >
              <span>{t('sourceLabel')}</span>
              {referencedFiles.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => onOpenSourceFile?.(f)}
                  title={f}
                  style={{
                    cursor: onOpenSourceFile ? 'pointer' : 'default',
                    fontSize: '11px',
                    padding: '1px 6px',
                    borderRadius: '4px',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    color: 'var(--dsw-alias-brand-primary)',
                    fontFamily: 'var(--dsw-font-mono, monospace)',
                    colorScheme: 'inherit',
                  }}
                >
                  {isMultiFile ? shortBaseName(f) : f}
                </button>
              ))}
              {artifactPath && (
                <span style={{ color: 'var(--dsw-alias-label-tertiary)' }}>
                  ({shortBaseName(artifactPath)})
                </span>
              )}
            </div>
          </div>

          {/* Right side: View mode switcher + Multi-format Export */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
            <div
              style={{
                display: 'inline-flex',
                border: '1px solid var(--dsw-alias-border-l2)',
                borderRadius: '6px',
                overflow: 'hidden',
                background: 'var(--dsw-alias-bg-layer-1)',
              }}
            >
              {(
                [
                  { id: 'graph', key: 'viewGraph' },
                  { id: 'list', key: 'viewList' },
                  { id: 'raw', key: 'viewRaw' },
                ] as const
              ).map((m) => {
                const active = viewMode === m.id
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setViewMode(m.id)}
                    style={{
                      cursor: 'pointer',
                      fontSize: '11.5px',
                      padding: '3px 8px',
                      border: 'none',
                      background: active
                        ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-1))'
                        : 'transparent',
                      color: active
                        ? 'var(--dsw-alias-brand-primary)'
                        : 'var(--dsw-alias-label-secondary)',
                      fontWeight: active ? 600 : 400,
                      colorScheme: 'inherit',
                    }}
                  >
                    {t(m.key)}
                  </button>
                )
              })}
            </div>

            <button
              type="button"
              onClick={handleCopyMarkdown}
              style={{
                cursor: 'pointer',
                fontSize: '11.5px',
                padding: '3px 8px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color:
                  copiedKind === 'md'
                    ? 'var(--dsw-alias-state-success-primary)'
                    : 'var(--dsw-alias-label-primary)',
                fontWeight: copiedKind === 'md' ? 600 : 400,
                colorScheme: 'inherit',
              }}
            >
              {copiedKind === 'md' ? t('copyMdDone') : t('copyMdBtn')}
            </button>

            <button
              type="button"
              onClick={handleCopyMermaid}
              style={{
                cursor: 'pointer',
                fontSize: '11.5px',
                padding: '3px 8px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color:
                  copiedKind === 'mermaid'
                    ? 'var(--dsw-alias-state-success-primary)'
                    : 'var(--dsw-alias-label-primary)',
                fontWeight: copiedKind === 'mermaid' ? 600 : 400,
                colorScheme: 'inherit',
              }}
            >
              {copiedKind === 'mermaid' ? t('copyMdDone') : t('copyMermaidBtn')}
            </button>

            <button
              type="button"
              onClick={handleExportHtml}
              style={{
                cursor: 'pointer',
                fontSize: '11.5px',
                padding: '3px 8px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color:
                  copiedKind === 'html'
                    ? 'var(--dsw-alias-state-success-primary)'
                    : 'var(--dsw-alias-label-primary)',
                fontWeight: copiedKind === 'html' ? 600 : 400,
                colorScheme: 'inherit',
              }}
            >
              {copiedKind === 'html' ? t('exportHtmlDone') : t('exportHtmlBtn')}
            </button>
          </div>
        </div>

        {/* Filter & Zoom row */}
        {viewMode !== 'raw' && (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '5px',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' }}>
              {(['all', ...presentCategories] as const).map((cat) => {
                const isActive = activeCategory === cat
                const label = cat === 'all' ? t('filterAll') : t(CATEGORY_CONFIG[cat].labelKey)
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setActiveCategory(cat)}
                    style={{
                      cursor: 'pointer',
                      fontSize: '11.5px',
                      padding: '2px 8px',
                      borderRadius: '6px',
                      border: isActive
                        ? '1px solid var(--dsw-alias-brand-primary)'
                        : '1px solid var(--dsw-alias-border-l2)',
                      background: isActive
                        ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-1))'
                        : 'var(--dsw-alias-bg-layer-1)',
                      color: 'var(--dsw-alias-label-primary)',
                      fontWeight: isActive ? 600 : 400,
                      colorScheme: 'inherit',
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>

            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('searchPlaceholder')}
                style={{
                  fontSize: '12px',
                  padding: '3px 8px',
                  borderRadius: '6px',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  background: 'var(--dsw-alias-bg-layer-1)',
                  color: 'var(--dsw-alias-label-primary)',
                  colorScheme: 'inherit',
                  outline: 'none',
                  width: '154px',
                }}
              />

              {viewMode === 'graph' && (
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    borderRadius: '6px',
                    overflow: 'hidden',
                    background: 'var(--dsw-alias-bg-layer-1)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setZoom((z) => Math.max(0.5, Math.round((z - 0.15) * 100) / 100))
                    }
                    style={{
                      cursor: 'pointer',
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--dsw-alias-label-secondary)',
                      padding: '2px 7px',
                      fontSize: '12px',
                    }}
                    title="Zoom out"
                  >
                    −
                  </button>
                  <span
                    onClick={() => setZoom(1)}
                    title={t('zoomReset')}
                    style={{
                      cursor: 'pointer',
                      fontSize: '11px',
                      padding: '2px 4px',
                      color: 'var(--dsw-alias-label-secondary)',
                      userSelect: 'none',
                    }}
                  >
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setZoom((z) => Math.min(1.6, Math.round((z + 0.15) * 100) / 100))
                    }
                    style={{
                      cursor: 'pointer',
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--dsw-alias-label-secondary)',
                      padding: '2px 7px',
                      fontSize: '12px',
                    }}
                    title="Zoom in"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    onClick={fitCanvasToViewport}
                    style={{
                      cursor: 'pointer',
                      border: 'none',
                      borderLeft: '1px solid var(--dsw-alias-border-l2)',
                      background: 'transparent',
                      color: 'var(--dsw-alias-label-secondary)',
                      padding: '2px 7px',
                      fontSize: '11px',
                    }}
                  >
                    {t('fitViewBtn')}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main viewport: Graph | List | Raw JSON */}
      {viewMode === 'raw' ? (
        <pre
          style={{
            flex: 1,
            margin: 0,
            padding: '16px',
            overflow: 'auto',
            fontSize: '12px',
            lineHeight: 1.55,
            fontFamily: 'var(--dsw-font-mono, monospace)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
          }}
        >
          {effectiveRawJson}
        </pre>
      ) : viewMode === 'list' ? (
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '14px 16px',
            paddingBottom: pinnedIds.size > 0 ? '68px' : '16px',
            background: 'var(--dsw-alias-bg-layer-1)',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          {filteredNodes.length === 0 ? (
            <div
              style={{
                padding: '24px',
                textAlign: 'center',
                fontSize: '12.5px',
                color: 'var(--dsw-alias-label-tertiary)',
              }}
            >
              {t('noFilteredNodes')}
            </div>
          ) : (
            CATEGORY_ORDER.map((cat) => {
              const group = filteredNodes.filter((n) => n.category === cat)
              if (group.length === 0) return null
              const cfg = CATEGORY_CONFIG[cat]
              return (
                <div key={cat} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      color: 'var(--dsw-alias-label-secondary)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-block',
                        width: '8px',
                        height: '8px',
                        borderRadius: '999px',
                        background: cfg.accentBorder,
                      }}
                    />
                    {t(cfg.labelKey)} ({group.length})
                  </div>

                  {group.map((node) => {
                    const isSelected = selectedNodeId === node.id
                    const isPinned = pinnedIds.has(node.id)
                    return (
                      <div
                        key={node.id}
                        onClick={() => setSelectedNodeId(isSelected ? null : node.id)}
                        style={{
                          padding: '10px 12px',
                          borderRadius: '8px',
                          cursor: 'pointer',
                          background: 'var(--dsw-alias-bg-layer-2)',
                          border: isSelected
                            ? '1.5px solid var(--dsw-alias-brand-primary)'
                            : '1px solid var(--dsw-alias-border-l2)',
                          borderLeft: `3px solid ${cfg.accentBorder}`,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            marginBottom: '4px',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {onSendPromptToChat && (
                              <button
                                type="button"
                                title={t('pinNodeTip')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  togglePinNode(node.id)
                                }}
                                style={{
                                  cursor: 'pointer',
                                  width: '18px',
                                  height: '18px',
                                  borderRadius: '4px',
                                  border: isPinned
                                    ? '1px solid var(--dsw-alias-brand-primary)'
                                    : '1px solid var(--dsw-alias-border-l3)',
                                  background: isPinned
                                    ? 'var(--dsw-alias-brand-primary)'
                                    : 'var(--dsw-alias-bg-layer-1)',
                                  color: isPinned
                                    ? 'var(--dsw-alias-bg-layer-1)'
                                    : 'var(--dsw-alias-label-tertiary)',
                                  fontSize: '11px',
                                  padding: 0,
                                  lineHeight: 1,
                                }}
                              >
                                {isPinned ? '✓' : '+'}
                              </button>
                            )}
                            <span style={{ fontSize: '13px', fontWeight: 600 }}>{node.label}</span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            {renderReviewBadge(node.id)}
                            <span
                              style={{ fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' }}
                            >
                              {node.evidenceType === 'derived' ? t('evDerived') : t('evExplicit')} ·{' '}
                              {node.anchors.length} {t('anchorsUnit')}
                            </span>
                          </div>
                        </div>
                        <div
                          style={{
                            fontSize: '12px',
                            lineHeight: 1.5,
                            color: 'var(--dsw-alias-label-secondary)',
                            marginBottom: '6px',
                          }}
                        >
                          {node.summary}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {node.anchors.map((a, idx) => {
                            const anchorFile = a.file?.trim() || data.sourceFile
                            const prefix = isMultiFile ? `${shortBaseName(anchorFile)}:` : ''
                            return (
                              <button
                                key={`${a.chunkFp}-${idx}`}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setSelectedNodeId(node.id)
                                  onJumpToSource?.(anchorFile, a.startLine, a.endLine)
                                }}
                                style={{
                                  cursor: 'pointer',
                                  fontSize: '11px',
                                  padding: '2px 7px',
                                  borderRadius: '4px',
                                  border: '1px solid var(--dsw-alias-border-l2)',
                                  background: 'var(--dsw-alias-bg-layer-1)',
                                  color: 'var(--dsw-alias-brand-primary)',
                                  fontFamily: 'var(--dsw-font-mono, monospace)',
                                }}
                              >
                                {prefix}L{a.startLine}-L{a.endLine} (fp:{a.chunkFp}) →
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>
      ) : (
        /* Interactive Graph Canvas */
        <div
          ref={viewportRef}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault()
              const delta = e.deltaY < 0 ? 0.1 : -0.1
              setZoom((z) => Math.max(0.5, Math.min(1.6, Math.round((z + delta) * 100) / 100)))
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            const target = e.target as HTMLElement
            if (target.closest('[data-atlas-card="true"]')) return
            const el = viewportRef.current
            if (!el) return
            dragStateRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              scrollLeft: el.scrollLeft,
              scrollTop: el.scrollTop,
              moved: false,
            }
            setIsDragging(true)
          }}
          onPointerMove={(e) => {
            const st = dragStateRef.current
            const el = viewportRef.current
            if (!st || !el || st.pointerId !== e.pointerId) return
            const dx = e.clientX - st.startX
            const dy = e.clientY - st.startY
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
              st.moved = true
              el.scrollLeft = st.scrollLeft - dx
              el.scrollTop = st.scrollTop - dy
            }
          }}
          onPointerUp={(e) => {
            const st = dragStateRef.current
            dragStateRef.current = null
            setIsDragging(false)
            if (st && !st.moved && !(e.target as HTMLElement).closest('[data-atlas-card="true"]')) {
              setSelectedNodeId(null)
            }
          }}
          onPointerCancel={() => {
            dragStateRef.current = null
            setIsDragging(false)
          }}
          style={{
            flex: 1,
            overflow: 'auto',
            position: 'relative',
            cursor: isDragging ? 'grabbing' : 'grab',
            userSelect: isDragging ? 'none' : 'auto',
            backgroundColor: 'var(--dsw-alias-bg-layer-1)',
            backgroundImage:
              'radial-gradient(color-mix(in srgb, var(--dsw-alias-border-l2) 60%, transparent) 1px, transparent 1px)',
            backgroundSize: '18px 18px',
          }}
        >
          {filteredNodes.length === 0 ? (
            <div
              style={{
                padding: '32px',
                textAlign: 'center',
                fontSize: '12.5px',
                color: 'var(--dsw-alias-label-tertiary)',
              }}
            >
              {t('noFilteredNodes')}
            </div>
          ) : (
            <div
              style={{
                width: `${Math.ceil(layout.width * zoom)}px`,
                height: `${Math.ceil(layout.height * zoom)}px`,
                position: 'relative',
              }}
            >
              <div
                style={{
                  position: 'relative',
                  width: `${layout.width}px`,
                  height: `${layout.height}px`,
                  transform: `scale(${zoom})`,
                  transformOrigin: '0 0',
                }}
              >
                <svg
                  width={layout.width}
                  height={layout.height}
                  style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
                >
                  <defs>
                    <marker
                      id={arrowId}
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--dsw-alias-label-tertiary)" />
                    </marker>
                    <marker
                      id={arrowActiveId}
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--dsw-alias-brand-primary)" />
                    </marker>
                  </defs>

                  {layout.validEdges.map((edge, idx) => {
                    const from = layout.positioned.get(edge.from)
                    const to = layout.positioned.get(edge.to)
                    if (!from || !to) return null

                    const isDirectEdge =
                      Boolean(selectedNodeId) &&
                      (edge.from === selectedNodeId || edge.to === selectedNodeId)
                    const isTransitiveChainEdge =
                      !isDirectEdge &&
                      chainTrace !== null &&
                      chainTrace.allChainIds.has(edge.from) &&
                      chainTrace.allChainIds.has(edge.to)
                    const isHighlighted = isDirectEdge || isTransitiveChainEdge
                    const edgeOpacity = !chainTrace
                      ? 0.92
                      : isDirectEdge
                        ? 1
                        : isTransitiveChainEdge
                          ? 0.72
                          : 0.14

                    const forward = from.col <= to.col
                    const startX = forward ? from.x + CARD_W : from.x
                    const startY = from.y + CARD_H / 2
                    const endX = forward ? to.x : to.x + CARD_W
                    const endY = to.y + CARD_H / 2
                    const ctrlOffset = Math.max(46, Math.abs(endX - startX) * 0.45)
                    const c1x = forward ? startX + ctrlOffset : startX - ctrlOffset
                    const c2x = forward ? endX - ctrlOffset : endX + ctrlOffset
                    const pathD = `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`
                    const midX = (startX + endX) / 2
                    const midY = (startY + endY) / 2
                    const pillWidth = Math.max(44, [...edge.relation].length * 11 + 14)

                    return (
                      <g key={`${edge.from}-${edge.to}-${idx}`} style={{ opacity: edgeOpacity }}>
                        <path
                          d={pathD}
                          fill="none"
                          stroke={
                            isHighlighted
                              ? 'var(--dsw-alias-brand-primary)'
                              : 'var(--dsw-alias-border-l3)'
                          }
                          strokeWidth={isDirectEdge ? 2.2 : isTransitiveChainEdge ? 1.7 : 1.4}
                          strokeDasharray={isTransitiveChainEdge ? '5 3' : undefined}
                          markerEnd={`url(#${isHighlighted ? arrowActiveId : arrowId})`}
                        />
                        {edge.relation && (
                          <g transform={`translate(${midX}, ${midY})`}>
                            <rect
                              x={-pillWidth / 2}
                              y={-10}
                              width={pillWidth}
                              height={19}
                              rx={6}
                              fill="var(--dsw-alias-bg-layer-2)"
                              stroke={
                                isHighlighted
                                  ? 'var(--dsw-alias-brand-primary)'
                                  : 'var(--dsw-alias-border-l2)'
                              }
                              strokeWidth={1}
                            />
                            <text
                              x={0}
                              y={3.5}
                              textAnchor="middle"
                              style={{
                                fontSize: '10.5px',
                                fill: isHighlighted
                                  ? 'var(--dsw-alias-brand-primary)'
                                  : 'var(--dsw-alias-label-secondary)',
                                fontWeight: isDirectEdge ? 600 : 400,
                              }}
                            >
                              {edge.relation}
                            </text>
                          </g>
                        )}
                      </g>
                    )
                  })}
                </svg>

                {/* Node cards */}
                {Array.from(layout.positioned.values()).map((node) => {
                  const isSelected = selectedNodeId === node.id
                  const isPinned = pinnedIds.has(node.id)
                  const reviewMark = reviewMarks[node.id] ?? 'pending'
                  const isInChain = chainTrace === null || chainTrace.allChainIds.has(node.id)
                  const isDirectNeighbor =
                    chainTrace !== null && !isSelected && chainTrace.directIds.has(node.id)
                  const catCfg = CATEGORY_CONFIG[node.category] ?? CATEGORY_CONFIG.core
                  const firstAnchor = node.anchors[0]
                  const firstAnchorFile = firstAnchor
                    ? firstAnchor.file?.trim() || data.sourceFile
                    : data.sourceFile
                  const filePrefix =
                    firstAnchor && isMultiFile ? `${shortBaseName(firstAnchorFile)}:` : ''

                  return (
                    <div
                      key={node.id}
                      data-atlas-card="true"
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelectedNodeId(node.id)
                      }}
                      style={{
                        position: 'absolute',
                        left: `${node.x}px`,
                        top: `${node.y}px`,
                        width: `${CARD_W}px`,
                        height: `${CARD_H}px`,
                        padding: '10px 12px',
                        boxSizing: 'border-box',
                        borderRadius: '10px',
                        cursor: 'pointer',
                        background: isSelected
                          ? 'var(--dsw-alias-bg-layer-3)'
                          : 'var(--dsw-alias-bg-layer-2)',
                        border: isSelected
                          ? '2px solid var(--dsw-alias-brand-primary)'
                          : isPinned
                            ? '1.5px solid var(--dsw-alias-brand-primary)'
                            : isDirectNeighbor
                              ? '1.5px solid var(--dsw-alias-accent)'
                              : '1px solid var(--dsw-alias-border-l2)',
                        borderLeft: isSelected
                          ? '2px solid var(--dsw-alias-brand-primary)'
                          : `3.5px solid ${catCfg.accentBorder}`,
                        opacity: !isInChain ? 0.22 : 1,
                        transition: 'opacity 0.15s ease, border-color 0.15s ease',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        overflow: 'hidden',
                      }}
                    >
                      <div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '5px',
                            marginBottom: '5px',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <span
                              style={{
                                fontSize: '10px',
                                padding: '1px 6px',
                                borderRadius: '4px',
                                background: catCfg.badgeBg,
                                color: 'var(--dsw-alias-label-primary)',
                                fontWeight: 600,
                              }}
                            >
                              {t(catCfg.labelKey)}
                            </span>
                            {reviewMark !== 'pending' && (
                              <span
                                onClick={(e) => {
                                  e.stopPropagation()
                                  cycleReviewMark(node.id)
                                }}
                                style={{
                                  fontSize: '10px',
                                  fontWeight: 700,
                                  color:
                                    reviewMark === 'verified'
                                      ? 'var(--dsw-alias-state-success-primary)'
                                      : 'var(--dsw-alias-state-warn-primary)',
                                }}
                              >
                                {reviewMark === 'verified' ? '✓' : '⚑'}
                              </span>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                            <span
                              style={{
                                fontSize: '10px',
                                color: 'var(--dsw-alias-label-tertiary)',
                              }}
                            >
                              {node.evidenceType === 'derived' ? t('evDerived') : t('evExplicit')} ·{' '}
                              {node.anchors.length}
                            </span>
                            {onSendPromptToChat && (
                              <button
                                type="button"
                                title={t('pinNodeTip')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  togglePinNode(node.id)
                                }}
                                style={{
                                  cursor: 'pointer',
                                  width: '17px',
                                  height: '17px',
                                  borderRadius: '4px',
                                  border: isPinned
                                    ? '1px solid var(--dsw-alias-brand-primary)'
                                    : '1px solid var(--dsw-alias-border-l3)',
                                  background: isPinned
                                    ? 'var(--dsw-alias-brand-primary)'
                                    : 'var(--dsw-alias-bg-layer-1)',
                                  color: isPinned
                                    ? 'var(--dsw-alias-bg-layer-1)'
                                    : 'var(--dsw-alias-label-tertiary)',
                                  fontSize: '10px',
                                  padding: 0,
                                  lineHeight: 1,
                                }}
                              >
                                {isPinned ? '✓' : '+'}
                              </button>
                            )}
                          </div>
                        </div>

                        <div
                          style={{
                            fontSize: '13px',
                            fontWeight: 600,
                            lineHeight: 1.3,
                            marginBottom: '4px',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            color: 'var(--dsw-alias-label-primary)',
                          }}
                          title={node.label}
                        >
                          {node.label}
                        </div>

                        <div
                          style={{
                            fontSize: '11.5px',
                            lineHeight: 1.42,
                            color: 'var(--dsw-alias-label-secondary)',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                          title={node.summary}
                        >
                          {node.summary}
                        </div>
                      </div>

                      {firstAnchor && (
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '10.5px',
                            color: 'var(--dsw-alias-brand-primary)',
                          }}
                        >
                          <span
                            style={{
                              fontFamily: 'var(--dsw-font-mono, monospace)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={`${firstAnchorFile}:L${firstAnchor.startLine}-L${firstAnchor.endLine}`}
                          >
                            {filePrefix}L{firstAnchor.startLine}-L{firstAnchor.endLine}
                          </span>
                          <span
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedNodeId(node.id)
                              onJumpToSource?.(
                                firstAnchorFile,
                                firstAnchor.startLine,
                                firstAnchor.endLine
                              )
                            }}
                            style={{
                              textDecoration: 'underline',
                              fontWeight: 500,
                              flexShrink: 0,
                            }}
                          >
                            {t('jumpInline')}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Bi-directional pinned-nodes composer action bar */}
      {pinnedIds.size > 0 && onSendPromptToChat && viewMode !== 'raw' && (
        <div
          style={{
            borderTop: '1px solid var(--dsw-alias-border-l2)',
            background:
              'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2))',
            padding: '8px 14px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span style={{ fontSize: '12px', fontWeight: 600 }}>
            {t('pinnedCount', { count: pinnedIds.size })}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => handleSendPinnedToChat('fix')}
              style={{
                cursor: 'pointer',
                fontSize: '11.5px',
                padding: '4px 10px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-brand-primary)',
                background: 'var(--dsw-alias-brand-primary)',
                color: 'var(--dsw-alias-bg-layer-1)',
                fontWeight: 600,
                colorScheme: 'inherit',
              }}
            >
              {t('sendFixBtn')}
            </button>

            <button
              type="button"
              onClick={() => handleSendPinnedToChat('ask')}
              style={{
                cursor: 'pointer',
                fontSize: '11.5px',
                padding: '4px 10px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-brand-primary)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-brand-primary)',
                fontWeight: 600,
                colorScheme: 'inherit',
              }}
            >
              {t('sendAskBtn')}
            </button>

            <button
              type="button"
              onClick={() => setPinnedIds(new Set())}
              style={{
                cursor: 'pointer',
                fontSize: '11.5px',
                padding: '4px 8px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-secondary)',
                colorScheme: 'inherit',
              }}
            >
              {t('clearPinnedBtn')}
            </button>
          </div>
        </div>
      )}

      {/* Bottom verbatim-anchor inspector drawer */}
      {selectedNode && viewMode !== 'raw' && (
        <div
          style={{
            borderTop: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-2)',
            padding: '11px 16px',
            maxHeight: '38%',
            overflowY: 'auto',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: '12px',
              marginBottom: '7px',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: '13px',
                  fontWeight: 600,
                  lineHeight: 1.45,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  flexWrap: 'wrap',
                }}
              >
                <span>{selectedNode.label}</span>
                {renderReviewBadge(selectedNode.id)}
                <span
                  style={{
                    fontWeight: 400,
                    fontSize: '12px',
                    color: 'var(--dsw-alias-label-secondary)',
                  }}
                >
                  {selectedNode.summary}
                </span>
              </div>
              {chainTrace && chainTrace.allChainIds.size > 1 && (
                <div
                  style={{
                    fontSize: '11px',
                    color: 'var(--dsw-alias-label-tertiary)',
                    marginTop: '2px',
                  }}
                >
                  {t('chainHint')}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              style={{
                flexShrink: 0,
                cursor: 'pointer',
                fontSize: '11.5px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-secondary)',
                borderRadius: '5px',
                padding: '2px 8px',
              }}
            >
              {t('drawerClose')}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {selectedNode.anchors.map((anchor, i) => {
              const anchorFile = anchor.file?.trim() || data.sourceFile
              const spanLabel =
                anchor.endLine > anchor.startLine
                  ? t('jumpSpanBtn', { start: anchor.startLine, end: anchor.endLine })
                  : t('jumpLineBtn', { line: anchor.startLine })

              return (
                <div
                  key={`${anchor.chunkFp}-${anchor.startLine}-${i}`}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '7px',
                    border: '1px solid var(--dsw-alias-border-l2)',
                    background: 'var(--dsw-alias-bg-layer-1)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '12px',
                  }}
                >
                  <div
                    style={{
                      fontSize: '12px',
                      lineHeight: 1.5,
                      color: 'var(--dsw-alias-label-primary)',
                    }}
                  >
                    <span
                      style={{
                        fontFamily: 'var(--dsw-font-mono, monospace)',
                        fontSize: '11px',
                        color: 'var(--dsw-alias-label-tertiary)',
                        marginRight: '8px',
                      }}
                    >
                      [{anchorFile}:L{anchor.startLine}-L{anchor.endLine} · fp:{anchor.chunkFp}]
                    </span>
                    “{anchor.exactQuote}”
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onJumpToSource?.(anchorFile, anchor.startLine, anchor.endLine)
                    }
                    style={{
                      flexShrink: 0,
                      cursor: 'pointer',
                      fontSize: '11.5px',
                      padding: '4px 10px',
                      borderRadius: '5px',
                      border: '1px solid var(--dsw-alias-brand-primary)',
                      background:
                        'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1))',
                      color: 'var(--dsw-alias-label-primary)',
                      fontWeight: 500,
                    }}
                  >
                    {spanLabel}
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
