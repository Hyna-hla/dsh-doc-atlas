// src/client/locales.ts — Live zh/en/ja copy synchronized with `ctx.locale` & `better-locale`
import { useSyncExternalStore } from 'react'

export interface LocaleServiceLike {
  getSnapshot(): { active: string }
  subscribe(listener: () => void): () => void
  register?(ns: string, locale: string, dict: Record<string, string>): () => void
}

export const LOCALE_NS = 'docAtlas'

export const zh = {
  viewerTitle: 'Doc-Atlas 交互诊断图谱',
  settingSplitTitle: '在右侧分栏并排打开源文件',
  settingSplitDesc:
    '点击图谱节点跳行时，优先在旁侧新分栏打开源码或原文实现左图右文对照；关闭则在当前编辑器原地定位并闪烁引文行区间。',
  settingAutoOpenTitle: '建图完成后自动弹出图谱视图',
  settingAutoOpenDesc:
    '模型调用 atlas_commit_graph 通过五重门禁落盘后，立即在当前会话侧边栏打开新生成的 .dshatlas 交互图谱。',
  actionGenerateAtlas: '生成 Doc-Atlas 可验证图谱',
  actionGenerateShort: '生成图谱',
  composerPromptPrefix:
    '请按 doc-atlas 规范，先调用 atlas_index_source 再调用 atlas_commit_graph，对 ',
  composerPromptSuffix: ' 生成带精确行号锚点的 .dshatlas 单页交互诊断图谱。',
  composerUnavailable: '未检测到当前会话输入框，请手动在对话中发起请求。',
  emptyTitle: '暂无图谱内容',
  errorTitle: '图谱产物解析失败',
  largeFileNotice: '该 .dshatlas 文件体积超出侧边栏直接加载阈值。',
  emptyGuide:
    '在侧边栏文件树悬停任意源码/文档或点击编辑器右上角「生成图谱」，模型通过五重门禁核验后会自动产出 .dshatlas 文件。',
  badgeVerified: '五重门禁已核验',
  filesUnit: '文件',
  nodesUnit: '节点',
  edgesUnit: '连线',
  driftSynced: '源码指纹一致',
  driftChecking: '校验指纹…',
  driftWarningBadge: '源文件已变更',
  driftBanner: '关联源文件自建图后已发生修改（SHA-256 变化），可一键零 Token 自动校准平移的行号。',
  reanchorBtn: '一键校准行号',
  reanchoringBtn: '校准中…',
  reanchorSuccess: '已零 Token 自动校准 {count} 处偏移锚点 ✓',
  reanchorAlreadySynced: '全部锚点已对齐最新源文件 ✓',
  reanchorBrokenWarn: '发现 {count} 处引文内容被改写，建议发回对话局部重审',
  sendBrokenToChatBtn: '发回对话更新',
  sourceLabel: '关联文件：',
  openSourceBtn: '打开主文件',
  viewGraph: '图谱',
  viewList: '清单',
  viewRaw: 'JSON',
  copyMdBtn: '复制简报',
  copyMermaidBtn: 'Mermaid',
  exportHtmlBtn: '导出 HTML',
  copyMdDone: '已复制 ✓',
  exportHtmlDone: '已下载 ✓',
  fitViewBtn: '适配',
  filterAll: '全部',
  catEntry: '入口触发',
  catCore: '核心逻辑',
  catRisk: '风险红线',
  catConflict: '跨处冲突',
  catRequirement: '硬性门槛',
  catDependency: '依赖链路',
  evDerived: '跨处推导',
  evExplicit: '原文直述',
  anchorsUnit: '锚点',
  searchPlaceholder: '搜标题 / 摘要 / 引文…',
  zoomReset: '重置缩放',
  jumpInline: '定位原文 →',
  drawerClose: '收起 (Esc)',
  chainHint: '已高亮全链路上下游因果节点（← → 切换节点）',
  jumpSpanBtn: '定位 L{start}-L{end}',
  jumpLineBtn: '定位第 {line} 行',
  noFilteredNodes: '当前筛选条件下无匹配节点',
  pinNodeTip: '勾选以发回对话修改或追问',
  pinnedCount: '已勾选 {count} 个节点',
  sendFixBtn: '发回对话生成修改方案',
  sendAskBtn: '发回对话深入追问',
  clearPinnedBtn: '清空',
  sentToComposerToast: '已填入会话输入框（含 @文件 与行号引用）✓',
  reviewPending: '待核查',
  reviewVerified: '✓ 已核实',
  reviewFlagged: '⚑ 待跟进',
  reviewProgress: '已核实 {done}/{total}',
  hubTabTitle: 'Atlas 图谱台',
  hubTabDesc: '集中浏览工作区全部 .dshatlas 架构/冲突图谱，实时巡检并零 Token 校准行号漂移',
  hubRefreshBtn: '刷新巡检',
  hubHealAllBtn: '全部一键校准',
  hubHealingBtn: '校准中…',
  hubEmptyTitle: '当前工作区暂无 .dshatlas 诊断图谱',
  hubEmptyDesc:
    '在文件树悬停任意源码或文档点击「生成图谱」，或在对话中要求梳理跨模块调用链、核对「需求文档 vs 代码实现」冲突即可自动产出。',
  hubStatusSynced: '✓ 指纹对齐',
  hubStatusDrifted: '可零Token校准 ({count})',
  hubStatusBroken: '引文已变更 ({count})',
  hubOpenBtn: '打开图谱',
  hubSearchPlaceholder: '筛选图谱标题或源文件路径…',
} as const

