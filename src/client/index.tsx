// src/client/index.tsx — Idempotent, version-adaptive Client Half mounting onto `ctx.betterSidebar`
import React from 'react'
import type { Context } from '@deepseek-ai/cordis'
// Type-only import: merges `betterSidebar: BetterSidebarService` onto Cordis Context with zero runtime code
import type {} from 'dsh-better-sidebar'
import type {
  BetterSidebarService,
  FileActionContext,
  FileActionRow,
  FileViewerProps,
  SessionScope,
  TabActionContext,
  TabComponentProps,
} from 'dsh-better-sidebar/client/service'
import { ATLAS_DOT_EXT, ATLAS_EXT, DEFAULT_ARTIFACT_DIR } from '../shared/protocol.ts'
import { AtlasHub } from './AtlasHub.tsx'
import { AtlasViewer } from './AtlasViewer.tsx'
import { requestAtlasReanchor, startAutoOpenPoller } from './auto-open.ts'
import { appendPromptToSessionDraft, formatMentionToken, toRelativeIfWithin } from './draft.ts'
import { attachLocaleService, t, type LocaleServiceLike } from './locales.ts'

export const name = 'doc-atlas-client'
export const inject: readonly string[] = []

const VIEWER_ID = 'doc-atlas:viewer'
const HUB_TAB_ID = 'doc-atlas:hub'
const ICON_ID = 'doc-atlas:icon'
const TREE_ACTION_ID = 'doc-atlas:generate-from-tree'
const EDITOR_ACTION_ID = 'doc-atlas:generate-from-editor'
const SETTING_SPLIT_KEY = 'openInSplitPane'
const SETTING_AUTO_OPEN_KEY = 'autoOpenOnCommit'

const ANALYZABLE_SOURCE_RE =
  /\.(?:md|markdown|txt|rst|adoc|yaml|yml|json|toml|sql|graphql|proto|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|scala|sh|ps1|lua|vue|svelte)$/i

const LOCK_OR_MINIFIED_RE =
  /(?:^|[\\/])(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|composer\.lock)$|\.(?:min\.js|min\.css)$/i

function isAnalyzableTarget(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  if (lower.endsWith(ATLAS_DOT_EXT)) return false
  if (LOCK_OR_MINIFIED_RE.test(filePath)) return false
  return ANALYZABLE_SOURCE_RE.test(filePath)
}

function isAbsoluteClientPath(p: string): boolean {
  return (
    p === '~' ||
    p.startsWith('~/') ||
    p.startsWith('~\\') ||
    p.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(p) ||
    /^[\\/]{2}[^\\/]/.test(p)
  )
}

function baseNameOf(p: string): string {
  const at = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return at === -1 ? p : p.slice(at + 1)
}

function inferWorkspaceBase(scope: SessionScope, artifactPath?: string): string {
  if (scope.cwd && scope.cwd.trim() !== '') return scope.cwd
  if (artifactPath && isAbsoluteClientPath(artifactPath)) {
    const marker = `/${DEFAULT_ARTIFACT_DIR}/`
    const normArtifact = artifactPath.replace(/\\/g, '/')
    const idx = normArtifact.lastIndexOf(marker)
    if (idx > 0) {
      const sep = artifactPath.includes('\\') ? '\\' : '/'
      return normArtifact.slice(0, idx).replace(/\//g, sep)
    }
  }
  return ''
}

function resolveWorkspacePathForSidebar(
  scope: SessionScope,
  relOrAbsTarget: string,
  artifactPathHint?: string
): string {
  if (isAbsoluteClientPath(relOrAbsTarget)) return relOrAbsTarget
  const base = inferWorkspaceBase(scope, artifactPathHint)
  if (!base) return relOrAbsTarget
  const sep = base.includes('\\') ? '\\' : '/'
  const relNormalized = relOrAbsTarget.replace(/[\\/]+/g, sep)
  return `${base.replace(/[\\/]+$/, '')}${sep}${relNormalized}`
}

async function computeBrowserSha256(content: string): Promise<string | null> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') return null
  const normalized = content.replace(/\r\n?/g, '\n')
  const bytes = new TextEncoder().encode(normalized)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function fetchAndHashSource(
  sidebar: BetterSidebarService,
  scope: SessionScope,
  artifactPath: string,
  sourceFile: string,
  signal: AbortSignal
): Promise<string | null> {
  if (typeof sidebar.hostRouteUrl !== 'function') return null
  const resolvedPath = resolveWorkspacePathForSidebar(scope, sourceFile, artifactPath)
  const url = sidebar.hostRouteUrl('sidebar/api/fs.read')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: scope.sessionId,
      ...(scope.cwd ? { cwd: scope.cwd } : {}),
      path: resolvedPath,
    }),
    signal,
  })
  if (!response.ok) return null
  const envelope = (await response.json().catch(() => null)) as
    | { ok?: boolean; value?: { kind?: string; content?: string } }
    | null
  if (!envelope?.ok || envelope.value?.kind !== 'text' || typeof envelope.value.content !== 'string') {
    return null
  }
  return computeBrowserSha256(envelope.value.content)
}

