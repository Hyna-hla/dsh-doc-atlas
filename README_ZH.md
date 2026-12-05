# dsh-doc-atlas

<div align="center">
  <b style="font-size: 1.12em;">面向 DeepSeek Harness (DSH) 的可验证跨文件架构、需求-代码冲突审计与活文档诊断图谱台（<code>.dshatlas</code>）</b><br /><br />
  <a href="https://github.com/Hyna-hla/dsh-doc-atlas/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Hyna-hla/dsh-doc-atlas" /></a>
  <a href="https://opensource.org/licenses/MIT"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg" /></a>
  <a href="https://www.npmjs.com/package/@deepseek-ai/dsh?activeTab=versions"><img alt="支持的 DSH 版本：0.2.2-rc.3+" src="https://img.shields.io/badge/DSH-0.2.2--rc.3%2B-4d6bfe" /></a>
</div>

<div align="center">
  🌏 <a href="./README_ZH.md"><b>简体中文</b></a> · <a href="./README.md">English</a>
</div>

---

大模型直接生成的 Mermaid 图或总结长文常见三大痛点：**脱离源码编造幻觉**、**堆砌「赋能/闭环/不是…而是…」AI 套话**、以及 **代码一改行号就烂尾作废**。

`dsh-doc-atlas` 与 [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) 及 DSH 多插件生态深度打通，把「读代码/读文档 → 查冲突 → 改代码 → 保鲜活文档 → 导出交付」做成完整闭环：

1. **五重确定性门禁反幻觉**（`atlas_index_source` → `atlas_commit_graph`）：每个结论、调用节点、风险或跨文件冲突都必须附带原文逐字摘录 `exactQuote`，通过五道确定性门禁核验后才允许落盘 `.dshatlas`。
2. **零点击自动弹窗 + `Atlas 图谱台` 全局面板**：图谱核验落盘瞬间自动在当前会话侧边栏弹出交互视图；通过 `+` 菜单打开 **`Atlas 图谱台`** 可一屏巡检整个仓库所有图谱的冲突数与行号漂移状态。
3. **画布勾选反哺对话（双向闭环）**：在图谱卡片或清单上勾选 1～N 个问题节点，一键点击 **「发回对话生成修改方案」** 或 **「发回对话深入追问」**，自动拼装 `@文件路径` 芯片与精确行区间注入 DSH 输入框。
4. **零 Token 行号漂移自愈**（`atlas_sync_drift` + 顶栏一键按钮）：代码增删行导致行号平移时，无需消耗任何模型 Token，毫秒级在全文重定位引文、重算紧致 `[startLine, endLine]` 与 `sourceHashes`；仅对引文被实质改写的节点精准标记 `BROKEN` 供局部刷新。
5. **三格式一键无损外发**：支持一键下载 **离线单文件交互 `.atlas.html`**（零外部 CDN、自适应深浅色、带贝塞尔因果高亮与原文引文抽屉）、复制 **Mermaid (`flowchart LR`)** 源码，或复制带行号引用的 **GFM Markdown 诊断简报**。

---

## ✨ 核心特性

- **6 类语义节点与跨文件异源对账**
  - 内置 `entry`（入口触发）、`core`（核心逻辑）、`requirement`（硬性门槛）、`dependency`（外部依赖）、`risk`（风险红线）、`conflict`（跨处冲突）六种语义。
  - 支持多文件并发索引（`SourceAnchor.file`）：例如同时索引 `docs/spec.md` 与 `src/gateway.ts`，当规格书写明「超时 2000ms」而代码写死 `15000` 时，`conflict` 节点强制绑定两处异源逐字锚点，点击不同锚点直接跨文件分栏跳行对照。
- **五重确定性门禁（零容忍幻觉与 AI 腔）**
  - **门禁 1 & 2（拓扑与占位符）**：拦截悬空边、自环边以及 `TODO` / `待补充` 等半成品占位符。
  - **门禁 3（异源双锚点去重）**：`derived` 与 `conflict` 节点强制要求 `>= 2` 处不重叠的原文锚点，拦截把同一句话复制两遍充数的伪推导。
  - **门禁 4（字符级偏移映射与紧致行吸附）**：穿透换行、空白与 Markdown 粗体/反引号差异核验原文真实性；容忍模型 `±3` 行数行误差并自动收紧至精确起止行，同时拦截 `> 25` 行的全文通配偷懒区间。
  - **门禁 5（去 AI 腔与原文黑话豁免）**：自动拦截「不是 A，而是 B」「不仅…，更…」「值得注意的是」等机械句式及无依据黑话（若源文档自身确有该词或引号专有术语则自动豁免）。
- **多模态交互工作台与人工走查进度**
  - 支持 **图谱（Sugiyama 重心排序减交叉贝塞尔画布）/ 清单 / 原始 JSON** 三视图切换、多跳上下游因果链路高亮、画布抓手拖拽、`Ctrl/Cmd + 滚轮` 缩放、`←` / `→` / `Esc` 键盘导航。
  - 节点自带人工核查状态切换（`待核查` → `✓ 已核实` → `⚑ 待跟进`，按文件本地持久化），适配大型 PR 走查与长合同逐条审阅。

---

## 🚀 安装方式

```bash
# 推荐先安装侧边栏底座以获得完整交互画布与 Atlas 图谱台体验：
dsh plugin --profile web add dsh-better-sidebar

# 直接从 GitHub 一键安装本插件（已内置编译产物，无需 postinstall）：
dsh plugin --profile web add github:Hyna-hla/dsh-doc-atlas
```

本地源码开发或链接调试：