export type CopyKey = keyof typeof zh

export const en: Record<CopyKey, string> = {
  viewerTitle: 'Doc-Atlas Grounded Diagram',
  settingSplitTitle: 'Open source file in side split',
  settingSplitDesc:
    'Open source references in a side-by-side pane when clicking diagram anchors; disable to jump in-place with multi-line span flash.',
  settingAutoOpenTitle: 'Auto-open diagram when committed',
  settingAutoOpenDesc:
    'Automatically open newly committed .dshatlas diagrams in the active session sidebar once 5-gate verification succeeds.',
  actionGenerateAtlas: 'Generate Doc-Atlas Diagram',
  actionGenerateShort: 'Atlas',
  composerPromptPrefix: 'Follow the doc-atlas workflow (atlas_index_source -> atlas_commit_graph) on ',
  composerPromptSuffix: ' to build a grounded .dshatlas interactive diagnostic diagram.',
  composerUnavailable: 'Session composer unavailable; ask the agent in chat directly.',
  emptyTitle: 'No Diagram Payload',
  errorTitle: 'Invalid .dshatlas Artifact',
  largeFileNotice: 'This .dshatlas file exceeds the inline viewer size limit.',
  emptyGuide:
    'Trigger "Generate Doc-Atlas Diagram" from any file in the tree or editor header to create a verified .dshatlas file.',
  badgeVerified: '5-Gate Verified',
  filesUnit: 'files',
  nodesUnit: 'nodes',
  edgesUnit: 'edges',
  driftSynced: 'SHA-256 synced',
  driftChecking: 'Checking hash…',
  driftWarningBadge: 'Source modified',
  driftBanner:
    'Referenced source file(s) changed since commit (SHA-256 mismatch). Re-anchor shifted lines in 1 click with zero tokens.',
  reanchorBtn: 'Auto-Reanchor',
  reanchoringBtn: 'Re-anchoring…',
  reanchorSuccess: 'Re-anchored {count} shifted anchors (0 tokens) ✓',
  reanchorAlreadySynced: 'All anchors synced with latest source ✓',
  reanchorBrokenWarn: '{count} quoted span(s) were edited; send to chat for partial refresh',
  sendBrokenToChatBtn: 'Refresh in Chat',
  sourceLabel: 'Sources: ',
  openSourceBtn: 'Open Main File',
  viewGraph: 'Graph',
  viewList: 'List',
  viewRaw: 'JSON',
  copyMdBtn: 'Brief',
  copyMermaidBtn: 'Mermaid',
  exportHtmlBtn: 'HTML',
  copyMdDone: 'Copied ✓',
  exportHtmlDone: 'Saved ✓',
  fitViewBtn: 'Fit',
  filterAll: 'All',
  catEntry: 'Entry',
  catCore: 'Core',
  catRisk: 'Risk',
  catConflict: 'Conflict',
  catRequirement: 'Requirement',
  catDependency: 'Dependency',
  evDerived: 'Derived',
  evExplicit: 'Explicit',
  anchorsUnit: 'anchors',
  searchPlaceholder: 'Filter nodes or quotes…',
  zoomReset: 'Reset',
  jumpInline: 'Locate →',
  drawerClose: 'Close (Esc)',
  chainHint: 'Full upstream/downstream chain highlighted (← → to step)',
  jumpSpanBtn: 'Locate L{start}-L{end}',
  jumpLineBtn: 'Locate L{line}',
  noFilteredNodes: 'No nodes match the active filter',
  pinNodeTip: 'Select node to fix or ask in chat',
  pinnedCount: '{count} selected',
  sendFixBtn: 'Send to Chat: Propose Fix',
  sendAskBtn: 'Send to Chat: Deep Dive',
  clearPinnedBtn: 'Clear',
  sentToComposerToast: 'Inserted into chat composer with @file citations ✓',
  reviewPending: 'Unreviewed',
  reviewVerified: '✓ Verified',
  reviewFlagged: '⚑ Flagged',
  reviewProgress: 'Verified {done}/{total}',
  hubTabTitle: 'Atlas Hub',
  hubTabDesc: 'Browse workspace .dshatlas architecture & conflict diagrams with live drift healing',
  hubRefreshBtn: 'Refresh',
  hubHealAllBtn: 'Heal All Shifted',
  hubHealingBtn: 'Healing…',
  hubEmptyTitle: 'No .dshatlas diagrams in this workspace yet',
  hubEmptyDesc:
    'Click "Generate Doc-Atlas Diagram" on any code or spec file in the explorer, or ask the agent to map call chains or audit spec-vs-code conflicts.',
  hubStatusSynced: '✓ Synced',
  hubStatusDrifted: 'Healable ({count})',
  hubStatusBroken: 'Edited ({count})',
  hubOpenBtn: 'Open',
  hubSearchPlaceholder: 'Filter by title or source file…',
}

