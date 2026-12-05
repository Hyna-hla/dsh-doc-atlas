// src/host/dsh-go-card.ts — Zero-dependency `dsh-Go` mobile native toolCard helper (< 8 KiB budget)
export type LosslessJson =
  | string
  | number
  | boolean
  | null
  | LosslessJson[]
  | { [key: string]: LosslessJson }

const MAX_CARD_UTF8_BYTES = 7680 // Strict headroom under dsh-Go's 8192-byte limit

export interface DshGoMetricNode {
  type: 'metric'
  label: string
  value: string
  caption?: string
}

export interface DshGoTextNode {
  type: 'text'
  text: string
  tone?: 'default' | 'muted' | 'danger' | 'warning' | 'success'
}

export interface DshGoRowNode {
  type: 'row'
  children: Array<DshGoMetricNode | DshGoTextNode>
}

export interface DshGoStackView {
  type: 'stack'
  title: string
  children: Array<DshGoRowNode | DshGoTextNode | DshGoMetricNode>
}

function sanitizeLosslessJson(value: unknown): LosslessJson | undefined {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (Array.isArray(value)) {
    const out: LosslessJson[] = []
    for (const item of value) {
      const cleaned = sanitizeLosslessJson(item)
      if (cleaned !== undefined) out.push(cleaned)
    }
    return out
  }
  if (typeof value === 'object') {
    const out: Record<string, LosslessJson> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = sanitizeLosslessJson(v)
      if (cleaned !== undefined) out[k] = cleaned
    }
    return out
  }
  return undefined
}

/**
 * Attach a `dsh-go/view` native card payload alongside DSH Web's own `presentationMeta`
 * fields. Never throws (protecting `defineTool`'s post-success projection) and drops
 * the mobile view cleanly if serialized JSON would exceed 7.5 KiB.
 */
export function withDshGoCard(
  baseMeta: Record<string, LosslessJson>,
  buildView: () => DshGoStackView | undefined
): Record<string, LosslessJson> {
  try {
    const view = buildView()
    if (!view) return baseMeta
    const cleanedView = sanitizeLosslessJson(view)
    if (!cleanedView) return baseMeta

    const candidate: Record<string, LosslessJson> = {
      ...baseMeta,
      'dsh-go/view': cleanedView,
    }
    const byteLen = Buffer.byteLength(JSON.stringify(candidate), 'utf8')
    return byteLen <= MAX_CARD_UTF8_BYTES ? candidate : baseMeta
  } catch {
    return baseMeta
  }
}