```bash
git clone https://github.com/Hyna-hla/dsh-doc-atlas.git
cd dsh-doc-atlas
pnpm install --ignore-scripts
pnpm run verify
dsh plugin --profile web add link:.
```

---

## 🧭 使用指南

1. **在文件树或编辑器一键触发**：在侧边栏文件树悬停任意源码（`.ts/.py/.go/.rs/.sql` 等）或文档（`.md/.txt/.yaml` 等），或点击编辑器右上角 **「生成图谱」**，即可将标准建图指令填入当前会话输入框。
2. **在对话中发起跨文件分析**：直接让助手 *“用 doc-atlas 梳理 `src/auth/` 的鉴权调用链”* 或 *“对比 `docs/spec.md` 和 `src/billing.ts` 有没有实现冲突并生成图谱”*。
3. **对照审查与反哺修改**：图谱自动弹出后，点击卡片跳到右侧分栏对应源码行并闪烁高亮；勾选需要修复的 `conflict` / `risk` 节点，点击底部 **「发回对话生成修改方案」** 即可闭环落盘代码。
4. **代码改动后一键保鲜**：当关联文件编辑后，点击图谱顶栏黄条中的 **「一键校准行号」**（或在 **`Atlas 图谱台`** 点击 **「全部一键校准」**），零 Token 秒级对齐新行号。

---

## 🧩 跨插件生态兼容性

| 生态插件 / 宿主层 | 兼容性设计保障 |
| :--- | :--- |
| **`dsh-better-sidebar` (`>=0.20.0`)** | 运行时能力探测挂载 `registerFileViewer`、`registerTab`、`registerFileIcon`、`registerFileAction`、`registerTabAction`、`hostRouteUrl`，并在 Side-Card 设置页提供「并排分栏跳行」与「落盘自动打开」独立开关。 |
| **宿主安全围栏 (`0.2.0` → `0.2.3+`)** | `/doc-atlas/*` 路由严格走 `ctx.connection` 准入校验（兼容 `requestRejection` 与 `0.2.3` `connection.authentication` 子纤程 `admit`）；客户端统一使用无前导 `/` 相对地址，兼容反向代理子目录与桌面端 `dsh-app://`。 |
| **`@deepseek-ai/dsh-fs` / `dsh-turn-rewind` / `dsh-file-trace`** | 优先通过 `ctx.fs` 执行读写，遵循沙箱权限策略并自动触发 `fs/observed` 事件，无缝联动 Changes 变更树、打开视图热刷新与对话回滚。 |
| **`ds-harness-remote` & Windows WSL (`\\wsl.localhost`)** | 自动识别 `.dsh-remote-meta.json` 远端同步镜像与 WSL UNC 根目录，安全投影模型传入的 POSIX 路径后再执行 `realpath` 软链越界拦截。 |
| **`ccch1mneyyy/dsh-Go`（移动端宿主）** | 在 `presentationMeta` 内双写 `< 7.5 KiB` 的无损 `dsh-go/view` 原生卡片树，兼顾桌面端与移动端查看体验。 |
| **`dsh-web-ui` / `dsh-deep-whale`（毛玻璃与自定义皮肤）** | 客户端严格只消费真实存在的 `--dsw-alias-*` 层级语义变量（`bg-layer-1/2/3`，零硬编码 `#hex` / `rgb()`），在透明毛玻璃皮肤下依然清晰可读。 |
| **聚合包防双挂（如 `dsh-web-ui-all`）** | `cordis.patch.yml` 短路防递归守卫 + Host/Client 运行时双层幂等去重，无论正序逆序加载均不抛重复注册异常。 |

---

## 🛠️ 模型侧工具与技能体验

插件通过 `ctx.skills.registerProvider` 零文件句柄开销注入内置技能 `skills/doc-atlas/SKILL.md`，并注册 3 个强类型工具（全部通过 `@deepseek-ai/dsh-tools` 官方 JSON Schema 严格模式校验，兼容 Code Mode）：

1. **`atlas_index_source`**（`isConcurrencySafe: true`）：支持多文件并发读取切片（拦截二进制 NUL 文件与 `> 2 MiB` 超大文件），输出带 1-based 起止行号与 4 位 SHA-256 指纹的原文坐标池。
2. **`atlas_commit_graph`**：执行五重门禁校验（弹性字数边界：`title` 4–40 字、`label` 3–20 字、`summary` 12–96 字、`relation` 2–14 字）。若触发 `VERIFICATION_FAILED`，直接附带编号真实原文邻域片段 `actualSourceExcerpt`，驱动模型单轮原地自愈。
3. **`atlas_sync_drift`**：巡检单个或全工作区 `.dshatlas` 产物，自动将平移后的行号与新哈希零 Token 写回磁盘，并输出被实质改写的失效锚点清单。

---

## ⚠️ 已知边界与约束

- **专用单点后缀 `.dshatlas`**：由于侧边栏文本预览器按最后一个 `.` 匹配扩展名，产物统一使用 `.dshatlas`（内部为标准格式化 UTF-8 JSON），既确保 100% 命中交互画布，又避免误伤普通 `.json` 或游戏精灵图 `.atlas` 文件。
- **工作区沙箱与体积上限**：所有读写操作均通过 `realpath` 严格限制在当前会话工作区根目录内，单文件索引上限为 `2 MiB`。
- **可选 UI 依赖**：未安装 `dsh-better-sidebar` 的纯 CLI、Headless 或移动端 Profile 下，宿主侧全部 3 个工具、内置技能与移动端原生卡片均独立正常工作。

---

## 🧪 开发与门禁自检

```bash
pnpm run verify
```
