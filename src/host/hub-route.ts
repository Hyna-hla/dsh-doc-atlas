// src/host/hub-route.ts — Fenced `/doc-atlas` auto-open long-poll & Workspace Atlas Hub API
// Follows the exact DSH 0.2.0 -> 0.2.2 -> 0.2.3+ `ctx.connection` admission contract
// (`requestRejection` fallback + `connection.authentication` child-fiber `admit`).
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import {
  DEFAULT_ARTIFACT_DIR,
  type ArtifactDriftReport,
  type AtlasArtifact,
} from '../shared/protocol.ts'
import { inspectAndHealArtifact, listWorkspaceAtlasRelPaths } from './drift.ts'
import {
  readWorkspaceTextFile,
  resolveSafeWorkspacePath,
  writeWorkspaceTextFile,
} from './session-fs.ts'

export const ATLAS_ROUTE_PREFIX = '/doc-atlas'
const OPEN_POLL_HOLD_MS = 22_000
const MAX_QUEUED_OPENS_PER_SESSION = 32
const MAX_JSON_BODY_BYTES = 64 * 1024

export interface AtlasAutoOpenEvent {
  id: string
  sessionId: string
  artifactPath: string
  title: string
}

export interface AtlasHubSummaryItem {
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

interface Waiter {
  resolve: (event: AtlasAutoOpenEvent | null) => void
  timer: ReturnType<typeof setTimeout>
  cleanup: () => void
}

/**
 * Per-session bounded FIFO queue + long-poll waiter table so `atlas_commit_graph`
 * immediately pops open the generated `.dshatlas` diagram in the calling session's sidebar.
 */
export class AtlasOpenRegistry {
  private readonly queues = new Map<string, AtlasAutoOpenEvent[]>()
  private readonly waiters = new Map<string, Set<Waiter>>()
  private disposed = false

  enqueue(sessionId: string, artifactPath: string, title: string): { delivered: boolean } {
    if (this.disposed || !sessionId) return { delivered: false }
    const event: AtlasAutoOpenEvent = {
      id: randomUUID(),
      sessionId,
      artifactPath,
      title,
    }

    const sessionWaiters = this.waiters.get(sessionId)
    if (sessionWaiters && sessionWaiters.size > 0) {
      const active = [...sessionWaiters]
      sessionWaiters.clear()
      this.waiters.delete(sessionId)
      for (const w of active) {
        w.cleanup()
        w.resolve(event)
      }
      return { delivered: true }
    }

    const list = this.queues.get(sessionId) ?? []
    list.push(event)
    if (list.length > MAX_QUEUED_OPENS_PER_SESSION) {
      list.splice(0, list.length - MAX_QUEUED_OPENS_PER_SESSION)
    }
    this.queues.set(sessionId, list)
    return { delivered: false }
  }

  wait(sessionId: string, signal: AbortSignal, timeoutMs = OPEN_POLL_HOLD_MS): Promise<AtlasAutoOpenEvent | null> {
    if (this.disposed || signal.aborted) return Promise.resolve(null)

    const queued = this.queues.get(sessionId)
    if (queued && queued.length > 0) {
      const next = queued.shift()!
      if (queued.length === 0) this.queues.delete(sessionId)
      return Promise.resolve(next)
    }

    return new Promise<AtlasAutoOpenEvent | null>((resolve) => {
      let set = this.waiters.get(sessionId)
      if (!set) {
        set = new Set()
        this.waiters.set(sessionId, set)
      }

      const cleanup = () => {
        clearTimeout(waiter.timer)
        signal.removeEventListener('abort', onAbort)
        const current = this.waiters.get(sessionId)
        current?.delete(waiter)
        if (current && current.size === 0) this.waiters.delete(sessionId)
      }

      const onAbort = () => {
        cleanup()
        resolve(null)
      }

      const waiter: Waiter = {
        resolve,
        cleanup,
        timer: setTimeout(() => {
          cleanup()
          resolve(null)
        }, timeoutMs),
      }

      set.add(waiter)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  dispose(): void {
    this.disposed = true
    this.queues.clear()
    for (const set of this.waiters.values()) {
      for (const w of set) {
        w.cleanup()
        w.resolve(null)
      }
    }
    this.waiters.clear()
  }
}

interface HttpReqLike {
  url?: string
  method?: string
  headers: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator](): AsyncIterator<string | Uint8Array>
}

interface HttpResLike {
  headersSent?: boolean
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string): void
  destroy?(err?: Error): void
  once?(event: 'close', cb: () => void): void
  off?(event: 'close', cb: () => void): void
}

interface WebServerFace {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: HttpReqLike, res: HttpResLike) => void | Promise<void>
  }): () => void
}

