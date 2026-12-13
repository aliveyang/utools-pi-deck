# PiDeck 工作台架构重构与功能 UI 改造方案设计书（v3.2 定稿版）

> **调研基线**：全面审计 PiDeck 现有工作台代码（`src/App.vue`、`src/groups.js`、`shared/rpc-engine.cjs`、`public/extensions/pideck-approval.js`、`public/preload.js`、`src/components/*`）。  
> **核心定位**：先根治原 PiDeck 工作台的 6 大历史架构包袱，再补齐完整的工作区读写、执行与编码体验；**已合入全部 8 项架构/安全审计修正**，可直接作为开发实现基准。  
> **合规红线**：严格满足 uTools 插件审核底线（`preload.js` / `shared/*.cjs` 明文可读、**零原生二进制**、**不向渲染层暴露裸 `spawn` 任意命令通道**、文件写操作限定在经原生对话框授权的工作区目录内并写入本地审计、`utools.dbStorage` 零污染、防 XSS）。

---

## 1. 原 PiDeck 工作台 6 大不合理设计诊断与重构方案

在添加新功能前，必须先根治原 PiDeck 工作台以下 6 处架构与交互债务，否则新能力只会加剧复杂度：

### 重构 1：去「分组（Group）」强绑，以「项目工作区（Project / `cwd`）」作为工作台一等公民
- **原设计痛点**：
  - [groups.js](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/groups.js#L63-L80) 中工作台默认分组仍是历史遗留的 `对话(text)`、`翻译(text)`、`智能体(read)`。但 PiDeck 已有独立的「快速模式」承载轻量对话/翻译/生图，工作台还塞着「翻译」分组显得定位混乱；
  - 更严重的是 `cwd`（工作目录）绑死在 Group 上，用户多项目并行开发时，要么反复改同一个分组的 `cwd`，要么手动建一堆“项目分组”。
- **重构方案**：
  - **工作台侧边栏改为「按项目工作区聚合」**：每个已授权的 `cwd`（同 Git 仓库的多 Worktree 自动合并归属主仓 `projectRoot`）就是一个可折叠的项目组，支持置顶项目、自定义别名、直接点 `+` 在该项目下新建会话；
  - 原 `groups.js` 中的 `PRESET_DEFS`（纯文本 / 只读 / 可编辑 / 完整）降维为**工具权限预设（Tool Preset）**，不再与 `cwd` 绑定；工作台分组实体、设置页「分组」页签与旧同步键 `pideck.groups.v1` 的读写已彻底移除（不做旧数据兼容迁移）；
  - **全局默认配置**：工作台权限预设、审批策略、扩展、AGENTS.md 规范、提示词模板与附加提示词收进 `设置 → 工作台 → 默认配置`，写入独立新键 `pideck.wb.presets.v1`；新会话继承本机 `localStorage` 最近一次显式选择（`pideck.wb.lastChoice.v1`，审批策略除外，始终取全局默认），未选择时使用全局默认；所有本机绝对路径 `cwd` 与项目置顶/别名全部下沉到本机 `<localRoot>/workbench/ui-state.json`。

### 重构 2：消除配置入口 3 处重复与三层覆盖打架，建立单一事实来源
- **原设计痛点**：
  - 顶部 [StatusReadout.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/components/StatusReadout.vue) 有一套 `权限 + 模型 + 思考 + 工作目录`（改的是 Group）；
  - 底部 [SessionControls.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/components/SessionControls.vue) 又有第二套 `模型 + 思考 + 技能 + MCP`（改的是 Session Override）；
  - 右侧 [WorkbenchDrawer.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/components/WorkbenchDrawer.vue#L95-L101) 里还把覆盖项复读了第三遍；
  - 导致用户完全搞不清“改顶部为什么当前会话不生效（被底部覆盖挡住）”，且在 uTools `544px` 窗高下浪费双倍纵向空间。
- **重构方案**：
  - **废除独立的 `SessionControls.vue` 与顶栏冗余 `<select>`**，全工作台只保留**唯一一套会话控制条**（贴合输入区）：`[模型] [思考] [权限预设] [技能/MCP]`；
  - **语义统一**：修改即作用于当前会话；新建会话自动继承用户最近一次显式选择的模型与权限预设（存本机 `localStorage`），彻底取消“默认 → 分组 → 会话覆盖”三层嵌套心智；
  - 顶部 `panel-head` 回归纯净：只展示 **当前会话标题（双击内联重命名） + 当前项目/Worktree 胶囊 + 抽屉开关**。

### 重构 3：废除 `classic` / `console` 双套布局分叉，统一为响应式三栏骨架
- **原设计痛点**：
  - [App.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/App.vue#L855-L915) 同时维护 `classic`（`Sidebar` + `panel-head`）与 `console`（`TopRail` + 底部 `StatusReadout`），`TurnList`/`TurnItem`/`Composer` 全都带 `variant` 分支写双倍 CSS；在工作台场景下，`console` 顶栏既看不到项目会话树，也看不到并发审批状态。
- **重构方案**：
  - **工作台统一为单套响应式三栏布局**（`可折叠左侧边栏 + 中央对话流 + 右侧可固定工作区面板`）：
    - 窄窗（`< 760px`）：侧边栏收起为左上角汉堡抽屉，右侧面板为覆盖抽屉；
    - 常规 uTools 主窗（`760~1023px`）：左侧边栏常驻（支持一键折叠），右侧面板为覆盖抽屉；
    - 独立宽窗（`onPluginDetach` 或 `>= 1024px`）：左中右三栏并排常驻，右侧面板支持 `300~560px` 拖拽调宽。
  - **快速模式边界保持**：拆壳后 `QuickWorkspace.vue` **完整保留原有 `classic / console` 轻量布局切换**（不破坏速查/翻译用户的极简顶栏习惯）；`WorkbenchView.vue` 独立采用上述响应式三栏骨架，彻底解除两模式布局耦合。

### 重构 4：会话真相源重构 —— 与 `~/.pi/agent/sessions/` 原生 `.jsonl` 互通
- **原设计痛点**：
  - PiDeck 另起炉灶在 `<localRoot>/workbench/sessions/<id>.json` 维护全文副本，导致：终端 `pi` CLI 的会话无法在 PiDeck 中浏览/接续；同一份长会话双份落盘且容易状态漂移（压缩、树分支、标题不同步）；旧版无 pi 会话文件时出现 `legacyReadOnly` 横幅。
- **重构方案（`.jsonl` 真相源 + UI 状态外置模型）**：
  - **对话与分支真相源**：以 `~/.pi/agent/sessions/` 下的 pi 原生 `.jsonl` 作为工作台对话正文、工具调用与树分支主数据源（只扫描已授权工作区对应的目录），实现终端 `pi` TUI 与 PiDeck 无缝互通；
  - **旁路扩展元数据（已收敛）**：每轮 `gitChanges` 增量 diff 在运行期按快照计算，不单独落盘；`imagePaths` 由本地图片缓存与审计管理；会话 `config` 从 `.jsonl` 的 `model_change` 读取。原设计的 `sidecars/<piSessionId>.json` 已下线，避免与 `.jsonl` 双写漂移，浏览 CLI 外部创建的 `.jsonl` 也能正常只读与续聊；
  - **UI 状态彻底外置**：置顶、归档、项目排序、项目别名、未读水位统一存放在 `<localRoot>/workbench/ui-state.json`，**绝不向 `.jsonl` 写自定义 UI 条目**，也**绝不进 `utools.dbStorage`**；
  - **历史兼容**：原 `<localRoot>/workbench/sessions/*.json` 中没有对应 `.jsonl` 的旧记录归入「历史只读归档」保留查阅与一键“新上下文继续”。

### 重构 5：拆分 1182 行上帝组件 `App.vue`，彻底隔离 Quick 与 Workbench 及流式渲染
- **原设计痛点**：
  - [App.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/App.vue) 将快速模式（HTTP 直连/翻译/生图）与工作台模式（RPC 池/审批/子代理/Git/文件）全揉在一起，充斥 `mode === 'workbench'` 条件判断，任何小改动都可能误伤另一模式；流式吐字容易牵连父组件大面积重算。
- **重构方案**：
  - `App.vue` 收敛为极薄壳层（模式切换、全局 Modal/Toast、`onPluginEnter` 分发），拆出完全独立的 `src/views/QuickWorkspace.vue` 与 `src/views/WorkbenchView.vue`；
  - 工作台状态按域拆分为 3 个 Composable：
    - `src/composables/useWorkbenchSessions.js`（项目树、会话列表、`.jsonl` 加载、UI 状态、分叉/分支）；
    - `src/composables/useWorkbenchRun.js`（RPC 调度、并发队列、流式末尾消息隔离、审批、子代理、`!` 快捷命令）；
    - `src/composables/useWorkspaceFiles.js`（目录树、文件读写编辑草稿、Git diff 与 Worktree）。

### 重构 6：工作台消息双分支（含 RPC 能力探测）与审批体验升级
- **原设计痛点**：
  - [App.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/App.vue#L935) 中 `canEdit` 硬编码排除了工作台模式，工作台用户消息既不能「从此处编辑重发」，也不能就地「从此处分叉」；
  - [pideck-approval.js](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/public/extensions/pideck-approval.js#L25-L50) 虽然已支持按单个 `toolName` 的「允许本会话」，但存在 3 个体验短板：① `edit` 与 `write` 分开记忆需分别审批；② 切换模型/权限导致 RPC 进程重启时会触发 `session_start` 清空内存 `allowed` 且无提示；③ `5 分钟` 审批超时在 UI 上没有倒计时提示。
- **重构方案**：
  - **双分支体系（带 RPC 协议探测降级）**：
    1. **独立分叉（从此处新建会话 / `fork`）**：全版本可用，复制前置分支为新会话并将该用户消息填回新会话草稿框；
    2. **会话内分支（从此处编辑 / `navigate_tree`）**：在 `piCapabilities` 中探测本机 `pi --mode rpc` 是否支持 `navigate_tree` / `get_tree`；当前版本按降级条款收起 `BranchNavigator`，用户消息悬停操作统一走「从此处分叉」；`BranchNavigator.vue` 作为 RPC 协议探测接线后的预留组件保留，不参与当前渲染。
  - **审批体验与完全自主选择权**：
    1. **弹层 4 档放行**：在 `pideck-approval.js` 中提供 **`允许本次` / `本会话允许同类（如 edit+write）` / `本会话完全放行（本会话所有工具免审批）` / `拒绝`**；
    2. **用户可选 3 档审批策略**（在输入区会话控制条与全局设置中提供显式选择，默认 `标准审批` 安全起步）：
       - `标准审批（默认）`：写文件、Shell、MCP、第三方扩展触发审批门；
       - `自动放行编辑`：`edit`/`write` 免审批，Shell 与 MCP 仍触发审批；
       - `完全自主（免审批）`：用户显式开启并确认后，当前会话（或用户主动勾选的项目/全局偏好）所有工具直接放行不中断，UI 以醒目红色胶囊标示「完全自主」，可随时一键切回；
    3. **审计与可观测兜底**：即使开启「完全自主」，所有工具执行与文件改动仍完整写入本机 `audit.cjs` 审计日志；审批弹层增加 5 分钟倒计时，并在 RPC 进程因切配置重启时提示临时授权状态。

---

## 2. 总体架构与布局蓝图

```mermaid
flowchart TB
  App["App.vue (薄壳：模式切换 / onPluginEnter / 全局设置与弹窗)"]
  App --> Quick["views/QuickWorkspace.vue (保持现有快速模式完整稳定)"]
  App --> WB["views/WorkbenchView.vue (统一响应式三栏工作台)"]

  WB --> Side["WorkbenchSidebar (按项目工作区聚合 + 置顶 + Worktree切换 + 单状态槽)"]
  WB --> Body[".wb-body (flex-row)"]
  Body --> Main[".wb-main (flex:1, min-width:0)"]
  Body --> Panel["WorkbenchDrawer (宽窗 Docked 分栏 300~560px / 窄窗 Overlay 340px)"]

  Main --> Head["Header (内联重命名标题 + 项目/Worktree徽标 + 抽屉切换)"]
  Main --> ChatWrap[".chat-wrap (flex:1, position:relative)"]
  ChatWrap --> Thread["TurnList (结构化工具 + 彩色Diff + 写入文件芯片 + 分支导航 + 划词引用)"]
  ChatWrap --> Minimap["ChatMinimap (桌面右侧 10px 轮次刻度条)"]
  Main --> Bar["WorkbenchBar (单行 28px：上下文进度 + 变更/文件/子代理/审批 + ⋯菜单)"]
  Main --> Comp["Composer (唯一会话控制胶囊 + / 技能 + @ 文件 + # 会话引用 + ! Shell)"]
```

---

## 3. 分阶段详细工程设计（Phase 0 ~ Phase 3）

---

### Phase 0（P0 · 架构重构奠基）：拆壳、单一控制源与响应式三栏

1. **拆分 `App.vue` 壳层与消息稳定 Key**：
   - 将快速模式逻辑迁至 `src/views/QuickWorkspace.vue`（保留 `classic/console` 切换），工作台逻辑迁至 `src/views/WorkbenchView.vue`；
   - 拆出 `useWorkbenchSessions`、`useWorkbenchRun`、`useWorkspaceFiles` 三个组合式模块，确保流式 chunk 更新只作用于当前会话的最后一条消息对象；
   - **修复 `TurnList` / `TurnItem` 重置隐患**：为每条消息赋予稳定 `msg.id` 作为 `v-for` key（替代现有索引 key），并将 [TurnItem.vue](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/components/TurnItem.vue#L77-L87) 的状态重置 `watch` 改为仅监听 `() => props.msg && props.msg.id`，防止分页加载或浅拷贝刷新时瞬间折叠用户正在查看的 Diff 与工具卡片。
2. **统一三栏骨架、单一控制源与 RPC 进程生命周期**：
   - 工作台统一使用可折叠侧边栏 + 中央对话 + 右侧可固定分栏抽屉（`usePrefs` 持久化 `drawerDocked`、`drawerWidth`（`300..560px`）、`sidebarCollapsed` 于本地 `localStorage`）；
   - 移除独立的 `SessionControls.vue` 行与顶栏 `StatusReadout` 的模型/思考下拉框，收敛为输入区紧邻的单套会话控制胶囊（`模型`、`思考`、`权限预设(纯文本/只读/可编辑/完整)`、`审批策略(标准审批/自动放行编辑/完全自主)`、`技能/MCP`），修改直达当前会话；
   - **RPC 进程平滑切换（关键）**：因 [rpc-engine.cjs](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/shared/rpc-engine.cjs#L86-L90) 进程池 key 绑定了 `permArgs` 且启动参数带 `--model`，在会话静止态切换权限预设/模型/技能时，**必须先调用 `stopSessionRpc(sessionId)` 结束旧子进程**，再以同一 `--session-id` 预热/启动新进程，杜绝孤儿进程占槽与双进程并发写 `.jsonl`；
   - `WorkbenchBar.vue` 收敛为单行 `28px`，并加入 **`RUN_END_CLICK_GUARD_MS = 600ms`** 防误触（运行刚结束 600ms 内忽略 `⋯`/压缩按钮鼠标点击，键盘激活不拦截）。

---

### Phase 1（P0 · 读代码体验与工具呈现升级）

#### M1.1 自适应 Diff 引擎（`src/diff.js` + `src/components/DiffView.vue`）
- **纯函数 `src/diff.js`**：
  - `parseUnifiedPatch(patch)`：兼容 `git-tools.cjs` 的 tracked diff 与未跟踪全 `+` diff，解析 hunk 行号、hunk 间跳过行数（`gap`）与截断提示；
  - `toUnifiedRows(hunks)`：单列交错行（连续 `del[]` 与 `add[]` 两两交错，仅单列行号槽，节省窄窗宽度）；
  - `toSplitRows(hunks)`：双列对齐行（左右 `minmax(0, 1fr)`）。
- **组件 `DiffView.vue`**：
  - 根元素 `ResizeObserver` 检测自身宽度：`>= 520px` 自动双列对齐（自动换行），`< 520px` 自动单列交错；
  - 单文件初始渲染上限 `400` 行，超出提供「展开剩余 N 行」；行号列 `user-select: none; font-variant-numeric: tabular-nums`。

#### M1.2 工具调用结构化、独立计时与写入文件芯片（`src/tool-format.js` + `ToolClock.vue` + `TurnItem.vue`）
- **`src/tool-format.js`**：
  - `stripAnsi(text)`：清洗 CSI/OSC 终端转义码；
  - `toolInputPreview(tool)`：统一优先级（`grep`/`find` 优先 `pattern` → `command` → `path`/`file_path` 经 `shortenHomePath` → `pattern`/`query` → 首个标量/标量数组）；
  - `extractScalarFields(args)`：全标量对象转为双列键值表，含嵌套对象/数组则回退完整 JSON；
  - `extractWrittenFiles(tools)`：仅从成功的 `write`/`edit` 工具提取去重文件路径（绝不正则猜正文），在回复底部渲染为可点击芯片，点击直达右侧文件抽屉；
  - `shouldCollapseProcess(msg, isRunningLast)`：无正文/图片且报错或中止时**默认保持展开**，避免隐藏排查线索。
- **三态语义色 + 独立秒表**：工具进行中为中性色 + `ToolClock.vue`（`<100ms` 隐藏避免 `0.0s` 闪烁，独立重渲染），结束后按成败切绿/红。
- **单条回复 Usage 行**：底部单行渲染 `[已停止 · ]↑1.2k ↓567 R8.9k W12 $0.0036 · 12s`（零项省略）。

---

### Phase 2（P1 · 完整工作区读写权限、执行能力与对话操作流）

#### M2.1 完整工作区文件管理与原地编辑（`shared/workspace-fs.cjs` + `src/file-tree.js` + `WorkbenchDrawer.vue`）
- **统一安全写层 `shared/workspace-fs.cjs`（明文 `.cjs`，零外部依赖）**：
  - **强安全护栏**：`cwd` 必须位于已授权工作区白名单；禁止绝对路径与 `..` 段；`resolveManagedEntry()` 校验父目录 realpath 在工作区内；符号链接仅操作本体绝不穿透；严格拦截 `.git`（大小写不敏感、`.git.`、`GIT~1`）及 Windows NTFS `:` 流语法；**所有写/删/移/导入操作均通过 `audit.cjs` 写入本机脱敏审计日志**（仅记操作类型与相对路径，不记文件内容）；
  - **跨进程并发防护**：因 PiDeck 的 `pi` 运行在独立 RPC 子进程中，无法共享内存文件锁；**当前工作区有 Agent 任务运行中时，文件编辑器自动置为只读提示（防止与 Agent `edit`/`write` 并发抢写）**，静止态写入再叠加 `sha256` 乐观锁兜底；
  - **原地文本编辑**：
    - `readWorkspaceFile` 返回 `{ ok, text, size, editable, reason, sha256 }`；
    - 前端使用轻量化 `<textarea>`（Tab/Shift+Tab 缩进、`Ctrl/Cmd+S` 保存、独立草稿 store 防切换丢稿）；
    - `writeWorkspaceFile(cwd, rel, { text, baseSha256 })`：同步校验 realpath + `sha256`（不一致返回 `conflict: true` 防覆盖外部修改），自动保留原文件 BOM 与 CRLF/LF，同目录临时文件同步原子替换；
  - **完整文件管理**：
    - 新建文件 / 新建文件夹（`createWorkspaceEntry`，重名不覆盖）；
    - 重命名 / 移动（`moveWorkspaceEntry`，支持大小写不敏感盘的纯大小写改名，拒跨盘）；
    - 删除（`deleteWorkspaceEntry`）：**优先调用 `utools.shellTrashItem(absPath)` 移入系统回收站**（不可用时才降级并显式警告永久删除），前端必须经过内联二次确认（焦点默认在「取消」），禁删工作区根目录；
    - 导入 / 拖拽复制文件到工作区（`importWorkspaceFiles`，上限 `100 MB`，支持冲突策略 `ask / replace / skip`，导入后一键插入 `@path`）。
- **目录树与富预览（`src/file-tree.js`）**：
  - 嵌套树（LRU 20 个工作区记忆展开态）+ 搜索时切扁平过滤 + 智能无感刷新（运行结束 / 写工具结束节流 1s / 窗口聚焦 / 写操作后）；
  - Markdown 复用 `formatText` 支持「预览 / 源码 / 编辑」三态；光栅图片经 `readWorkspaceImage`（禁 `.svg`，`<= 4 MB`）预览；`.md/.txt` 默认自动换行，代码与 `.log` 默认不换行；每行与预览头提供一键插入 `@path`。

#### M2.2 `!` 快捷命令（交给 pi 工具，走上架合规通道）与审批提醒
- **输入框 `!` 快捷命令（零原生二进制，且不向 `preload.js` 暴露任何命令执行通道）**：
  - 首字符 `!` 触发提示徽标；发送时把命令包装为普通用户消息，交由 pi 的 `bash` 工具在当前已授权会话执行，由审批门逐次确认（允许本次 / 本会话允许同类 / 本会话完全放行 / 拒绝）。`workbenchCommand` 不再提供 `bash` 直连（uTools 审核 2.2：禁止在 preload 暴露任意命令执行函数）。
  - 当前会话未启用 `bash` 工具时给出明确提示，由用户在会话权限中开启（会触发风险确认）；
  - 执行结果作为工具卡片留在对话流，可一键「发给 pi 分析」；工具调用与结果按既有 runner/审批审计规则落本机审计。
- **后台并发审批强提醒**：
  - 侧边栏单状态槽优先级：**待审批（橙/红呼吸徽标） > 运行中（Spinner） > 未读点 > 相对时间**；
  - 插件后台隐藏（`onPluginOut(false)`）且审批等待 `> 3s` 时触发 `utools.showNotification`（同会话 30s 节流）。

#### M2.3 双分支操作流与划词引用气泡
- **双分支（`TurnItem.vue` + 预留 `BranchNavigator.vue`）**：
  - 用户消息悬停操作区当前提供「分叉（新建独立会话并将该消息填回草稿）」；会话内 `navigate_tree` 分支待 `piCapabilities` 探测接线后启用 `BranchNavigator`，未接线前不渲染分支导航；
  - 复制/侧边栏分叉标题追加 ` · <4位hex>` 后缀（二次分叉自动去重，双 `<span>` 渲染确保省略号不截断后缀）。
- **划词引用气泡（`src/components/QuotePopover.vue`）**：
  - 状态独立于 `TurnList` 并 `<Teleport to="body">`（划词零重渲染对话流）；按钮 `@pointerdown.prevent` 防选区丢失，`visualViewport` 钳位视口，点击插入 `> ...` 到光标处。

---

### Phase 3（P2 · 原生会话互通、Worktree 与长会话治理）

#### M3.1 项目聚合侧边栏 & `~/.pi/agent/sessions/` 互通
- 扫描已授权工作区对应的 pi 原生 `.jsonl` 会话列表，与 `<localRoot>/workbench/ui-state.json`（置顶、归档、项目排序、项目别名、未读水位）合并渲染；
- 遵循视觉克制规范：三色阶（`--ink` / `--ink-2` / `--ink-3`）、两条垂直左对齐线、`scrollbar-gutter: stable`、默认每项目展示 6 条 + `展开更多 · 20`；
- 支持会话内联重命名（同步调 `workbenchCommand(sid, 'set_session_name')`）与抽屉「上下文」Tab 的 Token/费用明细（`get_session_stats`）。

#### M3.2 Git Worktree 完整管理（`shared/git-tools.cjs`）
- `gitWorktreeList(cwd)`：解析 `git worktree list --porcelain`，将同仓 Worktree 归入同一项目组；
- `gitWorktreeAdd(cwd, parentDir, branch, { createBranch })`：**防越界白名单校验** —— 创建前先由用户通过原生 `pickFolder` 选定目标父目录（默认建议 `<repoRoot>-worktrees`），确认后将目标目录登记进本机授权白名单，再执行 `git worktree add`；分支占用返回 `branch_in_use`；
- `gitWorktreeRemove(cwd, targetPath, { force })`：脏工作区先返回 `{ dirty: true }`，二次确认后再允许 `force: true`（同步记入 `audit.cjs`）。

#### M3.3 `#` 历史会话引用与长对话 Minimap
- **纯函数按键机 `src/composer-keys.js`**：统一调度 IME 宽限、`/`/`@`/`#`/`!` 菜单、空草稿历史回溯、Esc 中止与发送快捷键；
- **有界整轮裁剪（`buildSessionExcerpt`）**：剔除思考/工具/图片，单会话上限 `16,000` 字符、多引用（最多 3 个）共享 `24,000` 字符总预算，超限按完整轮次保留头 `1/4` + 尾 `3/4`；
- **折叠块防误解析（`src/session-ref-parser.js`）**：仅配对带属性的 `<session-reference title="..." id="..." messages="...">` 并按深度配对最外层闭标签；与 `/skill:` 共存时置后参数区；
- **长会话轮次导航条（`ChatMinimap.vue`）**：工作台消息 `>= 6` 条时在右侧边缘预留 `10px` 占位显示用户轮次刻度（绿=含变更，红=报错，顶虚线=未加载更早轮次）。

---

## 4. 跨端接口契约与文件改动清单

### 4.1 `window.piBridge` 新增 / 升级接口（三端严格对齐）

> 所有新增/变更方法必须同时在 [public/preload.js](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/public/preload.js)（正常分支 + `!core` 降级分支）与 [src/dev-bridge.js](file:///d:/code/my-project/vibe-coding/utools-plugin/PiDeck/src/dev-bridge.js) 中提供完全一致的签名。

| 接口 | 模块 | 安全边界校验 | 阶段 |
| --- | --- | --- | --- |
| `readWorkspaceFile(cwd, rel)`（增强） | `workspace-fs.cjs` | 已授权 `cwd` + realpath；新增返回 `editable / reason / sha256` | P1 |
| `readWorkspaceImage(cwd, rel)` | `workspace-fs.cjs` | 已授权 `cwd` + realpath；光栅图白名单（禁 `.svg`）；`<= 4 MB` | P1 |
| `writeWorkspaceFile(cwd, rel, { text, baseSha256 })` | `workspace-fs.cjs` | 已授权 `cwd` + realpath；禁 `.git`/NTFS 流/软链；`sha256` 乐观锁；同步原子写 | P1 |
| `createWorkspaceEntry / moveWorkspaceEntry / deleteWorkspaceEntry` | `workspace-fs.cjs` | 已授权 `cwd` + realpath；禁 `.git`/NTFS 流/根目录；软链仅操作本体；删除优先走 `utools.shellTrashItem`；全写入 `audit.cjs` | P1 |
| `importWorkspaceFiles(cwd, dirRel, srcPaths, opts)` | `workspace-fs.cjs` | 已授权 `cwd`；`<= 100 MB`；冲突策略 `ask/replace/skip`；写入 `audit.cjs` | P1 |
| `workbenchCommand(..., 'navigate_tree' \| 'get_tree', ...)`（不再含 `bash`） | `rpc-engine.cjs` → `preload.js` | 只读树命令（经 `piCapabilities` 协议探测放行）；`bash` 直连因 uTools 审核 2.2 下线，`!` 改走 pi 的 bash 工具 + 审批门 | P1/P2 |
| `wbUiStateGet / wbUiStateUpdate` | `workbench-store.cjs` | 读写 `<localRoot>/workbench/ui-state.json`（不写 `.jsonl`、不进 `dbStorage`） | P2 |
| `wbListNativeSessions(cwds)` / `wbBuildExcerpt(id, opts)` | `workbench-store.cjs` | 仅限已授权 `cwd` 对应的 `~/.pi/agent/sessions/`；先按 `cwd` 过滤再读标题；摘要字符硬限；不落 sidecar | P2 |
| `gitWorktreeList / Add / Remove` | `git-tools.cjs` | 已授权 `cwd`；`Add` 须原生 `pickFolder` 授权父目录；`execFile` 数组参数；脏 worktree 需 `force` 确认；写入 `audit.cjs` | P2 |

### 4.2 阶段改动文件地图

| 阶段 | 新增文件 | 重构 / 修改文件 |
| --- | --- | --- |
| **Phase 0（架构重构）** | `src/views/QuickWorkspace.vue`、`src/views/WorkbenchView.vue`、`src/composables/useWorkbenchSessions.js`、`src/composables/useWorkbenchRunner.js`、`src/composables/useWorkspaceFiles.js` | `src/App.vue`（瘦身为薄壳）、`src/groups.js`（旧分组迁移逻辑）、`src/components/WorkbenchBar.vue`、`src/components/WorkbenchDrawer.vue`、`src/composables/usePrefs.js`（移除工作台独立 `SessionControls` 行与 `console` 双布局分支） |
| **Phase 1（读码升级）** | `src/diff.js`、`src/components/DiffView.vue`、`src/tool-format.js`、`src/components/ToolClock.vue` | `src/components/TurnItem.vue`、`src/components/WorkbenchDrawer.vue` |
| **Phase 2（完整权限）** | `shared/workspace-fs.cjs`、`src/file-tree.js`、`src/components/QuotePopover.vue`、`src/components/BranchNavigator.vue` | `shared/runner.cjs`、`public/preload.js`、`src/dev-bridge.js`、`src/components/Composer.vue`、`src/components/TurnList.vue`、`src/components/TurnItem.vue`、`src/components/WorkbenchDrawer.vue`、`src/components/Sidebar.vue` |
| **Phase 3（互通治理）** | `src/composer-keys.js`、`src/session-ref-parser.js`、`src/components/ChatMinimap.vue` | `shared/workbench-store.cjs`、`shared/git-tools.cjs`、`public/preload.js`、`src/dev-bridge.js`、`src/components/Sidebar.vue`、`src/components/Composer.vue`、`src/components/TurnItem.vue`、`src/components/WorkbenchDrawer.vue` |

---

## 5. 测试矩阵与提审自检 Checklist

### 5.1 Vitest 单元测试清单（`tests/`）
1. `tests/diff.test.js`：多 hunk 行号、gap 跳过行数、未跟踪全 `+` 文件、`toUnifiedRows` 交错对齐、`toSplitRows` 双列对齐。
2. `tests/tool-format.test.js`：`toolInputPreview` 字段优先级、`extractScalarFields`、ANSI 清洗、`extractWrittenFiles`、`shouldCollapseProcess`。
3. `tests/workspace-fs.test.js`：`sha256` 乐观锁冲突、BOM/CRLF 保留、原子替换、增删改移边界、拦截 `.git`/`.GIT`/`GIT~1`/Windows NTFS `:` 流/符号链接逃逸/根目录删除。
4. `tests/file-tree.test.js`：目录树构建、排序、默认换行规则（`.md/.txt` vs `.js/.log`）。
5. `tests/composer-keys.test.js`：IME 组合态、`/`/`@`/`#`/`!` 优先级、600ms 误触保护。
6. `tests/session-ref.test.js` + `tests/workbench-store.test.js`：整轮头 `1/4` + 尾 `3/4` 预算裁剪、多引用预算耗尽占位、`splitSessionReferences` 带属性/裸标签与嵌套深度。
7. `tests/git-worktree.test.js` + `tests/preload-security.test.js`：Worktree 分支占用/脏删确认、未授权 `cwd` 全面拦截。

### 5.2 构建与 uTools 提审自检（`dist/`）
- [x] `npm test` 100% 通过，`npm run build` 无报错。
- [x] `dist/preload.js` 与 `dist/shared/*.cjs` 保持明文可读，无原生二进制（无 `.node`/`.exe`）、无外部 npm 依赖、无向渲染层暴露的裸 `spawn` 通道。
- [x] 同步更新 `AGENTS.md` 第 3.3 节安全边界说明（登记 `workspace-fs.cjs`、Worktree 授权、审计规则及用户显式开启的「完全自主免审批」策略边界）。
- [x] `utools.dbStorage` 零污染（旧分组键不再读写；工作台默认配置在 `pideck.wb.presets.v1`，本机 `cwd`/UI 状态均存于 `<localRoot>/workbench/ui-state.json` 与 `localStorage`）。
- [ ] 在 uTools 主窗（`544px` 高）与独立宽窗（`1200×800`）验证全链路：项目切分 → 完整权限读写/编辑文件 → `!` 快捷 Shell → Diff 双列/单列 → 双分支与划词引用 → `#` 会话引用 → 审批提醒。
