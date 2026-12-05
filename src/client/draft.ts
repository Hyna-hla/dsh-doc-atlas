// src/client/draft.ts — Chip-safe composer draft insertion for DSH Lexical input
import type { Context } from '@deepseek-ai/cordis'

interface DraftOccurrence {
  offset: number
  length: number
}

interface InputSnapshot {
  draft: string
  draftRev?: number
  occurrences?: readonly DraftOccurrence[]
  phase?: 'plain' | 'adjudicating' | 'claimed' | 'submitting'
  claim?: { readonly token: string }
}

interface SessionInputFace {
  state: { getSnapshot(): InputSnapshot }
  setDraft(text: string): void
}

interface ConversationServiceFace {
  input: { for(actx: Context): SessionInputFace }
}

interface SessionsServiceFace {
  scope(sessionId: string): Context | undefined
}

function foldClipboardOffset(
  draft: string,
  occurrences: readonly DraftOccurrence[],
  offset: number
): number {
  const target = Math.max(0, Math.min(offset, draft.length))
  let shrink = 0
  for (const occ of occurrences) {
    const end = occ.offset + occ.length
    if (target >= end) {
      shrink += occ.length - 1
      continue
    }
    if (target > occ.offset) {
      return occ.offset - shrink + 1
    }
    break
  }
  return target - shrink
}

function computeAppendOffset(snapshot: InputSnapshot): number {
  const { draft, claim } = snapshot
  const occurrences = snapshot.occurrences ?? []
  const token =
    snapshot.phase === 'claimed' && claim !== undefined && draft.startsWith(claim.token)
      ? claim.token
      : ''
  if (token === '') {
    return foldClipboardOffset(draft, occurrences, draft.length)
  }
  const rest = draft.slice(token.length)
  const restOccs = occurrences
    .filter((o) => o.offset >= token.length)
    .map((o) => ({ offset: o.offset - token.length, length: o.length }))
  return 1 + foldClipboardOffset(rest, restOccs, rest.length)
}

export function formatMentionToken(pathText: string): string {
  const normalized = pathText.replace(/\\/g, '/').replace(/\/+$/, '')
  return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`
}

export function toRelativeIfWithin(root: string | undefined, absOrRelPath: string): string {
  if (!root) return absOrRelPath.replace(/\\/g, '/')
  const normRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const normTarget = absOrRelPath.replace(/\\/g, '/')
  if (normTarget.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return normTarget.slice(normRoot.length + 1)
  }
  return normTarget
}

/**
 * Append a prompt to the active session's composer without flattening existing
 * `@file` or `/command` chips in the Lexical document.
 */
export function appendPromptToSessionDraft(ctx: Context, sessionId: string, promptText: string): boolean {
  try {
    const sessions = (ctx.get as (key: string) => unknown)('sessions') as SessionsServiceFace | undefined
    const actx = sessions?.scope(sessionId)
    if (!actx) return false

    const conversation = (ctx.get as (key: string) => unknown)('conversation') as
      | ConversationServiceFace
      | undefined
    if (!conversation) return false

    const input = conversation.input.for(actx)
    const snapshot = input.state.getSnapshot()
    if (snapshot.phase === 'adjudicating' || snapshot.phase === 'submitting') {
      return false
    }

    const sep = snapshot.draft.trim() === '' || /\s$/.test(snapshot.draft) ? '' : ' '
    const occurrences = snapshot.occurrences ?? []
    const hasChips = occurrences.length > 0 || snapshot.phase === 'claimed'

    if (hasChips) {
      if (snapshot.draftRev === undefined) return false
      const at = computeAppendOffset(snapshot)
      const actxEmit = actx as unknown as { emit(name: string, payload: unknown): void }
      actxEmit.emit('slash/input-insert-text', {
        text: `${sep}${promptText}`,
        span: { draftRev: snapshot.draftRev, start: at, end: at },
      })
      return input.state.getSnapshot().draftRev !== snapshot.draftRev
    }

    input.setDraft(`${snapshot.draft}${sep}${promptText}`)
    return true
  } catch {
    return false
  }
}
