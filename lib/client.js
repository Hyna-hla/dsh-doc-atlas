window.__ModuleLoader__.load({
	id: "dsh-doc-atlas",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// \0rolldown/runtime.js
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __copyProps = (to, from, except, desc) => {
			if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
				key = keys[i];
				if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
					get: ((k) => from[k]).bind(null, key),
					enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
				});
			}
			return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
			value: mod,
			enumerable: true
		}) : target, mod));
		let react = require("react");
		react = __toESM(react, 1);
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/shared/protocol.ts
		/**
		* Pure shared data contracts and constants for dsh-doc-atlas.
		* Must stay 100% free of Node.js imports so the browser bundle remains pure.
		*/
		const ATLAS_EXT = "dshatlas";
		const DEFAULT_ARTIFACT_DIR = ".dsh-atlas";
		// src/client/auto-open.ts
		function directoryBaseFromDocument() {
			const rawBase = typeof document !== "undefined" && document.baseURI ? document.baseURI : "http://dsh.internal/";
			const u = new URL(rawBase, "http://dsh.internal/");
			u.search = "";
			u.hash = "";
			if (!u.pathname.endsWith("/")) u.pathname += "/";
			return u.href;
		}
		/**
		* Resolve `/doc-atlas/<subPath>` safely across direct HTTP, reverse-proxy prefixes
		* (`/proxy/<port>/...`), and Electron `dsh-app://app/` origins. Never uses a leading `/`.
		*/
		function resolveAtlasRouteUrl(sidebar, subPath) {
			const clean = `doc-atlas/${subPath.replace(/^\/+/, "")}`;
			if (typeof sidebar.hostRouteUrl === "function") return sidebar.hostRouteUrl(clean);
			return new URL(clean, directoryBaseFromDocument()).toString();
		}
		async function fetchAtlasHubList(sidebar, scope, signal) {
			if (!scope.sessionId) return [];
			const url = resolveAtlasRouteUrl(sidebar, "api");
			const res = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "list",
					sessionId: scope.sessionId,
					...scope.cwd ? { cwd: scope.cwd } : {}
				}),
				signal
			});
			if (!res.ok) return [];
			const payload = await res.json().catch(() => null);
			return Array.isArray(payload?.value?.items) ? payload.value.items : [];
		}
		async function requestAtlasReanchor(sidebar, scope, relArtifactPath, signal) {
			if (!scope.sessionId || !relArtifactPath) return null;
			const url = resolveAtlasRouteUrl(sidebar, "api");
			const res = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "reanchor",
					sessionId: scope.sessionId,
					...scope.cwd ? { cwd: scope.cwd } : {},
					artifactPath: relArtifactPath
				}),
				signal
			});
			if (!res.ok) return null;
			const payload = await res.json().catch(() => null);
			if (!payload?.ok || !payload.value?.report || typeof payload.value.updatedRawJson !== "string") return null;
			return {
				report: payload.value.report,
				updatedRawJson: payload.value.updatedRawJson
			};
		}
		function sleepWithAbort(ms, signal) {
			if (signal.aborted) return Promise.resolve();
			return new Promise((resolve) => {
				const timer = setTimeout(() => {
					signal.removeEventListener("abort", onAbort);
					resolve();
				}, ms);
				const onAbort = () => {
					clearTimeout(timer);
					resolve();
				};
				signal.addEventListener("abort", onAbort, { once: true });
			});
		}
		/**
		* Long-polls `GET doc-atlas/open?sessionId=...` for the active sidebar session
		* and opens newly committed `.dshatlas` artifacts automatically when enabled.
		*/
		function startAutoOpenPoller(options) {
			const { sidebar, isAutoOpenEnabled, resolveWorkspaceFile } = options;
			if (typeof globalThis.fetch !== "function" || typeof sidebar.subscribeState !== "function") return () => {};
			let disposed = false;
			let activeKey = "";
			let loopAbort = null;
			const seenEventIds = /* @__PURE__ */ new Set();
			const getActiveScope = () => {
				try {
					const snap = sidebar.getSnapshot();
					if (!snap.sessionId) return null;
					const stateWithCwd = snap.state;
					return {
						sessionId: snap.sessionId,
						cwd: stateWithCwd?.cwd
					};
				} catch {
					return null;
				}
			};
			const syncLoop = () => {
				if (disposed) return;
				const scope = getActiveScope();
				const enabled = Boolean(scope?.sessionId) && isAutoOpenEnabled();
				const nextKey = enabled && scope ? scope.sessionId : "";
				if (nextKey === activeKey) return;
				activeKey = nextKey;
				loopAbort?.abort();
				loopAbort = null;
				if (!enabled || !scope) return;
				const ctrl = new AbortController();
				loopAbort = ctrl;
				const targetSessionId = scope.sessionId;
				(async () => {
					let consecutiveErrors = 0;
					while (!ctrl.signal.aborted && !disposed) try {
						const url = resolveAtlasRouteUrl(sidebar, `open?sessionId=${encodeURIComponent(targetSessionId)}`);
						const res = await fetch(url, {
							method: "GET",
							signal: ctrl.signal
						});
						if (ctrl.signal.aborted) break;
						if (!res.ok) {
							consecutiveErrors += 1;
							await sleepWithAbort(Math.min(3e4, 2e3 * Math.pow(2, consecutiveErrors - 1)), ctrl.signal);
							continue;
						}
						consecutiveErrors = 0;
						const evt = (await res.json().catch(() => null))?.value?.event;
						if (evt && evt.id && !seenEventIds.has(evt.id)) {
							seenEventIds.add(evt.id);
							if (seenEventIds.size > 128) {
								const oldest = seenEventIds.values().next().value;
								if (oldest) seenEventIds.delete(oldest);
							}
							const freshScope = getActiveScope() ?? { sessionId: targetSessionId };
							const resolvedPath = resolveWorkspaceFile(freshScope, evt.artifactPath);
							if (typeof sidebar.openFile === "function") sidebar.openFile(freshScope, resolvedPath);
						}
					} catch {
						if (ctrl.signal.aborted) break;
						consecutiveErrors += 1;
						await sleepWithAbort(Math.min(3e4, 2e3 * Math.pow(2, consecutiveErrors - 1)), ctrl.signal);
					}
				})();
			};
			const unsub = sidebar.subscribeState(syncLoop);
			syncLoop();
			return () => {
				disposed = true;
				loopAbort?.abort();
				loopAbort = null;
				unsub();
			};
		}
		// src/client/locales.ts
		const LOCALE_NS = "docAtlas";
		const zh = {
			viewerTitle: "Doc-Atlas 交互诊断图谱",
			settingSplitTitle: "在右侧分栏并排打开源文件",
			settingSplitDesc: "点击图谱节点跳行时，优先在旁侧新分栏打开源码或原文实现左图右文对照；关闭则在当前编辑器原地定位并闪烁引文行区间。",
			settingAutoOpenTitle: "建图完成后自动弹出图谱视图",
			settingAutoOpenDesc: "模型调用 atlas_commit_graph 通过五重门禁落盘后，立即在当前会话侧边栏打开新生成的 .dshatlas 交互图谱。",
			actionGenerateAtlas: "生成 Doc-Atlas 可验证图谱",
			actionGenerateShort: "生成图谱",
			composerPromptPrefix: "请按 doc-atlas 规范，先调用 atlas_index_source 再调用 atlas_commit_graph，对 ",
			composerPromptSuffix: " 生成带精确行号锚点的 .dshatlas 单页交互诊断图谱。",
			composerUnavailable: "未检测到当前会话输入框，请手动在对话中发起请求。",
			emptyTitle: "暂无图谱内容",
			errorTitle: "图谱产物解析失败",
			largeFileNotice: "该 .dshatlas 文件体积超出侧边栏直接加载阈值。",
			emptyGuide: "在侧边栏文件树悬停任意源码/文档或点击编辑器右上角「生成图谱」，模型通过五重门禁核验后会自动产出 .dshatlas 文件。",
			badgeVerified: "五重门禁已核验",
			filesUnit: "文件",
			nodesUnit: "节点",
			edgesUnit: "连线",
			driftSynced: "源码指纹一致",
			driftChecking: "校验指纹…",
			driftWarningBadge: "源文件已变更",
			driftBanner: "关联源文件自建图后已发生修改（SHA-256 变化），可一键零 Token 自动校准平移的行号。",
			reanchorBtn: "一键校准行号",
			reanchoringBtn: "校准中…",
			reanchorSuccess: "已零 Token 自动校准 {count} 处偏移锚点 ✓",
			reanchorAlreadySynced: "全部锚点已对齐最新源文件 ✓",
			reanchorBrokenWarn: "发现 {count} 处引文内容被改写，建议发回对话局部重审",
			sendBrokenToChatBtn: "发回对话更新",
			sourceLabel: "关联文件：",
			openSourceBtn: "打开主文件",
			viewGraph: "图谱",
			viewList: "清单",
			viewRaw: "JSON",
			copyMdBtn: "复制简报",
			copyMermaidBtn: "Mermaid",
			exportHtmlBtn: "导出 HTML",
			copyMdDone: "已复制 ✓",
			exportHtmlDone: "已下载 ✓",
			fitViewBtn: "适配",
			filterAll: "全部",
			catEntry: "入口触发",
			catCore: "核心逻辑",
			catRisk: "风险红线",
			catConflict: "跨处冲突",
			catRequirement: "硬性门槛",
			catDependency: "依赖链路",
			evDerived: "跨处推导",
			evExplicit: "原文直述",
			anchorsUnit: "锚点",
			searchPlaceholder: "搜标题 / 摘要 / 引文…",
			zoomReset: "重置缩放",
			jumpInline: "定位原文 →",
			drawerClose: "收起 (Esc)",
			chainHint: "已高亮全链路上下游因果节点（← → 切换节点）",
			jumpSpanBtn: "定位 L{start}-L{end}",
			jumpLineBtn: "定位第 {line} 行",
			noFilteredNodes: "当前筛选条件下无匹配节点",
			pinNodeTip: "勾选以发回对话修改或追问",
			pinnedCount: "已勾选 {count} 个节点",
			sendFixBtn: "发回对话生成修改方案",
			sendAskBtn: "发回对话深入追问",
			clearPinnedBtn: "清空",
			sentToComposerToast: "已填入会话输入框（含 @文件 与行号引用）✓",
			reviewPending: "待核查",
			reviewVerified: "✓ 已核实",
			reviewFlagged: "⚑ 待跟进",
			reviewProgress: "已核实 {done}/{total}",
			hubTabTitle: "Atlas 图谱台",
			hubTabDesc: "集中浏览工作区全部 .dshatlas 架构/冲突图谱，实时巡检并零 Token 校准行号漂移",
			hubRefreshBtn: "刷新巡检",
			hubHealAllBtn: "全部一键校准",
			hubHealingBtn: "校准中…",
			hubEmptyTitle: "当前工作区暂无 .dshatlas 诊断图谱",
			hubEmptyDesc: "在文件树悬停任意源码或文档点击「生成图谱」，或在对话中要求梳理跨模块调用链、核对「需求文档 vs 代码实现」冲突即可自动产出。",
			hubStatusSynced: "✓ 指纹对齐",
			hubStatusDrifted: "可零Token校准 ({count})",
			hubStatusBroken: "引文已变更 ({count})",
			hubOpenBtn: "打开图谱",
			hubSearchPlaceholder: "筛选图谱标题或源文件路径…"
		};
		const en = {
			viewerTitle: "Doc-Atlas Grounded Diagram",
			settingSplitTitle: "Open source file in side split",
			settingSplitDesc: "Open source references in a side-by-side pane when clicking diagram anchors; disable to jump in-place with multi-line span flash.",
			settingAutoOpenTitle: "Auto-open diagram when committed",
			settingAutoOpenDesc: "Automatically open newly committed .dshatlas diagrams in the active session sidebar once 5-gate verification succeeds.",
			actionGenerateAtlas: "Generate Doc-Atlas Diagram",
			actionGenerateShort: "Atlas",
			composerPromptPrefix: "Follow the doc-atlas workflow (atlas_index_source -> atlas_commit_graph) on ",
			composerPromptSuffix: " to build a grounded .dshatlas interactive diagnostic diagram.",
			composerUnavailable: "Session composer unavailable; ask the agent in chat directly.",
			emptyTitle: "No Diagram Payload",
			errorTitle: "Invalid .dshatlas Artifact",
			largeFileNotice: "This .dshatlas file exceeds the inline viewer size limit.",
			emptyGuide: "Trigger \"Generate Doc-Atlas Diagram\" from any file in the tree or editor header to create a verified .dshatlas file.",
			badgeVerified: "5-Gate Verified",
			filesUnit: "files",
			nodesUnit: "nodes",
			edgesUnit: "edges",
			driftSynced: "SHA-256 synced",
			driftChecking: "Checking hash…",
			driftWarningBadge: "Source modified",
			driftBanner: "Referenced source file(s) changed since commit (SHA-256 mismatch). Re-anchor shifted lines in 1 click with zero tokens.",
			reanchorBtn: "Auto-Reanchor",
			reanchoringBtn: "Re-anchoring…",
			reanchorSuccess: "Re-anchored {count} shifted anchors (0 tokens) ✓",
			reanchorAlreadySynced: "All anchors synced with latest source ✓",
			reanchorBrokenWarn: "{count} quoted span(s) were edited; send to chat for partial refresh",
			sendBrokenToChatBtn: "Refresh in Chat",
			sourceLabel: "Sources: ",
			openSourceBtn: "Open Main File",
			viewGraph: "Graph",
			viewList: "List",
			viewRaw: "JSON",
			copyMdBtn: "Brief",
			copyMermaidBtn: "Mermaid",
			exportHtmlBtn: "HTML",
			copyMdDone: "Copied ✓",
			exportHtmlDone: "Saved ✓",
			fitViewBtn: "Fit",
			filterAll: "All",
			catEntry: "Entry",
			catCore: "Core",
			catRisk: "Risk",
			catConflict: "Conflict",
			catRequirement: "Requirement",
			catDependency: "Dependency",
			evDerived: "Derived",
			evExplicit: "Explicit",
			anchorsUnit: "anchors",
			searchPlaceholder: "Filter nodes or quotes…",
			zoomReset: "Reset",
			jumpInline: "Locate →",
			drawerClose: "Close (Esc)",
			chainHint: "Full upstream/downstream chain highlighted (← → to step)",
			jumpSpanBtn: "Locate L{start}-L{end}",
			jumpLineBtn: "Locate L{line}",
			noFilteredNodes: "No nodes match the active filter",
			pinNodeTip: "Select node to fix or ask in chat",
			pinnedCount: "{count} selected",
			sendFixBtn: "Send to Chat: Propose Fix",
			sendAskBtn: "Send to Chat: Deep Dive",
			clearPinnedBtn: "Clear",
			sentToComposerToast: "Inserted into chat composer with @file citations ✓",
			reviewPending: "Unreviewed",
			reviewVerified: "✓ Verified",
			reviewFlagged: "⚑ Flagged",
			reviewProgress: "Verified {done}/{total}",
			hubTabTitle: "Atlas Hub",
			hubTabDesc: "Browse workspace .dshatlas architecture & conflict diagrams with live drift healing",
			hubRefreshBtn: "Refresh",
			hubHealAllBtn: "Heal All Shifted",
			hubHealingBtn: "Healing…",
			hubEmptyTitle: "No .dshatlas diagrams in this workspace yet",
			hubEmptyDesc: "Click \"Generate Doc-Atlas Diagram\" on any code or spec file in the explorer, or ask the agent to map call chains or audit spec-vs-code conflicts.",
			hubStatusSynced: "✓ Synced",
			hubStatusDrifted: "Healable ({count})",
			hubStatusBroken: "Edited ({count})",
			hubOpenBtn: "Open",
			hubSearchPlaceholder: "Filter by title or source file…"
		};
		const ja = {
			viewerTitle: "Doc-Atlas 検証済み診断図",
			settingSplitTitle: "ソースを分割ペインで開く",
			settingSplitDesc: "アンカーをクリックした際、横並びの分割ペインでソースを開きます。",
			settingAutoOpenTitle: "生成完了時に自動で図を開く",
			settingAutoOpenDesc: "atlas_commit_graph 完了時にサイドバーで自動的に .dshatlas 図を開きます。",
			actionGenerateAtlas: "Doc-Atlas 診断図を生成",
			actionGenerateShort: "図解生成",
			composerPromptPrefix: "doc-atlas ワークフロー（atlas_index_source -> atlas_commit_graph）に従い、",
			composerPromptSuffix: " の行アンカー付き .dshatlas 診断図を生成してください。",
			composerUnavailable: "入力欄が見つかりません。チャットから直接実行してください。",
			emptyTitle: "図データがありません",
			errorTitle: ".dshatlas 解析エラー",
			largeFileNotice: "この .dshatlas ファイルはサイズ上限を超えています。",
			emptyGuide: "ファイルツリーまたはエディタ右上の「図解生成」から検証済み .dshatlas を作成できます。",
			badgeVerified: "5段階検証済",
			filesUnit: "ファイル",
			nodesUnit: "ノード",
			edgesUnit: "エッジ",
			driftSynced: "ハッシュ一致",
			driftChecking: "検証中…",
			driftWarningBadge: "ソース変更あり",
			driftBanner: "生成後にソースが編集されました。ワンクリックで行番号ズレを自動補正できます。",
			reanchorBtn: "行番号を自動補正",
			reanchoringBtn: "補正中…",
			reanchorSuccess: "{count} 件の行ズレをゼロトークン補正しました ✓",
			reanchorAlreadySynced: "すべてのアンカーが最新ソースと一致しています ✓",
			reanchorBrokenWarn: "{count} 件の引用箇所が書き換えられました",
			sendBrokenToChatBtn: "チャットで更新",
			sourceLabel: "参照元：",
			openSourceBtn: "主ファイルを開く",
			viewGraph: "グラフ",
			viewList: "リスト",
			viewRaw: "JSON",
			copyMdBtn: "MD要約",
			copyMermaidBtn: "Mermaid",
			exportHtmlBtn: "HTML出力",
			copyMdDone: "コピー済 ✓",
			exportHtmlDone: "保存済 ✓",
			fitViewBtn: "全体表示",
			filterAll: "すべて",
			catEntry: "起点・入口",
			catCore: "中核ロジック",
			catRisk: "リスク",
			catConflict: "矛盾・衝突",
			catRequirement: "必須要件",
			catDependency: "依存関係",
			evDerived: "横断推論",
			evExplicit: "原文直述",
			anchorsUnit: "根拠",
			searchPlaceholder: "ノード・引用を検索…",
			zoomReset: "リセット",
			jumpInline: "ソースへ →",
			drawerClose: "閉じる (Esc)",
			chainHint: "上流・下流の因果チェーンを強調表示中（← → で移動）",
			jumpSpanBtn: "L{start}-L{end} へ移動",
			jumpLineBtn: "L{line} へ移動",
			noFilteredNodes: "一致するノードがありません",
			pinNodeTip: "選択してチャットで修正・質問",
			pinnedCount: "{count} 件選択中",
			sendFixBtn: "修正案をチャットへ依頼",
			sendAskBtn: "チャットで深掘り質問",
			clearPinnedBtn: "解除",
			sentToComposerToast: "チャット入力欄に @ファイル 付きで挿入しました ✓",
			reviewPending: "未確認",
			reviewVerified: "✓ 確認済",
			reviewFlagged: "⚑ 要対応",
			reviewProgress: "確認 {done}/{total}",
			hubTabTitle: "Atlas ハブ",
			hubTabDesc: "ワークスペース内の .dshatlas 診断図一覧とリアルタイム行ズレ補正",
			hubRefreshBtn: "再スキャン",
			hubHealAllBtn: "一括自動補正",
			hubHealingBtn: "補正中…",
			hubEmptyTitle: ".dshatlas 診断図がまだありません",
			hubEmptyDesc: "ファイルツリーの「図解生成」またはチャットから設計・コード解析を実行してください。",
			hubStatusSynced: "✓ 同期済",
			hubStatusDrifted: "自動補正可 ({count})",
			hubStatusBroken: "要更新 ({count})",
			hubOpenBtn: "開く",
			hubSearchPlaceholder: "タイトルまたはパスで絞り込み…"
		};
		let attachedLocale;
		const localListeners = /* @__PURE__ */ new Set();
		function attachLocaleService(service) {
			attachedLocale = service;
			const disposers = [];
			if (service && typeof service.register === "function") try {
				disposers.push(service.register(LOCALE_NS, "zh", zh));
				disposers.push(service.register(LOCALE_NS, "en", en));
				disposers.push(service.register(LOCALE_NS, "ja", ja));
			} catch {}
			for (const fn of localListeners) fn();
			return () => {
				for (const d of disposers) try {
					d();
				} catch {}
				if (attachedLocale === service) {
					attachedLocale = void 0;
					for (const fn of localListeners) fn();
				}
			};
		}
		function resolveActiveLang() {
			const snap = attachedLocale?.getSnapshot()?.active?.toLowerCase();
			if (snap) {
				if (snap.startsWith("ja")) return "ja";
				if (snap.startsWith("zh")) return "zh";
				return "en";
			}
			if (typeof navigator !== "undefined" && navigator.language) {
				const nav = navigator.language.toLowerCase();
				if (nav.startsWith("ja")) return "ja";
				if (nav.startsWith("zh")) return "zh";
				return "en";
			}
			return "zh";
		}
		function t(key, vars) {
			const lang = resolveActiveLang();
			let raw = (lang === "en" ? en : lang === "ja" ? ja : zh)[key];
			if (vars) for (const [k, v] of Object.entries(vars)) raw = raw.replace(`{${k}}`, String(v));
			return raw;
		}
		function subscribeLocale(cb) {
			localListeners.add(cb);
			const unsubSvc = attachedLocale?.subscribe(cb);
			return () => {
				localListeners.delete(cb);
				unsubSvc?.();
			};
		}
		function useAtlasLocale() {
			return (0, react.useSyncExternalStore)(subscribeLocale, resolveActiveLang, () => "zh");
		}
		// src/client/AtlasHub.tsx
		const AtlasHub = ({ sidebar, scope, visible, onOpenArtifact, onOpenSourceFile }) => {
			useAtlasLocale();
			const [items, setItems] = (0, react.useState)([]);
			const [loading, setLoading] = (0, react.useState)(false);
			const [healingPath, setHealingPath] = (0, react.useState)(null);
			const [search, setSearch] = (0, react.useState)("");
			const [statusBanner, setStatusBanner] = (0, react.useState)(null);
			const refreshItems = (0, react.useCallback)(async (signal) => {
				if (!scope.sessionId) return;
				setLoading(true);
				try {
					const ctrl = new AbortController();
					if (signal) signal.addEventListener("abort", () => ctrl.abort(), { once: true });
					const list = await fetchAtlasHubList(sidebar, scope, ctrl.signal);
					if (!ctrl.signal.aborted) setItems(list);
				} finally {
					if (!signal?.aborted) setLoading(false);
				}
			}, [sidebar, scope]);
			(0, react.useEffect)(() => {
				if (!visible || !scope.sessionId) return;
				const ctrl = new AbortController();
				refreshItems(ctrl.signal);
				return () => ctrl.abort();
			}, [
				visible,
				scope.sessionId,
				scope.cwd,
				refreshItems
			]);
			const filteredItems = (0, react.useMemo)(() => {
				const q = search.trim().toLowerCase();
				if (!q) return items;
				return items.filter((item) => item.title.toLowerCase().includes(q) || item.artifactPath.toLowerCase().includes(q) || item.sourceFile.toLowerCase().includes(q));
			}, [items, search]);
			const driftItems = (0, react.useMemo)(() => items.filter((i) => i.driftStatus === "DRIFT_DETECTED"), [items]);
			const handleHealSingle = (0, react.useCallback)(async (relArtifactPath) => {
				if (healingPath) return;
				setHealingPath(relArtifactPath);
				setStatusBanner(null);
				try {
					const res = await requestAtlasReanchor(sidebar, scope, relArtifactPath);
					if (res?.report.overallStatus === "AUTO_HEALED") setStatusBanner(t("reanchorSuccess", { count: res.report.shiftedAnchors }));
					await refreshItems();
				} finally {
					setHealingPath(null);
				}
			}, [
				healingPath,
				sidebar,
				scope,
				refreshItems
			]);
			const handleHealAll = (0, react.useCallback)(async () => {
				if (healingPath || driftItems.length === 0) return;
				setHealingPath("__ALL__");
				setStatusBanner(null);
				let totalShifted = 0;
				try {
					for (const item of driftItems) {
						const res = await requestAtlasReanchor(sidebar, scope, item.artifactPath);
						if (res?.report.shiftedAnchors) totalShifted += res.report.shiftedAnchors;
					}
					if (totalShifted > 0) setStatusBanner(t("reanchorSuccess", { count: totalShifted }));
					await refreshItems();
				} finally {
					setHealingPath(null);
				}
			}, [
				healingPath,
				driftItems,
				sidebar,
				scope,
				refreshItems
			]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: {
					display: "flex",
					flexDirection: "column",
					height: "100%",
					background: "var(--dsw-alias-bg-layer-1)",
					color: "var(--dsw-alias-label-primary)",
					fontFamily: "var(--dsw-font-family, inherit)",
					colorScheme: "inherit",
					overflow: "hidden"
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: {
							padding: "12px 14px",
							borderBottom: "1px solid var(--dsw-alias-border-l2)",
							background: "var(--dsw-alias-bg-layer-2)",
							display: "flex",
							flexDirection: "column",
							gap: "8px"
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: "8px",
								flexWrap: "wrap"
							},
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									fontSize: "13.5px",
									fontWeight: 600
								},
								children: t("hubTabTitle")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									fontSize: "11.5px",
									color: "var(--dsw-alias-label-secondary)"
								},
								children: t("hubTabDesc")
							})] }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: {
									display: "flex",
									alignItems: "center",
									gap: "6px"
								},
								children: [driftItems.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									disabled: Boolean(healingPath),
									onClick: handleHealAll,
									style: {
										cursor: healingPath ? "default" : "pointer",
										fontSize: "11.5px",
										padding: "4px 9px",
										borderRadius: "6px",
										border: "1px solid var(--dsw-alias-brand-primary)",
										background: "color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-1))",
										color: "var(--dsw-alias-brand-primary)",
										fontWeight: 600,
										colorScheme: "inherit"
									},
									children: healingPath === "__ALL__" ? t("hubHealingBtn") : t("hubHealAllBtn")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									disabled: loading,
									onClick: () => void refreshItems(),
									style: {
										cursor: loading ? "default" : "pointer",
										fontSize: "11.5px",
										padding: "4px 9px",
										borderRadius: "6px",
										border: "1px solid var(--dsw-alias-border-l2)",
										background: "var(--dsw-alias-bg-layer-1)",
										color: "var(--dsw-alias-label-primary)",
										colorScheme: "inherit"
									},
									children: t("hubRefreshBtn")
								})]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "search",
							value: search,
							onChange: (e) => setSearch(e.target.value),
							placeholder: t("hubSearchPlaceholder"),
							style: {
								fontSize: "12px",
								padding: "4px 9px",
								borderRadius: "6px",
								border: "1px solid var(--dsw-alias-border-l2)",
								background: "var(--dsw-alias-bg-layer-1)",
								color: "var(--dsw-alias-label-primary)",
								colorScheme: "inherit",
								outline: "none",
								width: "100%",
								boxSizing: "border-box"
							}
						})]
					}),
					statusBanner && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							padding: "6px 14px",
							fontSize: "11.5px",
							background: "color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, var(--dsw-alias-bg-layer-2))",
							borderBottom: "1px solid var(--dsw-alias-border-l2)",
							color: "var(--dsw-alias-state-success-primary)",
							fontWeight: 600
						},
						children: statusBanner
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							flex: 1,
							overflowY: "auto",
							padding: "12px 14px",
							display: "flex",
							flexDirection: "column",
							gap: "10px"
						},
						children: filteredItems.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								padding: "22px 16px",
								borderRadius: "10px",
								border: "1px solid var(--dsw-alias-border-l2)",
								background: "var(--dsw-alias-bg-layer-2)"
							},
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									fontSize: "13px",
									fontWeight: 600,
									marginBottom: "6px"
								},
								children: t("hubEmptyTitle")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									fontSize: "12px",
									lineHeight: 1.55,
									color: "var(--dsw-alias-label-secondary)"
								},
								children: t("hubEmptyDesc")
							})]
						}) : filteredItems.map((item) => {
							const isDrifted = item.driftStatus === "DRIFT_DETECTED";
							const isBroken = item.driftStatus === "NEEDS_MODEL_UPDATE";
							const statusText = isBroken ? t("hubStatusBroken", { count: item.brokenAnchorCount }) : isDrifted ? t("hubStatusDrifted", { count: item.shiftedAnchors }) : t("hubStatusSynced");
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								onClick: () => onOpenArtifact(item.artifactPath),
								style: {
									padding: "11px 13px",
									borderRadius: "9px",
									cursor: "pointer",
									background: "var(--dsw-alias-bg-layer-2)",
									border: "1px solid var(--dsw-alias-border-l2)",
									display: "flex",
									flexDirection: "column",
									gap: "6px"
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										display: "flex",
										justifyContent: "space-between",
										alignItems: "flex-start",
										gap: "8px"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: { minWidth: 0 },
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											style: {
												fontSize: "13px",
												fontWeight: 600
											},
											children: item.title
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											style: {
												fontSize: "11px",
												fontFamily: "var(--dsw-font-mono, monospace)",
												color: "var(--dsw-alias-label-tertiary)",
												marginTop: "2px"
											},
											children: item.artifactPath
										})]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: {
											flexShrink: 0,
											fontSize: "10.5px",
											padding: "2px 7px",
											borderRadius: "999px",
											fontWeight: 600,
											background: isBroken ? "color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, var(--dsw-alias-bg-layer-1))" : isDrifted ? "color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-layer-1))" : "color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, var(--dsw-alias-bg-layer-1))",
											color: isBroken ? "var(--dsw-alias-state-error-primary)" : isDrifted ? "var(--dsw-alias-state-warn-primary)" : "var(--dsw-alias-state-success-primary)"
										},
										children: statusText
									})]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										display: "flex",
										justifyContent: "space-between",
										alignItems: "center",
										flexWrap: "wrap",
										gap: "8px",
										fontSize: "11.5px",
										color: "var(--dsw-alias-label-secondary)"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: {
											display: "flex",
											alignItems: "center",
											gap: "8px",
											flexWrap: "wrap"
										},
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
												item.fileCount,
												" ",
												t("filesUnit"),
												" · ",
												item.nodeCount,
												" ",
												t("nodesUnit"),
												" ·",
												" ",
												item.edgeCount,
												" ",
												t("edgesUnit")
											] }),
											(item.conflictCount > 0 || item.riskCount > 0) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												style: {
													color: "var(--dsw-alias-state-error-primary)",
													fontWeight: 600
												},
												children: [item.conflictCount > 0 ? `${item.conflictCount} ${t("catConflict")} ` : "", item.riskCount > 0 ? `${item.riskCount} ${t("catRisk")}` : ""]
											}),
											item.sourceFile && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												onClick: (e) => {
													e.stopPropagation();
													onOpenSourceFile(item.sourceFile);
												},
												style: {
													cursor: "pointer",
													fontSize: "11px",
													padding: "1px 6px",
													borderRadius: "4px",
													border: "1px solid var(--dsw-alias-border-l2)",
													background: "var(--dsw-alias-bg-layer-1)",
													color: "var(--dsw-alias-brand-primary)",
													fontFamily: "var(--dsw-font-mono, monospace)",
													colorScheme: "inherit"
												},
												children: item.sourceFile
											})
										]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: {
											display: "flex",
											alignItems: "center",
											gap: "6px"
										},
										children: [isDrifted && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											disabled: Boolean(healingPath),
											onClick: (e) => {
												e.stopPropagation();
												handleHealSingle(item.artifactPath);
											},
											style: {
												cursor: healingPath ? "default" : "pointer",
												fontSize: "11px",
												padding: "2px 8px",
												borderRadius: "5px",
												border: "1px solid var(--dsw-alias-state-warn-primary)",
												background: "var(--dsw-alias-bg-layer-1)",
												color: "var(--dsw-alias-state-warn-primary)",
												fontWeight: 600,
												colorScheme: "inherit"
											},
											children: healingPath === item.artifactPath ? t("reanchoringBtn") : t("reanchorBtn")
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											onClick: (e) => {
												e.stopPropagation();
												onOpenArtifact(item.artifactPath);
											},
											style: {
												cursor: "pointer",
												fontSize: "11px",
												padding: "2px 8px",
												borderRadius: "5px",
												border: "1px solid var(--dsw-alias-brand-primary)",
												background: "color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1))",
												color: "var(--dsw-alias-brand-primary)",
												fontWeight: 600,
												colorScheme: "inherit"
											},
											children: t("hubOpenBtn")
										})]
									})]
								})]
							}, item.artifactPath);
						})
					})
				]
			});
		};
		const CATEGORY_FALLBACK_COL = {
			entry: 0,
			requirement: 0,
			core: 1,
			dependency: 2,
			risk: 3,
			conflict: 3
		};
		const CATEGORY_ROW_TIEBREAKER = {
			conflict: 0,
			risk: 1,
			entry: 2,
			requirement: 3,
			core: 4,
			dependency: 5
		};
		/**
		* Collect distinct workspace-relative source files referenced across `sourceFile`
		* and every per-anchor `anchor.file`, preserving primary file first.
		*/
		function collectAtlasSourceFiles(artifact) {
			const seen = /* @__PURE__ */ new Set();
			const out = [];
			const push = (raw) => {
				const trimmed = raw?.trim().replace(/\\/g, "/").replace(/^\.\//, "");
				if (!trimmed || seen.has(trimmed)) return;
				seen.add(trimmed);
				out.push(trimmed);
			};
			push(artifact.sourceFile);
			for (const node of artifact.nodes) for (const anchor of node.anchors ?? []) push(anchor.file);
			return out;
		}
		/**
		* Trace both direct 1-hop neighbors and full transitive upstream/downstream
		* causal paths from `selectedId` (cycle-safe BFS).
		*/
		function traceCausalChain(selectedId, edges) {
			const directIds = /* @__PURE__ */ new Set([selectedId]);
			const upstreamIds = /* @__PURE__ */ new Set();
			const downstreamIds = /* @__PURE__ */ new Set();
			const parentsOf = /* @__PURE__ */ new Map();
			const childrenOf = /* @__PURE__ */ new Map();
			for (const e of edges) {
				if (e.from === e.to) continue;
				const pList = parentsOf.get(e.to) ?? [];
				pList.push(e.from);
				parentsOf.set(e.to, pList);
				const cList = childrenOf.get(e.from) ?? [];
				cList.push(e.to);
				childrenOf.set(e.from, cList);
				if (e.from === selectedId) directIds.add(e.to);
				if (e.to === selectedId) directIds.add(e.from);
			}
			const upQueue = [...parentsOf.get(selectedId) ?? []];
			while (upQueue.length > 0) {
				const curr = upQueue.shift();
				if (curr === selectedId || upstreamIds.has(curr)) continue;
				upstreamIds.add(curr);
				for (const p of parentsOf.get(curr) ?? []) if (!upstreamIds.has(p) && p !== selectedId) upQueue.push(p);
			}
			const downQueue = [...childrenOf.get(selectedId) ?? []];
			while (downQueue.length > 0) {
				const curr = downQueue.shift();
				if (curr === selectedId || downstreamIds.has(curr)) continue;
				downstreamIds.add(curr);
				for (const c of childrenOf.get(curr) ?? []) if (!downstreamIds.has(c) && c !== selectedId) downQueue.push(c);
			}
			return {
				selectedId,
				directIds,
				upstreamIds,
				downstreamIds,
				allChainIds: /* @__PURE__ */ new Set([
					selectedId,
					...upstreamIds,
					...downstreamIds
				])
			};
		}
		/**
		* Cycle-safe topological layering (Kahn's relaxation) + 1-pass Sugiyama barycenter
		* row ordering to minimize diagonal Bezier crossings between columns.
		*/
		function computeAtlasLayout(nodes, edges) {
			const validIds = new Set(nodes.map((n) => n.id));
			const validEdges = edges.filter((e) => validIds.has(e.from) && validIds.has(e.to) && e.from !== e.to);
			const hasTopology = validEdges.length > 0;
			const depthMap = /* @__PURE__ */ new Map();
			const incoming = /* @__PURE__ */ new Map();
			for (const n of nodes) incoming.set(n.id, []);
			for (const e of validEdges) incoming.get(e.to)?.push(e.from);
			if (hasTopology) {
				const indegree = /* @__PURE__ */ new Map();
				const outgoing = /* @__PURE__ */ new Map();
				for (const n of nodes) {
					indegree.set(n.id, 0);
					outgoing.set(n.id, []);
					depthMap.set(n.id, 0);
				}
				for (const e of validEdges) {
					indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
					outgoing.get(e.from)?.push(e.to);
				}
				const queue = [];
				for (const n of nodes) if ((indegree.get(n.id) ?? 0) === 0) queue.push(n.id);
				const visited = /* @__PURE__ */ new Set();
				while (queue.length > 0) {
					const curr = queue.shift();
					visited.add(curr);
					const currDepth = depthMap.get(curr) ?? 0;
					for (const nextId of outgoing.get(curr) ?? []) {
						const candidateDepth = Math.min(4, currDepth + 1);
						if (candidateDepth > (depthMap.get(nextId) ?? 0)) depthMap.set(nextId, candidateDepth);
						const rem = (indegree.get(nextId) ?? 1) - 1;
						indegree.set(nextId, rem);
						if (rem === 0) queue.push(nextId);
					}
				}
				if (visited.size < nodes.length) {
					for (const n of nodes) if (!visited.has(n.id)) depthMap.set(n.id, Math.min(4, depthMap.get(n.id) ?? 1));
				}
			}
			const columns = /* @__PURE__ */ new Map();
			for (const node of nodes) {
				const col = hasTopology ? depthMap.get(node.id) ?? 0 : CATEGORY_FALLBACK_COL[node.category] ?? 1;
				const list = columns.get(col) ?? [];
				list.push(node);
				columns.set(col, list);
			}
			const sortedCols = Array.from(columns.keys()).sort((a, b) => a - b);
			const positioned = /* @__PURE__ */ new Map();
			const assignedRow = /* @__PURE__ */ new Map();
			let maxRows = 1;
			sortedCols.forEach((rawCol, compactIdx) => {
				const colNodes = [...columns.get(rawCol) ?? []];
				if (compactIdx > 0 && hasTopology) colNodes.sort((a, b) => {
					const aParents = (incoming.get(a.id) ?? []).filter((pid) => assignedRow.has(pid));
					const bParents = (incoming.get(b.id) ?? []).filter((pid) => assignedRow.has(pid));
					const aBary = aParents.length > 0 ? aParents.reduce((sum, pid) => sum + (assignedRow.get(pid) ?? 0), 0) / aParents.length : Number.POSITIVE_INFINITY;
					const bBary = bParents.length > 0 ? bParents.reduce((sum, pid) => sum + (assignedRow.get(pid) ?? 0), 0) / bParents.length : Number.POSITIVE_INFINITY;
					if (aBary !== bBary) return aBary - bBary;
					return (CATEGORY_ROW_TIEBREAKER[a.category] ?? 4) - (CATEGORY_ROW_TIEBREAKER[b.category] ?? 4);
				});
				else colNodes.sort((a, b) => (CATEGORY_ROW_TIEBREAKER[a.category] ?? 4) - (CATEGORY_ROW_TIEBREAKER[b.category] ?? 4));
				maxRows = Math.max(maxRows, colNodes.length);
				colNodes.forEach((node, rowIdx) => {
					assignedRow.set(node.id, rowIdx);
					positioned.set(node.id, {
						...node,
						col: compactIdx,
						row: rowIdx,
						x: 28 + compactIdx * 368,
						y: 28 + rowIdx * 168
					});
				});
			});
			return {
				positioned,
				validEdges,
				width: Math.max(640, 56 + Math.max(1, sortedCols.length) * 260 + Math.max(0, sortedCols.length - 1) * 108),
				height: Math.max(360, 56 + maxRows * 142 + Math.max(0, maxRows - 1) * 26)
			};
		}
		// src/shared/exporters.ts
		const CATEGORY_HEADINGS = [
			{
				category: "conflict",
				zh: "跨处冲突与不一致 (Conflict)",
				en: "Cross-Source Conflicts",
				shortTag: "CONFLICT",
				cssAccent: "crimson"
			},
			{
				category: "risk",
				zh: "风险红线 (Risk)",
				en: "Risks & Redlines",
				shortTag: "RISK",
				cssAccent: "orangered"
			},
			{
				category: "requirement",
				zh: "硬性门槛与规格约束 (Requirement)",
				en: "Hard Requirements",
				shortTag: "REQ",
				cssAccent: "darkorange"
			},
			{
				category: "entry",
				zh: "入口与触发起点 (Entry)",
				en: "Entry & Triggers",
				shortTag: "ENTRY",
				cssAccent: "seagreen"
			},
			{
				category: "core",
				zh: "核心逻辑与结论 (Core)",
				en: "Core Logic & Conclusions",
				shortTag: "CORE",
				cssAccent: "royalblue"
			},
			{
				category: "dependency",
				zh: "下游与外部依赖 (Dependency)",
				en: "Dependencies",
				shortTag: "DEP",
				cssAccent: "slategray"
			}
		];
		function formatMention(pathText) {
			const normalized = pathText.replace(/\\/g, "/").replace(/\/+$/, "");
			return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`;
		}
		function escapeHtml(raw) {
			return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
		}
		/**
		* 1. GFM Markdown Diagnostic Brief (with multi-file citation support).
		*/
		function renderAtlasMarkdownBrief(artifact, lang = "zh") {
			const files = collectAtlasSourceFiles(artifact);
			const lines = [];
			lines.push(`# ${artifact.title}`);
			lines.push("");
			if (lang === "en") {
				const fileDesc = files.length > 1 ? `\`${artifact.sourceFile}\` (+${files.length - 1} files)` : `\`${artifact.sourceFile}\``;
				lines.push(`> **Source**: ${fileDesc} | **Nodes**: ${artifact.nodes.length} | **Edges**: ${artifact.edges.length}${artifact.docSha256 ? ` | **SHA-256**: \`${artifact.docSha256.slice(0, 12)}\`` : ""}`);
			} else {
				const fileDesc = files.length > 1 ? `\`${artifact.sourceFile}\` 等 ${files.length} 份文件` : `\`${artifact.sourceFile}\``;
				lines.push(`> **源文档**：${fileDesc} ｜ **诊断节点**：${artifact.nodes.length} ｜ **因果连线**：${artifact.edges.length}${artifact.docSha256 ? ` ｜ **文档指纹**：\`${artifact.docSha256.slice(0, 12)}\`` : ""}`);
			}
			lines.push("");
			for (const group of CATEGORY_HEADINGS) {
				const groupNodes = artifact.nodes.filter((n) => n.category === group.category);
				if (groupNodes.length === 0) continue;
				lines.push(`## ${lang === "en" ? group.en : group.zh}`);
				lines.push("");
				for (const node of groupNodes) {
					const evTag = node.evidenceType === "derived" ? lang === "en" ? "Derived" : "跨处推导" : lang === "en" ? "Explicit" : "原文直述";
					lines.push(`### ${node.label} \`[${evTag}]\``);
					lines.push("");
					lines.push(node.summary);
					lines.push("");
					for (const anchor of node.anchors) {
						const anchorFile = anchor.file?.trim() || artifact.sourceFile;
						lines.push(`- \`${anchorFile}:L${anchor.startLine}-L${anchor.endLine}\` (\`fp:${anchor.chunkFp}\`): “${anchor.exactQuote}”`);
					}
					lines.push("");
				}
			}
			if (artifact.edges.length > 0) {
				const byId = new Map(artifact.nodes.map((n) => [n.id, n.label]));
				lines.push(lang === "en" ? "## Causal & Call Edges" : "## 因果传导与调用链路");
				lines.push("");
				lines.push(lang === "en" ? "| Upstream | Relation | Downstream |" : "| 上游节点 | 触发关系 | 下游节点 |");
				lines.push("| :--- | :--- | :--- |");
				for (const e of artifact.edges) {
					const fromLabel = byId.get(e.from) ?? e.from;
					const toLabel = byId.get(e.to) ?? e.to;
					lines.push(`| ${fromLabel} | **${e.relation}** | ${toLabel} |`);
				}
				lines.push("");
			}
			return lines.join("\n").trimEnd() + "\n";
		}
		/**
		* 2. GFM-ready Mermaid `flowchart LR` exporter (safe quoted labels & semantic classes).
		*/
		function renderAtlasMermaid(artifact) {
			const safeIdMap = /* @__PURE__ */ new Map();
			artifact.nodes.forEach((n, idx) => {
				const cleaned = n.id.replace(/[^a-zA-Z0-9_]/g, "_");
				const candidate = /^[a-zA-Z_]/.test(cleaned) ? cleaned : `n_${cleaned || idx}`;
				safeIdMap.set(n.id, `${candidate}_${idx}`);
			});
			const cleanLabel = (s) => s.replace(/"/g, "'").replace(/[\r\n]+/g, " ").trim();
			const lines = ["flowchart LR"];
			lines.push("  classDef conflict stroke:crimson,stroke-width:2.5px;");
			lines.push("  classDef risk stroke:orangered,stroke-width:2px;");
			lines.push("  classDef requirement stroke:darkorange,stroke-width:1.8px;");
			lines.push("  classDef entry stroke:seagreen,stroke-width:1.8px;");
			lines.push("  classDef core stroke:royalblue,stroke-width:1.8px;");
			lines.push("  classDef dependency stroke:slategray,stroke-width:1.4px;");
			const multiFile = collectAtlasSourceFiles(artifact).length > 1;
			for (const node of artifact.nodes) {
				const mId = safeIdMap.get(node.id);
				const first = node.anchors[0];
				const locSuffix = first ? multiFile ? `<br/>${cleanLabel((first.file || artifact.sourceFile).split(/[\\/]/).pop() || "")}:L${first.startLine}-L${first.endLine}` : `<br/>L${first.startLine}-L${first.endLine}` : "";
				const tag = node.category.toUpperCase();
				lines.push(`  ${mId}["[${tag}] ${cleanLabel(node.label)}${locSuffix}"]:::${node.category}`);
			}
			for (const edge of artifact.edges) {
				const fromId = safeIdMap.get(edge.from);
				const toId = safeIdMap.get(edge.to);
				if (!fromId || !toId || fromId === toId) continue;
				const rel = cleanLabel(edge.relation);
				if (rel) lines.push(`  ${fromId} -->|"${rel}"| ${toId}`);
				else lines.push(`  ${fromId} --> ${toId}`);
			}
			return lines.join("\n") + "\n";
		}
		/**
		* 3. Self-contained, zero-CDN, offline-ready single-file interactive HTML report.
		* Adapts automatically to OS light/dark mode (`color-scheme: light dark`), embeds
		* Sugiyama-barycenter Bezier SVG + interactive causal chain highlighting + quote drawer.
		*/
		function renderStandaloneAtlasHtml(artifact) {
			const layout = computeAtlasLayout(artifact.nodes, artifact.edges);
			const files = collectAtlasSourceFiles(artifact);
			const multiFile = files.length > 1;
			const catMeta = new Map(CATEGORY_HEADINGS.map((c) => [c.category, c]));
			const svgEdges = layout.validEdges.map((edge) => {
				const from = layout.positioned.get(edge.from);
				const to = layout.positioned.get(edge.to);
				if (!from || !to) return "";
				const forward = from.col <= to.col;
				const startX = forward ? from.x + 260 : from.x;
				const startY = from.y + 71;
				const endX = forward ? to.x : to.x + 260;
				const endY = to.y + 71;
				const ctrlOffset = Math.max(46, Math.abs(endX - startX) * .45);
				const pathD = `M ${startX} ${startY} C ${forward ? startX + ctrlOffset : startX - ctrlOffset} ${startY}, ${forward ? endX - ctrlOffset : endX + ctrlOffset} ${endY}, ${endX} ${endY}`;
				const midX = (startX + endX) / 2;
				const midY = (startY + endY) / 2;
				const pillW = Math.max(46, [...edge.relation].length * 11 + 14);
				return `<g class="atlas-edge" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}">
        <path d="${pathD}" fill="none" class="edge-line" marker-end="url(#atlas-arr)" />
        ${edge.relation ? `<g transform="translate(${midX}, ${midY})">
                <rect x="${-pillW / 2}" y="-10" width="${pillW}" height="19" rx="6" class="edge-pill" />
                <text x="0" y="3.5" text-anchor="middle" class="edge-text">${escapeHtml(edge.relation)}</text>
              </g>` : ""}
      </g>`;
			}).join("\n");
			const htmlCards = Array.from(layout.positioned.values()).map((node) => {
				const meta = catMeta.get(node.category) ?? catMeta.get("core");
				const first = node.anchors[0];
				const anchorFile = first ? first.file?.trim() || artifact.sourceFile : artifact.sourceFile;
				const shortFile = anchorFile.split(/[\\/]/).pop() || anchorFile;
				const locText = first ? `${multiFile ? `${shortFile}:` : ""}L${first.startLine}-L${first.endLine} · fp:${first.chunkFp}` : "";
				return `<div class="atlas-card" data-id="${escapeHtml(node.id)}" data-cat="${escapeHtml(node.category)}" style="left:${node.x}px;top:${node.y}px;width:260px;height:142px;--accent:${meta.cssAccent}">
        <div>
          <div class="card-top">
            <span class="cat-badge">${escapeHtml(meta.shortTag)}</span>
            <span class="ev-meta">${node.evidenceType === "derived" ? "跨处推导" : "原文直述"} · ${node.anchors.length} 锚点</span>
          </div>
          <div class="card-title" title="${escapeHtml(node.label)}">${escapeHtml(node.label)}</div>
          <div class="card-summary" title="${escapeHtml(node.summary)}">${escapeHtml(node.summary)}</div>
        </div>
        <div class="card-foot">${escapeHtml(locText)}</div>
      </div>`;
			}).join("\n");
			const safeJsonPayload = JSON.stringify({
				sourceFile: artifact.sourceFile,
				nodes: artifact.nodes,
				edges: layout.validEdges
			}).replace(/</g, "\\u003c");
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
    <div class="sub">源文档：<code>${escapeHtml(files.join(", "))}</code>${artifact.docSha256 ? ` · SHA-256: <code>${escapeHtml(artifact.docSha256.slice(0, 12))}</code>` : ""}</div>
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
<\/script>
</body>
</html>
`;
		}
		/**
		* 4. Bi-directional follow-up prompt builder when the user selects 1..N nodes on the canvas
		* to send back into the DSH composer for concrete code fixes or targeted deep-dives.
		*/
		function buildNodesFollowupPrompt(artifact, selectedNodes, mode, lang = "zh", artifactPath) {
			if (selectedNodes.length === 0) return "";
			const fileMentions = /* @__PURE__ */ new Set();
			const bulletLines = [];
			for (const node of selectedNodes) {
				const locParts = [];
				for (const a of node.anchors) {
					const f = a.file?.trim() || artifact.sourceFile;
					fileMentions.add(formatMention(f));
					locParts.push(`${f}:L${a.startLine}-L${a.endLine}`);
				}
				const locSummary = locParts.join(", ");
				bulletLines.push(`- [${node.category.toUpperCase()}] ${node.label}（${locSummary}）：${node.summary}`);
			}
			const mentionsHeader = Array.from(fileMentions).join(" ");
			if (lang === "en") return `${mode === "fix" ? `Based on the verified Doc-Atlas findings below (${mentionsHeader}), propose and apply concrete, minimal fixes for each selected issue${artifactPath ? `, then run atlas_sync_drift on ${artifactPath} to keep anchors synced` : ""}:` : `Referring to the exact source spans below (${mentionsHeader}), explain the root cause, edge cases, and impact chain of these selected Doc-Atlas nodes in detail:`}\n${bulletLines.join("\n")}`;
			return `${mode === "fix" ? `请结合图谱已定位的原文行区间（${mentionsHeader}），针对以下勾选的 ${selectedNodes.length} 个问题给出最小化具体修改并落盘${artifactPath ? `，修改完成后调用 atlas_sync_drift 同步更新 ${artifactPath}` : ""}：` : `请结合图谱锚定的精确行号（${mentionsHeader}），深入剖析以下勾选节点的触发链路、边界条件与影响范围：`}\n${bulletLines.join("\n")}`;
		}
		/**
		* 5. Targeted refresh prompt when `atlas_sync_drift` / UI re-anchoring detects edited/deleted quotes.
		*/
		function buildBrokenAnchorsPrompt(report, lang = "zh") {
			const files = Array.from(new Set(report.brokenAnchors.map((b) => formatMention(b.file)))).join(" ");
			const items = report.brokenAnchors.slice(0, 8).map((b) => `- 节点 ${b.nodeId}「${b.nodeLabel}」(${b.file}:L${b.oldStartLine}-L${b.oldEndLine}) 原引文已变更`).join("\n");
			if (lang === "en") return `Source edits invalidated ${report.brokenAnchors.length} anchor(s) in ${formatMention(report.artifactPath)} (${files}). Re-index the affected file(s) with atlas_index_source and update ${report.artifactPath} via atlas_commit_graph:\n${items}`;
			return `图谱 ${formatMention(report.artifactPath)} 中有 ${report.brokenAnchors.length} 处引文随代码修改已变更（涉及 ${files}）。请重新调用 atlas_index_source 读取最新切片，并用 atlas_commit_graph 刷新该图谱：\n${items}`;
		}
		// src/client/AtlasViewer.tsx
		const CATEGORY_ORDER = [
			"conflict",
			"risk",
			"requirement",
			"entry",
			"core",
			"dependency"
		];
		const CATEGORY_CONFIG = {
			conflict: {
				labelKey: "catConflict",
				badgeBg: "color-mix(in srgb, var(--dsw-alias-state-error-primary) 26%, var(--dsw-alias-bg-layer-2))",
				accentBorder: "var(--dsw-alias-state-error-primary)"
			},
			risk: {
				labelKey: "catRisk",
				badgeBg: "color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, var(--dsw-alias-bg-layer-2))",
				accentBorder: "var(--dsw-alias-state-error-primary)"
			},
			requirement: {
				labelKey: "catRequirement",
				badgeBg: "color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-layer-2))",
				accentBorder: "var(--dsw-alias-state-warn-primary)"
			},
			entry: {
				labelKey: "catEntry",
				badgeBg: "color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, var(--dsw-alias-bg-layer-2))",
				accentBorder: "var(--dsw-alias-state-success-primary)"
			},
			core: {
				labelKey: "catCore",
				badgeBg: "color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-2))",
				accentBorder: "var(--dsw-alias-brand-primary)"
			},
			dependency: {
				labelKey: "catDependency",
				badgeBg: "color-mix(in srgb, var(--dsw-alias-accent) 15%, var(--dsw-alias-bg-layer-2))",
				accentBorder: "var(--dsw-alias-border-l3)"
			}
		};
		function shortBaseName(filePath) {
			const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
			return idx === -1 ? filePath : filePath.slice(idx + 1);
		}
		function readPersistedReviews(storageKey) {
			try {
				const raw = globalThis.localStorage?.getItem(storageKey);
				if (!raw) return {};
				const obj = JSON.parse(raw);
				if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
				return obj;
			} catch {
				return {};
			}
		}
		function writePersistedReviews(storageKey, map) {
			try {
				globalThis.localStorage?.setItem(storageKey, JSON.stringify(map));
			} catch {}
		}
		const AtlasViewer = ({ rawJson, artifactPath, largeFile, onJumpToSource, onOpenSourceFile, checkSourceSha256, onReanchorArtifact, onSendPromptToChat }) => {
			const activeLang = useAtlasLocale();
			const rawUid = (0, react.useId)().replace(/[^a-zA-Z0-9_-]/g, "");
			const arrowId = `atlas-arrow-${rawUid}`;
			const arrowActiveId = `atlas-arrow-active-${rawUid}`;
			const viewportRef = (0, react.useRef)(null);
			const dragStateRef = (0, react.useRef)(null);
			const [localRawOverride, setLocalRawOverride] = (0, react.useState)(null);
			const [viewMode, setViewMode] = (0, react.useState)("graph");
			const [activeCategory, setActiveCategory] = (0, react.useState)("all");
			const [searchQuery, setSearchQuery] = (0, react.useState)("");
			const [selectedNodeId, setSelectedNodeId] = (0, react.useState)(null);
			const [pinnedIds, setPinnedIds] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			const [zoom, setZoom] = (0, react.useState)(1);
			const [isDragging, setIsDragging] = (0, react.useState)(false);
			const [copiedKind, setCopiedKind] = (0, react.useState)(null);
			const [composerFeedback, setComposerFeedback] = (0, react.useState)(null);
			const [driftState, setDriftState] = (0, react.useState)("idle");
			const [isReanchoring, setIsReanchoring] = (0, react.useState)(false);
			const [lastDriftReport, setLastDriftReport] = (0, react.useState)(null);
			const [reanchorNotice, setReanchorNotice] = (0, react.useState)(null);
			(0, react.useEffect)(() => {
				setLocalRawOverride(null);
				setLastDriftReport(null);
				setReanchorNotice(null);
			}, [rawJson]);
			const effectiveRawJson = localRawOverride ?? rawJson;
			const parsed = (0, react.useMemo)(() => {
				if (!effectiveRawJson || !effectiveRawJson.trim()) return {
					data: null,
					error: null
				};
				try {
					const obj = JSON.parse(effectiveRawJson);
					if (!obj || typeof obj !== "object" || !Array.isArray(obj.nodes) || !Array.isArray(obj.edges)) return {
						data: null,
						error: "Missing required nodes[] or edges[] array in .dshatlas JSON."
					};
					const cleanHashes = obj.sourceHashes && typeof obj.sourceHashes === "object" && !Array.isArray(obj.sourceHashes) ? obj.sourceHashes : void 0;
					return {
						data: {
							title: typeof obj.title === "string" ? obj.title : "Untitled Atlas",
							sourceFile: typeof obj.sourceFile === "string" ? obj.sourceFile : "",
							docSha256: typeof obj.docSha256 === "string" ? obj.docSha256 : "",
							sourceHashes: cleanHashes,
							generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : "",
							nodes: obj.nodes,
							edges: obj.edges
						},
						error: null
					};
				} catch (err) {
					return {
						data: null,
						error: err instanceof Error ? err.message : "JSON parse error"
					};
				}
			}, [effectiveRawJson]);
			const reviewStorageKey = (0, react.useMemo)(() => {
				return `dsh-doc-atlas:review:${artifactPath || parsed.data?.title || "default"}`;
			}, [artifactPath, parsed.data?.title]);
			const [reviewMarks, setReviewMarks] = (0, react.useState)(() => readPersistedReviews(reviewStorageKey));
			(0, react.useEffect)(() => {
				setReviewMarks(readPersistedReviews(reviewStorageKey));
			}, [reviewStorageKey]);
			const cycleReviewMark = (0, react.useCallback)((nodeId) => {
				setReviewMarks((prev) => {
					const current = prev[nodeId] ?? "pending";
					const next = current === "pending" ? "verified" : current === "verified" ? "flagged" : "pending";
					const updated = {
						...prev,
						[nodeId]: next
					};
					writePersistedReviews(reviewStorageKey, updated);
					return updated;
				});
			}, [reviewStorageKey]);
			const togglePinNode = (0, react.useCallback)((nodeId) => {
				setPinnedIds((prev) => {
					const next = new Set(prev);
					if (next.has(nodeId)) next.delete(nodeId);
					else next.add(nodeId);
					return next;
				});
			}, []);
			(0, react.useEffect)(() => {
				const data = parsed.data;
				if (!data || !checkSourceSha256) {
					setDriftState("idle");
					return;
				}
				const expectedPairs = data.sourceHashes && Object.keys(data.sourceHashes).length > 0 ? Object.entries(data.sourceHashes) : data.sourceFile && data.docSha256 ? [[data.sourceFile, data.docSha256]] : [];
				if (expectedPairs.length === 0) {
					setDriftState("idle");
					return;
				}
				const ctrl = new AbortController();
				setDriftState("checking");
				Promise.all(expectedPairs.map(async ([fileRel, expectedSha]) => {
					const liveSha = await checkSourceSha256(fileRel, ctrl.signal);
					if (!liveSha) return "unknown";
					return liveSha.toLowerCase() === expectedSha.toLowerCase() ? "synced" : "drifted";
				})).then((verdicts) => {
					if (ctrl.signal.aborted) return;
					if (verdicts.includes("drifted")) setDriftState("drifted");
					else if (verdicts.every((v) => v === "synced")) setDriftState("synced");
					else setDriftState("idle");
				}).catch(() => {
					if (!ctrl.signal.aborted) setDriftState("idle");
				});
				return () => {
					ctrl.abort();
				};
			}, [parsed.data, checkSourceSha256]);
			const referencedFiles = (0, react.useMemo)(() => parsed.data ? collectAtlasSourceFiles(parsed.data) : [], [parsed.data]);
			const isMultiFile = referencedFiles.length > 1;
			const filteredNodes = (0, react.useMemo)(() => {
				if (!parsed.data) return [];
				const q = searchQuery.trim().toLowerCase();
				return parsed.data.nodes.filter((n) => {
					const catMatch = activeCategory === "all" || n.category === activeCategory;
					const textMatch = !q || n.label.toLowerCase().includes(q) || n.summary.toLowerCase().includes(q) || n.anchors?.some((a) => a.exactQuote.toLowerCase().includes(q) || a.file && a.file.toLowerCase().includes(q));
					return catMatch && textMatch;
				});
			}, [
				parsed.data,
				activeCategory,
				searchQuery
			]);
			const presentCategories = (0, react.useMemo)(() => {
				if (!parsed.data) return [];
				const seen = new Set(parsed.data.nodes.map((n) => n.category));
				return CATEGORY_ORDER.filter((c) => seen.has(c));
			}, [parsed.data]);
			const layout = (0, react.useMemo)(() => computeAtlasLayout(filteredNodes, parsed.data?.edges ?? []), [filteredNodes, parsed.data?.edges]);
			const orderedNodeIds = (0, react.useMemo)(() => Array.from(layout.positioned.keys()), [layout.positioned]);
			const chainTrace = (0, react.useMemo)(() => {
				if (!selectedNodeId || !layout.positioned.has(selectedNodeId)) return null;
				return traceCausalChain(selectedNodeId, layout.validEdges);
			}, [selectedNodeId, layout]);
			const selectedNode = selectedNodeId ? layout.positioned.get(selectedNodeId) ?? null : null;
			const verifiedCount = (0, react.useMemo)(() => {
				if (!parsed.data) return 0;
				return parsed.data.nodes.filter((n) => reviewMarks[n.id] === "verified").length;
			}, [parsed.data, reviewMarks]);
			const fitCanvasToViewport = (0, react.useCallback)(() => {
				const el = viewportRef.current;
				if (!el || layout.width <= 0 || layout.height <= 0) {
					setZoom(1);
					return;
				}
				const scaleX = (el.clientWidth - 16) / layout.width;
				const scaleY = (el.clientHeight - 16) / layout.height;
				const fitted = Math.max(.55, Math.min(1.25, Math.round(Math.min(scaleX, scaleY) * 100) / 100));
				setZoom(fitted);
				el.scrollTo({
					left: 0,
					top: 0
				});
			}, [layout.width, layout.height]);
			const handleCopyMarkdown = (0, react.useCallback)(async () => {
				if (!parsed.data || typeof navigator === "undefined" || !navigator.clipboard) return;
				const md = renderAtlasMarkdownBrief(parsed.data, activeLang === "en" ? "en" : "zh");
				try {
					await navigator.clipboard.writeText(md);
					setCopiedKind("md");
					setTimeout(() => setCopiedKind(null), 1800);
				} catch {}
			}, [parsed.data, activeLang]);
			const handleCopyMermaid = (0, react.useCallback)(async () => {
				if (!parsed.data || typeof navigator === "undefined" || !navigator.clipboard) return;
				const mmd = renderAtlasMermaid(parsed.data);
				try {
					await navigator.clipboard.writeText(mmd);
					setCopiedKind("mermaid");
					setTimeout(() => setCopiedKind(null), 1800);
				} catch {}
			}, [parsed.data]);
			const handleExportHtml = (0, react.useCallback)(() => {
				if (!parsed.data || typeof document === "undefined" || typeof Blob === "undefined") return;
				const html = renderStandaloneAtlasHtml(parsed.data);
				const blob = new Blob([html], { type: "text/html;charset=utf-8" });
				const url = URL.createObjectURL(blob);
				const slug = parsed.data.title.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, "-").replace(/^-+|-+$/g, "") || "doc-atlas";
				const a = document.createElement("a");
				a.href = url;
				a.download = `${slug}.atlas.html`;
				document.body.appendChild(a);
				a.click();
				a.remove();
				setTimeout(() => URL.revokeObjectURL(url), 1500);
				setCopiedKind("html");
				setTimeout(() => setCopiedKind(null), 1800);
			}, [parsed.data]);
			const handleReanchorClick = (0, react.useCallback)(async () => {
				if (!onReanchorArtifact || isReanchoring) return;
				setIsReanchoring(true);
				setReanchorNotice(null);
				try {
					const result = await onReanchorArtifact();
					if (!result) return;
					setLastDriftReport(result.report);
					if (result.report.overallStatus === "AUTO_HEALED") {
						setLocalRawOverride(result.updatedRawJson);
						setDriftState("synced");
						setReanchorNotice(t("reanchorSuccess", { count: result.report.shiftedAnchors }));
					} else if (result.report.overallStatus === "SYNCED") {
						setDriftState("synced");
						setReanchorNotice(t("reanchorAlreadySynced"));
					} else if (result.report.brokenAnchors.length > 0) setReanchorNotice(t("reanchorBrokenWarn", { count: result.report.brokenAnchors.length }));
				} finally {
					setIsReanchoring(false);
				}
			}, [onReanchorArtifact, isReanchoring]);
			const handleSendPinnedToChat = (0, react.useCallback)((mode) => {
				if (!parsed.data || !onSendPromptToChat) return;
				const chosen = parsed.data.nodes.filter((n) => pinnedIds.has(n.id));
				if (chosen.length === 0) return;
				const ok = onSendPromptToChat(buildNodesFollowupPrompt(parsed.data, chosen, mode, activeLang === "en" ? "en" : "zh", artifactPath));
				setComposerFeedback(ok ? t("sentToComposerToast") : t("composerUnavailable"));
				if (ok) setPinnedIds(/* @__PURE__ */ new Set());
				setTimeout(() => setComposerFeedback(null), 2600);
			}, [
				parsed.data,
				pinnedIds,
				onSendPromptToChat,
				activeLang,
				artifactPath
			]);
			const handleSendBrokenToChat = (0, react.useCallback)(() => {
				if (!lastDriftReport || !onSendPromptToChat || lastDriftReport.brokenAnchors.length === 0) return;
				const ok = onSendPromptToChat(buildBrokenAnchorsPrompt(lastDriftReport, activeLang === "en" ? "en" : "zh"));
				setComposerFeedback(ok ? t("sentToComposerToast") : t("composerUnavailable"));
				setTimeout(() => setComposerFeedback(null), 2600);
			}, [
				lastDriftReport,
				onSendPromptToChat,
				activeLang
			]);
			const handleKeyDown = (0, react.useCallback)((e) => {
				if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
					if (e.key === "Escape") e.target.blur();
					return;
				}
				if (e.key === "Escape") {
					setSelectedNodeId(null);
					return;
				}
				if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && orderedNodeIds.length > 0) {
					e.preventDefault();
					const currIdx = selectedNodeId ? orderedNodeIds.indexOf(selectedNodeId) : -1;
					const delta = e.key === "ArrowRight" ? 1 : -1;
					const nextIdx = currIdx === -1 ? 0 : (currIdx + delta + orderedNodeIds.length) % orderedNodeIds.length;
					setSelectedNodeId(orderedNodeIds[nextIdx] ?? null);
				}
			}, [orderedNodeIds, selectedNodeId]);
			if (largeFile) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				style: {
					padding: "24px",
					color: "var(--dsw-alias-label-primary)",
					background: "var(--dsw-alias-bg-layer-1)",
					height: "100%",
					boxSizing: "border-box"
				},
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					style: {
						padding: "16px 20px",
						borderRadius: "10px",
						border: "1px solid var(--dsw-alias-border-l2)",
						background: "var(--dsw-alias-bg-layer-2)",
						fontSize: "13px",
						color: "var(--dsw-alias-label-secondary)"
					},
					children: t("largeFileNotice")
				})
			});
			if (!parsed.data) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				style: {
					padding: "24px",
					color: "var(--dsw-alias-label-primary)",
					background: "var(--dsw-alias-bg-layer-1)",
					height: "100%",
					boxSizing: "border-box"
				},
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					style: {
						padding: "20px",
						borderRadius: "10px",
						border: "1px solid var(--dsw-alias-border-l2)",
						background: "var(--dsw-alias-bg-layer-2)"
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							fontSize: "14px",
							fontWeight: 600,
							marginBottom: "8px"
						},
						children: parsed.error ? t("errorTitle") : t("emptyTitle")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							fontSize: "12.5px",
							color: parsed.error ? "var(--dsw-alias-state-error-primary)" : "var(--dsw-alias-label-secondary)",
							lineHeight: 1.6
						},
						children: parsed.error ?? t("emptyGuide")
					})]
				})
			});
			const { data } = parsed;
			const renderReviewBadge = (nodeId) => {
				const mark = reviewMarks[nodeId] ?? "pending";
				const isVerified = mark === "verified";
				const isFlagged = mark === "flagged";
				return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					onClick: (e) => {
						e.stopPropagation();
						cycleReviewMark(nodeId);
					},
					style: {
						cursor: "pointer",
						fontSize: "10px",
						padding: "1px 6px",
						borderRadius: "4px",
						border: "1px solid var(--dsw-alias-border-l2)",
						background: isVerified ? "color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, var(--dsw-alias-bg-layer-1))" : isFlagged ? "color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-layer-1))" : "var(--dsw-alias-bg-layer-1)",
						color: isVerified ? "var(--dsw-alias-state-success-primary)" : isFlagged ? "var(--dsw-alias-state-warn-primary)" : "var(--dsw-alias-label-tertiary)",
						fontWeight: mark === "pending" ? 400 : 600,
						colorScheme: "inherit"
					},
					children: isVerified ? t("reviewVerified") : isFlagged ? t("reviewFlagged") : t("reviewPending")
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				tabIndex: 0,
				onKeyDown: handleKeyDown,
				style: {
					display: "flex",
					flexDirection: "column",
					height: "100%",
					position: "relative",
					background: "var(--dsw-alias-bg-layer-1)",
					color: "var(--dsw-alias-label-primary)",
					fontFamily: "var(--dsw-font-family, inherit)",
					colorScheme: "inherit",
					outline: "none",
					overflow: "hidden"
				},
				children: [
					(driftState === "drifted" || reanchorNotice) && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: {
							padding: "7px 14px",
							fontSize: "12px",
							background: driftState === "drifted" ? "color-mix(in srgb, var(--dsw-alias-state-warn-primary) 15%, var(--dsw-alias-bg-layer-2))" : "color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, var(--dsw-alias-bg-layer-2))",
							borderBottom: "1px solid var(--dsw-alias-border-l2)",
							color: "var(--dsw-alias-label-primary)",
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							justifyContent: "space-between",
							gap: "8px"
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								alignItems: "center",
								gap: "8px",
								flexWrap: "wrap"
							},
							children: [driftState === "drifted" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								style: {
									fontWeight: 600,
									color: "var(--dsw-alias-state-warn-primary)"
								},
								children: [
									"[",
									t("driftWarningBadge"),
									"]"
								]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: reanchorNotice ?? t("driftBanner") })]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								alignItems: "center",
								gap: "6px"
							},
							children: [driftState === "drifted" && onReanchorArtifact && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								disabled: isReanchoring,
								onClick: handleReanchorClick,
								style: {
									cursor: isReanchoring ? "default" : "pointer",
									fontSize: "11.5px",
									padding: "3px 9px",
									borderRadius: "5px",
									border: "1px solid var(--dsw-alias-brand-primary)",
									background: "color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, var(--dsw-alias-bg-layer-1))",
									color: "var(--dsw-alias-label-primary)",
									fontWeight: 600,
									colorScheme: "inherit"
								},
								children: isReanchoring ? t("reanchoringBtn") : t("reanchorBtn")
							}), lastDriftReport && lastDriftReport.brokenAnchors.length > 0 && onSendPromptToChat && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								onClick: handleSendBrokenToChat,
								style: {
									cursor: "pointer",
									fontSize: "11.5px",
									padding: "3px 9px",
									borderRadius: "5px",
									border: "1px solid var(--dsw-alias-state-warn-primary)",
									background: "var(--dsw-alias-bg-layer-1)",
									color: "var(--dsw-alias-state-warn-primary)",
									fontWeight: 600,
									colorScheme: "inherit"
								},
								children: t("sendBrokenToChatBtn")
							})]
						})]
					}),
					composerFeedback && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							padding: "5px 14px",
							fontSize: "11.5px",
							background: "color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-2))",
							borderBottom: "1px solid var(--dsw-alias-border-l2)",
							color: "var(--dsw-alias-brand-primary)",
							fontWeight: 600
						},
						children: composerFeedback
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: {
							padding: "10px 14px",
							borderBottom: "1px solid var(--dsw-alias-border-l2)",
							background: "var(--dsw-alias-bg-layer-2)",
							display: "flex",
							flexDirection: "column",
							gap: "8px"
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								flexWrap: "wrap",
								gap: "8px",
								alignItems: "center",
								justifyContent: "space-between"
							},
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: { minWidth: 0 },
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										display: "flex",
										alignItems: "center",
										gap: "7px",
										flexWrap: "wrap"
									},
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											style: {
												fontSize: "14px",
												fontWeight: 600
											},
											children: data.title
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											style: {
												fontSize: "11px",
												padding: "2px 7px",
												borderRadius: "999px",
												border: "1px solid var(--dsw-alias-border-l2)",
												color: "var(--dsw-alias-label-secondary)",
												background: "var(--dsw-alias-bg-layer-1)"
											},
											title: data.docSha256 ? `SHA-256: ${data.docSha256}` : void 0,
											children: [
												t("badgeVerified"),
												" ·",
												" ",
												isMultiFile ? `${referencedFiles.length} ${t("filesUnit")} / ` : "",
												data.nodes.length,
												" ",
												t("nodesUnit"),
												" / ",
												data.edges.length,
												" ",
												t("edgesUnit")
											]
										}),
										verifiedCount > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											style: {
												fontSize: "11px",
												padding: "2px 7px",
												borderRadius: "999px",
												border: "1px solid var(--dsw-alias-border-l2)",
												background: "var(--dsw-alias-bg-layer-1)",
												color: "var(--dsw-alias-state-success-primary)",
												fontWeight: 600
											},
											children: t("reviewProgress", {
												done: verifiedCount,
												total: data.nodes.length
											})
										}),
										driftState === "synced" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											style: {
												fontSize: "11px",
												padding: "2px 7px",
												borderRadius: "999px",
												background: "color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, var(--dsw-alias-bg-layer-1))",
												color: "var(--dsw-alias-state-success-primary)",
												fontWeight: 500
											},
											children: ["✓ ", t("driftSynced")]
										}),
										driftState === "checking" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											style: {
												fontSize: "11px",
												color: "var(--dsw-alias-label-tertiary)"
											},
											children: t("driftChecking")
										})
									]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										fontSize: "11.5px",
										color: "var(--dsw-alias-label-secondary)",
										marginTop: "4px",
										display: "flex",
										alignItems: "center",
										gap: "6px",
										flexWrap: "wrap"
									},
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("sourceLabel") }),
										referencedFiles.map((f) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											onClick: () => onOpenSourceFile?.(f),
											title: f,
											style: {
												cursor: onOpenSourceFile ? "pointer" : "default",
												fontSize: "11px",
												padding: "1px 6px",
												borderRadius: "4px",
												border: "1px solid var(--dsw-alias-border-l2)",
												background: "var(--dsw-alias-bg-layer-1)",
												color: "var(--dsw-alias-brand-primary)",
												fontFamily: "var(--dsw-font-mono, monospace)",
												colorScheme: "inherit"
											},
											children: isMultiFile ? shortBaseName(f) : f
										}, f)),
										artifactPath && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											style: { color: "var(--dsw-alias-label-tertiary)" },
											children: [
												"(",
												shortBaseName(artifactPath),
												")"
											]
										})
									]
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: {
									display: "flex",
									alignItems: "center",
									gap: "5px",
									flexWrap: "wrap"
								},
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										style: {
											display: "inline-flex",
											border: "1px solid var(--dsw-alias-border-l2)",
											borderRadius: "6px",
											overflow: "hidden",
											background: "var(--dsw-alias-bg-layer-1)"
										},
										children: [
											{
												id: "graph",
												key: "viewGraph"
											},
											{
												id: "list",
												key: "viewList"
											},
											{
												id: "raw",
												key: "viewRaw"
											}
										].map((m) => {
											const active = viewMode === m.id;
											return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												onClick: () => setViewMode(m.id),
												style: {
													cursor: "pointer",
													fontSize: "11.5px",
													padding: "3px 8px",
													border: "none",
													background: active ? "color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-1))" : "transparent",
													color: active ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-label-secondary)",
													fontWeight: active ? 600 : 400,
													colorScheme: "inherit"
												},
												children: t(m.key)
											}, m.id);
										})
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										onClick: handleCopyMarkdown,
										style: {
											cursor: "pointer",
											fontSize: "11.5px",
											padding: "3px 8px",
											borderRadius: "6px",
											border: "1px solid var(--dsw-alias-border-l2)",
											background: "var(--dsw-alias-bg-layer-1)",
											color: copiedKind === "md" ? "var(--dsw-alias-state-success-primary)" : "var(--dsw-alias-label-primary)",
											fontWeight: copiedKind === "md" ? 600 : 400,
											colorScheme: "inherit"
										},
										children: copiedKind === "md" ? t("copyMdDone") : t("copyMdBtn")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										onClick: handleCopyMermaid,
										style: {
											cursor: "pointer",
											fontSize: "11.5px",
											padding: "3px 8px",
											borderRadius: "6px",
											border: "1px solid var(--dsw-alias-border-l2)",
											background: "var(--dsw-alias-bg-layer-1)",
											color: copiedKind === "mermaid" ? "var(--dsw-alias-state-success-primary)" : "var(--dsw-alias-label-primary)",
											fontWeight: copiedKind === "mermaid" ? 600 : 400,
											colorScheme: "inherit"
										},
										children: copiedKind === "mermaid" ? t("copyMdDone") : t("copyMermaidBtn")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										onClick: handleExportHtml,
										style: {
											cursor: "pointer",
											fontSize: "11.5px",
											padding: "3px 8px",
											borderRadius: "6px",
											border: "1px solid var(--dsw-alias-border-l2)",
											background: "var(--dsw-alias-bg-layer-1)",
											color: copiedKind === "html" ? "var(--dsw-alias-state-success-primary)" : "var(--dsw-alias-label-primary)",
											fontWeight: copiedKind === "html" ? 600 : 400,
											colorScheme: "inherit"
										},
										children: copiedKind === "html" ? t("exportHtmlDone") : t("exportHtmlBtn")
									})
								]
							})]
						}), viewMode !== "raw" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								flexWrap: "wrap",
								gap: "5px",
								alignItems: "center",
								justifyContent: "space-between"
							},
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									display: "flex",
									flexWrap: "wrap",
									gap: "5px",
									alignItems: "center"
								},
								children: ["all", ...presentCategories].map((cat) => {
									const isActive = activeCategory === cat;
									const label = cat === "all" ? t("filterAll") : t(CATEGORY_CONFIG[cat].labelKey);
									return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										onClick: () => setActiveCategory(cat),
										style: {
											cursor: "pointer",
											fontSize: "11.5px",
											padding: "2px 8px",
											borderRadius: "6px",
											border: isActive ? "1px solid var(--dsw-alias-brand-primary)" : "1px solid var(--dsw-alias-border-l2)",
											background: isActive ? "color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-1))" : "var(--dsw-alias-bg-layer-1)",
											color: "var(--dsw-alias-label-primary)",
											fontWeight: isActive ? 600 : 400,
											colorScheme: "inherit"
										},
										children: label
									}, cat);
								})
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: {
									display: "flex",
									gap: "6px",
									alignItems: "center",
									flexWrap: "wrap"
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "search",
									value: searchQuery,
									onChange: (e) => setSearchQuery(e.target.value),
									placeholder: t("searchPlaceholder"),
									style: {
										fontSize: "12px",
										padding: "3px 8px",
										borderRadius: "6px",
										border: "1px solid var(--dsw-alias-border-l2)",
										background: "var(--dsw-alias-bg-layer-1)",
										color: "var(--dsw-alias-label-primary)",
										colorScheme: "inherit",
										outline: "none",
										width: "154px"
									}
								}), viewMode === "graph" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										display: "inline-flex",
										alignItems: "center",
										border: "1px solid var(--dsw-alias-border-l2)",
										borderRadius: "6px",
										overflow: "hidden",
										background: "var(--dsw-alias-bg-layer-1)"
									},
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											onClick: () => setZoom((z) => Math.max(.5, Math.round((z - .15) * 100) / 100)),
											style: {
												cursor: "pointer",
												border: "none",
												background: "transparent",
												color: "var(--dsw-alias-label-secondary)",
												padding: "2px 7px",
												fontSize: "12px"
											},
											title: "Zoom out",
											children: "−"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											onClick: () => setZoom(1),
											title: t("zoomReset"),
											style: {
												cursor: "pointer",
												fontSize: "11px",
												padding: "2px 4px",
												color: "var(--dsw-alias-label-secondary)",
												userSelect: "none"
											},
											children: [Math.round(zoom * 100), "%"]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											onClick: () => setZoom((z) => Math.min(1.6, Math.round((z + .15) * 100) / 100)),
											style: {
												cursor: "pointer",
												border: "none",
												background: "transparent",
												color: "var(--dsw-alias-label-secondary)",
												padding: "2px 7px",
												fontSize: "12px"
											},
											title: "Zoom in",
											children: "+"
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											onClick: fitCanvasToViewport,
											style: {
												cursor: "pointer",
												border: "none",
												borderLeft: "1px solid var(--dsw-alias-border-l2)",
												background: "transparent",
												color: "var(--dsw-alias-label-secondary)",
												padding: "2px 7px",
												fontSize: "11px"
											},
											children: t("fitViewBtn")
										})
									]
								})]
							})]
						})]
					}),
					viewMode === "raw" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("pre", {
						style: {
							flex: 1,
							margin: 0,
							padding: "16px",
							overflow: "auto",
							fontSize: "12px",
							lineHeight: 1.55,
							fontFamily: "var(--dsw-font-mono, monospace)",
							background: "var(--dsw-alias-bg-layer-1)",
							color: "var(--dsw-alias-label-primary)"
						},
						children: effectiveRawJson
					}) : viewMode === "list" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: {
							flex: 1,
							overflowY: "auto",
							padding: "14px 16px",
							paddingBottom: pinnedIds.size > 0 ? "68px" : "16px",
							background: "var(--dsw-alias-bg-layer-1)",
							display: "flex",
							flexDirection: "column",
							gap: "14px"
						},
						children: filteredNodes.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: {
								padding: "24px",
								textAlign: "center",
								fontSize: "12.5px",
								color: "var(--dsw-alias-label-tertiary)"
							},
							children: t("noFilteredNodes")
						}) : CATEGORY_ORDER.map((cat) => {
							const group = filteredNodes.filter((n) => n.category === cat);
							if (group.length === 0) return null;
							const cfg = CATEGORY_CONFIG[cat];
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: {
									display: "flex",
									flexDirection: "column",
									gap: "8px"
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										fontSize: "12px",
										fontWeight: 600,
										color: "var(--dsw-alias-label-secondary)",
										display: "flex",
										alignItems: "center",
										gap: "6px"
									},
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { style: {
											display: "inline-block",
											width: "8px",
											height: "8px",
											borderRadius: "999px",
											background: cfg.accentBorder
										} }),
										t(cfg.labelKey),
										" (",
										group.length,
										")"
									]
								}), group.map((node) => {
									const isSelected = selectedNodeId === node.id;
									const isPinned = pinnedIds.has(node.id);
									return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										onClick: () => setSelectedNodeId(isSelected ? null : node.id),
										style: {
											padding: "10px 12px",
											borderRadius: "8px",
											cursor: "pointer",
											background: "var(--dsw-alias-bg-layer-2)",
											border: isSelected ? "1.5px solid var(--dsw-alias-brand-primary)" : "1px solid var(--dsw-alias-border-l2)",
											borderLeft: `3px solid ${cfg.accentBorder}`
										},
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												style: {
													display: "flex",
													justifyContent: "space-between",
													alignItems: "center",
													gap: "8px",
													marginBottom: "4px"
												},
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													style: {
														display: "flex",
														alignItems: "center",
														gap: "6px"
													},
													children: [onSendPromptToChat && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														title: t("pinNodeTip"),
														onClick: (e) => {
															e.stopPropagation();
															togglePinNode(node.id);
														},
														style: {
															cursor: "pointer",
															width: "18px",
															height: "18px",
															borderRadius: "4px",
															border: isPinned ? "1px solid var(--dsw-alias-brand-primary)" : "1px solid var(--dsw-alias-border-l3)",
															background: isPinned ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-bg-layer-1)",
															color: isPinned ? "var(--dsw-alias-bg-layer-1)" : "var(--dsw-alias-label-tertiary)",
															fontSize: "11px",
															padding: 0,
															lineHeight: 1
														},
														children: isPinned ? "✓" : "+"
													}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														style: {
															fontSize: "13px",
															fontWeight: 600
														},
														children: node.label
													})]
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													style: {
														display: "flex",
														alignItems: "center",
														gap: "6px"
													},
													children: [renderReviewBadge(node.id), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														style: {
															fontSize: "11px",
															color: "var(--dsw-alias-label-tertiary)"
														},
														children: [
															node.evidenceType === "derived" ? t("evDerived") : t("evExplicit"),
															" ·",
															" ",
															node.anchors.length,
															" ",
															t("anchorsUnit")
														]
													})]
												})]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												style: {
													fontSize: "12px",
													lineHeight: 1.5,
													color: "var(--dsw-alias-label-secondary)",
													marginBottom: "6px"
												},
												children: node.summary
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												style: {
													display: "flex",
													flexWrap: "wrap",
													gap: "6px"
												},
												children: node.anchors.map((a, idx) => {
													const anchorFile = a.file?.trim() || data.sourceFile;
													const prefix = isMultiFile ? `${shortBaseName(anchorFile)}:` : "";
													return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
														type: "button",
														onClick: (e) => {
															e.stopPropagation();
															setSelectedNodeId(node.id);
															onJumpToSource?.(anchorFile, a.startLine, a.endLine);
														},
														style: {
															cursor: "pointer",
															fontSize: "11px",
															padding: "2px 7px",
															borderRadius: "4px",
															border: "1px solid var(--dsw-alias-border-l2)",
															background: "var(--dsw-alias-bg-layer-1)",
															color: "var(--dsw-alias-brand-primary)",
															fontFamily: "var(--dsw-font-mono, monospace)"
														},
														children: [
															prefix,
															"L",
															a.startLine,
															"-L",
															a.endLine,
															" (fp:",
															a.chunkFp,
															") →"
														]
													}, `${a.chunkFp}-${idx}`);
												})
											})
										]
									}, node.id);
								})]
							}, cat);
						})
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						ref: viewportRef,
						onWheel: (e) => {
							if (e.ctrlKey || e.metaKey) {
								e.preventDefault();
								const delta = e.deltaY < 0 ? .1 : -.1;
								setZoom((z) => Math.max(.5, Math.min(1.6, Math.round((z + delta) * 100) / 100)));
							}
						},
						onPointerDown: (e) => {
							if (e.button !== 0) return;
							if (e.target.closest("[data-atlas-card=\"true\"]")) return;
							const el = viewportRef.current;
							if (!el) return;
							dragStateRef.current = {
								pointerId: e.pointerId,
								startX: e.clientX,
								startY: e.clientY,
								scrollLeft: el.scrollLeft,
								scrollTop: el.scrollTop,
								moved: false
							};
							setIsDragging(true);
						},
						onPointerMove: (e) => {
							const st = dragStateRef.current;
							const el = viewportRef.current;
							if (!st || !el || st.pointerId !== e.pointerId) return;
							const dx = e.clientX - st.startX;
							const dy = e.clientY - st.startY;
							if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
								st.moved = true;
								el.scrollLeft = st.scrollLeft - dx;
								el.scrollTop = st.scrollTop - dy;
							}
						},
						onPointerUp: (e) => {
							const st = dragStateRef.current;
							dragStateRef.current = null;
							setIsDragging(false);
							if (st && !st.moved && !e.target.closest("[data-atlas-card=\"true\"]")) setSelectedNodeId(null);
						},
						onPointerCancel: () => {
							dragStateRef.current = null;
							setIsDragging(false);
						},
						style: {
							flex: 1,
							overflow: "auto",
							position: "relative",
							cursor: isDragging ? "grabbing" : "grab",
							userSelect: isDragging ? "none" : "auto",
							backgroundColor: "var(--dsw-alias-bg-layer-1)",
							backgroundImage: "radial-gradient(color-mix(in srgb, var(--dsw-alias-border-l2) 60%, transparent) 1px, transparent 1px)",
							backgroundSize: "18px 18px"
						},
						children: filteredNodes.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: {
								padding: "32px",
								textAlign: "center",
								fontSize: "12.5px",
								color: "var(--dsw-alias-label-tertiary)"
							},
							children: t("noFilteredNodes")
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: {
								width: `${Math.ceil(layout.width * zoom)}px`,
								height: `${Math.ceil(layout.height * zoom)}px`,
								position: "relative"
							},
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: {
									position: "relative",
									width: `${layout.width}px`,
									height: `${layout.height}px`,
									transform: `scale(${zoom})`,
									transformOrigin: "0 0"
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
									width: layout.width,
									height: layout.height,
									style: {
										position: "absolute",
										inset: 0,
										pointerEvents: "none"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("defs", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("marker", {
										id: arrowId,
										viewBox: "0 0 10 10",
										refX: "9",
										refY: "5",
										markerWidth: "6",
										markerHeight: "6",
										orient: "auto-start-reverse",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
											d: "M 0 1 L 10 5 L 0 9 z",
											fill: "var(--dsw-alias-label-tertiary)"
										})
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("marker", {
										id: arrowActiveId,
										viewBox: "0 0 10 10",
										refX: "9",
										refY: "5",
										markerWidth: "6",
										markerHeight: "6",
										orient: "auto-start-reverse",
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
											d: "M 0 1 L 10 5 L 0 9 z",
											fill: "var(--dsw-alias-brand-primary)"
										})
									})] }), layout.validEdges.map((edge, idx) => {
										const from = layout.positioned.get(edge.from);
										const to = layout.positioned.get(edge.to);
										if (!from || !to) return null;
										const isDirectEdge = Boolean(selectedNodeId) && (edge.from === selectedNodeId || edge.to === selectedNodeId);
										const isTransitiveChainEdge = !isDirectEdge && chainTrace !== null && chainTrace.allChainIds.has(edge.from) && chainTrace.allChainIds.has(edge.to);
										const isHighlighted = isDirectEdge || isTransitiveChainEdge;
										const edgeOpacity = !chainTrace ? .92 : isDirectEdge ? 1 : isTransitiveChainEdge ? .72 : .14;
										const forward = from.col <= to.col;
										const startX = forward ? from.x + 260 : from.x;
										const startY = from.y + 71;
										const endX = forward ? to.x : to.x + 260;
										const endY = to.y + 71;
										const ctrlOffset = Math.max(46, Math.abs(endX - startX) * .45);
										const pathD = `M ${startX} ${startY} C ${forward ? startX + ctrlOffset : startX - ctrlOffset} ${startY}, ${forward ? endX - ctrlOffset : endX + ctrlOffset} ${endY}, ${endX} ${endY}`;
										const midX = (startX + endX) / 2;
										const midY = (startY + endY) / 2;
										const pillWidth = Math.max(44, [...edge.relation].length * 11 + 14);
										return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("g", {
											style: { opacity: edgeOpacity },
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
												d: pathD,
												fill: "none",
												stroke: isHighlighted ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-border-l3)",
												strokeWidth: isDirectEdge ? 2.2 : isTransitiveChainEdge ? 1.7 : 1.4,
												strokeDasharray: isTransitiveChainEdge ? "5 3" : void 0,
												markerEnd: `url(#${isHighlighted ? arrowActiveId : arrowId})`
											}), edge.relation && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("g", {
												transform: `translate(${midX}, ${midY})`,
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
													x: -pillWidth / 2,
													y: -10,
													width: pillWidth,
													height: 19,
													rx: 6,
													fill: "var(--dsw-alias-bg-layer-2)",
													stroke: isHighlighted ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-border-l2)",
													strokeWidth: 1
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("text", {
													x: 0,
													y: 3.5,
													textAnchor: "middle",
													style: {
														fontSize: "10.5px",
														fill: isHighlighted ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-label-secondary)",
														fontWeight: isDirectEdge ? 600 : 400
													},
													children: edge.relation
												})]
											})]
										}, `${edge.from}-${edge.to}-${idx}`);
									})]
								}), Array.from(layout.positioned.values()).map((node) => {
									const isSelected = selectedNodeId === node.id;
									const isPinned = pinnedIds.has(node.id);
									const reviewMark = reviewMarks[node.id] ?? "pending";
									const isInChain = chainTrace === null || chainTrace.allChainIds.has(node.id);
									const isDirectNeighbor = chainTrace !== null && !isSelected && chainTrace.directIds.has(node.id);
									const catCfg = CATEGORY_CONFIG[node.category] ?? CATEGORY_CONFIG.core;
									const firstAnchor = node.anchors[0];
									const firstAnchorFile = firstAnchor ? firstAnchor.file?.trim() || data.sourceFile : data.sourceFile;
									const filePrefix = firstAnchor && isMultiFile ? `${shortBaseName(firstAnchorFile)}:` : "";
									return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										"data-atlas-card": "true",
										onClick: (e) => {
											e.stopPropagation();
											setSelectedNodeId(node.id);
										},
										style: {
											position: "absolute",
											left: `${node.x}px`,
											top: `${node.y}px`,
											width: `260px`,
											height: `142px`,
											padding: "10px 12px",
											boxSizing: "border-box",
											borderRadius: "10px",
											cursor: "pointer",
											background: isSelected ? "var(--dsw-alias-bg-layer-3)" : "var(--dsw-alias-bg-layer-2)",
											border: isSelected ? "2px solid var(--dsw-alias-brand-primary)" : isPinned ? "1.5px solid var(--dsw-alias-brand-primary)" : isDirectNeighbor ? "1.5px solid var(--dsw-alias-accent)" : "1px solid var(--dsw-alias-border-l2)",
											borderLeft: isSelected ? "2px solid var(--dsw-alias-brand-primary)" : `3.5px solid ${catCfg.accentBorder}`,
											opacity: !isInChain ? .22 : 1,
											transition: "opacity 0.15s ease, border-color 0.15s ease",
											display: "flex",
											flexDirection: "column",
											justifyContent: "space-between",
											overflow: "hidden"
										},
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												style: {
													display: "flex",
													justifyContent: "space-between",
													alignItems: "center",
													gap: "5px",
													marginBottom: "5px"
												},
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													style: {
														display: "flex",
														alignItems: "center",
														gap: "4px"
													},
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														style: {
															fontSize: "10px",
															padding: "1px 6px",
															borderRadius: "4px",
															background: catCfg.badgeBg,
															color: "var(--dsw-alias-label-primary)",
															fontWeight: 600
														},
														children: t(catCfg.labelKey)
													}), reviewMark !== "pending" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														onClick: (e) => {
															e.stopPropagation();
															cycleReviewMark(node.id);
														},
														style: {
															fontSize: "10px",
															fontWeight: 700,
															color: reviewMark === "verified" ? "var(--dsw-alias-state-success-primary)" : "var(--dsw-alias-state-warn-primary)"
														},
														children: reviewMark === "verified" ? "✓" : "⚑"
													})]
												}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
													style: {
														display: "flex",
														alignItems: "center",
														gap: "5px"
													},
													children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														style: {
															fontSize: "10px",
															color: "var(--dsw-alias-label-tertiary)"
														},
														children: [
															node.evidenceType === "derived" ? t("evDerived") : t("evExplicit"),
															" ·",
															" ",
															node.anchors.length
														]
													}), onSendPromptToChat && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
														type: "button",
														title: t("pinNodeTip"),
														onClick: (e) => {
															e.stopPropagation();
															togglePinNode(node.id);
														},
														style: {
															cursor: "pointer",
															width: "17px",
															height: "17px",
															borderRadius: "4px",
															border: isPinned ? "1px solid var(--dsw-alias-brand-primary)" : "1px solid var(--dsw-alias-border-l3)",
															background: isPinned ? "var(--dsw-alias-brand-primary)" : "var(--dsw-alias-bg-layer-1)",
															color: isPinned ? "var(--dsw-alias-bg-layer-1)" : "var(--dsw-alias-label-tertiary)",
															fontSize: "10px",
															padding: 0,
															lineHeight: 1
														},
														children: isPinned ? "✓" : "+"
													})]
												})]
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												style: {
													fontSize: "13px",
													fontWeight: 600,
													lineHeight: 1.3,
													marginBottom: "4px",
													whiteSpace: "nowrap",
													overflow: "hidden",
													textOverflow: "ellipsis",
													color: "var(--dsw-alias-label-primary)"
												},
												title: node.label,
												children: node.label
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
												style: {
													fontSize: "11.5px",
													lineHeight: 1.42,
													color: "var(--dsw-alias-label-secondary)",
													display: "-webkit-box",
													WebkitLineClamp: 2,
													WebkitBoxOrient: "vertical",
													overflow: "hidden"
												},
												title: node.summary,
												children: node.summary
											})
										] }), firstAnchor && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											style: {
												display: "flex",
												justifyContent: "space-between",
												alignItems: "center",
												gap: "4px",
												fontSize: "10.5px",
												color: "var(--dsw-alias-brand-primary)"
											},
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												style: {
													fontFamily: "var(--dsw-font-mono, monospace)",
													overflow: "hidden",
													textOverflow: "ellipsis",
													whiteSpace: "nowrap"
												},
												title: `${firstAnchorFile}:L${firstAnchor.startLine}-L${firstAnchor.endLine}`,
												children: [
													filePrefix,
													"L",
													firstAnchor.startLine,
													"-L",
													firstAnchor.endLine
												]
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												onClick: (e) => {
													e.stopPropagation();
													setSelectedNodeId(node.id);
													onJumpToSource?.(firstAnchorFile, firstAnchor.startLine, firstAnchor.endLine);
												},
												style: {
													textDecoration: "underline",
													fontWeight: 500,
													flexShrink: 0
												},
												children: t("jumpInline")
											})]
										})]
									}, node.id);
								})]
							})
						})
					}),
					pinnedIds.size > 0 && onSendPromptToChat && viewMode !== "raw" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: {
							borderTop: "1px solid var(--dsw-alias-border-l2)",
							background: "color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2))",
							padding: "8px 14px",
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							justifyContent: "space-between",
							gap: "8px"
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							style: {
								fontSize: "12px",
								fontWeight: 600
							},
							children: t("pinnedCount", { count: pinnedIds.size })
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								alignItems: "center",
								gap: "6px",
								flexWrap: "wrap"
							},
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									onClick: () => handleSendPinnedToChat("fix"),
									style: {
										cursor: "pointer",
										fontSize: "11.5px",
										padding: "4px 10px",
										borderRadius: "6px",
										border: "1px solid var(--dsw-alias-brand-primary)",
										background: "var(--dsw-alias-brand-primary)",
										color: "var(--dsw-alias-bg-layer-1)",
										fontWeight: 600,
										colorScheme: "inherit"
									},
									children: t("sendFixBtn")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									onClick: () => handleSendPinnedToChat("ask"),
									style: {
										cursor: "pointer",
										fontSize: "11.5px",
										padding: "4px 10px",
										borderRadius: "6px",
										border: "1px solid var(--dsw-alias-brand-primary)",
										background: "var(--dsw-alias-bg-layer-1)",
										color: "var(--dsw-alias-brand-primary)",
										fontWeight: 600,
										colorScheme: "inherit"
									},
									children: t("sendAskBtn")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									onClick: () => setPinnedIds(/* @__PURE__ */ new Set()),
									style: {
										cursor: "pointer",
										fontSize: "11.5px",
										padding: "4px 8px",
										borderRadius: "6px",
										border: "1px solid var(--dsw-alias-border-l2)",
										background: "var(--dsw-alias-bg-layer-1)",
										color: "var(--dsw-alias-label-secondary)",
										colorScheme: "inherit"
									},
									children: t("clearPinnedBtn")
								})
							]
						})]
					}),
					selectedNode && viewMode !== "raw" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: {
							borderTop: "1px solid var(--dsw-alias-border-l2)",
							background: "var(--dsw-alias-bg-layer-2)",
							padding: "11px 16px",
							maxHeight: "38%",
							overflowY: "auto"
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: {
								display: "flex",
								justifyContent: "space-between",
								alignItems: "flex-start",
								gap: "12px",
								marginBottom: "7px"
							},
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: { minWidth: 0 },
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										fontSize: "13px",
										fontWeight: 600,
										lineHeight: 1.45,
										display: "flex",
										alignItems: "center",
										gap: "8px",
										flexWrap: "wrap"
									},
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: selectedNode.label }),
										renderReviewBadge(selectedNode.id),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											style: {
												fontWeight: 400,
												fontSize: "12px",
												color: "var(--dsw-alias-label-secondary)"
											},
											children: selectedNode.summary
										})
									]
								}), chainTrace && chainTrace.allChainIds.size > 1 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									style: {
										fontSize: "11px",
										color: "var(--dsw-alias-label-tertiary)",
										marginTop: "2px"
									},
									children: t("chainHint")
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								onClick: () => setSelectedNodeId(null),
								style: {
									flexShrink: 0,
									cursor: "pointer",
									fontSize: "11.5px",
									border: "1px solid var(--dsw-alias-border-l2)",
									background: "var(--dsw-alias-bg-layer-1)",
									color: "var(--dsw-alias-label-secondary)",
									borderRadius: "5px",
									padding: "2px 8px"
								},
								children: t("drawerClose")
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: {
								display: "flex",
								flexDirection: "column",
								gap: "6px"
							},
							children: selectedNode.anchors.map((anchor, i) => {
								const anchorFile = anchor.file?.trim() || data.sourceFile;
								const spanLabel = anchor.endLine > anchor.startLine ? t("jumpSpanBtn", {
									start: anchor.startLine,
									end: anchor.endLine
								}) : t("jumpLineBtn", { line: anchor.startLine });
								return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: {
										padding: "8px 10px",
										borderRadius: "7px",
										border: "1px solid var(--dsw-alias-border-l2)",
										background: "var(--dsw-alias-bg-layer-1)",
										display: "flex",
										justifyContent: "space-between",
										alignItems: "flex-start",
										gap: "12px"
									},
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: {
											fontSize: "12px",
											lineHeight: 1.5,
											color: "var(--dsw-alias-label-primary)"
										},
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												style: {
													fontFamily: "var(--dsw-font-mono, monospace)",
													fontSize: "11px",
													color: "var(--dsw-alias-label-tertiary)",
													marginRight: "8px"
												},
												children: [
													"[",
													anchorFile,
													":L",
													anchor.startLine,
													"-L",
													anchor.endLine,
													" · fp:",
													anchor.chunkFp,
													"]"
												]
											}),
											"“",
											anchor.exactQuote,
											"”"
										]
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										onClick: () => onJumpToSource?.(anchorFile, anchor.startLine, anchor.endLine),
										style: {
											flexShrink: 0,
											cursor: "pointer",
											fontSize: "11.5px",
											padding: "4px 10px",
											borderRadius: "5px",
											border: "1px solid var(--dsw-alias-brand-primary)",
											background: "color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1))",
											color: "var(--dsw-alias-label-primary)",
											fontWeight: 500
										},
										children: spanLabel
									})]
								}, `${anchor.chunkFp}-${anchor.startLine}-${i}`);
							})
						})]
					})
				]
			});
		};
		// src/client/draft.ts
		function foldClipboardOffset(draft, occurrences, offset) {
			const target = Math.max(0, Math.min(offset, draft.length));
			let shrink = 0;
			for (const occ of occurrences) {
				if (target >= occ.offset + occ.length) {
					shrink += occ.length - 1;
					continue;
				}
				if (target > occ.offset) return occ.offset - shrink + 1;
				break;
			}
			return target - shrink;
		}
		function computeAppendOffset(snapshot) {
			const { draft, claim } = snapshot;
			const occurrences = snapshot.occurrences ?? [];
			const token = snapshot.phase === "claimed" && claim !== void 0 && draft.startsWith(claim.token) ? claim.token : "";
			if (token === "") return foldClipboardOffset(draft, occurrences, draft.length);
			const rest = draft.slice(token.length);
			return 1 + foldClipboardOffset(rest, occurrences.filter((o) => o.offset >= token.length).map((o) => ({
				offset: o.offset - token.length,
				length: o.length
			})), rest.length);
		}
		function formatMentionToken(pathText) {
			const normalized = pathText.replace(/\\/g, "/").replace(/\/+$/, "");
			return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`;
		}
		function toRelativeIfWithin(root, absOrRelPath) {
			if (!root) return absOrRelPath.replace(/\\/g, "/");
			const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
			const normTarget = absOrRelPath.replace(/\\/g, "/");
			if (normTarget.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) return normTarget.slice(normRoot.length + 1);
			return normTarget;
		}
		/**
		* Append a prompt to the active session's composer without flattening existing
		* `@file` or `/command` chips in the Lexical document.
		*/
		function appendPromptToSessionDraft(ctx, sessionId, promptText) {
			try {
				const actx = ctx.get("sessions")?.scope(sessionId);
				if (!actx) return false;
				const conversation = ctx.get("conversation");
				if (!conversation) return false;
				const input = conversation.input.for(actx);
				const snapshot = input.state.getSnapshot();
				if (snapshot.phase === "adjudicating" || snapshot.phase === "submitting") return false;
				const sep = snapshot.draft.trim() === "" || /\s$/.test(snapshot.draft) ? "" : " ";
				if ((snapshot.occurrences ?? []).length > 0 || snapshot.phase === "claimed") {
					if (snapshot.draftRev === void 0) return false;
					const at = computeAppendOffset(snapshot);
					actx.emit("slash/input-insert-text", {
						text: `${sep}${promptText}`,
						span: {
							draftRev: snapshot.draftRev,
							start: at,
							end: at
						}
					});
					return input.state.getSnapshot().draftRev !== snapshot.draftRev;
				}
				input.setDraft(`${snapshot.draft}${sep}${promptText}`);
				return true;
			} catch {
				return false;
			}
		}
		// src/client/index.tsx
		const name = "doc-atlas-client";
		const inject = [];
		const VIEWER_ID = "doc-atlas:viewer";
		const HUB_TAB_ID = "doc-atlas:hub";
		const ICON_ID = "doc-atlas:icon";
		const TREE_ACTION_ID = "doc-atlas:generate-from-tree";
		const EDITOR_ACTION_ID = "doc-atlas:generate-from-editor";
		const SETTING_SPLIT_KEY = "openInSplitPane";
		const SETTING_AUTO_OPEN_KEY = "autoOpenOnCommit";
		const ANALYZABLE_SOURCE_RE = /\.(?:md|markdown|txt|rst|adoc|yaml|yml|json|toml|sql|graphql|proto|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|scala|sh|ps1|lua|vue|svelte)$/i;
		const LOCK_OR_MINIFIED_RE = /(?:^|[\\/])(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|composer\.lock)$|\.(?:min\.js|min\.css)$/i;
		function isAnalyzableTarget(filePath) {
			if (filePath.toLowerCase().endsWith(".dshatlas")) return false;
			if (LOCK_OR_MINIFIED_RE.test(filePath)) return false;
			return ANALYZABLE_SOURCE_RE.test(filePath);
		}
		function isAbsoluteClientPath(p) {
			return p === "~" || p.startsWith("~/") || p.startsWith("~\\") || p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
		}
		function baseNameOf(p) {
			const at = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
			return at === -1 ? p : p.slice(at + 1);
		}
		function inferWorkspaceBase(scope, artifactPath) {
			if (scope.cwd && scope.cwd.trim() !== "") return scope.cwd;
			if (artifactPath && isAbsoluteClientPath(artifactPath)) {
				const marker = `/${DEFAULT_ARTIFACT_DIR}/`;
				const normArtifact = artifactPath.replace(/\\/g, "/");
				const idx = normArtifact.lastIndexOf(marker);
				if (idx > 0) {
					const sep = artifactPath.includes("\\") ? "\\" : "/";
					return normArtifact.slice(0, idx).replace(/\//g, sep);
				}
			}
			return "";
		}
		function resolveWorkspacePathForSidebar(scope, relOrAbsTarget, artifactPathHint) {
			if (isAbsoluteClientPath(relOrAbsTarget)) return relOrAbsTarget;
			const base = inferWorkspaceBase(scope, artifactPathHint);
			if (!base) return relOrAbsTarget;
			const sep = base.includes("\\") ? "\\" : "/";
			const relNormalized = relOrAbsTarget.replace(/[\\/]+/g, sep);
			return `${base.replace(/[\\/]+$/, "")}${sep}${relNormalized}`;
		}
		async function computeBrowserSha256(content) {
			if (typeof globalThis.crypto?.subtle?.digest !== "function") return null;
			const normalized = content.replace(/\r\n?/g, "\n");
			const bytes = new TextEncoder().encode(normalized);
			const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
			return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
		}
		async function fetchAndHashSource(sidebar, scope, artifactPath, sourceFile, signal) {
			if (typeof sidebar.hostRouteUrl !== "function") return null;
			const resolvedPath = resolveWorkspacePathForSidebar(scope, sourceFile, artifactPath);
			const url = sidebar.hostRouteUrl("sidebar/api/fs.read");
			const response = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					sessionId: scope.sessionId,
					...scope.cwd ? { cwd: scope.cwd } : {},
					path: resolvedPath
				}),
				signal
			});
			if (!response.ok) return null;
			const envelope = await response.json().catch(() => null);
			if (!envelope?.ok || envelope.value?.kind !== "text" || typeof envelope.value.content !== "string") return null;
			return computeBrowserSha256(envelope.value.content);
		}
		function readViewerBooleanSetting(sidebar, key, fallback) {
			try {
				const raw = (sidebar.getSnapshot?.().prefs)?.pluginSettings?.[VIEWER_ID]?.[key];
				return typeof raw === "boolean" ? raw : fallback;
			} catch {
				return fallback;
			}
		}
		function jumpToSourceWithSidebar(sidebar, scope, resolvedPath, startLine, endLine) {
			if (readViewerBooleanSetting(sidebar, SETTING_SPLIT_KEY, true) && typeof sidebar.openTab === "function") {
				sidebar.openTab({
					type: "editor",
					title: baseNameOf(resolvedPath),
					path: resolvedPath,
					id: `editor:${resolvedPath}`,
					line: startLine,
					target: "side"
				}, scope);
				return;
			}
			if (typeof sidebar.openFile === "function") sidebar.openFile(scope, resolvedPath, void 0, {
				line: startLine,
				...endLine !== void 0 && endLine > startLine ? { lineEnd: endLine } : {}
			});
		}
		const AtlasGraphIcon = ({ size = 14 }) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
			width: size,
			height: size,
			viewBox: "0 0 16 16",
			fill: "none",
			stroke: "currentColor",
			strokeWidth: "1.4",
			strokeLinecap: "round",
			strokeLinejoin: "round",
			children: [
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
					cx: "3.5",
					cy: "8",
					r: "2"
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
					cx: "12.5",
					cy: "3.5",
					r: "2"
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
					cx: "12.5",
					cy: "12.5",
					r: "2"
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M5.4 7.1L10.6 4.4M5.4 8.9L10.6 11.6" })
			]
		});
		function buildGenerationPrompt(relOrAbsPath) {
			const mention = formatMentionToken(relOrAbsPath);
			return `${t("composerPromptPrefix")}${mention}${t("composerPromptSuffix")}`;
		}
		function apply(ctx) {
			ctx.inject(["locale"], (localeCtx) => {
				const localeSvc = localeCtx.locale;
				localeCtx.effect(() => attachLocaleService(localeSvc));
			});
			ctx.inject(["betterSidebar"], (subCtx) => {
				const sidebar = subCtx.betterSidebar;
				if (sidebar.getFileViewers?.().some((v) => v.id === VIEWER_ID)) return;
				if (typeof sidebar.registerFileIcon === "function") subCtx.effect(() => sidebar.registerFileIcon({
					id: ICON_ID,
					exts: [ATLAS_EXT],
					priority: 50,
					icon: (_path, size) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasGraphIcon, { size })
				}));
				subCtx.effect(() => sidebar.registerFileViewer({
					id: VIEWER_ID,
					title: () => t("viewerTitle"),
					icon: (size) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasGraphIcon, { size }),
					exts: [ATLAS_EXT],
					priority: 100,
					fetchStrategy: "fsRead",
					settings: { pluginToggles: [{
						key: SETTING_SPLIT_KEY,
						title: () => t("settingSplitTitle"),
						desc: () => t("settingSplitDesc"),
						type: "switch",
						defaultValue: true
					}, {
						key: SETTING_AUTO_OPEN_KEY,
						title: () => t("settingAutoOpenTitle"),
						desc: () => t("settingAutoOpenDesc"),
						type: "switch",
						defaultValue: true
					}] },
					component: ({ content, path: artifactPath, scope, largeFile }) => {
						const relArtifactPath = toRelativeIfWithin(inferWorkspaceBase(scope, artifactPath) || void 0, artifactPath);
						return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasViewer, {
							rawJson: content,
							artifactPath: relArtifactPath,
							largeFile: largeFile ? { size: largeFile.size } : void 0,
							onJumpToSource: (sourceFile, startLine, endLine) => {
								const resolved = resolveWorkspacePathForSidebar(scope, sourceFile, artifactPath);
								jumpToSourceWithSidebar(sidebar, scope, resolved, startLine, endLine);
							},
							onOpenSourceFile: (sourceFile) => {
								const resolved = resolveWorkspacePathForSidebar(scope, sourceFile, artifactPath);
								if (typeof sidebar.openFile === "function") sidebar.openFile(scope, resolved);
							},
							checkSourceSha256: (sourceFile, signal) => fetchAndHashSource(sidebar, scope, artifactPath, sourceFile, signal),
							onReanchorArtifact: () => requestAtlasReanchor(sidebar, scope, relArtifactPath),
							onSendPromptToChat: (promptText) => appendPromptToSessionDraft(subCtx, scope.sessionId, promptText)
						});
					}
				}));
				if (typeof sidebar.registerTab === "function" && !sidebar.getTabs?.().some((tab) => tab.id === HUB_TAB_ID)) subCtx.effect(() => sidebar.registerTab({
					id: HUB_TAB_ID,
					title: () => t("hubTabTitle"),
					description: () => t("hubTabDesc"),
					icon: (size) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasGraphIcon, { size }),
					order: 64,
					single: true,
					component: ({ scope, visible }) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasHub, {
						sidebar,
						scope,
						visible,
						onOpenArtifact: (relArtifact) => {
							const resolved = resolveWorkspacePathForSidebar(scope, relArtifact);
							if (typeof sidebar.openFile === "function") sidebar.openFile(scope, resolved);
						},
						onOpenSourceFile: (relSource) => {
							const resolved = resolveWorkspacePathForSidebar(scope, relSource);
							if (typeof sidebar.openFile === "function") sidebar.openFile(scope, resolved);
						}
					})
				}));
				subCtx.effect(() => startAutoOpenPoller({
					sidebar,
					isAutoOpenEnabled: () => {
						return (typeof sidebar.isViewerEnabled === "function" ? sidebar.isViewerEnabled(VIEWER_ID) : true) && readViewerBooleanSetting(sidebar, SETTING_AUTO_OPEN_KEY, true);
					},
					resolveWorkspaceFile: (scope, relPath) => resolveWorkspacePathForSidebar(scope, relPath)
				}));
				if (typeof sidebar.registerFileAction === "function") subCtx.effect(() => sidebar.registerFileAction({
					id: TREE_ACTION_ID,
					label: () => t("actionGenerateAtlas"),
					icon: (size) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasGraphIcon, { size }),
					row: true,
					dirs: false,
					order: 25,
					when: (row) => !row.isDir && isAnalyzableTarget(row.path),
					run: (actionCtx) => {
						const sessionId = actionCtx.sessionId ?? sidebar.getSnapshot?.().sessionId;
						if (!sessionId) {
							actionCtx.fail(t("composerUnavailable"));
							return;
						}
						if (!appendPromptToSessionDraft(subCtx, sessionId, buildGenerationPrompt(toRelativeIfWithin(actionCtx.root, actionCtx.path)))) actionCtx.fail(t("composerUnavailable"));
					}
				}));
				if (typeof sidebar.registerTabAction === "function") subCtx.effect(() => sidebar.registerTabAction({
					id: EDITOR_ACTION_ID,
					label: () => t("actionGenerateShort"),
					title: () => t("actionGenerateAtlas"),
					icon: (size) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AtlasGraphIcon, { size }),
					order: 25,
					when: (tabCtx) => !tabCtx.isDir && tabCtx.path !== "" && isAnalyzableTarget(tabCtx.path),
					run: (tabCtx) => {
						if (!appendPromptToSessionDraft(subCtx, tabCtx.sessionId, buildGenerationPrompt(tabCtx.path))) tabCtx.fail(t("composerUnavailable"));
					}
				}));
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});
