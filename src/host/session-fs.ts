// src/host/session-fs.ts — Multi-plugin compatible workspace path & `ctx.fs` adapter
// Compatible with:
//   - `@deepseek-ai/dsh-fs` & `@deepseek-ai/dsh-fs-sandbox` (emits `fs/observed` for dsh-turn-rewind / dsh-file-trace / Changes tab)
//   - `ds-harness-remote` / `dsh-remote` SSH mirror workspaces (`.dsh-remote-meta.json`)
//   - Windows-hosted WSL workspaces (`\\wsl.localhost\<distro>`)
//   - Bare `node:fs/promises` fallback in stripped/headless environments
import { readFileSync, statSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import path, { win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

/** Maximum source document size accepted by `atlas_index_source` (2 MiB). */
export const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024

const WSL_LOCALHOST_ROOT = /^\\\\wsl\.localhost\\([^\\]+)(?:\\|$)/i
const REMOTE_MIRROR_ROOT = /^(.*\\\.dsh\\remote-workspaces\\[^\\]+\\[^\\]+)(?:\\|$)/i
const REMOTE_META_FILE = '.dsh-remote-meta.json'

interface DshFsServiceFace {
  resolve(targetPath: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<unknown>
  processPath?(target: unknown): string
  contains?(parent: unknown, child: unknown): boolean
  stat?(target: unknown, signal?: AbortSignal): Promise<{ size?: number; type?: string } | undefined>
  readText(target: unknown, signal?: AbortSignal): Promise<string>
  writeText(target: unknown, content: string, expected?: unknown, signal?: AbortSignal): Promise<unknown>
}

const remoteMetaCache = new Map<string, { mtimeMs: number; remotePath: string | undefined }>()

function readRemoteMirrorPath(mirrorRoot: string): string | undefined {
  const metaPath = win32.join(mirrorRoot, REMOTE_META_FILE)
  let mtimeMs: number
  try {
    mtimeMs = statSync(metaPath).mtimeMs
  } catch {
    remoteMetaCache.delete(mirrorRoot)
    return undefined
  }
  const cached = remoteMetaCache.get(mirrorRoot)
  if (cached && cached.mtimeMs === mtimeMs) return cached.remotePath

  let remotePath: string | undefined
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as { remotePath?: unknown } | null
    if (typeof parsed?.remotePath === 'string' && parsed.remotePath.startsWith('/')) {
      remotePath = parsed.remotePath
    }
  } catch {
    remotePath = undefined
  }
  remoteMetaCache.set(mirrorRoot, { mtimeMs, remotePath })
  return remotePath
}

/**
 * Reinterpret POSIX-rooted paths (`/srv/app/...`) when the Windows host session is rooted
 * in a WSL UNC workspace or a `ds-harness-remote` mirror directory.
 */
export function projectSessionNamespacePath(
  workspaceRoot: string,
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== 'win32' || !/^\/(?!\/)/.test(targetPath)) {
    return targetPath
  }

  const normalizedCwd = workspaceRoot.replace(/\//g, '\\')

  const wslMatch = WSL_LOCALHOST_ROOT.exec(normalizedCwd)
  if (wslMatch !== null) {
    const distroRoot = `\\\\wsl.localhost\\${wslMatch[1]}`
    const rel = targetPath.slice(1).replace(/\//g, '\\')
    return win32.resolve(distroRoot, rel)
  }

  const mirrorMatch = REMOTE_MIRROR_ROOT.exec(normalizedCwd)
  if (mirrorMatch !== null) {
    const mirrorRoot = mirrorMatch[1]!
    const remoteBase = readRemoteMirrorPath(mirrorRoot)?.replace(/\/+$/, '')
    if (remoteBase !== undefined) {
      if (targetPath === remoteBase) return win32.resolve(mirrorRoot)
      if (targetPath.startsWith(`${remoteBase}/`)) {
        const rel = targetPath.slice(remoteBase.length + 1).replace(/\//g, '\\')
        return win32.resolve(mirrorRoot, rel)
      }
    }
  }

  return targetPath
}

function isSubPath(rootPath: string, candidatePath: string): boolean {
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath
  const normCandidate = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
  const rel = path.relative(normRoot, normCandidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Resolve and confine `targetPath` strictly inside `workspaceRoot`, guarding against
 * `../` traversal, cross-drive jumps, and symlink escapes (`realpath`).
 */
export async function resolveSafeWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
  mode: 'read' | 'write'
): Promise<{ abs: string; rel: string }> {
  if (!targetPath || targetPath.trim().length === 0) {
    throw new Error('路径不能为空。')
  }

  const projected = projectSessionNamespacePath(workspaceRoot, targetPath.trim())
  const rootAbs = path.resolve(workspaceRoot)
  const resolved = path.resolve(rootAbs, projected)

  if (!isSubPath(rootAbs, resolved)) {
    throw new Error(`路径越界拦截：禁止访问工作区以外的路径 "${targetPath}"`)
  }

  const rootReal = await realpath(rootAbs).catch(() => rootAbs)

  if (mode === 'read') {
    let targetReal: string
    try {
      targetReal = await realpath(resolved)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`源文档不存在："${targetPath}"`)
      }
      throw err
    }
    if (!isSubPath(rootReal, targetReal)) {
      throw new Error(`路径越界拦截：禁止通过符号链接访问工作区外部文件 "${targetPath}"`)
    }
  } else {
    let cursor = resolved
    while (true) {
      try {
        const st = await lstat(cursor)
        if (st.isSymbolicLink() || st.isDirectory() || cursor === resolved) {
          const cursorReal = await realpath(cursor)
          if (!isSubPath(rootReal, cursorReal)) {
            throw new Error(`路径越界拦截：禁止通过符号链接写入工作区外部路径 "${targetPath}"`)
          }
        }
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
        const parent = path.dirname(cursor)
        if (parent === cursor) break
        cursor = parent
      }
    }
  }

  const rel = path.relative(rootAbs, resolved).split(path.sep).join('/')
  return { abs: resolved, rel }
}

function getDshFs(ctx: Context): DshFsServiceFace | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('fs') as DshFsServiceFace | undefined
  if (
    candidate &&
    typeof candidate.resolve === 'function' &&
    typeof candidate.readText === 'function' &&
    typeof candidate.writeText === 'function'
  ) {
    return candidate
  }
  return undefined
}

/**
 * Read UTF-8 text through `ctx.fs` when mounted (cooperating with `@deepseek-ai/dsh-fs-sandbox`
 * and file-trace plugins), with binary NUL & 2 MiB size guards and seamless `node:fs` fallback.
 */
export async function readWorkspaceTextFile(
  ctx: Context,
  absPath: string,
  workspaceRoot: string,
  signal: AbortSignal
): Promise<string> {
  const info = await stat(absPath)
  if (!info.isFile()) {
    throw new Error(`目标路径不是普通文本文件："${absPath}"`)
  }
  if (info.size > MAX_SOURCE_FILE_BYTES) {
    throw new Error(
      `源文档体积过大（${(info.size / 1024 / 1024).toFixed(2)} MiB，上限 2.00 MiB），请拆分为子章节后再建立单页图谱。`
    )
  }

  const dshFs = getDshFs(ctx)
  let raw: string
  if (dshFs) {
    const target = await dshFs.resolve(absPath, { cwd: workspaceRoot, signal })
    raw = await dshFs.readText(target, signal)
  } else {
    raw = await readFile(absPath, { encoding: 'utf8', signal })
  }

  if (raw.includes('\u0000')) {
    throw new Error('目标文件包含二进制 NUL 字节，仅支持对纯文本文档构建诊断图谱。')
  }
  return raw
}

/**
 * Write UTF-8 text atomically through `ctx.fs` when mounted so `fs/observed` listeners
 * (`dsh-turn-rewind`, `dsh-file-trace`, `dsh-better-sidebar` Changes & open viewer auto-reload)
 * are notified immediately, falling back to `node:fs/promises` otherwise.
 */
export async function writeWorkspaceTextFile(
  ctx: Context,
  absPath: string,
  workspaceRoot: string,
  content: string,
  signal: AbortSignal
): Promise<void> {
  await mkdir(path.dirname(absPath), { recursive: true })
  const dshFs = getDshFs(ctx)
  if (dshFs) {
    const target = await dshFs.resolve(absPath, { cwd: workspaceRoot, signal })
    await dshFs.writeText(target, content, undefined, signal)
    return
  }
  await writeFile(absPath, content, { encoding: 'utf8', signal })
}
