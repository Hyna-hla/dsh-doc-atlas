// src/shared/exporters.ts — GFM Brief, Mermaid Flowchart, Offline Standalone HTML & Bi-directional Chat Prompts
import { CARD_H, CARD_W, collectAtlasSourceFiles, computeAtlasLayout } from './layout.ts'
import type {
  ArtifactDriftReport,
  AtlasArtifact,
  AtlasNode,
  NodeCategory,
} from './protocol.ts'

const CATEGORY_HEADINGS: ReadonlyArray<{
  category: NodeCategory
  zh: string
  en: string
  shortTag: string
  cssAccent: string
}> = [
  {
    category: 'conflict',
    zh: '跨处冲突与不一致 (Conflict)',
    en: 'Cross-Source Conflicts',
    shortTag: 'CONFLICT',
    cssAccent: 'crimson',
  },
  {
    category: 'risk',
    zh: '风险红线 (Risk)',
    en: 'Risks & Redlines',
    shortTag: 'RISK',
    cssAccent: 'orangered',
  },
  {
    category: 'requirement',
    zh: '硬性门槛与规格约束 (Requirement)',
    en: 'Hard Requirements',
    shortTag: 'REQ',
    cssAccent: 'darkorange',
  },
  {
    category: 'entry',
    zh: '入口与触发起点 (Entry)',
    en: 'Entry & Triggers',
    shortTag: 'ENTRY',
    cssAccent: 'seagreen',
  },
  {
    category: 'core',
    zh: '核心逻辑与结论 (Core)',
    en: 'Core Logic & Conclusions',
    shortTag: 'CORE',
    cssAccent: 'royalblue',
  },
  {
    category: 'dependency',
    zh: '下游与外部依赖 (Dependency)',
    en: 'Dependencies',
    shortTag: 'DEP',
    cssAccent: 'slategray',
  },
]