function readViewerBooleanSetting(
  sidebar: BetterSidebarService,
  key: string,
  fallback: boolean
): boolean {
  try {
    const prefs = sidebar.getSnapshot?.().prefs as
      | { pluginSettings?: Record<string, Record<string, unknown>> }
      | undefined
    const raw = prefs?.pluginSettings?.[VIEWER_ID]?.[key]
    return typeof raw === 'boolean' ? raw : fallback
  } catch {
    return fallback
  }
}

function jumpToSourceWithSidebar(
  sidebar: BetterSidebarService,
  scope: SessionScope,
  resolvedPath: string,
  startLine: number,
  endLine?: number
): void {
  const splitPref = readViewerBooleanSetting(sidebar, SETTING_SPLIT_KEY, true)
  if (splitPref && typeof sidebar.openTab === 'function') {
    sidebar.openTab(
      {
        type: 'editor',
        title: baseNameOf(resolvedPath),
        path: resolvedPath,
        id: `editor:${resolvedPath}`,
        line: startLine,
        target: 'side',
      },
      scope
    )
    return
  }

  if (typeof sidebar.openFile === 'function') {
    sidebar.openFile(scope, resolvedPath, undefined, {
      line: startLine,
      ...(endLine !== undefined && endLine > startLine ? { lineEnd: endLine } : {}),
    })
  }
}

const AtlasGraphIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="3.5" cy="8" r="2" />
    <circle cx="12.5" cy="3.5" r="2" />
    <circle cx="12.5" cy="12.5" r="2" />
    <path d="M5.4 7.1L10.6 4.4M5.4 8.9L10.6 11.6" />
  </svg>
)

function buildGenerationPrompt(relOrAbsPath: string): string {
  const mention = formatMentionToken(relOrAbsPath)
  return `${t('composerPromptPrefix')}${mention}${t('composerPromptSuffix')}`
}

