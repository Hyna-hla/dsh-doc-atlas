// src/shared/layout.ts — Cycle-safe topological layout with Sugiyama barycenter ordering & chain tracer
import type { AtlasEdge, AtlasNode, NodeCategory } from './protocol.ts'

export const CARD_W = 260
export const CARD_H = 142
export const COL_GAP = 108
export const ROW_GAP = 26
export const PAD_X = 28
export const PAD_Y = 28

const CATEGORY_FALLBACK_COL: Record<NodeCategory, number> = {
  entry: 0,
  requirement: 0,
  core: 1,
  dependency: 2,
  risk: 3,
  conflict: 3,
}

const CATEGORY_ROW_TIEBREAKER: Record<NodeCategory, number> = {
  conflict: 0,
  risk: 1,
  entry: 2,
  requirement: 3,
  core: 4,
  dependency: 5,
}

export interface PositionedNode extends AtlasNode {
  col: number
  row: number
  x: number
  y: number
}

export interface CausalChainTrace {
  selectedId: string
  /** 1-hop direct neighbors (including `selectedId`). */
  directIds: ReadonlySet<string>
  /** Transitive upstream ancestors (`* -> selectedId`). */
  upstreamIds: ReadonlySet<string>
  /** Transitive downstream impacts (`selectedId -> *`). */
  downstreamIds: ReadonlySet<string>
  /** Union of `selectedId`, `upstreamIds`, and `downstreamIds`. */
  allChainIds: ReadonlySet<string>
}

/**
 * Collect distinct workspace-relative source files referenced across `sourceFile`
 * and every per-anchor `anchor.file`, preserving primary file first.
 */
export function collectAtlasSourceFiles(artifact: {
  sourceFile: string
  nodes: readonly AtlasNode[]
}): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const push = (raw: string | undefined) => {
    const trimmed = raw?.trim().replace(/\\/g, '/').replace(/^\.\//, '')
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push(trimmed)
  }
  push(artifact.sourceFile)
  for (const node of artifact.nodes) {
    for (const anchor of node.anchors ?? []) {
      push(anchor.file)
    }
  }
  return out
}

/**
 * Trace both direct 1-hop neighbors and full transitive upstream/downstream
 * causal paths from `selectedId` (cycle-safe BFS).
 */
export function traceCausalChain(
  selectedId: string,
  edges: readonly AtlasEdge[]
): CausalChainTrace {
  const directIds = new Set<string>([selectedId])
  const upstreamIds = new Set<string>()
  const downstreamIds = new Set<string>()

  const parentsOf = new Map<string, string[]>()
  const childrenOf = new Map<string, string[]>()

  for (const e of edges) {
    if (e.from === e.to) continue
    const pList = parentsOf.get(e.to) ?? []
    pList.push(e.from)
    parentsOf.set(e.to, pList)

    const cList = childrenOf.get(e.from) ?? []
    cList.push(e.to)
    childrenOf.set(e.from, cList)

    if (e.from === selectedId) directIds.add(e.to)
    if (e.to === selectedId) directIds.add(e.from)
  }

  // BFS upstream
  const upQueue = [...(parentsOf.get(selectedId) ?? [])]
  while (upQueue.length > 0) {
    const curr = upQueue.shift()!
    if (curr === selectedId || upstreamIds.has(curr)) continue
    upstreamIds.add(curr)
    for (const p of parentsOf.get(curr) ?? []) {
      if (!upstreamIds.has(p) && p !== selectedId) upQueue.push(p)
    }
  }

  // BFS downstream
  const downQueue = [...(childrenOf.get(selectedId) ?? [])]
  while (downQueue.length > 0) {
    const curr = downQueue.shift()!
    if (curr === selectedId || downstreamIds.has(curr)) continue
    downstreamIds.add(curr)
    for (const c of childrenOf.get(curr) ?? []) {
      if (!downstreamIds.has(c) && c !== selectedId) downQueue.push(c)
    }
  }

  const allChainIds = new Set<string>([selectedId, ...upstreamIds, ...downstreamIds])
  return { selectedId, directIds, upstreamIds, downstreamIds, allChainIds }
}

/**
 * Cycle-safe topological layering (Kahn's relaxation) + 1-pass Sugiyama barycenter
 * row ordering to minimize diagonal Bezier crossings between columns.
 */
