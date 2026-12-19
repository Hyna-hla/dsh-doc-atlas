import path, { win32 } from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
// src/shared/protocol.ts
const ATLAS_DOT_EXT = ".dshatlas";
// src/host/indexer.ts
/** Normalize CRLF and stray CR to LF so hashes and line numbers match across OS/Git settings. */
function normalizeLineEndings(raw) {
	return raw.replace(/\r\n?/g, "\n");
}
/** Strip whitespace, punctuation, and symbols for quote matching & chunk fingerprinting, without allowing word edits. */
function normalizeForMatch(raw) {
	return raw.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
}
/** Deterministic 4-hex fingerprint over match-normalized text. */
function shortFp(text) {
	return createHash("sha256").update(normalizeForMatch(text), "utf8").digest("hex").slice(0, 4);
}
function indexSourceDocument(rawContent, maxCharsPerChunk = 600) {
	const normalizedContent = normalizeLineEndings(rawContent);
	const docSha256 = createHash("sha256").update(normalizedContent, "utf8").digest("hex");
	const lines = normalizedContent.split("\n");
	const chunks = [];
	let bufLines = [];
	let bufStartLine = 1;
	let bufChars = 0;
	const flush = (endLine) => {
		if (bufLines.length === 0) return;
		const text = bufLines.join("\n").trim();
		if (text.length > 0) chunks.push({
			chunkFp: shortFp(text),
			startLine: bufStartLine,
			endLine,
			text
		});
		bufLines = [];
		bufChars = 0;
	};
	for (let i = 0; i < lines.length; i++) {
		const lineNo = i + 1;
		const line = lines[i] ?? "";
		if (line.trim().length === 0) {
			flush(lineNo - 1);
			continue;
		}
		if (bufLines.length === 0) bufStartLine = lineNo;
		else if (bufChars + line.length > maxCharsPerChunk) {
			flush(lineNo - 1);
			bufStartLine = lineNo;
		}
		bufLines.push(line);
		bufChars += line.length + 1;
	}
	flush(lines.length);
	return {
		normalizedContent,
		totalLines: lines.length,
		docSha256,
		chunks
	};
}
// src/host/prose-lint.ts
/**
* Structural AI clichés and translationese patterns.
* Crucially allows intra-sentence commas (`[^。；！？\n]`) so standard Chinese
* clauses like "不是 A，而是 B" and "不仅 A，更 B" cannot slip through.
*/
const STRUCTURAL_SMELL_RULES = [
	{
		id: "not-a-but-b",
		pattern: /(?:不是|并非|不只是|不单是)[^。；！？\n]{1,38}?(?:而是|而在于)/,
		hint: "删掉「不是……而是……」铺垫模具，直接写具体结论、条件或机制。"
	},
	{
		id: "not-only-but-also",
		pattern: /不仅[^。；！？\n]{1,42}?(?:更|而且还|更是)/,
		hint: "删掉「不仅……更……」递进拔高句式，直接陈述最核心的后果或数字。"
	},
	{
		id: "mechanical-triad",
		pattern: /既[^。；！？\n]{1,24}?又[^。；！？\n]{1,24}?(?:还|也|更)/,
		hint: "避免「既……又……还……」凑三连对称排比，只保留最关键的一两点事实。"
	},
	{
		id: "hollow-signpost",
		pattern: /值得注意的是|需要指出的是|不可否认(?:的是)?|毋庸置疑|众所周知|综上所述|总而言之|归根结底/,
		hint: "删掉「值得注意的是 / 综上所述」等废话路标，首字直入主语或动作。"
	},
	{
		id: "verb-noun-inflation",
		pattern: /进行了[^，。；！？\n]{1,12}的(?:探讨|分析|规定|拆解|阐述|优化|梳理|部署)|呈现出[^，。；！？\n]{1,12}的态势|起到了至关重要的作用|实现了[^，。；！？\n]{1,10}的有效覆盖/,
		hint: "去除名词化公文翻译腔（如「进行了深入的规定」），改为具体动词（如「限定」「要求」「卡死」）。"
	}
];
/** Corporate buzzwords rejected ONLY when absent from the original source document. */
const CONDITIONAL_BUZZWORDS = [
	"赋能",
	"抓手",
	"闭环",
	"颗粒度",
	"底层逻辑",
	"组合拳",
	"全链路",
	"生态位",
	"心智",
	"有机结合",
	"有机协同",
	"全方位"
];
const QUOTED_SPAN_RE = /[“「]([^”」\n]{1,8})[”」]/g;
function codePointLength(text) {
	return [...text.trim()].length;
}
function checkLength(failures, ownerId, fieldName, text, min, max) {
	const len = codePointLength(text);
	if (len < min || len > max) {
		failures.push({
			nodeId: ownerId,
			code: "FIELD_LENGTH_OUT_OF_RANGE",
			message: `${fieldName} 当前长度为 ${len} 字，超出弹性窗口（要求 ${min}-${max} 字）。请精简或补足关键事实。`
		});
		return false;
	}
	return true;
}
function lintGraphProse(normalizedSourceContent, input) {
	const failures = [];
	const checkSmell = (ownerId, fieldName, text) => {
		for (const rule of STRUCTURAL_SMELL_RULES) {
			const matched = text.match(rule.pattern);
			if (matched) {
				failures.push({
					nodeId: ownerId,
					code: "AI_SMELL_DETECTED",
					message: `${fieldName} 命中 AI 腔模具「${matched[0]}」。修改要求：${rule.hint}`
				});
				return;
			}
		}
		const ungroundedQuotes = [];
		for (const match of text.matchAll(QUOTED_SPAN_RE)) {
			const term = match[1]?.trim() ?? "";
			if (term.length >= 2 && !normalizedSourceContent.includes(term)) ungroundedQuotes.push(term);
		}
		if (ungroundedQuotes.length >= 2) {
			failures.push({
				nodeId: ownerId,
				code: "AI_SMELL_DETECTED",
				message: `${fieldName} 连续给非原文词汇加装饰性引号（${ungroundedQuotes.map((q) => `“${q}”`).join("、")}），请仅在引用原文专有定义时保留引号。`
			});
			return;
		}
		for (const buzz of CONDITIONAL_BUZZWORDS) if (text.includes(buzz) && !normalizedSourceContent.includes(buzz)) {
			failures.push({
				nodeId: ownerId,
				code: "AI_SMELL_DETECTED",
				message: `${fieldName} 出现了原文并未使用的空洞黑话「${buzz}」，请替换为具体动作、数值或业务对象。`
			});
			return;
		}
	};
	if (checkLength(failures, "graph.title", "图谱标题(title)", input.title, 4, 40)) checkSmell("graph.title", "图谱标题(title)", input.title);
	for (const node of input.nodes) {
		if (checkLength(failures, node.id, "节点标题(label)", node.label, 3, 20)) checkSmell(node.id, "节点标题(label)", node.label);
		if (checkLength(failures, node.id, "节点摘要(summary)", node.summary, 12, 96)) checkSmell(node.id, "节点摘要(summary)", node.summary);
	}
	for (const edge of input.edges) {
		const edgeOwner = `${edge.from}->${edge.to}`;
		if (checkLength(failures, edgeOwner, "连线关系(relation)", edge.relation, 2, 14)) checkSmell(edgeOwner, "连线关系(relation)", edge.relation);
	}
	return failures;
}
// src/host/verifier.ts
const BANNED_PLACEHOLDERS = /^(todo|tbd|n\/a|wip|\.{2,}|待补充|待定|略|示例节点|占位|测试节点)$/i;
function buildNormalizedRange(lines, startLine, endLine) {
	let normText = "";
	const charToLine = [];
	for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
		const rawLine = lines[lineNo - 1] ?? "";
		for (const ch of rawLine) {
			const normCh = normalizeForMatch(ch);
			if (normCh.length > 0) for (let k = 0; k < normCh.length; k++) {
				normText += normCh[k];
				charToLine.push(lineNo);
			}
		}
	}
	return {
		normText,
		charToLine
	};
}
function formatNumberedExcerpt(lines, startLine, endLine, maxChars = 340) {
	const formatted = [];
	for (let ln = startLine; ln <= endLine; ln++) formatted.push(`L${String(ln).padStart(3, "0")}: ${lines[ln - 1] ?? ""}`);
	const joined = formatted.join("\n");
	return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars)}…`;
}
function resolveCanonicalChunkFp(chunks, lines, startLine, endLine) {
	let bestChunk;
	let bestOverlap = 0;
	for (const chunk of chunks) {
		const overlapStart = Math.max(chunk.startLine, startLine);
		const overlap = Math.min(chunk.endLine, endLine) - overlapStart + 1;
		if (overlap > bestOverlap) {
			bestOverlap = overlap;
			bestChunk = chunk;
		}
	}
	if (bestChunk !== void 0) return bestChunk.chunkFp;
	return shortFp(lines.slice(startLine - 1, endLine).join("\n"));
}
function normalizeRelFileKey(p) {
	return p.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}
/**
* Verify an `AtlasGraphInput` against either a single raw source string (backward-compatible)
* or a map of `{ [relFilePath]: rawSourceContent }` for multi-file architecture & spec-vs-code atlases.
*/
function verifyAtlasGraph(sourceContentOrMap, readonlyInput) {
	const input = structuredClone(readonlyInput);
	const primaryFile = normalizeRelFileKey(input.sourceFile);
	input.sourceFile = primaryFile;
	const indexedByFile = /* @__PURE__ */ new Map();
	if (typeof sourceContentOrMap === "string") {
		const idx = indexSourceDocument(sourceContentOrMap);
		indexedByFile.set(primaryFile, {
			...idx,
			lines: idx.normalizedContent.split("\n")
		});
	} else for (const [k, raw] of Object.entries(sourceContentOrMap)) {
		const normKey = normalizeRelFileKey(k);
		const idx = indexSourceDocument(raw);
		indexedByFile.set(normKey, {
			...idx,
			lines: idx.normalizedContent.split("\n")
		});
	}
	const primaryDoc = indexedByFile.get(primaryFile);
	if (!primaryDoc) return {
		ok: false,
		errors: [{
			nodeId: "graph.sourceFile",
			code: "MISSING_SOURCE_FILE",
			message: `未加载主源文档 "${primaryFile}" 的原文内容。`
		}]
	};
	const errors = [];
	if (!Array.isArray(input.nodes) || input.nodes.length === 0) return {
		ok: false,
		errors: [{
			nodeId: "graph.nodes",
			code: "EMPTY_GRAPH",
			message: "图谱至少需要包含 1 个有效诊断节点（nodes 不能为空数组）。"
		}]
	};
	const nodeIdSet = /* @__PURE__ */ new Set();
	for (const node of input.nodes) {
		const trimmedId = node.id.trim();
		node.id = trimmedId;
		if (trimmedId.length === 0 || nodeIdSet.has(trimmedId)) errors.push({
			nodeId: trimmedId || "(empty)",
			code: "DUPLICATE_NODE_ID",
			message: `节点 ID "${trimmedId}" 重复或为空，每个节点必须具备唯一短 ID。`
		});
		nodeIdSet.add(trimmedId);
	}
	for (const edge of input.edges) {
		edge.from = edge.from.trim();
		edge.to = edge.to.trim();
		edge.relation = edge.relation.trim();
		if (!nodeIdSet.has(edge.from) || !nodeIdSet.has(edge.to)) {
			errors.push({
				nodeId: `${edge.from}->${edge.to}`,
				code: "DANGLING_EDGE",
				message: `连线引用了不存在的节点 ID（from="${edge.from}", to="${edge.to}"）。`
			});
			continue;
		}
		if (edge.from === edge.to) errors.push({
			nodeId: `${edge.from}->${edge.to}`,
			code: "SELF_LOOP_EDGE",
			message: `禁止节点连向自身的自环连线（"${edge.from}" -> "${edge.to}"），请改为真实上下游节点关系或移除该边。`
		});
		if (BANNED_PLACEHOLDERS.test(edge.relation)) errors.push({
			nodeId: `${edge.from}->${edge.to}`,
			code: "PLACEHOLDER_TEXT",
			message: `连线 "${edge.from}->${edge.to}" 的 relation 含有未完成占位文本。`
		});
	}
	if (BANNED_PLACEHOLDERS.test(input.title.trim())) errors.push({
		nodeId: "graph.title",
		code: "PLACEHOLDER_TEXT",
		message: "图谱标题含有未完成的占位文本，请填写真实分析主题。"
	});
	input.title = input.title.trim();
	for (const node of input.nodes) {
		node.label = node.label.trim();
		node.summary = node.summary.trim();
		if (BANNED_PLACEHOLDERS.test(node.label) || BANNED_PLACEHOLDERS.test(node.summary)) {
			errors.push({
				nodeId: node.id,
				code: "PLACEHOLDER_TEXT",
				message: `节点 "${node.id}" 含有未完成的占位文本（如 TODO / 待补充），请填写真实诊断结论或删除该节点。`
			});
			continue;
		}
		const requiresMultiAnchor = node.evidenceType === "derived" || node.category === "conflict";
		if (node.category === "conflict") node.evidenceType = "derived";
		const minAnchors = requiresMultiAnchor ? 2 : 1;
		if (!Array.isArray(node.anchors) || node.anchors.length < minAnchors) {
			errors.push({
				nodeId: node.id,
				code: "INSUFFICIENT_DERIVED_ANCHORS",
				message: requiresMultiAnchor ? `节点 "${node.id}" 属于跨处推导/冲突节点（${node.category}），至少需要绑定 2 处不同位置或不同文件的原文锚点支撑。` : `节点 "${node.id}" 缺少原文锚点（anchors）。`
			});
			continue;
		}
		let validAnchorsOnNode = 0;
		for (const anchor of node.anchors) {
			anchor.exactQuote = anchor.exactQuote.trim();
			const targetFile = anchor.file && anchor.file.trim().length > 0 ? normalizeRelFileKey(anchor.file) : primaryFile;
			if (targetFile === primaryFile) delete anchor.file;
			else anchor.file = targetFile;
			const targetDoc = indexedByFile.get(targetFile);
			if (!targetDoc) {
				errors.push({
					nodeId: node.id,
					code: "MISSING_SOURCE_FILE",
					message: `锚点引用的源文档 "${targetFile}" 不存在或未加载，请核对工作区相对路径。`
				});
				continue;
			}
			const { lines, chunks } = targetDoc;
			if (!Number.isInteger(anchor.startLine) || !Number.isInteger(anchor.endLine) || anchor.startLine < 1 || anchor.endLine > lines.length || anchor.startLine > anchor.endLine) {
				errors.push({
					nodeId: node.id,
					code: "LINE_OUT_OF_RANGE",
					message: `文件 "${targetFile}" 的锚点行号 L${anchor.startLine}-L${anchor.endLine} 超出有效范围（共 ${lines.length} 行）。`
				});
				continue;
			}
			if (anchor.endLine - anchor.startLine + 1 > 25) {
				errors.push({
					nodeId: node.id,
					code: "SPAN_TOO_WIDE",
					message: `文件 "${targetFile}" 锚点跨度 L${anchor.startLine}-L${anchor.endLine} 过大（单锚点上限 25 行），请定位到具体段落或函数行号。`
				});
				continue;
			}
			const normQuote = normalizeForMatch(anchor.exactQuote);
			if (normQuote.length < 8) {
				errors.push({
					nodeId: node.id,
					code: "QUOTE_TOO_SHORT",
					message: `锚点 exactQuote 过短（去标点空白后需不少于 8 个有效字符），请逐字截取完整关键语句或代码行。`
				});
				continue;
			}
			const exactRange = buildNormalizedRange(lines, anchor.startLine, anchor.endLine);
			let matchIdx = exactRange.normText.indexOf(normQuote);
			let activeMap = exactRange.charToLine;
			if (matchIdx === -1) {
				const windowRange = buildNormalizedRange(lines, Math.max(1, anchor.startLine - 3), Math.min(lines.length, anchor.endLine + 3));
				matchIdx = windowRange.normText.indexOf(normQuote);
				activeMap = windowRange.charToLine;
			}
			if (matchIdx !== -1) {
				const tightStart = activeMap[matchIdx];
				const tightEnd = activeMap[matchIdx + normQuote.length - 1];
				anchor.startLine = tightStart;
				anchor.endLine = tightEnd;
				anchor.chunkFp = resolveCanonicalChunkFp(chunks, lines, tightStart, tightEnd);
				validAnchorsOnNode += 1;
			} else {
				const winStart = Math.max(1, anchor.startLine - 3);
				const winEnd = Math.min(lines.length, anchor.endLine + 3);
				errors.push({
					nodeId: node.id,
					code: "QUOTE_NOT_FOUND_IN_SOURCE",
					message: `在 "${targetFile}" 的 L${anchor.startLine}-L${anchor.endLine}（及上下 3 行窗口）内未找到逐字引文 "${anchor.exactQuote}"。严禁意译或改写，请对照下方真实行号逐字截取：`,
					actualSourceExcerpt: `[${targetFile}]\n${formatNumberedExcerpt(lines, winStart, winEnd)}`
				});
			}
		}
		if (requiresMultiAnchor && validAnchorsOnNode >= 2) {
			const distinctLocations = new Set(node.anchors.map((a) => `${a.file ?? primaryFile}:${a.startLine}:${a.endLine}`));
			const distinctFilePlusQuote = new Set(node.anchors.map((a) => `${a.file ?? primaryFile}::${normalizeForMatch(a.exactQuote)}`));
			if (distinctLocations.size < 2 || distinctFilePlusQuote.size < 2) errors.push({
				nodeId: node.id,
				code: "DUPLICATE_DERIVED_ANCHORS",
				message: `节点 "${node.id}"（${node.category} / derived）提供的多个锚点指向同一文件的同一处原句。请绑定至少 2 处不同位置或跨文件的真实引文证据。`
			});
		}
	}
	const combinedSourceCorpus = Array.from(indexedByFile.values()).map((d) => d.normalizedContent).join("\n\n");
	errors.push(...lintGraphProse(combinedSourceCorpus, input));
	if (errors.length > 0) return {
		ok: false,
		errors
	};
	const sourceHashes = {};
	sourceHashes[primaryFile] = primaryDoc.docSha256;
	for (const node of input.nodes) for (const anchor of node.anchors) {
		const f = anchor.file ?? primaryFile;
		const doc = indexedByFile.get(f);
		if (doc) sourceHashes[f] = doc.docSha256;
	}
	return {
		ok: true,
		docSha256: primaryDoc.docSha256,
		sourceHashes,
		normalizedGraph: input
	};
}
// src/host/drift.ts
/**
* Line ranges are the unit of identity. Keep overlapping matches on distinct
* lines, but collapse repeated words that resolve to the very same range.
*/
function matchingRanges({ normText: haystack, charToLine }, needle) {
	const positions = [];
	if (needle.length === 0) return positions;
	let fromIndex = 0;
	while (fromIndex <= haystack.length - needle.length) {
		const idx = haystack.indexOf(needle, fromIndex);
		if (idx === -1) break;
		const previous = positions.at(-1);
		if (previous === void 0 || charToLine[previous] !== charToLine[idx] || charToLine[previous + needle.length - 1] !== charToLine[idx + needle.length - 1]) positions.push(idx);
		fromIndex = idx + 1;
	}
	return positions;
}
/**
* Deterministically inspect every `SourceAnchor` in an `AtlasArtifact` against current
* workspace file contents. When lines shifted due to edits elsewhere in the file,
* `autoHeal: true` re-snaps `[startLine, endLine]` + `chunkFp` + `sourceHashes` in
* milliseconds with zero LLM token cost.
*/
async function inspectAndHealArtifact(artifactPath, readonlyArtifact, readSourceByRelPath, options = {}) {
	const autoHeal = options.autoHeal ?? true;
	const working = structuredClone(readonlyArtifact);
	const primaryFile = normalizeRelFileKey(working.sourceFile);
	working.sourceFile = primaryFile;
	const docCache = /* @__PURE__ */ new Map();
	const getIndexedFile = async (relFile) => {
		const norm = normalizeRelFileKey(relFile);
		if (docCache.has(norm)) return docCache.get(norm);
		const raw = await readSourceByRelPath(norm);
		if (raw === null) {
			docCache.set(norm, null);
			return null;
		}
		const indexed = indexSourceDocument(raw);
		const lines = indexed.normalizedContent.split("\n");
		const fullRange = buildNormalizedRange(lines, 1, lines.length);
		const entry = {
			docSha256: indexed.docSha256,
			lines,
			chunks: indexed.chunks,
			fullRange
		};
		docCache.set(norm, entry);
		return entry;
	};
	await getIndexedFile(primaryFile);
	let totalAnchors = 0;
	let syncedAnchors = 0;
	let shiftedAnchors = 0;
	let mutated = false;
	const brokenAnchors = [];
	for (const node of working.nodes) for (const anchor of node.anchors) {
		totalAnchors += 1;
		const targetFile = anchor.file && anchor.file.trim().length > 0 ? normalizeRelFileKey(anchor.file) : primaryFile;
		const liveDoc = await getIndexedFile(targetFile);
		if (!liveDoc) {
			brokenAnchors.push({
				nodeId: node.id,
				nodeLabel: node.label,
				file: targetFile,
				oldStartLine: anchor.startLine,
				oldEndLine: anchor.endLine,
				exactQuote: anchor.exactQuote,
				reason: "SOURCE_FILE_MISSING"
			});
			continue;
		}
		const normQuote = normalizeForMatch(anchor.exactQuote);
		if (normQuote.length === 0) {
			brokenAnchors.push({
				nodeId: node.id,
				nodeLabel: node.label,
				file: targetFile,
				oldStartLine: anchor.startLine,
				oldEndLine: anchor.endLine,
				exactQuote: anchor.exactQuote,
				reason: "QUOTE_MODIFIED_OR_DELETED"
			});
			continue;
		}
		const { lines, chunks, fullRange } = liveDoc;
		if (anchor.startLine >= 1 && anchor.endLine <= lines.length && anchor.startLine <= anchor.endLine) {
			const currentSpan = buildNormalizedRange(lines, anchor.startLine, anchor.endLine);
			const localMatches = matchingRanges(currentSpan, normQuote);
			if (localMatches.length > 1) {
				brokenAnchors.push({
					nodeId: node.id,
					nodeLabel: node.label,
					file: targetFile,
					oldStartLine: anchor.startLine,
					oldEndLine: anchor.endLine,
					exactQuote: anchor.exactQuote,
					reason: "AMBIGUOUS_MULTIPLE_MATCHES"
				});
				continue;
			}
			const exactIdx = localMatches[0];
			if (exactIdx !== void 0) {
				const tightStart = currentSpan.charToLine[exactIdx];
				const tightEnd = currentSpan.charToLine[exactIdx + normQuote.length - 1];
				const freshFp = resolveCanonicalChunkFp(chunks, lines, tightStart, tightEnd);
				if (tightStart === anchor.startLine && tightEnd === anchor.endLine) {
					syncedAnchors += 1;
					if (autoHeal && anchor.chunkFp !== freshFp) {
						anchor.chunkFp = freshFp;
						mutated = true;
					}
					continue;
				}
				shiftedAnchors += 1;
				if (autoHeal) {
					anchor.startLine = tightStart;
					anchor.endLine = tightEnd;
					anchor.chunkFp = freshFp;
					mutated = true;
				}
				continue;
			}
		}
		const allMatches = matchingRanges(fullRange, normQuote);
		if (allMatches.length === 0) {
			const excerptStart = Math.max(1, Math.min(lines.length, anchor.startLine - 3));
			const excerptEnd = Math.max(excerptStart, Math.min(lines.length, anchor.endLine + 3));
			brokenAnchors.push({
				nodeId: node.id,
				nodeLabel: node.label,
				file: targetFile,
				oldStartLine: anchor.startLine,
				oldEndLine: anchor.endLine,
				exactQuote: anchor.exactQuote,
				reason: "QUOTE_MODIFIED_OR_DELETED",
				currentNeighborhoodExcerpt: lines.length > 0 ? formatNumberedExcerpt(lines, excerptStart, excerptEnd, 280) : void 0
			});
			continue;
		}
		let chosenIdx;
		if (allMatches.length === 1) chosenIdx = allMatches[0];
		else {
			const nearby = allMatches.filter((charIdx) => {
				const ln = fullRange.charToLine[charIdx] ?? 0;
				return Math.abs(ln - anchor.startLine) <= 35;
			});
			if (nearby.length === 1) chosenIdx = nearby[0];
		}
		if (chosenIdx === void 0) {
			brokenAnchors.push({
				nodeId: node.id,
				nodeLabel: node.label,
				file: targetFile,
				oldStartLine: anchor.startLine,
				oldEndLine: anchor.endLine,
				exactQuote: anchor.exactQuote,
				reason: "AMBIGUOUS_MULTIPLE_MATCHES"
			});
			continue;
		}
		const newStart = fullRange.charToLine[chosenIdx];
		const newEnd = fullRange.charToLine[chosenIdx + normQuote.length - 1];
		const newFp = resolveCanonicalChunkFp(chunks, lines, newStart, newEnd);
		shiftedAnchors += 1;
		if (autoHeal) {
			anchor.startLine = newStart;
			anchor.endLine = newEnd;
			anchor.chunkFp = newFp;
			mutated = true;
		}
	}
	const freshHashes = {};
	let hashChanged = false;
	for (const [fileKey, doc] of docCache.entries()) if (doc) {
		freshHashes[fileKey] = doc.docSha256;
		if (working.sourceHashes?.[fileKey] !== doc.docSha256) hashChanged = true;
	}
	const primaryLive = docCache.get(primaryFile);
	if (primaryLive && working.docSha256 !== primaryLive.docSha256) hashChanged = true;
	let overallStatus;
	let healedArtifact = null;
	if (brokenAnchors.length > 0) overallStatus = "NEEDS_MODEL_UPDATE";
	else if (shiftedAnchors > 0 || hashChanged) {
		if (autoHeal) {
			if (primaryLive) working.docSha256 = primaryLive.docSha256;
			working.sourceHashes = freshHashes;
			if (mutated || hashChanged) healedArtifact = working;
			overallStatus = "AUTO_HEALED";
		} else overallStatus = "DRIFT_DETECTED";
	} else overallStatus = "SYNCED";
	return {
		report: {
			artifactPath,
			title: working.title,
			overallStatus,
			totalAnchors,
			syncedAnchors,
			shiftedAnchors,
			brokenAnchors
		},
		healedArtifact
	};
}
/** Discover all `*.dshatlas` relative paths inside `<workspaceRoot>/<artifactDir>`. */
async function listWorkspaceAtlasRelPaths(workspaceRoot, artifactDir) {
	const absDir = path.resolve(workspaceRoot, artifactDir);
	let entries;
	try {
		entries = await readdir(absDir, { withFileTypes: true });
	} catch (err) {
		if (err.code === "ENOENT") return [];
		throw err;
	}
	const out = [];
	for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) if (entry.isFile() && entry.name.toLowerCase().endsWith(".dshatlas")) {
		const rel = path.posix.join(artifactDir.replace(/\\/g, "/"), entry.name);
		out.push(rel);
	}
	return out;
}
// src/host/dsh-go-card.ts
const MAX_CARD_UTF8_BYTES = 7680;
function sanitizeLosslessJson(value) {
	if (value === null) return null;
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") return Number.isFinite(value) ? value : void 0;
	if (Array.isArray(value)) {
		const out = [];
		for (const item of value) {
			const cleaned = sanitizeLosslessJson(item);
			if (cleaned !== void 0) out.push(cleaned);
		}
		return out;
	}
	if (typeof value === "object") {
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			const cleaned = sanitizeLosslessJson(v);
			if (cleaned !== void 0) out[k] = cleaned;
		}
		return out;
	}
}
/**
* Attach a `dsh-go/view` native card payload alongside DSH Web's own `presentationMeta`
* fields. Never throws (protecting `defineTool`'s post-success projection) and drops
* the mobile view cleanly if serialized JSON would exceed 7.5 KiB.
*/
function withDshGoCard(baseMeta, buildView) {
	try {
		const view = buildView();
		if (!view) return baseMeta;
		const cleanedView = sanitizeLosslessJson(view);
		if (!cleanedView) return baseMeta;
		const candidate = {
			...baseMeta,
			"dsh-go/view": cleanedView
		};
		return Buffer.byteLength(JSON.stringify(candidate), "utf8") <= MAX_CARD_UTF8_BYTES ? candidate : baseMeta;
	} catch {
		return baseMeta;
	}
}
const WSL_LOCALHOST_ROOT = /^\\\\wsl\.localhost\\([^\\]+)(?:\\|$)/i;
const REMOTE_MIRROR_ROOT = /^(.*\\\.dsh\\remote-workspaces\\[^\\]+\\[^\\]+)(?:\\|$)/i;
const REMOTE_META_FILE = ".dsh-remote-meta.json";
const remoteMetaCache = /* @__PURE__ */ new Map();
function readRemoteMirrorPath(mirrorRoot) {
	const metaPath = win32.join(mirrorRoot, REMOTE_META_FILE);
	let mtimeMs;
	try {
		mtimeMs = statSync(metaPath).mtimeMs;
	} catch {
		remoteMetaCache.delete(mirrorRoot);
		return;
	}
	const cached = remoteMetaCache.get(mirrorRoot);
	if (cached && cached.mtimeMs === mtimeMs) return cached.remotePath;
	let remotePath;
	try {
		const parsed = JSON.parse(readFileSync(metaPath, "utf8"));
		if (typeof parsed?.remotePath === "string" && parsed.remotePath.startsWith("/")) remotePath = parsed.remotePath;
	} catch {
		remotePath = void 0;
	}
	remoteMetaCache.set(mirrorRoot, {
		mtimeMs,
		remotePath
	});
	return remotePath;
}
/**
* Reinterpret POSIX-rooted paths (`/srv/app/...`) when the Windows host session is rooted
* in a WSL UNC workspace or a `ds-harness-remote` mirror directory.
*/
function projectSessionNamespacePath(workspaceRoot, targetPath, platform = process.platform) {
	if (platform !== "win32" || !/^\/(?!\/)/.test(targetPath)) return targetPath;
	const normalizedCwd = workspaceRoot.replace(/\//g, "\\");
	const wslMatch = WSL_LOCALHOST_ROOT.exec(normalizedCwd);
	if (wslMatch !== null) {
		const distroRoot = `\\\\wsl.localhost\\${wslMatch[1]}`;
		const rel = targetPath.slice(1).replace(/\//g, "\\");
		return win32.resolve(distroRoot, rel);
	}
	const mirrorMatch = REMOTE_MIRROR_ROOT.exec(normalizedCwd);
	if (mirrorMatch !== null) {
		const mirrorRoot = mirrorMatch[1];
		const remoteBase = readRemoteMirrorPath(mirrorRoot)?.replace(/\/+$/, "");
		if (remoteBase !== void 0) {
			if (targetPath === remoteBase) return win32.resolve(mirrorRoot);
			if (targetPath.startsWith(`${remoteBase}/`)) {
				const rel = targetPath.slice(remoteBase.length + 1).replace(/\//g, "\\");
				return win32.resolve(mirrorRoot, rel);
			}
		}
	}
	return targetPath;
}
function isSubPath(rootPath, candidatePath) {
	const normRoot = process.platform === "win32" ? rootPath.toLowerCase() : rootPath;
	const normCandidate = process.platform === "win32" ? candidatePath.toLowerCase() : candidatePath;
	const rel = path.relative(normRoot, normCandidate);
	return rel === "" || !rel.startsWith("..") && !path.isAbsolute(rel);
}
/**
* Resolve and confine `targetPath` strictly inside `workspaceRoot`, guarding against
* `../` traversal, cross-drive jumps, and symlink escapes (`realpath`).
*/
async function resolveSafeWorkspacePath(workspaceRoot, targetPath, mode) {
	if (!targetPath || targetPath.trim().length === 0) throw new Error("路径不能为空。");
	const projected = projectSessionNamespacePath(workspaceRoot, targetPath.trim());
	const rootAbs = path.resolve(workspaceRoot);
	const resolved = path.resolve(rootAbs, projected);
	if (!isSubPath(rootAbs, resolved)) throw new Error(`路径越界拦截：禁止访问工作区以外的路径 "${targetPath}"`);
	const rootReal = await realpath(rootAbs).catch(() => rootAbs);
	if (mode === "read") {
		let targetReal;
		try {
			targetReal = await realpath(resolved);
		} catch (err) {
			if (err.code === "ENOENT") throw new Error(`源文档不存在："${targetPath}"`);
			throw err;
		}
		if (!isSubPath(rootReal, targetReal)) throw new Error(`路径越界拦截：禁止通过符号链接访问工作区外部文件 "${targetPath}"`);
	} else {
		let cursor = resolved;
		while (true) try {
			const st = await lstat(cursor);
			if (st.isSymbolicLink() || st.isDirectory() || cursor === resolved) {
				if (!isSubPath(rootReal, await realpath(cursor))) throw new Error(`路径越界拦截：禁止通过符号链接写入工作区外部路径 "${targetPath}"`);
			}
			break;
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
			const parent = path.dirname(cursor);
			if (parent === cursor) break;
			cursor = parent;
		}
	}
	return {
		abs: resolved,
		rel: path.relative(rootAbs, resolved).split(path.sep).join("/")
	};
}
function getDshFs(ctx) {
	const candidate = ctx.get("fs");
	if (candidate && typeof candidate.resolve === "function" && typeof candidate.readText === "function" && typeof candidate.writeText === "function") return candidate;
}
/**
* Read UTF-8 text through `ctx.fs` when mounted (cooperating with `@deepseek-ai/dsh-fs-sandbox`
* and file-trace plugins), with binary NUL & 2 MiB size guards and seamless `node:fs` fallback.
*/
async function readWorkspaceTextFile(ctx, absPath, workspaceRoot, signal) {
	const info = await stat(absPath);
	if (!info.isFile()) throw new Error(`目标路径不是普通文本文件："${absPath}"`);
	if (info.size > 2097152) throw new Error(`源文档体积过大（${(info.size / 1024 / 1024).toFixed(2)} MiB，上限 2.00 MiB），请拆分为子章节后再建立单页图谱。`);
	const dshFs = getDshFs(ctx);
	let raw;
	if (dshFs) {
		const target = await dshFs.resolve(absPath, {
			cwd: workspaceRoot,
			signal
		});
		raw = await dshFs.readText(target, signal);
	} else raw = await readFile(absPath, {
		encoding: "utf8",
		signal
	});
	if (raw.includes("\0")) throw new Error("目标文件包含二进制 NUL 字节，仅支持对纯文本文档构建诊断图谱。");
	return raw;
}
/**
* Write UTF-8 text atomically through `ctx.fs` when mounted so `fs/observed` listeners
* (`dsh-turn-rewind`, `dsh-file-trace`, `dsh-better-sidebar` Changes & open viewer auto-reload)
* are notified immediately, falling back to `node:fs/promises` otherwise.
*/
async function writeWorkspaceTextFile(ctx, absPath, workspaceRoot, content, signal) {
	await mkdir(path.dirname(absPath), { recursive: true });
	const dshFs = getDshFs(ctx);
	if (dshFs) {
		const target = await dshFs.resolve(absPath, {
			cwd: workspaceRoot,
			signal
		});
		await dshFs.writeText(target, content, void 0, signal);
		return;
	}
	await writeFile(absPath, content, {
		encoding: "utf8",
		signal
	});
}
// src/host/hub-route.ts
const ATLAS_ROUTE_PREFIX = "/doc-atlas";
const OPEN_POLL_HOLD_MS = 22e3;
const MAX_QUEUED_OPENS_PER_SESSION = 32;
const MAX_JSON_BODY_BYTES = 65536;
/**
* Per-session bounded FIFO queue + long-poll waiter table so `atlas_commit_graph`
* immediately pops open the generated `.dshatlas` diagram in the calling session's sidebar.
*/
var AtlasOpenRegistry = class {
	queues = /* @__PURE__ */ new Map();
	waiters = /* @__PURE__ */ new Map();
	disposed = false;
	enqueue(sessionId, artifactPath, title) {
		if (this.disposed || !sessionId) return { delivered: false };
		const event = {
			id: randomUUID(),
			sessionId,
			artifactPath,
			title
		};
		const sessionWaiters = this.waiters.get(sessionId);
		if (sessionWaiters && sessionWaiters.size > 0) {
			const active = [...sessionWaiters];
			sessionWaiters.clear();
			this.waiters.delete(sessionId);
			for (const w of active) {
				w.cleanup();
				w.resolve(event);
			}
			return { delivered: true };
		}
		const list = this.queues.get(sessionId) ?? [];
		list.push(event);
		if (list.length > MAX_QUEUED_OPENS_PER_SESSION) list.splice(0, list.length - MAX_QUEUED_OPENS_PER_SESSION);
		this.queues.set(sessionId, list);
		return { delivered: false };
	}
	wait(sessionId, signal, timeoutMs = OPEN_POLL_HOLD_MS) {
		if (this.disposed || signal.aborted) return Promise.resolve(null);
		const queued = this.queues.get(sessionId);
		if (queued && queued.length > 0) {
			const next = queued.shift();
			if (queued.length === 0) this.queues.delete(sessionId);
			return Promise.resolve(next);
		}
		return new Promise((resolve) => {
			let set = this.waiters.get(sessionId);
			if (!set) {
				set = /* @__PURE__ */ new Set();
				this.waiters.set(sessionId, set);
			}
			const cleanup = () => {
				clearTimeout(waiter.timer);
				signal.removeEventListener("abort", onAbort);
				const current = this.waiters.get(sessionId);
				current?.delete(waiter);
				if (current && current.size === 0) this.waiters.delete(sessionId);
			};
			const onAbort = () => {
				cleanup();
				resolve(null);
			};
			const waiter = {
				resolve,
				cleanup,
				timer: setTimeout(() => {
					cleanup();
					resolve(null);
				}, timeoutMs)
			};
			set.add(waiter);
			signal.addEventListener("abort", onAbort, { once: true });
		});
	}
	dispose() {
		this.disposed = true;
		this.queues.clear();
		for (const set of this.waiters.values()) for (const w of set) {
			w.cleanup();
			w.resolve(null);
		}
		this.waiters.clear();
	}
};
function writeJson(res, status, body) {
	if (res.headersSent) {
		res.destroy?.();
		return;
	}
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(body));
}
async function readJsonBody(req) {
	const chunks = [];
	let total = 0;
	for await (const chunk of req) {
		const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
		total += buf.length;
		if (total > MAX_JSON_BODY_BYTES) throw new Error("Request payload exceeds 64 KiB limit");
		chunks.push(buf);
	}
	const text = Buffer.concat(chunks).toString("utf8").trim();
	if (!text) return {};
	const parsed = JSON.parse(text);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Expected JSON object body");
	return parsed;
}
async function resolveRouteSessionCwd(ctx, sessionId, clientCwdHint, configuredRoot) {
	if (configuredRoot && configuredRoot.trim().length > 0) return configuredRoot;
	const liveSession = ctx.get("sessions")?.get(sessionId);
	if (liveSession) {
		const committed = ctx.get("workingDirectory")?.get(liveSession);
		if (committed && committed.trim() !== "") return committed;
		if (liveSession.header?.cwd) return liveSession.header.cwd;
	}
	const persistence = ctx.get("sessionPersistence");
	if (typeof persistence?.stat === "function") {
		const snap = await persistence.stat(sessionId).catch(() => void 0);
		if (snap?.header?.cwd) return snap.header.cwd;
	}
	if (clientCwdHint && clientCwdHint.trim() !== "") return clientCwdHint;
	return process.cwd();
}
function registerAtlasRoutes(ctx, openRegistry, config = {}) {
	const webServer = ctx.get("webServer");
	if (!webServer || typeof webServer.register !== "function") return () => {};
	const artifactDir = config.artifactDir ?? ".dsh-atlas";
	const isAdmittedVerdict = (verdict) => !(verdict !== null && typeof verdict === "object" && "rejection" in verdict);
	let admitViaAuthChild;
	ctx.inject(["connection.authentication"], (authCtx) => {
		const conn = authCtx.get("connection");
		if (typeof conn?.admit === "function") {
			const admitFn = conn.admit;
			admitViaAuthChild = (req) => isAdmittedVerdict(admitFn.call(conn, req));
		}
	});
	const checkAdmitted = (req) => {
		const conn = ctx.get("connection");
		if (!conn) return false;
		if (typeof conn.requestRejection === "function") return conn.requestRejection.call(conn, req) === void 0;
		if (admitViaAuthChild !== void 0) return admitViaAuthChild(req);
		if (typeof conn.admit === "function") return isAdmittedVerdict(conn.admit.call(conn, req));
		return false;
	};
	return webServer.register({
		kind: "prefix",
		path: ATLAS_ROUTE_PREFIX,
		handler: async (req, res) => {
			if (!checkAdmitted(req)) {
				writeJson(res, 403, {
					ok: false,
					error: {
						code: "forbidden",
						message: "forbidden"
					}
				});
				return;
			}
			const url = new URL(req.url ?? "/", "http://dsh.internal");
			const pathname = url.pathname.replace(/\/+$/, "");
			if (pathname === `/doc-atlas/open`) {
				if (req.method !== "GET") {
					writeJson(res, 405, {
						ok: false,
						error: {
							code: "method-error",
							message: "GET required"
						}
					});
					return;
				}
				const sessionId = url.searchParams.get("sessionId") ?? "";
				if (!sessionId) {
					writeJson(res, 400, {
						ok: false,
						error: {
							code: "bad-request",
							message: "sessionId required"
						}
					});
					return;
				}
				const ctrl = new AbortController();
				let socketClosed = false;
				const onClose = () => {
					socketClosed = true;
					ctrl.abort();
				};
				res.once?.("close", onClose);
				try {
					const event = await openRegistry.wait(sessionId, ctrl.signal, OPEN_POLL_HOLD_MS);
					if (socketClosed) return;
					writeJson(res, 200, {
						ok: true,
						value: { event }
					});
				} finally {
					res.off?.("close", onClose);
				}
				return;
			}
			if (pathname === `/doc-atlas/api`) {
				if (req.method !== "POST") {
					writeJson(res, 405, {
						ok: false,
						error: {
							code: "method-error",
							message: "POST required"
						}
					});
					return;
				}
				let body;
				try {
					body = await readJsonBody(req);
				} catch (err) {
					writeJson(res, 400, {
						ok: false,
						error: {
							code: "bad-request",
							message: err instanceof Error ? err.message : "Invalid JSON"
						}
					});
					return;
				}
				const action = typeof body["action"] === "string" ? body["action"] : "";
				const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"] : "";
				const cwdHint = typeof body["cwd"] === "string" ? body["cwd"] : void 0;
				if (!sessionId) {
					writeJson(res, 400, {
						ok: false,
						error: {
							code: "bad-request",
							message: "sessionId required"
						}
					});
					return;
				}
				const ctrl = new AbortController();
				res.once?.("close", () => ctrl.abort());
				try {
					const workspaceRoot = await resolveRouteSessionCwd(ctx, sessionId, cwdHint, config.workspaceRoot);
					const readSafeOrNull = async (relPath) => {
						try {
							return await readWorkspaceTextFile(ctx, (await resolveSafeWorkspacePath(workspaceRoot, relPath, "read")).abs, workspaceRoot, ctrl.signal);
						} catch {
							return null;
						}
					};
					if (action === "list") {
						const relPaths = await listWorkspaceAtlasRelPaths(workspaceRoot, artifactDir);
						const items = [];
						for (const rel of relPaths) {
							const raw = await readSafeOrNull(rel);
							if (!raw) continue;
							try {
								const parsed = JSON.parse(raw);
								if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) continue;
								const { report } = await inspectAndHealArtifact(rel, parsed, readSafeOrNull, { autoHeal: false });
								const fileSet = /* @__PURE__ */ new Set([parsed.sourceFile]);
								for (const n of parsed.nodes) for (const a of n.anchors ?? []) if (a.file) fileSet.add(a.file);
								items.push({
									artifactPath: rel,
									title: parsed.title || rel,
									sourceFile: parsed.sourceFile || "",
									fileCount: fileSet.size,
									nodeCount: parsed.nodes.length,
									edgeCount: parsed.edges.length,
									riskCount: parsed.nodes.filter((n) => n.category === "risk").length,
									conflictCount: parsed.nodes.filter((n) => n.category === "conflict").length,
									generatedAt: parsed.generatedAt ?? "",
									driftStatus: report.overallStatus,
									shiftedAnchors: report.shiftedAnchors,
									brokenAnchorCount: report.brokenAnchors.length
								});
							} catch {}
						}
						writeJson(res, 200, {
							ok: true,
							value: { items }
						});
						return;
					}
					if (action === "reanchor") {
						const targetArtifact = typeof body["artifactPath"] === "string" ? body["artifactPath"].trim() : "";
						if (!targetArtifact) {
							writeJson(res, 400, {
								ok: false,
								error: {
									code: "bad-request",
									message: "artifactPath required"
								}
							});
							return;
						}
						const safeTarget = await resolveSafeWorkspacePath(workspaceRoot, targetArtifact, "read");
						const rawJson = await readWorkspaceTextFile(ctx, safeTarget.abs, workspaceRoot, ctrl.signal);
						const parsed = JSON.parse(rawJson);
						const { report, healedArtifact } = await inspectAndHealArtifact(safeTarget.rel, parsed, readSafeOrNull, { autoHeal: true });
						let updatedRawJson = rawJson;
						if (healedArtifact) {
							const writeSafe = await resolveSafeWorkspacePath(workspaceRoot, safeTarget.rel, "write");
							updatedRawJson = `${JSON.stringify(healedArtifact, null, 2)}\n`;
							await writeWorkspaceTextFile(ctx, writeSafe.abs, workspaceRoot, updatedRawJson, ctrl.signal);
						}
						writeJson(res, 200, {
							ok: true,
							value: {
								report,
								updatedRawJson
							}
						});
						return;
					}
					writeJson(res, 404, {
						ok: false,
						error: {
							code: "not-found",
							message: "unknown action"
						}
					});
				} catch (err) {
					writeJson(res, 500, {
						ok: false,
						error: {
							code: "internal",
							message: err instanceof Error ? err.message : String(err)
						}
					});
				}
				return;
			}
			writeJson(res, 404, {
				ok: false,
				error: {
					code: "not-found",
					message: "unknown route"
				}
			});
		}
	});
}
// src/host/plugin-skills.ts
const BUNDLED_SKILL_RANK = 600;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function parseBundledSkillMarkdown(raw, filePath = "SKILL.md") {
	const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
	if (!match) throw new Error(`plugin-skills: ${filePath} is missing YAML frontmatter`);
	const metaRecord = {};
	for (const line of (match[1] ?? "").split(/\r?\n/)) {
		const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
		if (!kv) continue;
		let val = (kv[2] ?? "").trim();
		if (val.startsWith("\"") && val.endsWith("\"") || val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
		if (kv[1]) metaRecord[kv[1]] = val;
	}
	const name = metaRecord["name"] ?? "";
	const description = metaRecord["description"] ?? "";
	if (!name || !SKILL_NAME_RE.test(name)) throw new Error(`plugin-skills: ${filePath} requires a kebab-case frontmatter name`);
	if (!description) throw new Error(`plugin-skills: ${filePath} requires a frontmatter description`);
	return {
		meta: {
			name,
			description
		},
		content: raw.slice(match[0].length).trim()
	};
}
function resolvePackagedSkillsDir() {
	const candidates = [new URL("../skills", import.meta.url), new URL("../../skills", import.meta.url)];
	for (const url of candidates) {
		const dir = fileURLToPath(url);
		if (existsSync(dir) && statSync(dir).isDirectory()) return dir;
	}
}
function discoverBundledSkills(skillsRoot, providerName = "plugin-dsh-doc-atlas") {
	if (!existsSync(skillsRoot)) return [];
	const discovered = [];
	for (const entry of readdirSync(skillsRoot).sort()) {
		const skillDir = path.join(skillsRoot, entry);
		const skillFile = path.join(skillDir, "SKILL.md");
		try {
			if (!statSync(skillDir).isDirectory() || !existsSync(skillFile)) continue;
			const { meta } = parseBundledSkillMarkdown(readFileSync(skillFile, "utf8"), skillFile);
			if (meta.name !== entry) continue;
			discovered.push({
				name: meta.name,
				description: meta.description,
				invocation: {
					modelInvocable: true,
					userInvocable: true
				},
				provider: providerName,
				source: "bundled",
				rank: BUNDLED_SKILL_RANK,
				resourceBase: {
					kind: "directory",
					path: skillDir.split(path.sep).join("/")
				},
				locator: skillFile
			});
		} catch {}
	}
	return discovered;
}
function registerPackagedSkills(ctx) {
	const skillsDir = resolvePackagedSkillsDir();
	if (!skillsDir) return 0;
	const providerName = "plugin-dsh-doc-atlas";
	const candidates = discoverBundledSkills(skillsDir, providerName);
	if (candidates.length === 0) return 0;
	const provider = {
		name: providerName,
		list: () => Promise.resolve(candidates),
		async get(candidate, options) {
			const { content } = parseBundledSkillMarkdown(await readFile(candidate.locator, {
				encoding: "utf8",
				signal: options?.signal
			}), candidate.locator);
			return {
				name: candidate.name,
				description: candidate.description,
				invocation: candidate.invocation,
				provider: candidate.provider,
				source: candidate.source,
				resourceBase: candidate.resourceBase,
				content
			};
		}
	};
	ctx.inject(["skills"], (scoped) => {
		const skillsSvc = scoped.skills;
		if (!skillsSvc || typeof skillsSvc.registerProvider !== "function") return;
		scoped.effect(() => {
			const dispose = skillsSvc.registerProvider(() => provider);
			return typeof dispose === "function" ? dispose : () => {};
		});
	});
	return candidates.length;
}
// src/host/index.ts
const name = "dsh-doc-atlas";
const inject = [];
const HOST_TOOLS_MOUNTED = Symbol.for("dsh-doc-atlas.host.tools.mounted");
function resolveSessionWorkspaceRoot(ctx, exec, config) {
	if (config.workspaceRoot && config.workspaceRoot.trim().length > 0) return config.workspaceRoot;
	const session = exec.agent?.session;
	if (session) {
		const committed = ctx.get("workingDirectory")?.get(session);
		if (committed && committed.trim().length > 0) return committed;
		const headerCwd = session.header?.cwd;
		if (headerCwd && headerCwd.trim().length > 0) return headerCwd;
	}
	return process.cwd();
}
function buildArtifactRelPath(artifactDir, sourceRelPath, customOutputFile) {
	if (customOutputFile && customOutputFile.trim().length > 0) return `${customOutputFile.trim().replace(/\\/g, "/").replace(/\.(?:dshatlas|atlas\.json|atlas|json)$/i, "")}${ATLAS_DOT_EXT}`;
	const safeSlug = path.basename(sourceRelPath, path.extname(sourceRelPath)).replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, "-").replace(/^-+|-+$/g, "") || "document";
	return path.posix.join(artifactDir.replace(/\\/g, "/"), `${safeSlug}${ATLAS_DOT_EXT}`);
}
function registerDocAtlasTools(ctx, config = {}, openRegistry) {
	const rootCarrier = ctx.root ?? ctx;
	const existingTool = typeof ctx.tools.get === "function" ? ctx.tools.get("atlas_index_source") : void 0;
	if (rootCarrier[HOST_TOOLS_MOUNTED] === true || existingTool !== void 0) {
		ctx.logger?.warn?.("[dsh-doc-atlas] tools already registered in this host tree; skipping duplicate mount");
		return () => {};
	}
	rootCarrier[HOST_TOOLS_MOUNTED] = true;
	const artifactDir = config.artifactDir ?? ".dsh-atlas";
	const disposeIndex = ctx.tools.register(defineTool({
		name: "atlas_index_source",
		description: "读取当前会话工作区内的源码或文档，切分为带 1-based 行号区间与 4 位 SHA-256 指纹的原文坐标池。支持对多份文件并发调用（构建跨文件调用链或「需求 vs 代码」冲突图谱前必须先索引）。",
		timeoutMs: 15e3,
		isConcurrencySafe: () => true,
		parameters: {
			sourceFile: {
				type: "string",
				required: true,
				description: "工作区内的源文档或代码相对路径（如 src/auth/token.ts、docs/spec.md）"
			},
			maxCharsPerChunk: {
				type: "integer",
				description: "单个切片最大字符数上限（范围 150-2000，默认 600）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					sourceFile: {
						type: "string",
						required: true
					},
					totalLines: {
						type: "integer",
						required: true
					},
					docSha256: {
						type: "string",
						required: true
					},
					chunkCount: {
						type: "integer",
						required: true
					},
					chunks: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								chunkFp: {
									type: "string",
									required: true
								},
								startLine: {
									type: "integer",
									required: true
								},
								endLine: {
									type: "integer",
									required: true
								},
								text: {
									type: "string",
									required: true
								}
							}
						}
					}
				}
			},
			presentationMeta: (_args, value) => withDshGoCard({
				sourceFile: value.sourceFile,
				totalLines: value.totalLines,
				chunkCount: value.chunkCount,
				docFp: value.docSha256.slice(0, 8)
			}, () => ({
				type: "stack",
				title: `原文坐标池 · ${value.sourceFile}`,
				children: [{
					type: "row",
					children: [
						{
							type: "metric",
							label: "总行数",
							value: String(value.totalLines)
						},
						{
							type: "metric",
							label: "指纹切片",
							value: String(value.chunkCount)
						},
						{
							type: "metric",
							label: "SHA-256",
							value: value.docSha256.slice(0, 8)
						}
					]
				}]
			})),
			render: (_args, value) => {
				return [{
					type: "text",
					text: `${[
						`[ATLAS_INDEX_OK] 文件: ${value.sourceFile} | 总行数: ${value.totalLines} | 切片数: ${value.chunkCount} | 文档指纹: ${value.docSha256.slice(0, 12)}`,
						`请从坐标池逐字截取 exactQuote（跨文件建图时可在 SourceAnchor.file 指定文件名），调用 atlas_commit_graph 提交 .dshatlas 图谱：`,
						"---"
					].join("\n")}\n${value.chunks.map((c) => `[L${String(c.startLine).padStart(3, "0")}-L${String(c.endLine).padStart(3, "0")} | fp:${c.chunkFp}]\n${c.text}`).join("\n\n")}`
				}];
			}
		},
		presentCall: (args) => ({
			card: "generic",
			kind: "read",
			title: `建立原文锚点切片池 · ${args.sourceFile}`,
			locations: [{ path: args.sourceFile }]
		}),
		presentResult: (args, result) => {
			if (result.isError) return void 0;
			const meta = result.meta;
			if (!meta?.chunkCount) return void 0;
			return {
				card: "generic",
				title: `已建立切片池 · ${meta.sourceFile ?? args.sourceFile}（${meta.totalLines} 行 / ${meta.chunkCount} 切片）`,
				content: [{
					type: "text",
					text: `源文档 SHA-256 前缀 \`${meta.docFp}\`，共切分 ${meta.chunkCount} 个带指纹原文块。`
				}]
			};
		},
		async execute(args, exec) {
			exec.signal.throwIfAborted();
			const workspaceRoot = resolveSessionWorkspaceRoot(ctx, exec, config);
			const { abs, rel } = await resolveSafeWorkspacePath(workspaceRoot, args.sourceFile, "read");
			const maxChars = Math.min(2e3, Math.max(150, args.maxCharsPerChunk ?? 600));
			const indexed = indexSourceDocument(await readWorkspaceTextFile(ctx, abs, workspaceRoot, exec.signal), maxChars);
			return {
				sourceFile: rel,
				totalLines: indexed.totalLines,
				docSha256: indexed.docSha256,
				chunkCount: indexed.chunks.length,
				chunks: indexed.chunks
			};
		}
	}));
	const disposeCommit = ctx.tools.register(defineTool({
		name: "atlas_commit_graph",
		description: "提交单文件或跨文件交互诊断图谱并执行五重确定性门禁（拓扑/自环核验、占位符拦截、derived/conflict 跨处异源双锚点去重、逐字引文精确行吸附、去 AI 腔扫描）。通过后落盘 .dshatlas 并在侧边栏自动弹出交互视图。",
		timeoutMs: 25e3,
		parameters: {
			title: {
				type: "string",
				required: true,
				description: "图谱总标题（4-40 字，直白点明架构/合同/对比对象与定性，严禁套话）"
			},
			sourceFile: {
				type: "string",
				required: true,
				description: "主源文档工作区相对路径（单文件图谱的源文件，或跨文件图谱的主入口/主规格书）"
			},
			outputFile: {
				type: "string",
				description: "可选，自定义输出的 .dshatlas 相对路径；默认写入 .dsh-atlas/<主文件名>.dshatlas"
			},
			nodes: {
				type: "array",
				required: true,
				description: "图谱节点列表（建议控制在 5 至 18 个高价值节点）",
				items: {
					type: "object",
					additionalProperties: false,
					properties: {
						id: {
							type: "string",
							required: true,
							description: "节点唯一短 ID，如 entry_1、conflict_1"
						},
						label: {
							type: "string",
							required: true,
							description: "3-20 字精炼标题，直接点明模块/条款与定性，禁用公文腔"
						},
						category: {
							type: "string",
							required: true,
							enum: [
								"entry",
								"core",
								"risk",
								"conflict",
								"requirement",
								"dependency"
							],
							description: "entry(入口/触发源) | core(核心逻辑/结论) | requirement(规格/硬门槛) | dependency(外部依赖) | risk(单点风险/负债) | conflict(跨文件或前后条款冲突，强制 >=2 处锚点)"
						},
						evidenceType: {
							type: "string",
							required: true,
							enum: ["explicit", "derived"],
							description: "explicit(单处直述，>=1 个锚点) | derived(跨处推导/对比，强制 >=2 个不同锚点)"
						},
						summary: {
							type: "string",
							required: true,
							description: "12-96 字具体诊断结论，保留函数名、硬数值与触发后果，禁用「不是…而是…」「赋能」等模具"
						},
						anchors: {
							type: "array",
							required: true,
							items: {
								type: "object",
								additionalProperties: false,
								properties: {
									file: {
										type: "string",
										description: "可选，跨文件建图时该锚点所属的工作区相对路径；省略则默认使用顶层 sourceFile"
									},
									chunkFp: {
										type: "string",
										required: true,
										description: "切片 4 位指纹，如 9f3a"
									},
									startLine: {
										type: "integer",
										required: true,
										description: "1-based 起始行号"
									},
									endLine: {
										type: "integer",
										required: true,
										description: "1-based 结束行号"
									},
									exactQuote: {
										type: "string",
										required: true,
										description: "必须从对应源文件逐字原样截取的连续语句或代码（去标点不少于 8 字符）"
									}
								}
							}
						}
					}
				}
			},
			edges: {
				type: "array",
				required: true,
				description: "有向因果或调用连线列表（无连线时传 []，禁止自环边）",
				items: {
					type: "object",
					additionalProperties: false,
					properties: {
						from: {
							type: "string",
							required: true,
							description: "起点节点 ID"
						},
						to: {
							type: "string",
							required: true,
							description: "终点节点 ID（不得等于起点）"
						},
						relation: {
							type: "string",
							required: true,
							description: "2-14 字强动词短语，如「无锁并发覆盖」「违背规格上限」「超时触发」"
						}
					}
				}
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					status: {
						type: "string",
						required: true,
						enum: ["COMMITTED", "VERIFICATION_FAILED"]
					},
					artifactPath: {
						type: "string",
						required: true
					},
					docSha256: {
						type: "string",
						required: true
					},
					fileCount: {
						type: "integer",
						required: true
					},
					nodeCount: {
						type: "integer",
						required: true
					},
					edgeCount: {
						type: "integer",
						required: true
					},
					autoOpened: {
						type: "boolean",
						required: true
					},
					errors: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								nodeId: {
									type: "string",
									required: true
								},
								code: {
									type: "string",
									required: true
								},
								message: {
									type: "string",
									required: true
								},
								actualSourceExcerpt: {
									type: "string",
									required: true
								}
							}
						}
					}
				}
			},
			presentationMeta: (args, value) => withDshGoCard({
				status: value.status,
				artifactPath: value.artifactPath,
				fileCount: value.fileCount,
				nodeCount: value.nodeCount,
				edgeCount: value.edgeCount,
				autoOpened: value.autoOpened,
				errorCount: value.errors.length
			}, () => {
				const safeNodes = Array.isArray(args?.nodes) ? args.nodes : [];
				return value.status === "COMMITTED" ? {
					type: "stack",
					title: `${args?.title ?? "Doc-Atlas"} · 已核验落盘`,
					children: [
						{
							type: "row",
							children: [
								{
									type: "metric",
									label: "覆盖文件",
									value: String(value.fileCount)
								},
								{
									type: "metric",
									label: "诊断节点",
									value: String(value.nodeCount)
								},
								{
									type: "metric",
									label: "风险/冲突",
									value: String(safeNodes.filter((n) => n.category === "risk" || n.category === "conflict").length)
								}
							]
						},
						...safeNodes.slice(0, 6).map((n) => ({
							type: "text",
							text: `[${n.category.toUpperCase()}] ${n.label}：${n.summary}`,
							tone: n.category === "risk" || n.category === "conflict" ? "danger" : "default"
						})),
						{
							type: "text",
							text: `产物：${value.artifactPath}`,
							tone: "muted"
						}
					]
				} : {
					type: "stack",
					title: `门禁拦截 ${value.errors.length} 处问题 · 自愈重写中`,
					children: value.errors.slice(0, 4).map((err) => ({
						type: "text",
						text: `[${err.code}] ${err.nodeId}: ${err.message}`,
						tone: "warning"
					}))
				};
			}),
			render: (_args, value) => {
				if (value.status === "COMMITTED") return [{
					type: "text",
					text: `[ATLAS_COMMITTED] 诊断图谱已通过五重门禁并写入 ${value.artifactPath}（覆盖 ${value.fileCount} 份源文件、${value.nodeCount} 个节点、${value.edgeCount} 条连线${value.autoOpened ? "，已自动推送侧边栏打开" : ""}）。`
				}];
				const errDetails = value.errors.map((e, idx) => {
					const excerptBlock = e.actualSourceExcerpt ? `\n   ├─ 邻域真实带行号原文参考：\n   │  ${e.actualSourceExcerpt.replace(/\n/g, "\n   │  ")}` : "";
					return `${idx + 1}. [${e.code}] 目标(${e.nodeId}): ${e.message}${excerptBlock}`;
				}).join("\n");
				return [{
					type: "text",
					text: `[VERIFICATION_FAILED] 共拦截 ${value.errors.length} 处引文幻觉或 AI 腔问题，文件未写盘。请按下方提示原地修正后重新调用 atlas_commit_graph（无原文依据的节点请直接删除）：\n\n${errDetails}`
				}];
			}
		},
		presentCall: (args) => ({
			card: "generic",
			kind: "edit",
			title: `核验并生成交互图谱 · ${args.title}`,
			locations: [{ path: args.sourceFile }]
		}),
		presentResult: (args, result) => {
			if (result.isError) return void 0;
			const meta = result.meta;
			if (!meta?.status) return void 0;
			if (meta.status === "COMMITTED") return {
				card: "generic",
				title: `图谱核验通过 · ${meta.artifactPath}（${meta.fileCount ?? 1} 文件 / ${meta.nodeCount} 节点 / ${meta.edgeCount} 连线）`,
				content: [{
					type: "text",
					text: `已生成可验证交互图谱 \`${meta.artifactPath}\`（主源文档：\`${args.sourceFile}\`）。支持点击卡片跨文件定位原文、勾选节点反哺对话修改或一键导出独立 HTML。`
				}]
			};
			return {
				card: "generic",
				title: `门禁拦截 ${meta.errorCount ?? 0} 处问题 · 正在触发模型自愈重写`
			};
		},
		async execute(args, exec) {
			exec.signal.throwIfAborted();
			const workspaceRoot = resolveSessionWorkspaceRoot(ctx, exec, config);
			const primaryResolved = await resolveSafeWorkspacePath(workspaceRoot, args.sourceFile, "read");
			const sourceMap = {};
			sourceMap[primaryResolved.rel] = await readWorkspaceTextFile(ctx, primaryResolved.abs, workspaceRoot, exec.signal);
			const extraErrors = [];
			for (const node of args.nodes) for (const anchor of node.anchors) {
				if (!anchor.file || anchor.file.trim() === "") continue;
				if (normalizeRelFileKey(anchor.file) in sourceMap) continue;
				try {
					const resolvedExtra = await resolveSafeWorkspacePath(workspaceRoot, anchor.file, "read");
					sourceMap[resolvedExtra.rel] = await readWorkspaceTextFile(ctx, resolvedExtra.abs, workspaceRoot, exec.signal);
					anchor.file = resolvedExtra.rel;
				} catch (err) {
					extraErrors.push({
						nodeId: node.id,
						code: "MISSING_SOURCE_FILE",
						message: err instanceof Error ? err.message : `无法读取跨文件锚点 "${anchor.file}"`,
						actualSourceExcerpt: ""
					});
				}
			}
			if (extraErrors.length > 0) return {
				status: "VERIFICATION_FAILED",
				artifactPath: "",
				docSha256: "",
				fileCount: 0,
				nodeCount: 0,
				edgeCount: 0,
				autoOpened: false,
				errors: extraErrors
			};
			const verdict = verifyAtlasGraph(sourceMap, {
				title: args.title,
				sourceFile: primaryResolved.rel,
				nodes: args.nodes,
				edges: args.edges
			});
			if (!verdict.ok) return {
				status: "VERIFICATION_FAILED",
				artifactPath: "",
				docSha256: "",
				fileCount: 0,
				nodeCount: 0,
				edgeCount: 0,
				autoOpened: false,
				errors: verdict.errors.map((err) => ({
					nodeId: err.nodeId,
					code: err.code,
					message: err.message,
					actualSourceExcerpt: err.actualSourceExcerpt ?? ""
				}))
			};
			const outputResolved = await resolveSafeWorkspacePath(workspaceRoot, buildArtifactRelPath(artifactDir, primaryResolved.rel, args.outputFile), "write");
			const artifactPayload = {
				...verdict.normalizedGraph,
				docSha256: verdict.docSha256,
				sourceHashes: verdict.sourceHashes,
				generatedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
			exec.signal.throwIfAborted();
			await writeWorkspaceTextFile(ctx, outputResolved.abs, workspaceRoot, `${JSON.stringify(artifactPayload, null, 2)}\n`, exec.signal);
			const sessionId = (exec.agent?.session)?.id ?? "";
			const { delivered: autoOpened } = openRegistry && sessionId ? openRegistry.enqueue(sessionId, outputResolved.rel, verdict.normalizedGraph.title) : { delivered: false };
			return {
				status: "COMMITTED",
				artifactPath: outputResolved.rel,
				docSha256: verdict.docSha256,
				fileCount: Object.keys(verdict.sourceHashes).length,
				nodeCount: verdict.normalizedGraph.nodes.length,
				edgeCount: verdict.normalizedGraph.edges.length,
				autoOpened,
				errors: []
			};
		}
	}));
	const disposeSync = ctx.tools.register(defineTool({
		name: "atlas_sync_drift",
		description: "巡检工作区内一个或全部 .dshatlas 图谱的原文锚点是否因代码/文档增删行发生漂移。默认开启 autoHeal：对仅发生行号平移的引文进行毫秒级「零 Token 自动重吸附校准」并更新哈希；仅把真正被改写或删改的失效节点（BROKEN）列出供局部更新。",
		timeoutMs: 2e4,
		parameters: {
			artifactPath: {
				type: "string",
				description: "可选，指定单个 .dshatlas 相对路径；省略则自动扫描 .dsh-atlas/ 下全部图谱"
			},
			autoHeal: {
				type: "boolean",
				description: "是否自动将平移后的精确行号与新哈希写回 .dshatlas 文件（默认 true）"
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					scannedCount: {
						type: "integer",
						required: true
					},
					healedCount: {
						type: "integer",
						required: true
					},
					needsModelUpdateCount: {
						type: "integer",
						required: true
					},
					reports: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								artifactPath: {
									type: "string",
									required: true
								},
								title: {
									type: "string",
									required: true
								},
								overallStatus: {
									type: "string",
									required: true,
									enum: [
										"SYNCED",
										"AUTO_HEALED",
										"DRIFT_DETECTED",
										"NEEDS_MODEL_UPDATE"
									]
								},
								totalAnchors: {
									type: "integer",
									required: true
								},
								syncedAnchors: {
									type: "integer",
									required: true
								},
								shiftedAnchors: {
									type: "integer",
									required: true
								},
								brokenAnchors: {
									type: "array",
									required: true,
									items: {
										type: "object",
										additionalProperties: false,
										properties: {
											nodeId: {
												type: "string",
												required: true
											},
											nodeLabel: {
												type: "string",
												required: true
											},
											file: {
												type: "string",
												required: true
											},
											oldStartLine: {
												type: "integer",
												required: true
											},
											oldEndLine: {
												type: "integer",
												required: true
											},
											exactQuote: {
												type: "string",
												required: true
											},
											reason: {
												type: "string",
												required: true
											},
											currentNeighborhoodExcerpt: {
												type: "string",
												required: true
											}
										}
									}
								}
							}
						}
					}
				}
			},
			presentationMeta: (_args, value) => withDshGoCard({
				scannedCount: value.scannedCount,
				healedCount: value.healedCount,
				needsModelUpdateCount: value.needsModelUpdateCount
			}, () => ({
				type: "stack",
				title: `图谱漂移巡检 · 扫描 ${value.scannedCount} 份`,
				children: [{
					type: "row",
					children: [
						{
							type: "metric",
							label: "扫描总数",
							value: String(value.scannedCount)
						},
						{
							type: "metric",
							label: "自动校准",
							value: String(value.healedCount)
						},
						{
							type: "metric",
							label: "需模型重审",
							value: String(value.needsModelUpdateCount)
						}
					]
				}]
			})),
			render: (_args, value) => {
				if (value.scannedCount === 0) return [{
					type: "text",
					text: "[ATLAS_SYNC_EMPTY] 当前工作区尚未发现任何 .dshatlas 图谱产物。"
				}];
				const lines = [`[ATLAS_SYNC_SUMMARY] 扫描图谱: ${value.scannedCount} | 零Token自动校准: ${value.healedCount} | 需局部重审: ${value.needsModelUpdateCount}`];
				for (const r of value.reports) {
					lines.push(`- ${r.artifactPath} (${r.title}): ${r.overallStatus} [对齐 ${r.syncedAnchors}/${r.totalAnchors}, 平移校准 ${r.shiftedAnchors}, 失效 ${r.brokenAnchors.length}]`);
					for (const b of r.brokenAnchors) {
						lines.push(`   ⚠ 失效节点 ${b.nodeId} (${b.nodeLabel}) @ ${b.file}:L${b.oldStartLine}-L${b.oldEndLine} [${b.reason}] 原引文: "${b.exactQuote}"`);
						if (b.currentNeighborhoodExcerpt) lines.push(`      当前邻域代码/文本:\n      ${b.currentNeighborhoodExcerpt.replace(/\n/g, "\n      ")}`);
					}
				}
				return [{
					type: "text",
					text: lines.join("\n")
				}];
			}
		},
		presentCall: (args) => ({
			card: "generic",
			kind: "search",
			title: `巡检并自动校准图谱锚点 · ${args.artifactPath ?? "全工作区"}`
		}),
		presentResult: (_args, result) => {
			if (result.isError) return void 0;
			const meta = result.meta;
			if (meta?.scannedCount === void 0) return void 0;
			return {
				card: "generic",
				title: `漂移巡检完成 · 扫描 ${meta.scannedCount} 份（自动校准 ${meta.healedCount ?? 0} 份 / 需更新 ${meta.needsModelUpdateCount ?? 0} 份）`
			};
		},
		async execute(args, exec) {
			exec.signal.throwIfAborted();
			const workspaceRoot = resolveSessionWorkspaceRoot(ctx, exec, config);
			const autoHeal = args.autoHeal ?? true;
			const targetRels = args.artifactPath && args.artifactPath.trim() !== "" ? [(await resolveSafeWorkspacePath(workspaceRoot, args.artifactPath, "read")).rel] : await listWorkspaceAtlasRelPaths(workspaceRoot, artifactDir);
			const readSafeOrNull = async (relFile) => {
				try {
					return await readWorkspaceTextFile(ctx, (await resolveSafeWorkspacePath(workspaceRoot, relFile, "read")).abs, workspaceRoot, exec.signal);
				} catch {
					return null;
				}
			};
			const reports = [];
			let healedCount = 0;
			let needsModelUpdateCount = 0;
			for (const rel of targetRels) {
				exec.signal.throwIfAborted();
				const raw = await readSafeOrNull(rel);
				if (!raw) continue;
				const { report, healedArtifact } = await inspectAndHealArtifact(rel, JSON.parse(raw), readSafeOrNull, { autoHeal });
				if (healedArtifact && autoHeal) {
					await writeWorkspaceTextFile(ctx, (await resolveSafeWorkspacePath(workspaceRoot, rel, "write")).abs, workspaceRoot, `${JSON.stringify(healedArtifact, null, 2)}\n`, exec.signal);
					healedCount += 1;
				} else if (report.overallStatus === "AUTO_HEALED") healedCount += 1;
				if (report.overallStatus === "NEEDS_MODEL_UPDATE") needsModelUpdateCount += 1;
				reports.push({
					artifactPath: report.artifactPath,
					title: report.title,
					overallStatus: report.overallStatus,
					totalAnchors: report.totalAnchors,
					syncedAnchors: report.syncedAnchors,
					shiftedAnchors: report.shiftedAnchors,
					brokenAnchors: report.brokenAnchors.map((b) => ({
						nodeId: b.nodeId,
						nodeLabel: b.nodeLabel,
						file: b.file,
						oldStartLine: b.oldStartLine,
						oldEndLine: b.oldEndLine,
						exactQuote: b.exactQuote,
						reason: b.reason,
						currentNeighborhoodExcerpt: b.currentNeighborhoodExcerpt ?? ""
					}))
				});
			}
			return {
				scannedCount: reports.length,
				healedCount,
				needsModelUpdateCount,
				reports
			};
		}
	}));
	return () => {
		delete rootCarrier[HOST_TOOLS_MOUNTED];
		disposeSync();
		disposeCommit();
		disposeIndex();
	};
}
function apply(ctx, config = {}) {
	const openRegistry = new AtlasOpenRegistry();
	ctx.effect(() => () => openRegistry.dispose());
	registerPackagedSkills(ctx);
	ctx.inject(["tools"], (scoped) => {
		scoped.effect(() => registerDocAtlasTools(scoped, config, openRegistry));
	});
	ctx.inject(["webServer"], (webScoped) => {
		webScoped.effect(() => registerAtlasRoutes(webScoped, openRegistry, config));
	});
}
export { AtlasOpenRegistry, apply, buildArtifactRelPath, inject, inspectAndHealArtifact, name, projectSessionNamespacePath, registerAtlasRoutes, registerDocAtlasTools, resolveSafeWorkspacePath, resolveSessionWorkspaceRoot };