export function apply(ctx: Context): void {
  // Order-independent optional locale attachment (compatible with @deepseek-ai/dsh-client-locale & better-locale)
  ctx.inject(['locale'], (localeCtx) => {
    const localeSvc = (localeCtx as unknown as { locale?: LocaleServiceLike }).locale
    localeCtx.effect(() => attachLocaleService(localeSvc))
  })

  ctx.inject(['betterSidebar'], (subCtx) => {
    const sidebar = subCtx.betterSidebar

    // Runtime idempotency check: prevent duplicate-id throw if an aggregate bundle mounted a second copy
    if (sidebar.getFileViewers?.().some((v) => v.id === VIEWER_ID)) {
      return
    }

    // 1. Dedicated file icon for *.dshatlas (better-sidebar v0.19.0+)
    if (typeof sidebar.registerFileIcon === 'function') {
      subCtx.effect(() =>
        sidebar.registerFileIcon({
          id: ICON_ID,
          exts: [ATLAS_EXT],
          priority: 50,
          icon: (_path: string, size: number) => <AtlasGraphIcon size={size} />,
        })
      )
    }

    // 2. Dedicated *.dshatlas interactive diagram previewer + Side-Card declarative settings
    subCtx.effect(() =>
      sidebar.registerFileViewer({
        id: VIEWER_ID,
        title: () => t('viewerTitle'),
        icon: (size: number) => <AtlasGraphIcon size={size} />,
        exts: [ATLAS_EXT],
        priority: 100,
        fetchStrategy: 'fsRead',
        settings: {
          pluginToggles: [
            {
              key: SETTING_SPLIT_KEY,
              title: () => t('settingSplitTitle'),
              desc: () => t('settingSplitDesc'),
              type: 'switch',
              defaultValue: true,
            },
            {
              key: SETTING_AUTO_OPEN_KEY,
              title: () => t('settingAutoOpenTitle'),
              desc: () => t('settingAutoOpenDesc'),
              type: 'switch',
              defaultValue: true,
            },
          ],
        },
        component: ({ content, path: artifactPath, scope, largeFile }: FileViewerProps) => {
          const workspaceBase = inferWorkspaceBase(scope, artifactPath)
          const relArtifactPath = toRelativeIfWithin(workspaceBase || undefined, artifactPath)

          return (
            <AtlasViewer
              rawJson={content}
              artifactPath={relArtifactPath}
              largeFile={largeFile ? { size: largeFile.size } : undefined}
              onJumpToSource={(sourceFile, startLine, endLine) => {
                const resolved = resolveWorkspacePathForSidebar(scope, sourceFile, artifactPath)
                jumpToSourceWithSidebar(sidebar, scope, resolved, startLine, endLine)
              }}
              onOpenSourceFile={(sourceFile) => {
                const resolved = resolveWorkspacePathForSidebar(scope, sourceFile, artifactPath)
                if (typeof sidebar.openFile === 'function') {
                  sidebar.openFile(scope, resolved)
                }
              }}
              checkSourceSha256={(sourceFile, signal) =>
                fetchAndHashSource(sidebar, scope, artifactPath, sourceFile, signal)
              }
              onReanchorArtifact={() => requestAtlasReanchor(sidebar, scope, relArtifactPath)}
              onSendPromptToChat={(promptText) =>
                appendPromptToSessionDraft(subCtx, scope.sessionId, promptText)
              }
            />
          )
        },
      })
    )

    // 3. Workspace Atlas Hub Sidebar Tab (`Atlas 图谱台`)
    if (
      typeof sidebar.registerTab === 'function' &&
      !sidebar.getTabs?.().some((tab) => tab.id === HUB_TAB_ID)
    ) {
      subCtx.effect(() =>
        sidebar.registerTab({
          id: HUB_TAB_ID,
          title: () => t('hubTabTitle'),
          description: () => t('hubTabDesc'),
          icon: (size: number) => <AtlasGraphIcon size={size} />,
          order: 64,
          single: true,
          component: ({ scope, visible }: TabComponentProps) => (
            <AtlasHub
              sidebar={sidebar}
              scope={scope}
              visible={visible}
              onOpenArtifact={(relArtifact) => {
                const resolved = resolveWorkspacePathForSidebar(scope, relArtifact)
                if (typeof sidebar.openFile === 'function') {
                  sidebar.openFile(scope, resolved)
                }
              }}
              onOpenSourceFile={(relSource) => {
                const resolved = resolveWorkspacePathForSidebar(scope, relSource)
                if (typeof sidebar.openFile === 'function') {
                  sidebar.openFile(scope, resolved)
                }
              }}
            />
          ),
        })
      )
    }

    // 4. Zero-click auto-open long-poll when `atlas_commit_graph` writes a new `.dshatlas`
    subCtx.effect(() =>
      startAutoOpenPoller({
        sidebar,
        isAutoOpenEnabled: () => {
          const viewerOn =
            typeof sidebar.isViewerEnabled === 'function'
              ? sidebar.isViewerEnabled(VIEWER_ID)
              : true
          return viewerOn && readViewerBooleanSetting(sidebar, SETTING_AUTO_OPEN_KEY, true)
        },
        resolveWorkspaceFile: (scope, relPath) => resolveWorkspacePathForSidebar(scope, relPath),
      })
    )

    // 5. File-tree row menu + hover action button (docs & code files, better-sidebar v0.31.0+)
    if (typeof sidebar.registerFileAction === 'function') {
      subCtx.effect(() =>
        sidebar.registerFileAction({
          id: TREE_ACTION_ID,
          label: () => t('actionGenerateAtlas'),
          icon: (size: number) => <AtlasGraphIcon size={size} />,
          row: true,
          dirs: false,
          order: 25,
          when: (row: FileActionRow) => !row.isDir && isAnalyzableTarget(row.path),
          run: (actionCtx: FileActionContext) => {
            const sessionId = actionCtx.sessionId ?? sidebar.getSnapshot?.().sessionId
            if (!sessionId) {
              actionCtx.fail(t('composerUnavailable'))
              return
            }
            const rel = toRelativeIfWithin(actionCtx.root, actionCtx.path)
            const ok = appendPromptToSessionDraft(subCtx, sessionId, buildGenerationPrompt(rel))
            if (!ok) {
              actionCtx.fail(t('composerUnavailable'))
            }
          },
        })
      )
    }

    // 6. Editor header toolbar action button (docs & code files, better-sidebar v0.31.0+)
    if (typeof sidebar.registerTabAction === 'function') {
      subCtx.effect(() =>
        sidebar.registerTabAction({
          id: EDITOR_ACTION_ID,
          label: () => t('actionGenerateShort'),
          title: () => t('actionGenerateAtlas'),
          icon: (size: number) => <AtlasGraphIcon size={size} />,
          order: 25,
          when: (tabCtx) =>
            !tabCtx.isDir && tabCtx.path !== '' && isAnalyzableTarget(tabCtx.path),
          run: (tabCtx: TabActionContext) => {
            const ok = appendPromptToSessionDraft(
              subCtx,
              tabCtx.sessionId,
              buildGenerationPrompt(tabCtx.path)
            )
            if (!ok) {
              tabCtx.fail(t('composerUnavailable'))
            }
          },
        })
      )
    }
  })
}
