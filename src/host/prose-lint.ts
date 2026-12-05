// src/host/prose-lint.ts — Deterministic anti-AI-smell & elastic length scanner
import {
  LABEL_LEN_MAX,
  LABEL_LEN_MIN,
  RELATION_LEN_MAX,
  RELATION_LEN_MIN,
  SUMMARY_LEN_MAX,
  SUMMARY_LEN_MIN,
  TITLE_LEN_MAX,
  TITLE_LEN_MIN,
  type AtlasGraphInput,
  type VerificationFailure,
} from '../shared/protocol.ts'

interface SmellRule {
  id: string
  pattern: RegExp
  hint: string
}

/**
 * Structural AI clichés and translationese patterns.
 * Crucially allows intra-sentence commas (`[^。；！？\n]`) so standard Chinese
 * clauses like "不是 A，而是 B" and "不仅 A，更 B" cannot slip through.
 */
const STRUCTURAL_SMELL_RULES: readonly SmellRule[] = [
  {
    id: 'not-a-but-b',
    pattern: /(?:不是|并非|不只是|不单是)[^。；！？\n]{1,38}?(?:而是|而在于)/,
    hint: '删掉「不是……而是……」铺垫模具，直接写具体结论、条件或机制。',
  },
  {
    id: 'not-only-but-also',
    pattern: /不仅[^。；！？\n]{1,42}?(?:更|而且还|更是)/,
    hint: '删掉「不仅……更……」递进拔高句式，直接陈述最核心的后果或数字。',
  },
  {
    id: 'mechanical-triad',
    pattern: /既[^。；！？\n]{1,24}?又[^。；！？\n]{1,24}?(?:还|也|更)/,
    hint: '避免「既……又……还……」凑三连对称排比，只保留最关键的一两点事实。',
  },
  {
    id: 'hollow-signpost',
    pattern: /值得注意的是|需要指出的是|不可否认(?:的是)?|毋庸置疑|众所周知|综上所述|总而言之|归根结底/,
    hint: '删掉「值得注意的是 / 综上所述」等废话路标，首字直入主语或动作。',
  },
  {
    id: 'verb-noun-inflation',
    pattern:
      /进行了[^，。；！？\n]{1,12}的(?:探讨|分析|规定|拆解|阐述|优化|梳理|部署)|呈现出[^，。；！？\n]{1,12}的态势|起到了至关重要的作用|实现了[^，。；！？\n]{1,10}的有效覆盖/,
    hint: '去除名词化公文翻译腔（如「进行了深入的规定」），改为具体动词（如「限定」「要求」「卡死」）。',
  },
]

/** Corporate buzzwords rejected ONLY when absent from the original source document. */
const CONDITIONAL_BUZZWORDS: readonly string[] = [
  '赋能',
  '抓手',
  '闭环',
  '颗粒度',
  '底层逻辑',
  '组合拳',
  '全链路',
  '生态位',
  '心智',
  '有机结合',
  '有机协同',
  '全方位',
]

const QUOTED_SPAN_RE = /[“「]([^”」\n]{1,8})[”」]/g

function codePointLength(text: string): number {
  return [...text.trim()].length
}

function checkLength(
  failures: VerificationFailure[],
  ownerId: string,
  fieldName: string,
  text: string,
  min: number,
  max: number
): boolean {
  const len = codePointLength(text)
  if (len < min || len > max) {
    failures.push({
      nodeId: ownerId,
      code: 'FIELD_LENGTH_OUT_OF_RANGE',
      message: `${fieldName} 当前长度为 ${len} 字，超出弹性窗口（要求 ${min}-${max} 字）。请精简或补足关键事实。`,
    })
    return false
  }
  return true
}

export function lintGraphProse(
  normalizedSourceContent: string,
  input: AtlasGraphInput
): VerificationFailure[] {
  const failures: VerificationFailure[] = []

  const checkSmell = (ownerId: string, fieldName: string, text: string) => {
    for (const rule of STRUCTURAL_SMELL_RULES) {
      const matched = text.match(rule.pattern)
      if (matched) {
        failures.push({
          nodeId: ownerId,
          code: 'AI_SMELL_DETECTED',
          message: `${fieldName} 命中 AI 腔模具「${matched[0]}」。修改要求：${rule.hint}`,
        })
        return
      }
    }

    // Decorative quotes check: exempt quoted terms that genuinely appear in the source text
    const ungroundedQuotes: string[] = []
    for (const match of text.matchAll(QUOTED_SPAN_RE)) {
      const term = match[1]?.trim() ?? ''
      if (term.length >= 2 && !normalizedSourceContent.includes(term)) {
        ungroundedQuotes.push(term)
      }
    }
    if (ungroundedQuotes.length >= 2) {
      failures.push({
        nodeId: ownerId,
        code: 'AI_SMELL_DETECTED',
        message: `${fieldName} 连续给非原文词汇加装饰性引号（${ungroundedQuotes.map((q) => `“${q}”`).join('、')}），请仅在引用原文专有定义时保留引号。`,
      })
      return
    }

    for (const buzz of CONDITIONAL_BUZZWORDS) {
      if (text.includes(buzz) && !normalizedSourceContent.includes(buzz)) {
        failures.push({
          nodeId: ownerId,
          code: 'AI_SMELL_DETECTED',
          message: `${fieldName} 出现了原文并未使用的空洞黑话「${buzz}」，请替换为具体动作、数值或业务对象。`,
        })
        return
      }
    }
  }

  if (checkLength(failures, 'graph.title', '图谱标题(title)', input.title, TITLE_LEN_MIN, TITLE_LEN_MAX)) {
    checkSmell('graph.title', '图谱标题(title)', input.title)
  }

  for (const node of input.nodes) {
    if (checkLength(failures, node.id, '节点标题(label)', node.label, LABEL_LEN_MIN, LABEL_LEN_MAX)) {
      checkSmell(node.id, '节点标题(label)', node.label)
    }
    if (checkLength(failures, node.id, '节点摘要(summary)', node.summary, SUMMARY_LEN_MIN, SUMMARY_LEN_MAX)) {
      checkSmell(node.id, '节点摘要(summary)', node.summary)
    }
  }

  for (const edge of input.edges) {
    const edgeOwner = `${edge.from}->${edge.to}`
    if (checkLength(failures, edgeOwner, '连线关系(relation)', edge.relation, RELATION_LEN_MIN, RELATION_LEN_MAX)) {
      checkSmell(edgeOwner, '连线关系(relation)', edge.relation)
    }
  }

  return failures
}
