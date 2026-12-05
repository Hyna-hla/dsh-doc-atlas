# dsh-doc-atlas

<div align="center">
  <b style="font-size: 1.12em;">Verified cross-file architecture, spec-vs-code conflict, and living-document diagram workbench (<code>.dshatlas</code>) for DeepSeek Harness (DSH)</b><br /><br />
  <a href="https://github.com/Hyna-hla/dsh-doc-atlas/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Hyna-hla/dsh-doc-atlas" /></a>
  <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" /></a>
  <a href="https://www.npmjs.com/package/@deepseek-ai/dsh?activeTab=versions"><img alt="Supported DSH versions: 0.2.2-rc.3+" src="https://img.shields.io/badge/DSH-0.2.2--rc.3%2B-4d6bfe" /></a>
</div>

<div align="center">
  🌏 <a href="./README_ZH.md">简体中文</a> · <a href="./README.md"><b>English</b></a>
</div>

---

Verified cross-file architecture, spec-vs-code conflict, and document diagnostic workbench (`.dshatlas`) for **DeepSeek Harness (DSH)**, integrating deeply with [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) and the broader DSH plugin ecosystem.

Instead of letting models output unverified Mermaid walls or generic corporate buzzwords that rot as soon as code changes, `dsh-doc-atlas` provides a closed-loop daily workflow:
1. **Multi-File Deterministic Grounding** (`atlas_index_source` → `atlas_commit_graph`): Every conclusion, call-chain step, risk, or cross-file spec-vs-code conflict must cite verbatim source quotes that pass **5 deterministic verification gates** before hitting disk.
2. **Zero-Click Auto-Open & Workspace Atlas Hub**: Committed `.dshatlas` artifacts automatically pop open in the active session's sidebar, and the **`Atlas 图谱台` (Atlas Hub)** tab patrols all workspace diagrams at a glance.
3. **Bi-Directional Canvas → Composer Action Loop**: Check 1..N nodes directly on the diagram and click **Propose Fix** or **Deep Dive** to inject `@file` chips + exact `Lstart-Lend` spans straight into the DSH chat composer.
4. **Zero-Token Living-Doc Drift Auto-Healing** (`atlas_sync_drift` + 1-click UI button): When code edits shift line numbers, `dsh-doc-atlas` deterministically re-snaps every anchor and refreshes SHA-256 hashes in milliseconds with **zero LLM tokens**, flagging only quotes whose underlying logic actually changed.
5. **1-Click Standalone Offline HTML, Mermaid & GFM Export**: Export self-contained interactive `.atlas.html` single-file reports (zero external CDN, auto light/dark mode), `flowchart LR` Mermaid source, or GFM Markdown briefs.

## Features

- **6 Semantic Categories & Cross-File Grounding**: Supports `entry`, `core`, `requirement`, `dependency`, `risk`, and `conflict` across one or multiple files (`SourceAnchor.file`). Both `derived` and `conflict` nodes enforce `>= 2` distinct verbatim anchors (e.g. `docs/spec.md:L14` vs `src/billing.ts:L88`).
- **Deterministic Anti-Hallucination & Anti-AI-Smell Gates**: Character-level offset mapping snaps `±3` line drift and Markdown formatting differences to exact `[startLine, endLine]` spans while rejecting fabricated paraphrases, whole-file wildcard ranges (`> 25` lines), mechanical AI templates (`不是…，而是…`, `不仅…，更…`), and ungrounded buzzwords (`赋能`, `抓手`, `闭环`).
- **Interactive Workbench & Review Sign-Off**:
  - **Graph / List / Raw JSON Switcher** with Sugiyama-barycenter crossing minimization, transitive upstream/downstream causal chain highlighting, grab-to-pan, `Ctrl/Cmd + Wheel` zoom, and `←`/`→`/`Esc` keyboard navigation.
  - **Human Review Checklist**: Cycle nodes through `Unreviewed` → `✓ Verified` → `⚑ Flagged` (persisted locally) to track code-review or contract-audit progress.

## Cross-Plugin Compatibility

