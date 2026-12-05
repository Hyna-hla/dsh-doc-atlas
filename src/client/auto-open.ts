// src/client/auto-open.ts — Prefix-safe `/doc-atlas` RPC client & zero-click auto-open long-poller
import type {
  BetterSidebarService,
  SessionScope,
} from 'dsh-better-sidebar/client/service'
import type { ArtifactDriftReport } from '../shared/protocol.ts'

export interface AtlasHubItem {
  artifactPath: string
  title: string
  sourceFile: string
  fileCount: number
  nodeCount: number
  edgeCount: number
  riskCount: number
  conflictCount: number
  generatedAt: string
  driftStatus: ArtifactDriftReport['overallStatus']
  shiftedAnchors: number
  brokenAnchorCount: number
}

interface AutoOpenEventWire {
  id: string
  sessionId: string
  artifactPath: string
  title: string
}

function directoryBaseFromDocument(): string {
  const rawBase =
    typeof document !== 'undefined' && document.baseURI
      ? document.baseURI
      : 'http://dsh.internal/'
  const u = new URL(rawBase, 'http://dsh.internal/')
  u.search = ''
  u.hash = ''
  if (!u.pathname.endsWith('/')) u.pathname += '/'
  return u.href
}

/**
 * Resolve `/doc-atlas/<subPath>` safely across direct HTTP, reverse-proxy prefixes
 * (`/proxy/<port>/...`), and Electron `dsh-app://app/` origins. Never uses a leading `/`.
 */
export function resolveAtlasRouteUrl(
  sidebar: Pick<BetterSidebarService, 'hostRouteUrl'>,
  subPath: string
): string {
  const clean = `doc-atlas/${subPath.replace(/^\/+/, '')}`
  if (typeof sidebar.hostRouteUrl === 'function') {
    return sidebar.hostRouteUrl(clean)
  }
  return new URL(clean, directoryBaseFromDocument()).toString()
}

export async function fetchAtlasHubList(
  sidebar: Pick<BetterSidebarService, 'hostRouteUrl'>,
  scope: SessionScope,
  signal: AbortSignal
): Promise<AtlasHubItem[]> {
  if (!scope.sessionId) return []
  const url = resolveAtlasRouteUrl(sidebar, 'api')
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'list',
      sessionId: scope.sessionId,
      ...(scope.cwd ? { cwd: scope.cwd } : {}),
    }),
    signal,
  })
  if (!res.ok) return []
  const payload = (await res.json().catch(() => null)) as
    | { ok?: boolean; value?: { items?: AtlasHubItem[] } }
    | null
  return Array.isArray(payload?.value?.items) ? payload.value.items : []
}

export async function requestAtlasReanchor(
  sidebar: Pick<BetterSidebarService, 'hostRouteUrl'>,
  scope: SessionScope,
  relArtifactPath: string,
  signal?: AbortSignal
): Promise<{ report: ArtifactDriftReport; updatedRawJson: string } | null> {
  if (!scope.sessionId || !relArtifactPath) return null
  const url = resolveAtlasRouteUrl(sidebar, 'api')
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'reanchor',
      sessionId: scope.sessionId,
      ...(scope.cwd ? { cwd: scope.cwd } : {}),
      artifactPath: relArtifactPath,
    }),
    signal,
  })
  if (!res.ok) return null
  const payload = (await res.json().catch(() => null)) as
    | { ok?: boolean; value?: { report?: ArtifactDriftReport; updatedRawJson?: string } }
    | null
  if (!payload?.ok || !payload.value?.report || typeof payload.value.updatedRawJson !== 'string') {
    return null
  }
  return {
    report: payload.value.report,
    updatedRawJson: payload.value.updatedRawJson,
  }
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Long-polls `GET doc-atlas/open?sessionId=...` for the active sidebar session
 * and opens newly committed `.dshatlas` artifacts automatically when enabled.
 */
export function startAutoOpenPoller(options: {
  sidebar: BetterSidebarService
  isAutoOpenEnabled: () => boolean
  resolveWorkspaceFile: (scope: SessionScope, relPath: string) => string
}): () => void {
  const { sidebar, isAutoOpenEnabled, resolveWorkspaceFile } = options
  if (typeof globalThis.fetch !== 'function' || typeof sidebar.subscribeState !== 'function') {
    return () => {}
  }

  let disposed = false
  let activeKey = ''
  let loopAbort: AbortController | null = null
  const seenEventIds = new Set<string>()

  const getActiveScope = (): { sessionId: string; cwd?: string } | null => {
    try {
      const snap = sidebar.getSnapshot()
      if (!snap.sessionId) return null
      const stateWithCwd = snap.state as { cwd?: string } | undefined
      return {
        sessionId: snap.sessionId,
        cwd: stateWithCwd?.cwd,
      }
    } catch {
      return null
    }
  }

  const syncLoop = () => {
    if (disposed) return
    const scope = getActiveScope()
    const enabled = Boolean(scope?.sessionId) && isAutoOpenEnabled()
    const nextKey = enabled && scope ? scope.sessionId : ''

    if (nextKey === activeKey) return
    activeKey = nextKey
    loopAbort?.abort()
    loopAbort = null

    if (!enabled || !scope) return

    const ctrl = new AbortController()
    loopAbort = ctrl
    const targetSessionId = scope.sessionId

    void (async () => {
      let consecutiveErrors = 0
      while (!ctrl.signal.aborted && !disposed) {
        try {
          const url = resolveAtlasRouteUrl(
            sidebar,
            `open?sessionId=${encodeURIComponent(targetSessionId)}`
          )
          const res = await fetch(url, { method: 'GET', signal: ctrl.signal })
          if (ctrl.signal.aborted) break

          if (!res.ok) {
            consecutiveErrors += 1
            const backoff = Math.min(30_000, 2_000 * Math.pow(2, consecutiveErrors - 1))
            await sleepWithAbort(backoff, ctrl.signal)
            continue
          }

          consecutiveErrors = 0
          const body = (await res.json().catch(() => null)) as
            | { ok?: boolean; value?: { event?: AutoOpenEventWire | null } }
            | null
          const evt = body?.value?.event
          if (evt && evt.id && !seenEventIds.has(evt.id)) {
            seenEventIds.add(evt.id)
            if (seenEventIds.size > 128) {
              const oldest = seenEventIds.values().next().value
              if (oldest) seenEventIds.delete(oldest)
            }
            const freshScope = getActiveScope() ?? { sessionId: targetSessionId }
            const resolvedPath = resolveWorkspaceFile(freshScope, evt.artifactPath)
            if (typeof sidebar.openFile === 'function') {
              sidebar.openFile(freshScope, resolvedPath)
            }
          }
        } catch {
          if (ctrl.signal.aborted) break
          consecutiveErrors += 1
          const backoff = Math.min(30_000, 2_000 * Math.pow(2, consecutiveErrors - 1))
          await sleepWithAbort(backoff, ctrl.signal)
        }
      }
    })()
  }

  const unsub = sidebar.subscribeState(syncLoop)
  syncLoop()

  return () => {
    disposed = true
    loopAbort?.abort()
    loopAbort = null
    unsub()
  }
}