function formatMention(pathText: string): string {
  const normalized = pathText.replace(/\\/g, '/').replace(/\/+$/, '')
  return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 1. GFM Markdown Diagnostic Brief (with multi-file citation support).
 */
export function renderAtlasMarkdownBrief(
  artifact: AtlasArtifact,
  lang: 'zh' | 'en' = 'zh'
): string {
  const files = collectAtlasSourceFiles(artifact)
  const lines: string[] = []
  lines.push(`# ${artifact.title}`)
  lines.push('')
  if (lang === 'en') {
    const fileDesc =
      files.length > 1
        ? `\`${artifact.sourceFile}\` (+${files.length - 1} files)`
        : `\`${artifact.sourceFile}\``
    lines.push(
      `> **Source**: ${fileDesc} | **Nodes**: ${artifact.nodes.length} | **Edges**: ${artifact.edges.length}${
        artifact.docSha256 ? ` | **SHA-256**: \`${artifact.docSha256.slice(0, 12)}\`` : ''
      }`
    )
  } else {
    const fileDesc =
      files.length > 1
        ? `\`${artifact.sourceFile}\` 等 ${files.length} 份文件`
        : `\`${artifact.sourceFile}\``
    lines.push(
      `> **源文档**：${fileDesc} ｜ **诊断节点**：${artifact.nodes.length} ｜ **因果连线**：${artifact.edges.length}${
        artifact.docSha256 ? ` ｜ **文档指纹**：\`${artifact.docSha256.slice(0, 12)}\`` : ''
      }`
    )
  }
  lines.push('')

  for (const group of CATEGORY_HEADINGS) {
    const groupNodes = artifact.nodes.filter((n) => n.category === group.category)
    if (groupNodes.length === 0) continue

    lines.push(`## ${lang === 'en' ? group.en : group.zh}`)
    lines.push('')

    for (const node of groupNodes) {
      const evTag =
        node.evidenceType === 'derived'
          ? lang === 'en'
            ? 'Derived'
            : '跨处推导'
          : lang === 'en'
            ? 'Explicit'
            : '原文直述'
      lines.push(`### ${node.label} \`[${evTag}]\``)
      lines.push('')
      lines.push(node.summary)
      lines.push('')
      for (const anchor of node.anchors) {
        const anchorFile = anchor.file?.trim() || artifact.sourceFile
        lines.push(
          `- \`${anchorFile}:L${anchor.startLine}-L${anchor.endLine}\` (\`fp:${anchor.chunkFp}\`): “${anchor.exactQuote}”`
        )
      }
      lines.push('')
    }
  }

  if (artifact.edges.length > 0) {
    const byId = new Map(artifact.nodes.map((n) => [n.id, n.label]))
    lines.push(lang === 'en' ? '## Causal & Call Edges' : '## 因果传导与调用链路')
    lines.push('')
    lines.push(
      lang === 'en'
        ? '| Upstream | Relation | Downstream |'
        : '| 上游节点 | 触发关系 | 下游节点 |'
    )
    lines.push('| :--- | :--- | :--- |')
    for (const e of artifact.edges) {
      const fromLabel = byId.get(e.from) ?? e.from
      const toLabel = byId.get(e.to) ?? e.to
      lines.push(`| ${fromLabel} | **${e.relation}** | ${toLabel} |`)
    }
    lines.push('')
  }

  return lines.join('\n').trimEnd() + '\n'
}

/**
 * 2. GFM-ready Mermaid `flowchart LR` exporter (safe quoted labels & semantic classes).
 */
export function renderAtlasMermaid(artifact: AtlasArtifact): string {
  const safeIdMap = new Map<string, string>()
  artifact.nodes.forEach((n, idx) => {
    const cleaned = n.id.replace(/[^a-zA-Z0-9_]/g, '_')
    const candidate = /^[a-zA-Z_]/.test(cleaned) ? cleaned : `n_${cleaned || idx}`
    safeIdMap.set(n.id, `${candidate}_${idx}`)
  })

  const cleanLabel = (s: string) =>
    s
      .replace(/"/g, "'")
      .replace(/[\r\n]+/g, ' ')
      .trim()

  const lines: string[] = ['flowchart LR']
  lines.push('  classDef conflict stroke:crimson,stroke-width:2.5px;')
  lines.push('  classDef risk stroke:orangered,stroke-width:2px;')
  lines.push('  classDef requirement stroke:darkorange,stroke-width:1.8px;')
  lines.push('  classDef entry stroke:seagreen,stroke-width:1.8px;')
  lines.push('  classDef core stroke:royalblue,stroke-width:1.8px;')
  lines.push('  classDef dependency stroke:slategray,stroke-width:1.4px;')

  const multiFile = collectAtlasSourceFiles(artifact).length > 1

  for (const node of artifact.nodes) {
    const mId = safeIdMap.get(node.id)!
    const first = node.anchors[0]
    const locSuffix = first
      ? multiFile
        ? `<br/>${cleanLabel((first.file || artifact.sourceFile).split(/[\\/]/).pop() || '')}:L${first.startLine}-L${first.endLine}`
        : `<br/>L${first.startLine}-L${first.endLine}`
      : ''
    const tag = node.category.toUpperCase()
    lines.push(`  ${mId}["[${tag}] ${cleanLabel(node.label)}${locSuffix}"]:::${node.category}`)
  }

  for (const edge of artifact.edges) {
    const fromId = safeIdMap.get(edge.from)
    const toId = safeIdMap.get(edge.to)
    if (!fromId || !toId || fromId === toId) continue
    const rel = cleanLabel(edge.relation)
    if (rel) {
      lines.push(`  ${fromId} -->|"${rel}"| ${toId}`)
    } else {
      lines.push(`  ${fromId} --> ${toId}`)
    }
  }

  return lines.join('\n') + '\n'
}

/**
 * 3. Self-contained, zero-CDN, offline-ready single-file interactive HTML report.
 * Adapts automatically to OS light/dark mode (`color-scheme: light dark`), embeds
 * Sugiyama-barycenter Bezier SVG + interactive causal chain highlighting + quote drawer.
 */
export function renderStandaloneAtlasHtml(artifact: AtlasArtifact): string {
  const layout = computeAtlasLayout(artifact.nodes, artifact.edges)
  const files = collectAtlasSourceFiles(artifact)
  const multiFile = files.length > 1

  const catMeta = new Map(CATEGORY_HEADINGS.map((c) => [c.category, c]))

  const svgEdges = layout.validEdges
    .map((edge) => {
      const from = layout.positioned.get(edge.from)
      const to = layout.positioned.get(edge.to)
      if (!from || !to) return ''
      const forward = from.col <= to.col
      const startX = forward ? from.x + CARD_W : from.x
      const startY = from.y + CARD_H / 2
      const endX = forward ? to.x : to.x + CARD_W
      const endY = to.y + CARD_H / 2
      const ctrlOffset = Math.max(46, Math.abs(endX - startX) * 0.45)
      const c1x = forward ? startX + ctrlOffset : startX - ctrlOffset
      const c2x = forward ? endX - ctrlOffset : endX + ctrlOffset
      const pathD = `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`
      const midX = (startX + endX) / 2
      const midY = (startY + endY) / 2
      const pillW = Math.max(46, [...edge.relation].length * 11 + 14)

      return `<g class="atlas-edge" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}">
        <path d="${pathD}" fill="none" class="edge-line" marker-end="url(#atlas-arr)" />
        ${
          edge.relation
            ? `<g transform="translate(${midX}, ${midY})">
                <rect x="${-pillW / 2}" y="-10" width="${pillW}" height="19" rx="6" class="edge-pill" />
                <text x="0" y="3.5" text-anchor="middle" class="edge-text">${escapeHtml(edge.relation)}</text>
              </g>`
            : ''
        }
      </g>`
    })
    .join('\n')

  const htmlCards = Array.from(layout.positioned.values())
    .map((node) => {
      const meta = catMeta.get(node.category) ?? catMeta.get('core')!
      const first = node.anchors[0]
      const anchorFile = first ? first.file?.trim() || artifact.sourceFile : artifact.sourceFile
      const shortFile = anchorFile.split(/[\\/]/).pop() || anchorFile
      const locText = first
        ? `${multiFile ? `${shortFile}:` : ''}L${first.startLine}-L${first.endLine} · fp:${first.chunkFp}`
        : ''

      return `<div class="atlas-card" data-id="${escapeHtml(node.id)}" data-cat="${escapeHtml(node.category)}" style="left:${node.x}px;top:${node.y}px;width:${CARD_W}px;height:${CARD_H}px;--accent:${meta.cssAccent}">
        <div>
          <div class="card-top">
            <span class="cat-badge">${escapeHtml(meta.shortTag)}</span>
            <span class="ev-meta">${node.evidenceType === 'derived' ? '跨处推导' : '原文直述'} · ${node.anchors.length} 锚点</span>
          </div>
          <div class="card-title" title="${escapeHtml(node.label)}">${escapeHtml(node.label)}</div>
          <div class="card-summary" title="${escapeHtml(node.summary)}">${escapeHtml(node.summary)}</div>
        </div>
        <div class="card-foot">${escapeHtml(locText)}</div>
      </div>`
    })
    .join('\n')

  const safeJsonPayload = JSON.stringify({
    sourceFile: artifact.sourceFile,
    nodes: artifact.nodes,
    edges: layout.validEdges,
  }).replace(/</g, '\\u003c')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(artifact.title)} — Doc-Atlas</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: Canvas;
    --fg: CanvasText;
    --surface: color-mix(in srgb, CanvasText 5%, Canvas);
    --surface-active: color-mix(in srgb, royalblue 12%, Canvas);
    --border: color-mix(in srgb, CanvasText 16%, Canvas);
    --muted: color-mix(in srgb, CanvasText 62%, Canvas);
    --brand: royalblue;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    height: 100vh;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    overflow: hidden;
  }
  header {
    padding: 12px 18px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
  }
  .title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 15px; font-weight: 650; }
  .pill {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .sub { font-size: 12px; color: var(--muted); margin-top: 3px; }
  .toolbar { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  button, input {
    font: inherit;
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }
  button { cursor: pointer; }
  button.active {
    border-color: var(--brand);
    color: var(--brand);
    font-weight: 600;
  }
  #canvas-wrap {
    flex: 1;
    overflow: auto;
    position: relative;
    background-image: radial-gradient(color-mix(in srgb, CanvasText 14%, transparent) 1px, transparent 1px);
    background-size: 18px 18px;
  }
  #stage { position: relative; width: ${layout.width}px; height: ${layout.height}px; transform-origin: 0 0; }
  svg { position: absolute; inset: 0; pointer-events: none; }
  .edge-line { stroke: color-mix(in srgb, CanvasText 34%, Canvas); stroke-width: 1.5; }
  .edge-pill { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
  .edge-text { font-size: 10.5px; fill: var(--muted); }
  .atlas-edge.hi .edge-line { stroke: var(--brand); stroke-width: 2.2; }
  .atlas-edge.hi .edge-pill { stroke: var(--brand); }
  .atlas-edge.hi .edge-text { fill: var(--brand); font-weight: 600; }
  .atlas-edge.dim { opacity: 0.14; }
  .atlas-card {
    position: absolute;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-left: 3.5px solid var(--accent);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    transition: opacity 0.15s ease, transform 0.12s ease;
  }
  .atlas-card.sel { background: var(--surface-active); border: 2px solid var(--brand); }
  .atlas-card.dim { opacity: 0.2; }
  .atlas-card.hidden { display: none; }
  .card-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 5px; }
  .cat-badge {
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--accent) 18%, var(--bg));
  }
  .ev-meta { font-size: 10px; color: var(--muted); }
  .card-title { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 4px; }
  .card-summary {
    font-size: 11.5px;
    line-height: 1.42;
    color: var(--muted);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .card-foot { font-size: 10.5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--brand); }
  #drawer {
    display: none;
    border-top: 1px solid var(--border);
    background: var(--surface);
    padding: 12px 18px;
    max-height: 36vh;
    overflow-y: auto;
  }
  .quote-item {
    margin-top: 6px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--bg);
    font-size: 12px;
    line-height: 1.5;
  }
  .quote-loc { font-family: ui-monospace, monospace; font-size: 11px; color: var(--brand); margin-right: 8px; }