interface ConnectionFace {
  requestRejection?(req: { headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined
  admit?(req: { headers: Record<string, string | string[] | undefined> }): unknown
}

interface SessionStoreFace {
  get(id: string): { header?: { cwd?: string } } | undefined
}

interface SessionPersistenceFace {
  stat?(id: string): Promise<{ header?: { cwd?: string } } | undefined>
}

interface WorkingDirectoryFace {
  get(session: unknown): string | undefined
}

function writeJson(res: HttpResLike, status: number, body: unknown): void {
  if (res.headersSent) {
    res.destroy?.()
    return
  }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

async function readJsonBody(req: HttpReqLike): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error('Request payload exceeds 64 KiB limit')
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  const parsed = JSON.parse(text) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object body')
  }
  return parsed as Record<string, unknown>
}

async function resolveRouteSessionCwd(
  ctx: Context,
  sessionId: string,
  clientCwdHint?: string,
  configuredRoot?: string
): Promise<string> {
  if (configuredRoot && configuredRoot.trim().length > 0) return configuredRoot

  const sessions = (ctx.get as (k: string) => unknown)('sessions') as SessionStoreFace | undefined
  const liveSession = sessions?.get(sessionId)
  if (liveSession) {
    const wd = (ctx.get as (k: string) => unknown)('workingDirectory') as WorkingDirectoryFace | undefined
    const committed = wd?.get(liveSession)
    if (committed && committed.trim() !== '') return committed
    if (liveSession.header?.cwd) return liveSession.header.cwd
  }

  const persistence = (ctx.get as (k: string) => unknown)('sessionPersistence') as
    | SessionPersistenceFace
    | undefined
  if (typeof persistence?.stat === 'function') {
    const snap = await persistence.stat(sessionId).catch(() => undefined)
    if (snap?.header?.cwd) return snap.header.cwd
  }

  if (clientCwdHint && clientCwdHint.trim() !== '') return clientCwdHint
  return process.cwd()
}

export function registerAtlasRoutes(
  ctx: Context,
  openRegistry: AtlasOpenRegistry,
  config: { workspaceRoot?: string; artifactDir?: string } = {}
): () => void {
  const webServer = (ctx.get as (k: string) => unknown)('webServer') as WebServerFace | undefined
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }

  const artifactDir = config.artifactDir ?? DEFAULT_ARTIFACT_DIR

  // DSH 0.2.0 -> 0.2.2 -> 0.2.3+ forward-compatible host admission fence
  const isAdmittedVerdict = (verdict: unknown): boolean =>
    !(verdict !== null && typeof verdict === 'object' && 'rejection' in verdict)

  let admitViaAuthChild: ((req: HttpReqLike) => boolean) | undefined
  ctx.inject(['connection.authentication'], (authCtx) => {
    const conn = (authCtx.get as (k: string) => unknown)('connection') as ConnectionFace | undefined
    if (typeof conn?.admit === 'function') {
      const admitFn = conn.admit
      admitViaAuthChild = (req) => isAdmittedVerdict(admitFn.call(conn, req))
    }
  })

  const checkAdmitted = (req: HttpReqLike): boolean => {
    const conn = (ctx.get as (k: string) => unknown)('connection') as ConnectionFace | undefined
    if (!conn) return false
    if (typeof conn.requestRejection === 'function') {
      return conn.requestRejection.call(conn, req) === undefined
    }
    if (admitViaAuthChild !== undefined) {
      return admitViaAuthChild(req)
    }
    if (typeof conn.admit === 'function') {
      return isAdmittedVerdict(conn.admit.call(conn, req))
    }
    return false
  }