export function computeAtlasLayout(nodes: readonly AtlasNode[], edges: readonly AtlasEdge[]) {
  const validIds = new Set(nodes.map((n) => n.id))
  const validEdges = edges.filter(
    (e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to
  )

  const hasTopology = validEdges.length > 0
  const depthMap = new Map<string, number>()
  const incoming = new Map<string, string[]>()

  for (const n of nodes) {
    incoming.set(n.id, [])
  }
  for (const e of validEdges) {
    incoming.get(e.to)?.push(e.from)
  }

  if (hasTopology) {
    const indegree = new Map<string, number>()
    const outgoing = new Map<string, string[]>()
    for (const n of nodes) {
      indegree.set(n.id, 0)
      outgoing.set(n.id, [])
      depthMap.set(n.id, 0)
    }
    for (const e of validEdges) {
      indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1)
      outgoing.get(e.from)?.push(e.to)
    }

    const queue: string[] = []
    for (const n of nodes) {
      if ((indegree.get(n.id) ?? 0) === 0) {
        queue.push(n.id)
      }
    }

    const visited = new Set<string>()
    while (queue.length > 0) {
      const curr = queue.shift()!
      visited.add(curr)
      const currDepth = depthMap.get(curr) ?? 0
      for (const nextId of outgoing.get(curr) ?? []) {
        const candidateDepth = Math.min(4, currDepth + 1)
        if (candidateDepth > (depthMap.get(nextId) ?? 0)) {
          depthMap.set(nextId, candidateDepth)
        }
        const rem = (indegree.get(nextId) ?? 1) - 1
        indegree.set(nextId, rem)
        if (rem === 0) {
          queue.push(nextId)
        }
      }
    }

    if (visited.size < nodes.length) {
      for (const n of nodes) {
        if (!visited.has(n.id)) {
          depthMap.set(n.id, Math.min(4, depthMap.get(n.id) ?? 1))
        }
      }
    }
  }

  const columns = new Map<number, AtlasNode[]>()
  for (const node of nodes) {
    const col = hasTopology
      ? (depthMap.get(node.id) ?? 0)
      : (CATEGORY_FALLBACK_COL[node.category] ?? 1)
    const list = columns.get(col) ?? []
    list.push(node)
    columns.set(col, list)
  }

  const sortedCols = Array.from(columns.keys()).sort((a, b) => a - b)
  const positioned = new Map<string, PositionedNode>()
  const assignedRow = new Map<string, number>()
  let maxRows = 1

  sortedCols.forEach((rawCol, compactIdx) => {
    const colNodes = [...(columns.get(rawCol) ?? [])]

    // Barycenter row ordering: align each node near the average row of its already-placed parents
    if (compactIdx > 0 && hasTopology) {
      colNodes.sort((a, b) => {
        const aParents = (incoming.get(a.id) ?? []).filter((pid) => assignedRow.has(pid))
        const bParents = (incoming.get(b.id) ?? []).filter((pid) => assignedRow.has(pid))
        const aBary =
          aParents.length > 0
            ? aParents.reduce((sum, pid) => sum + (assignedRow.get(pid) ?? 0), 0) / aParents.length
            : Number.POSITIVE_INFINITY
        const bBary =
          bParents.length > 0
            ? bParents.reduce((sum, pid) => sum + (assignedRow.get(pid) ?? 0), 0) / bParents.length
            : Number.POSITIVE_INFINITY
        if (aBary !== bBary) return aBary - bBary
        return (
          (CATEGORY_ROW_TIEBREAKER[a.category] ?? 4) - (CATEGORY_ROW_TIEBREAKER[b.category] ?? 4)
        )
      })
    } else {
      colNodes.sort(
        (a, b) =>
          (CATEGORY_ROW_TIEBREAKER[a.category] ?? 4) - (CATEGORY_ROW_TIEBREAKER[b.category] ?? 4)
      )
    }

    maxRows = Math.max(maxRows, colNodes.length)
    colNodes.forEach((node, rowIdx) => {
      assignedRow.set(node.id, rowIdx)
      positioned.set(node.id, {
        ...node,
        col: compactIdx,
        row: rowIdx,
        x: PAD_X + compactIdx * (CARD_W + COL_GAP),
        y: PAD_Y + rowIdx * (CARD_H + ROW_GAP),
      })
    })
  })

  const width = Math.max(
    640,
    PAD_X * 2 +
      Math.max(1, sortedCols.length) * CARD_W +
      Math.max(0, sortedCols.length - 1) * COL_GAP
  )
  const height = Math.max(
    360,
    PAD_Y * 2 + maxRows * CARD_H + Math.max(0, maxRows - 1) * ROW_GAP
  )

  return { positioned, validEdges, width, height }
}
