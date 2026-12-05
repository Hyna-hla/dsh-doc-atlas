// src/client/AtlasHub.tsx — Workspace-wide `.dshatlas` dashboard & 1-click zero-token drift patrol
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { BetterSidebarService, SessionScope } from 'dsh-better-sidebar/client/service'
import {
  fetchAtlasHubList,
  requestAtlasReanchor,
  type AtlasHubItem,
} from './auto-open.ts'
import { t, useAtlasLocale } from './locales.ts'

export interface AtlasHubProps {
  sidebar: BetterSidebarService
  scope: SessionScope
  visible: boolean
  onOpenArtifact: (relArtifactPath: string) => void
  onOpenSourceFile: (relSourcePath: string) => void
}

export const AtlasHub: React.FC<AtlasHubProps> = ({
  sidebar,
  scope,
  visible,
  onOpenArtifact,
  onOpenSourceFile,
}) => {
  useAtlasLocale()

  const [items, setItems] = useState<AtlasHubItem[]>([])
  const [loading, setLoading] = useState(false)
  const [healingPath, setHealingPath] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [statusBanner, setStatusBanner] = useState<string | null>(null)

  const refreshItems = useCallback(
    async (signal?: AbortSignal) => {
      if (!scope.sessionId) return
      setLoading(true)
      try {
        const ctrl = new AbortController()
        if (signal) {
          signal.addEventListener('abort', () => ctrl.abort(), { once: true })
        }
        const list = await fetchAtlasHubList(sidebar, scope, ctrl.signal)
        if (!ctrl.signal.aborted) {
          setItems(list)
        }
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [sidebar, scope]
  )

  useEffect(() => {
    if (!visible || !scope.sessionId) return
    const ctrl = new AbortController()
    void refreshItems(ctrl.signal)
    return () => ctrl.abort()
  }, [visible, scope.sessionId, scope.cwd, refreshItems])

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.artifactPath.toLowerCase().includes(q) ||
        item.sourceFile.toLowerCase().includes(q)
    )
  }, [items, search])

  const driftItems = useMemo(
    () => items.filter((i) => i.driftStatus === 'DRIFT_DETECTED'),
    [items]
  )

  const handleHealSingle = useCallback(
    async (relArtifactPath: string) => {
      if (healingPath) return
      setHealingPath(relArtifactPath)
      setStatusBanner(null)
      try {
        const res = await requestAtlasReanchor(sidebar, scope, relArtifactPath)
        if (res?.report.overallStatus === 'AUTO_HEALED') {
          setStatusBanner(t('reanchorSuccess', { count: res.report.shiftedAnchors }))
        }
        await refreshItems()
      } finally {
        setHealingPath(null)
      }
    },
    [healingPath, sidebar, scope, refreshItems]
  )

  const handleHealAll = useCallback(async () => {
    if (healingPath || driftItems.length === 0) return
    setHealingPath('__ALL__')
    setStatusBanner(null)
    let totalShifted = 0
    try {
      for (const item of driftItems) {
        const res = await requestAtlasReanchor(sidebar, scope, item.artifactPath)
        if (res?.report.shiftedAnchors) {
          totalShifted += res.report.shiftedAnchors
        }
      }
      if (totalShifted > 0) {
        setStatusBanner(t('reanchorSuccess', { count: totalShifted }))
      }
      await refreshItems()
    } finally {
      setHealingPath(null)
    }
  }, [healingPath, driftItems, sidebar, scope, refreshItems])

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'var(--dsw-font-family, inherit)',
        colorScheme: 'inherit',
        overflow: 'hidden',
      }}
    >
      {/* Top header */}
      <div
        style={{
          padding: '12px 14px',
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
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ fontSize: '13.5px', fontWeight: 600 }}>{t('hubTabTitle')}</div>
            <div style={{ fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' }}>
              {t('hubTabDesc')}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {driftItems.length > 0 && (
              <button
                type="button"
                disabled={Boolean(healingPath)}
                onClick={handleHealAll}
                style={{
                  cursor: healingPath ? 'default' : 'pointer',
                  fontSize: '11.5px',
                  padding: '4px 9px',
                  borderRadius: '6px',
                  border: '1px solid var(--dsw-alias-brand-primary)',
                  background:
                    'color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-1))',
                  color: 'var(--dsw-alias-brand-primary)',
                  fontWeight: 600,
                  colorScheme: 'inherit',
                }}
              >
                {healingPath === '__ALL__' ? t('hubHealingBtn') : t('hubHealAllBtn')}
              </button>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => void refreshItems()}
              style={{
                cursor: loading ? 'default' : 'pointer',
                fontSize: '11.5px',
                padding: '4px 9px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-primary)',
                colorScheme: 'inherit',
              }}
            >
              {t('hubRefreshBtn')}
            </button>
          </div>
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('hubSearchPlaceholder')}
          style={{
            fontSize: '12px',
            padding: '4px 9px',
            borderRadius: '6px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-layer-1)',
            color: 'var(--dsw-alias-label-primary)',
            colorScheme: 'inherit',
            outline: 'none',
            width: '100%',
            boxSizing: 'border-box',
          }}
        />
      </div>

      {statusBanner && (
        <div
          style={{
            padding: '6px 14px',
            fontSize: '11.5px',
            background:
              'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, var(--dsw-alias-bg-layer-2))',
            borderBottom: '1px solid var(--dsw-alias-border-l2)',
            color: 'var(--dsw-alias-state-success-primary)',
            fontWeight: 600,
          }}
        >
          {statusBanner}
        </div>
      )}

      {/* Diagram cards list */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        {filteredItems.length === 0 ? (
          <div
            style={{
              padding: '22px 16px',
              borderRadius: '10px',
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-layer-2)',
            }}
          >
            <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
              {t('hubEmptyTitle')}
            </div>
            <div
              style={{
                fontSize: '12px',
                lineHeight: 1.55,
                color: 'var(--dsw-alias-label-secondary)',
              }}
            >
              {t('hubEmptyDesc')}
            </div>
          </div>
        ) : (
          filteredItems.map((item) => {
            const isDrifted = item.driftStatus === 'DRIFT_DETECTED'
            const isBroken = item.driftStatus === 'NEEDS_MODEL_UPDATE'
            const statusText = isBroken
              ? t('hubStatusBroken', { count: item.brokenAnchorCount })
              : isDrifted
                ? t('hubStatusDrifted', { count: item.shiftedAnchors })
                : t('hubStatusSynced')

            return (
              <div
                key={item.artifactPath}
                onClick={() => onOpenArtifact(item.artifactPath)}
                style={{
                  padding: '11px 13px',
                  borderRadius: '9px',
                  cursor: 'pointer',
                  background: 'var(--dsw-alias-bg-layer-2)',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '8px',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '13px', fontWeight: 600 }}>{item.title}</div>
                    <div
                      style={{
                        fontSize: '11px',
                        fontFamily: 'var(--dsw-font-mono, monospace)',
                        color: 'var(--dsw-alias-label-tertiary)',
                        marginTop: '2px',
                      }}
                    >
                      {item.artifactPath}
                    </div>
                  </div>

                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: '10.5px',
                      padding: '2px 7px',
                      borderRadius: '999px',
                      fontWeight: 600,
                      background: isBroken
                        ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, var(--dsw-alias-bg-layer-1))'
                        : isDrifted
                          ? 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-layer-1))'
                          : 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, var(--dsw-alias-bg-layer-1))',
                      color: isBroken
                        ? 'var(--dsw-alias-state-error-primary)'
                        : isDrifted
                          ? 'var(--dsw-alias-state-warn-primary)'
                          : 'var(--dsw-alias-state-success-primary)',
                    }}
                  >
                    {statusText}
                  </span>
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    fontSize: '11.5px',
                    color: 'var(--dsw-alias-label-secondary)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span>
                      {item.fileCount} {t('filesUnit')} · {item.nodeCount} {t('nodesUnit')} ·{' '}
                      {item.edgeCount} {t('edgesUnit')}
                    </span>
                    {(item.conflictCount > 0 || item.riskCount > 0) && (
                      <span style={{ color: 'var(--dsw-alias-state-error-primary)', fontWeight: 600 }}>
                        {item.conflictCount > 0 ? `${item.conflictCount} ${t('catConflict')} ` : ''}
                        {item.riskCount > 0 ? `${item.riskCount} ${t('catRisk')}` : ''}
                      </span>
                    )}
                    {item.sourceFile && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpenSourceFile(item.sourceFile)
                        }}
                        style={{
                          cursor: 'pointer',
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
                        {item.sourceFile}
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {isDrifted && (
                      <button
                        type="button"
                        disabled={Boolean(healingPath)}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleHealSingle(item.artifactPath)
                        }}
                        style={{
                          cursor: healingPath ? 'default' : 'pointer',
                          fontSize: '11px',
                          padding: '2px 8px',
                          borderRadius: '5px',
                          border: '1px solid var(--dsw-alias-state-warn-primary)',
                          background: 'var(--dsw-alias-bg-layer-1)',
                          color: 'var(--dsw-alias-state-warn-primary)',
                          fontWeight: 600,
                          colorScheme: 'inherit',
                        }}
                      >
                        {healingPath === item.artifactPath ? t('reanchoringBtn') : t('reanchorBtn')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenArtifact(item.artifactPath)
                      }}
                      style={{
                        cursor: 'pointer',
                        fontSize: '11px',
                        padding: '2px 8px',
                        borderRadius: '5px',
                        border: '1px solid var(--dsw-alias-brand-primary)',
                        background:
                          'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1))',
                        color: 'var(--dsw-alias-brand-primary)',
                        fontWeight: 600,
                        colorScheme: 'inherit',
                      }}
                    >
                      {t('hubOpenBtn')}
                    </button>
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