export const ja: Record<CopyKey, string> = {
  viewerTitle: 'Doc-Atlas 検証済み診断図',
  settingSplitTitle: 'ソースを分割ペインで開く',
  settingSplitDesc: 'アンカーをクリックした際、横並びの分割ペインでソースを開きます。',
  settingAutoOpenTitle: '生成完了時に自動で図を開く',
  settingAutoOpenDesc: 'atlas_commit_graph 完了時にサイドバーで自動的に .dshatlas 図を開きます。',
  actionGenerateAtlas: 'Doc-Atlas 診断図を生成',
  actionGenerateShort: '図解生成',
  composerPromptPrefix: 'doc-atlas ワークフロー（atlas_index_source -> atlas_commit_graph）に従い、',
  composerPromptSuffix: ' の行アンカー付き .dshatlas 診断図を生成してください。',
  composerUnavailable: '入力欄が見つかりません。チャットから直接実行してください。',
  emptyTitle: '図データがありません',
  errorTitle: '.dshatlas 解析エラー',
  largeFileNotice: 'この .dshatlas ファイルはサイズ上限を超えています。',
  emptyGuide: 'ファイルツリーまたはエディタ右上の「図解生成」から検証済み .dshatlas を作成できます。',
  badgeVerified: '5段階検証済',
  filesUnit: 'ファイル',
  nodesUnit: 'ノード',
  edgesUnit: 'エッジ',
  driftSynced: 'ハッシュ一致',
  driftChecking: '検証中…',
  driftWarningBadge: 'ソース変更あり',
  driftBanner: '生成後にソースが編集されました。ワンクリックで行番号ズレを自動補正できます。',
  reanchorBtn: '行番号を自動補正',
  reanchoringBtn: '補正中…',
  reanchorSuccess: '{count} 件の行ズレをゼロトークン補正しました ✓',
  reanchorAlreadySynced: 'すべてのアンカーが最新ソースと一致しています ✓',
  reanchorBrokenWarn: '{count} 件の引用箇所が書き換えられました',
  sendBrokenToChatBtn: 'チャットで更新',
  sourceLabel: '参照元：',
  openSourceBtn: '主ファイルを開く',
  viewGraph: 'グラフ',
  viewList: 'リスト',
  viewRaw: 'JSON',
  copyMdBtn: 'MD要約',
  copyMermaidBtn: 'Mermaid',
  exportHtmlBtn: 'HTML出力',
  copyMdDone: 'コピー済 ✓',
  exportHtmlDone: '保存済 ✓',
  fitViewBtn: '全体表示',
  filterAll: 'すべて',
  catEntry: '起点・入口',
  catCore: '中核ロジック',
  catRisk: 'リスク',
  catConflict: '矛盾・衝突',
  catRequirement: '必須要件',
  catDependency: '依存関係',
  evDerived: '横断推論',
  evExplicit: '原文直述',
  anchorsUnit: '根拠',
  searchPlaceholder: 'ノード・引用を検索…',
  zoomReset: 'リセット',
  jumpInline: 'ソースへ →',
  drawerClose: '閉じる (Esc)',
  chainHint: '上流・下流の因果チェーンを強調表示中（← → で移動）',
  jumpSpanBtn: 'L{start}-L{end} へ移動',
  jumpLineBtn: 'L{line} へ移動',
  noFilteredNodes: '一致するノードがありません',
  pinNodeTip: '選択してチャットで修正・質問',
  pinnedCount: '{count} 件選択中',
  sendFixBtn: '修正案をチャットへ依頼',
  sendAskBtn: 'チャットで深掘り質問',
  clearPinnedBtn: '解除',
  sentToComposerToast: 'チャット入力欄に @ファイル 付きで挿入しました ✓',
  reviewPending: '未確認',
  reviewVerified: '✓ 確認済',
  reviewFlagged: '⚑ 要対応',
  reviewProgress: '確認 {done}/{total}',
  hubTabTitle: 'Atlas ハブ',
  hubTabDesc: 'ワークスペース内の .dshatlas 診断図一覧とリアルタイム行ズレ補正',
  hubRefreshBtn: '再スキャン',
  hubHealAllBtn: '一括自動補正',
  hubHealingBtn: '補正中…',
  hubEmptyTitle: '.dshatlas 診断図がまだありません',
  hubEmptyDesc: 'ファイルツリーの「図解生成」またはチャットから設計・コード解析を実行してください。',
  hubStatusSynced: '✓ 同期済',
  hubStatusDrifted: '自動補正可 ({count})',
  hubStatusBroken: '要更新 ({count})',
  hubOpenBtn: '開く',
  hubSearchPlaceholder: 'タイトルまたはパスで絞り込み…',
}