  return webServer.register({
    kind: 'prefix',
    path: ATLAS_ROUTE_PREFIX,
    handler: async (req, res) => {
      if (!checkAdmitted(req)) {
        writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
        return
      }

      const url = new URL(req.url ?? '/', 'http://dsh.internal')
      const pathname = url.pathname.replace(/\/+$/, '')

      // 1. Long-poll endpoint for zero-click auto-open on `atlas_commit_graph`
      if (pathname === `${ATLAS_ROUTE_PREFIX}/open`) {
        if (req.method !== 'GET') {
          writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'GET required' } })
          return
        }
        const sessionId = url.searchParams.get('sessionId') ?? ''
        if (!sessionId) {
          writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'sessionId required' } })
          return
        }

        const ctrl = new AbortController()
        let socketClosed = false
        const onClose = () => {
          socketClosed = true
          ctrl.abort()
        }
        res.once?.('close', onClose)
        try {
          const event = await openRegistry.wait(sessionId, ctrl.signal, OPEN_POLL_HOLD_MS)
          if (socketClosed) return
          writeJson(res, 200, { ok: true, value: { event } })
        } finally {
          res.off?.('close', onClose)
        }
        return
      }

      // 2. JSON RPC endpoint for Atlas Hub listing & 1-click deterministic re-anchoring
      if (pathname === `${ATLAS_ROUTE_PREFIX}/api`) {
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'POST required' } })
          return
        }

        let body: Record<string, unknown>
        try {
          body = await readJsonBody(req)
        } catch (err) {
          writeJson(res, 400, {
            ok: false,
            error: { code: 'bad-request', message: err instanceof Error ? err.message : 'Invalid JSON' },
          })
          return
        }

        const action = typeof body['action'] === 'string' ? body['action'] : ''
        const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : ''
        const cwdHint = typeof body['cwd'] === 'string' ? body['cwd'] : undefined
        if (!sessionId) {
          writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'sessionId required' } })
          return
        }

        const ctrl = new AbortController()
        res.once?.('close', () => ctrl.abort())

        try {
          const workspaceRoot = await resolveRouteSessionCwd(
            ctx,
            sessionId,
            cwdHint,
            config.workspaceRoot
          )

          const readSafeOrNull = async (relPath: string): Promise<string | null> => {
            try {
              const safe = await resolveSafeWorkspacePath(workspaceRoot, relPath, 'read')
              return await readWorkspaceTextFile(ctx, safe.abs, workspaceRoot, ctrl.signal)
            } catch {
              return null
            }
          }

          if (action === 'list') {
            const relPaths = await listWorkspaceAtlasRelPaths(workspaceRoot, artifactDir)
            const items: AtlasHubSummaryItem[] = []

            for (const rel of relPaths) {
              const raw = await readSafeOrNull(rel)
              if (!raw) continue
              try {
                const parsed = JSON.parse(raw) as AtlasArtifact
                if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) continue
                const { report } = await inspectAndHealArtifact(rel, parsed, readSafeOrNull, {
                  autoHeal: false,
                })
                const fileSet = new Set<string>([parsed.sourceFile])
                for (const n of parsed.nodes) {
                  for (const a of n.anchors ?? []) {
                    if (a.file) fileSet.add(a.file)
                  }
                }
                items.push({
                  artifactPath: rel,
                  title: parsed.title || rel,
                  sourceFile: parsed.sourceFile || '',
                  fileCount: fileSet.size,
                  nodeCount: parsed.nodes.length,
                  edgeCount: parsed.edges.length,
                  riskCount: parsed.nodes.filter((n) => n.category === 'risk').length,
                  conflictCount: parsed.nodes.filter((n) => n.category === 'conflict').length,
                  generatedAt: parsed.generatedAt ?? '',
                  driftStatus: report.overallStatus,
                  shiftedAnchors: report.shiftedAnchors,
                  brokenAnchorCount: report.brokenAnchors.length,
                })
              } catch {
                // Skip malformed user-edited files
              }
            }

            writeJson(res, 200, { ok: true, value: { items } })
            return
          }

          if (action === 'reanchor') {
            const targetArtifact =
              typeof body['artifactPath'] === 'string' ? body['artifactPath'].trim() : ''
            if (!targetArtifact) {
              writeJson(res, 400, {
                ok: false,
                error: { code: 'bad-request', message: 'artifactPath required' },
              })
              return
            }

            const safeTarget = await resolveSafeWorkspacePath(workspaceRoot, targetArtifact, 'read')
            const rawJson = await readWorkspaceTextFile(
              ctx,
              safeTarget.abs,
              workspaceRoot,
              ctrl.signal
            )
            const parsed = JSON.parse(rawJson) as AtlasArtifact
            const { report, healedArtifact } = await inspectAndHealArtifact(
              safeTarget.rel,
              parsed,
              readSafeOrNull,
              { autoHeal: true }
            )

            let updatedRawJson = rawJson
            if (healedArtifact) {
              const writeSafe = await resolveSafeWorkspacePath(workspaceRoot, safeTarget.rel, 'write')
              updatedRawJson = `${JSON.stringify(healedArtifact, null, 2)}\n`
              await writeWorkspaceTextFile(
                ctx,
                writeSafe.abs,
                workspaceRoot,
                updatedRawJson,
                ctrl.signal
              )
            }

            writeJson(res, 200, {
              ok: true,
              value: { report, updatedRawJson },
            })
            return
          }

          writeJson(res, 404, { ok: false, error: { code: 'not-found', message: 'unknown action' } })
        } catch (err) {
          writeJson(res, 500, {
            ok: false,
            error: {
              code: 'internal',
              message: err instanceof Error ? err.message : String(err),
            },
          })
        }
        return
      }

      writeJson(res, 404, { ok: false, error: { code: 'not-found', message: 'unknown route' } })
    },
  })
}