</style>
</head>
<body>
<header>
  <div>
    <div class="title-row">
      <h1>${escapeHtml(artifact.title)}</h1>
      <span class="pill">五重门禁已核验 · ${files.length} 文件 / ${artifact.nodes.length} 节点 / ${artifact.edges.length} 连线</span>
    </div>
    <div class="sub">源文档：<code>${escapeHtml(files.join(', '))}</code>${artifact.docSha256 ? ` · SHA-256: <code>${escapeHtml(artifact.docSha256.slice(0, 12))}</code>` : ''}</div>
  </div>
  <div class="toolbar">
    <button type="button" class="cat-btn active" data-filter="all">全部</button>
    <button type="button" class="cat-btn" data-filter="conflict">冲突</button>
    <button type="button" class="cat-btn" data-filter="risk">风险</button>
    <button type="button" class="cat-btn" data-filter="requirement">门槛</button>
    <button type="button" class="cat-btn" data-filter="entry">入口</button>
    <button type="button" class="cat-btn" data-filter="core">核心</button>
    <input id="q" type="search" placeholder="搜索节点或原文引文…" />
  </div>
</header>
<div id="canvas-wrap">
  <div id="stage">
    <svg width="${layout.width}" height="${layout.height}">
      <defs>
        <marker id="atlas-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="GrayText" />
        </marker>
      </defs>
      ${svgEdges}
    </svg>
    ${htmlCards}
  </div>