export type ActiveLang = 'zh' | 'en' | 'ja'

let attachedLocale: LocaleServiceLike | undefined
const localListeners = new Set<() => void>()

export function attachLocaleService(service: LocaleServiceLike | undefined): () => void {
  attachedLocale = service
  const disposers: Array<() => void> = []

  if (service && typeof service.register === 'function') {
    try {
      disposers.push(service.register(LOCALE_NS, 'zh', zh))
      disposers.push(service.register(LOCALE_NS, 'en', en))
      disposers.push(service.register(LOCALE_NS, 'ja', ja))
    } catch {
      // Ignore duplicate namespace registration across hot reloads
    }
  }

  for (const fn of localListeners) fn()

  return () => {
    for (const d of disposers) {
      try {
        d()
      } catch {
        // Ignore teardown errors
      }
    }
    if (attachedLocale === service) {
      attachedLocale = undefined
      for (const fn of localListeners) fn()
    }
  }
}

export function resolveActiveLang(): ActiveLang {
  const snap = attachedLocale?.getSnapshot()?.active?.toLowerCase()
  if (snap) {
    if (snap.startsWith('ja')) return 'ja'
    if (snap.startsWith('zh')) return 'zh'
    return 'en'
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    const nav = navigator.language.toLowerCase()
    if (nav.startsWith('ja')) return 'ja'
    if (nav.startsWith('zh')) return 'zh'
    return 'en'
  }
  return 'zh'
}

export function t(key: CopyKey, vars?: Record<string, string | number>): string {
  const lang = resolveActiveLang()
  const dict = lang === 'en' ? en : lang === 'ja' ? ja : zh
  let raw: string = dict[key]
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      raw = raw.replace(`{${k}}`, String(v))
    }
  }
  return raw
}

function subscribeLocale(cb: () => void): () => void {
  localListeners.add(cb)
  const unsubSvc = attachedLocale?.subscribe(cb)
  return () => {
    localListeners.delete(cb)
    unsubSvc?.()
  }
}

export function useAtlasLocale(): ActiveLang {
  return useSyncExternalStore(subscribeLocale, resolveActiveLang, () => 'zh')
}