| Ecosystem Plugin / Layer | Compatibility Guarantee |
| :--- | :--- |
| **`dsh-better-sidebar` (`>=0.20.0`)** | Capability-probed integration (`registerFileViewer`, `registerTab`, `registerFileIcon`, `registerFileAction`, `registerTabAction`, `hostRouteUrl`, plus Side-Card toggles for side-by-side split & auto-open on commit). |
| **Host Security Fence (`0.2.0` → `0.2.3+`)** | `/doc-atlas/*` routes enforce `ctx.connection` admission (`requestRejection` + `connection.authentication` child-fiber `admit`) and resolve URLs without leading `/` for reverse-proxy & `dsh-app://` safety. |
| **`@deepseek-ai/dsh-fs` & `dsh-fs-sandbox` / `dsh-turn-rewind` / `dsh-file-trace`** | Routes file reads and writes through `ctx.fs` when mounted so sandbox policies apply and `fs/observed` listeners track `.dshatlas` updates automatically. |
| **`ds-harness-remote` & Windows WSL (`\\wsl.localhost`)** | Projects POSIX-rooted model paths (`/srv/app/...`) onto `ds-harness-remote` local mirror roots (`.dsh-remote-meta.json`) and WSL UNC distro roots before `realpath` confinement. |
| **`ccch1mneyyy/dsh-Go` (Android / Mobile Host)** | Emits lossless `< 7.5 KiB` `dsh-go/view` native card trees inside `presentationMeta` alongside DSH Web status cards. |
| **`dsh-web-ui` / `dsh-deep-whale` (Glass & Custom Skins)** | Consumes exclusively verified `--dsw-alias-*` layer tokens (`bg-layer-1/2/3`, zero `#hex` / `rgb()`) with `color-scheme: inherit`. |
| **`@deepseek-ai/dsh-client-locale` & `better-locale`** | Order-independent `ctx.inject(['locale'])` registration (`zh` / `en` / `ja`) plus packaged `locale/*.json` and `icon.svg`. |
| **Aggregate Bundles (e.g. `dsh-web-ui-all`)** | Dual-layer double-mount protection: `cordis.patch.yml` `!!js` guard (with self-exclusion preventing `Entry#disabled` recursion) plus runtime idempotency checks on both Host and Client halves. |

## Installation

```bash
# Recommended companion for interactive sidebar preview & Atlas Hub:
dsh plugin --profile web add dsh-better-sidebar

# Build & link from local checkout:
pnpm install --ignore-scripts && pnpm run build
dsh plugin --profile web add link:./dsh-doc-atlas
```

## Model Experience

`dsh-doc-atlas` ships a bundled skill (`skills/doc-atlas/SKILL.md`, registered via `ctx.skills.registerProvider` with zero Chokidar watcher overhead) and three typed tools:

1. **`atlas_index_source`** (`isConcurrencySafe: true`): Indexes one or multiple workspace text/code files in parallel (rejecting binary NUL files and files `> 2 MiB`) into line-numbered chunks with 4-hex SHA-256 fingerprints (`[L018-L022 | fp:9f3a]`).
2. **`atlas_commit_graph`**: Verifies single-file or cross-file graphs against all five deterministic gates (`title`: 4–40 chars, `label`: 3–20 chars, `summary`: 12–96 chars, `relation`: 2–14 chars), writes `.dshatlas` JSON, and triggers instant sidebar auto-open. On `VERIFICATION_FAILED`, numbered `actualSourceExcerpt` lines are returned inline for single-turn self-healing.
3. **`atlas_sync_drift`**: Scans workspace `.dshatlas` artifacts after code edits, re-snapping shifted line numbers and updating `sourceHashes` with **zero LLM tokens**, while isolating genuinely rewritten/deleted quotes (`BROKEN`) with live neighborhood excerpts for targeted refresh.

## Known Limitations

- **Artifact Extension (`.dshatlas`)**: Because `dsh-better-sidebar` matches text file previewers by the final dot segment (`extOf`), artifacts use the dedicated single-dot `.dshatlas` extension (standard formatted UTF-8 JSON inside) to avoid colliding with `.json` files or game sprite `.atlas` files.
- **Workspace & Size Boundaries**: All tools and `/doc-atlas` routes confine reads and writes (including symlink targets via `realpath`) to the active session's workspace root and cap single-file indexing at `2 MiB`.
- **Optional UI Peer**: Without `dsh-better-sidebar`, all three host tools, `dsh-Go` mobile cards, and the bundled skill remain fully functional in CLI, headless, and mobile profiles.

## Development & Verification

```bash
pnpm run verify
```