</div>
<div id="drawer"></div>
<script>
(() => {
  const DATA = ${safeJsonPayload};
  const byId = new Map(DATA.nodes.map(n => [n.id, n]));
  const cards = Array.from(document.querySelectorAll('.atlas-card'));
  const edges = Array.from(document.querySelectorAll('.atlas-edge'));
  const drawer = document.getElementById('drawer');
  let selectedId = null;
  let activeCat = 'all';
  let query = '';

  function traceChain(id) {
    const chain = new Set([id]);
    const parents = new Map(), children = new Map();
    DATA.edges.forEach(e => {
      if (!parents.has(e.to)) parents.set(e.to, []);
      parents.get(e.to).push(e.from);
      if (!children.has(e.from)) children.set(e.from, []);
      children.get(e.from).push(e.to);
    });
    const up = [...(parents.get(id) || [])];
    while (up.length) {
      const c = up.shift();
      if (!chain.has(c)) { chain.add(c); (parents.get(c) || []).forEach(p => up.push(p)); }
    }
    const down = [...(children.get(id) || [])];
    while (down.length) {
      const c = down.shift();
      if (!chain.has(c)) { chain.add(c); (children.get(c) || []).forEach(k => down.push(k)); }
    }
    return chain;
  }

  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  function render() {
    const chain = selectedId ? traceChain(selectedId) : null;
    const visibleIds = new Set();
    cards.forEach(el => {
      const id = el.getAttribute('data-id');
      const node = byId.get(id);
      const catOk = activeCat === 'all' || node.category === activeCat;
      const qOk = !query || node.label.toLowerCase().includes(query) || node.summary.toLowerCase().includes(query) || (node.anchors || []).some(a => a.exactQuote.toLowerCase().includes(query));
      const vis = catOk && qOk;
      el.classList.toggle('hidden', !vis);
      if (vis) visibleIds.add(id);
      el.classList.toggle('sel', id === selectedId);
      el.classList.toggle('dim', Boolean(chain && !chain.has(id)));
    });
    edges.forEach(el => {
      const f = el.getAttribute('data-from'), t = el.getAttribute('data-to');
      const vis = visibleIds.has(f) && visibleIds.has(t);
      el.style.display = vis ? '' : 'none';
      const inChain = chain && chain.has(f) && chain.has(t);
      el.classList.toggle('hi', Boolean(inChain));
      el.classList.toggle('dim', Boolean(chain && !inChain));
    });
    if (selectedId && byId.has(selectedId)) {
      const n = byId.get(selectedId);
      drawer.style.display = 'block';
      drawer.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><strong>' + esc(n.label) + '</strong> <span style="font-size:12px;color:var(--muted);margin-left:8px;flex:1">' + esc(n.summary) + '</span><button id="close-drw">收起 (Esc)</button></div>' +
        (n.anchors || []).map(a => '<div class="quote-item"><span class="quote-loc">[' + esc((a.file || DATA.sourceFile) + ':L' + a.startLine + '-L' + a.endLine + ' · fp:' + a.chunkFp) + ']</span>“' + esc(a.exactQuote) + '”</div>').join('');
      document.getElementById('close-drw').onclick = () => { selectedId = null; render(); };
    } else {
      drawer.style.display = 'none';
    }
  }

  cards.forEach(el => el.addEventListener('click', e => {
    e.stopPropagation();
    const id = el.getAttribute('data-id');
    selectedId = selectedId === id ? null : id;
    render();
  }));
  document.getElementById('canvas-wrap').addEventListener('click', () => { selectedId = null; render(); });
  document.querySelectorAll('.cat-btn').forEach(btn => btn.addEventListener('click', () => {
    document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeCat = btn.getAttribute('data-filter');
    render();
  }));
  document.getElementById('q').addEventListener('input', e => { query = e.target.value.trim().toLowerCase(); render(); });
  window.addEventListener('keydown', e => { if (e.key === 'Escape') { selectedId = null; render(); } });
})();
</script>
</body>
</html>
`
}

/**
 * 4. Bi-directional follow-up prompt builder when the user selects 1..N nodes on the canvas
 * to send back into the DSH composer for concrete code fixes or targeted deep-dives.
 */
export function buildNodesFollowupPrompt(
  artifact: AtlasArtifact,
  selectedNodes: readonly AtlasNode[],
  mode: 'fix' | 'ask',
  lang: 'zh' | 'en' = 'zh',
  artifactPath?: string
): string {
  if (selectedNodes.length === 0) return ''

  const fileMentions = new Set<string>()
  const bulletLines: string[] = []

  for (const node of selectedNodes) {
    const locParts: string[] = []
    for (const a of node.anchors) {
      const f = a.file?.trim() || artifact.sourceFile
      fileMentions.add(formatMention(f))
      locParts.push(`${f}:L${a.startLine}-L${a.endLine}`)
    }
    const locSummary = locParts.join(', ')
    bulletLines.push(`- [${node.category.toUpperCase()}] ${node.label}（${locSummary}）：${node.summary}`)
  }

  const mentionsHeader = Array.from(fileMentions).join(' ')
  if (lang === 'en') {
    const actionInstruction =
      mode === 'fix'
        ? `Based on the verified Doc-Atlas findings below (${mentionsHeader}), propose and apply concrete, minimal fixes for each selected issue${artifactPath ? `, then run atlas_sync_drift on ${artifactPath} to keep anchors synced` : ''}:`
        : `Referring to the exact source spans below (${mentionsHeader}), explain the root cause, edge cases, and impact chain of these selected Doc-Atlas nodes in detail:`
    return `${actionInstruction}\n${bulletLines.join('\n')}`
  }

  const actionInstruction =
    mode === 'fix'
      ? `请结合图谱已定位的原文行区间（${mentionsHeader}），针对以下勾选的 ${selectedNodes.length} 个问题给出最小化具体修改并落盘${artifactPath ? `，修改完成后调用 atlas_sync_drift 同步更新 ${artifactPath}` : ''}：`
      : `请结合图谱锚定的精确行号（${mentionsHeader}），深入剖析以下勾选节点的触发链路、边界条件与影响范围：`
  return `${actionInstruction}\n${bulletLines.join('\n')}`
}

/**
 * 5. Targeted refresh prompt when `atlas_sync_drift` / UI re-anchoring detects edited/deleted quotes.
 */
export function buildBrokenAnchorsPrompt(
  report: ArtifactDriftReport,
  lang: 'zh' | 'en' = 'zh'
): string {
  const files = Array.from(new Set(report.brokenAnchors.map((b) => formatMention(b.file)))).join(' ')
  const items = report.brokenAnchors
    .slice(0, 8)
    .map(
      (b) =>
        `- 节点 ${b.nodeId}「${b.nodeLabel}」(${b.file}:L${b.oldStartLine}-L${b.oldEndLine}) 原引文已变更`
    )
    .join('\n')

  if (lang === 'en') {
    return `Source edits invalidated ${report.brokenAnchors.length} anchor(s) in ${formatMention(report.artifactPath)} (${files}). Re-index the affected file(s) with atlas_index_source and update ${report.artifactPath} via atlas_commit_graph:\n${items}`
  }
  return `图谱 ${formatMention(report.artifactPath)} 中有 ${report.brokenAnchors.length} 处引文随代码修改已变更（涉及 ${files}）。请重新调用 atlas_index_source 读取最新切片，并用 atlas_commit_graph 刷新该图谱：\n${items}`
}
