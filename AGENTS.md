# PiDeck 项目级开发规范（uTools 插件工程）

> 本文档结合 [uTools 官方开发文档](https://www.u-tools.cn/docs/)、项目内已安装的官方 Skills（`.agents/skills/utools-plugin-dev` 与 `.agents/skills/utools-plugin-selfcheck`）、`utools-api-types`（v8.0.0）以及 PiDeck 架构约定编写，作为本仓库开发、重构与提审自检的强制规范。

---

## 1. 项目定位、运行环境与目录结构

### 1.1 uTools Runtime 约束

- uTools 插件运行于官方管理的 **uTools Runtime**（Electron `34.5.8` / Chromium `132` / Node.js `20.19.1`），不以开发机本机 Node/浏览器版本推断插件宿主能力。
- 主界面运行在 `BrowserView` 中，默认挂载在 uTools 搜索框主窗口，也可被用户分离为独立窗口（`detach`）。
- 底层能力调用严格遵循官方文档与 `utools-api-types` 签名，禁止编造或推测未文档化的 uTools API、参数或行为。

### 1.2 项目目录职责

```text
PiDeck/
├─ public/
│  ├─ plugin.json          # uTools 插件清单（构建复制到 dist/）
│  ├─ preload.js           # 渲染层 ↔ Node/uTools 桥接层（保持明文、最小化）
│  ├─ extensions/          # 内置 pi 扩展（审批门 / Plan / Todo / Subagent，明文 .js）
│  └─ logo.png             # 原创插件图标（256×256 RGBA PNG）
├─ shared/                 # Preload 与 dev-server 共用 Node 模块（明文 .cjs）
│  ├─ pi-core.cjs          # pi CLI 定位、JSONL 解析、权限参数拼装、文件/技能扫描
│  ├─ rpc-engine.cjs       # pi --mode rpc 长驻进程池（按 sessionId 隔离）与扩展 UI 应答
│  ├─ runner.cjs           # 并发 2 路调度/排队、审计包装、异步模型列表与终端登录脚本
│  ├─ quick-config.cjs     # 快速模式供应商配置（本机 quick.json，Key 只进不出）
│  ├─ quick-api.cjs        # OpenAI 兼容流式对话/模型列表/生图（Node 内置 http）
│  ├─ workbench-store.cjs  # 工作台会话全文与索引（本机插件数据目录，不同步；写入失败时使用 recovery/）
│  ├─ workbench-api.cjs    # 工作台会话/UI 状态桥接封装（授权过滤 + 删除审计，注入 store 与校验函数）
│  ├─ workspace-api.cjs    # 工作区文件桥接封装（只注入白名单校验，读写由 workspace-fs 完成）
│  ├─ git-tools.cjs        # Git 快照与本轮 diff（只读，不提供回滚；非 Git 目录返回 notGit）
│  ├─ audit.cjs            # 本地脱敏操作审计（getPluginLocalDataPath()/audit 按天 JSONL）
│  ├─ config.cjs           # ~/.pi/agent/{settings,models}.json 读写（密钥不回传渲染层）
│  ├─ mcp-store.cjs        # MCP 配置读写（~/.pi/agent/mcp.json 与 <cwd>/.pi/mcp.json，stdio 启动器白名单）
│  └─ local-store.cjs      # 本地临时缓存、本机配置/状态、临时图片落盘/清理、安全校验
├─ src/                    # Vue 3 + Vite 前端界面层
│  ├─ App.vue              # 薄壳：组件注册 + 模板（业务壳层在 composables/usePideckApp.js）
│  ├─ constants.js         # 全局共享常量与风险判定纯函数
│  ├─ storage.js           # 存储分级封装（dbStorage 仅存用户数据；缓存走本地目录）
│  ├─ workbench-presets.js # 工作台四档工具权限预设（纯文本/只读/可编辑/完整）
│  ├─ workbench-config.js  # 工作台默认配置（pideck.wb.presets.v1）与新会话继承
│  ├─ project-key.js       # 项目键（cwd 归一化，工作台以项目为唯一归属）
│  ├─ drafts.js            # 本机草稿缓存（pideck.drafts.v1）
│  ├─ quick/               # 快速模式分组模型（与工作台项目完全隔离）
│  ├─ sessions.js          # 双模式会话：快速走 dbStorage，工作台走本机会话文件
│  ├─ format.js            # 先转义后渲染的轻量 Markdown → HTML
│  ├─ dev-bridge.js        # 无 uTools 时的浏览器预览 mock 桥（与 preload 对齐）
│  ├─ components/          # UI 组件（含 ModeSwitch/QuickImageComposer/WorkbenchBar/ForkPicker）
│  └─ composables/         # 组合式状态（usePideckApp / usePiEnv / usePrefs / useToast / useConfirm / useSessionFilter）
├─ tests/                  # Vitest 单元测试
├─ .agents/skills/         # 项目级 AI 开发与审核自检 Skills
│  ├─ utools-plugin-dev/
│  └─ utools-plugin-selfcheck/
├─ dev-server-plugin.mjs   # dev-only Vite 中间件（/__pideck/api/*，仅放行本机 Origin/Host）
├─ vite.config.mjs         # 生产构建（IIFE + 复制 shared/*.cjs 与 extensions/*.js + 剥离 development + HTML 兼容改写）
└─ dist/                   # 最终打包提交到 uTools 的产物目录（不纳入 Git）
```

### 1.3 已安装的项目级 Skills

- **开发规范查询**：`.agents/skills/utools-plugin-dev/SKILL.md`（含 `references/development/*.md` 与 `references/api-reference/*.md`）。新增或修改 uTools API 调用前，应先查阅对应参考文档。
- **提审前静态自检**：`.agents/skills/utools-plugin-selfcheck/SKILL.md`。每次打包 `dist/` 准备提交前，必须按该 skill 对 `dist/` 执行一次只读静态自检。

---

## 2. `plugin.json` 与入口配置规范

### 2.1 基础字段

- `main`：必填，相对于 `plugin.json` 的 `.html` 相对路径（`"index.html"`）。生产包严禁指向远程 URL。
- `logo`：必填，相对于 `plugin.json` 的图标路径（`"logo.png"`）。**严禁使用 uTools 默认 101/010 图标**（SHA-256 `c4a8ac6e06310f40e2512d44f5eace46376351f769ac689519a8ff486c18fe62`）或 Vite/Vue/Electron 默认占位图；必须使用代表本插件的原创 PNG（推荐 256×256 RGBA）。
- `preload`：相对于 `plugin.json` 的预加载脚本路径（`"preload.js"`）。
- `pluginSetting`：可选，`single`（默认 `true`）、`height`（默认 `544`，可由 `utools.setExpandHeight()` 动态调整）。
- `development`：若调试期配置了 `development.main`，生产构建（`vite.config.mjs`）会自动剥离 `dist/plugin.json` 中的 `development` 字段。

### 2.2 `features` 与 `cmds` 规范

- `features` 至少包含 1 个有效功能，且至少包含 1 条功能指令；每个 `feature` 保持独立职责与唯一 `code`。
- **功能指令（字符串）**：
  - 每个 `feature` 最多配置 5 个功能指令（超出部分会被 uTools 忽略）。
  - 长度 1~80 字符（推荐 ≤ 20 字符），禁止控制字符、操作系统保留字符（`\ / : * ? " < > |`）以及纯 Emoji/空白。
  - 中文指令无需手动配拼音或首字母，uTools 自动支持拼音/首字母检索。
- **匹配指令（对象）**：支持 `regex`、`over`、`img`、`files`、`window` 五类：
  - `regex`：**禁止**使用可匹配任意内容的宽泛正则（如 `/\.*/`、`/(.)+/`、`/[\\s\\S]*/`），会被 uTools 忽略且审核不通过；注意 JSON 中的反斜杠需双重转义。
  - `over`：需合理设置 `minLength` / `maxLength`（`maxLength` 上限按需节制），必要时配 `exclude`。
  - `files`：`extensions` 与 `match` 最多二选一，指定 `fileType`（`"file"` 或 `"directory"`）和合理的 `maxLength`。
  - `window`：`match.app` 为必填应用名数组，`match.title` 为可选正则。
- **一致性原则**：`features` 与可选 `tools`（需与 `utools.registerTool()` 名称和 `inputSchema` 一致）的声明必须与实际代码实现严格一致，不得声明未实现能力。

---

## 3. Preload 架构与安全边界规范

### 3.1 审核红线（绝对禁止）

1. **明文可读**：`preload.js` 及其 `require()` 的所有本地模块（如 `shared/*.cjs`）**严禁编译、打包、单行压缩或混淆**（包括 `_0x` 混淆、字符串整体编码、bytenode `.jsc` 等）。必须保持源码逐行可读、结构清晰。
2. **原生二进制禁止**：发行包中**严禁包含无法核对安全性的原生二进制**（`.exe`、`.dll`、`.so`、`.dylib`、`.node`，含 `node_modules/*/prebuilds/**`）。
3. **第三方依赖完整性**：若 `preload.js` 引入第三方 npm 包，需在同级维护 `"type": "commonjs"` 的依赖并随包完整提交 `node_modules`（PiDeck 当前 `preload.js` 与 `shared/*.cjs` 仅依赖 Node.js 内置模块，零外部 npm 运行时依赖）。
4. **禁止过宽能力暴露**：严禁将 `fs`、`child_process`、`os` 或通用的“任意路径读写 / 任意命令执行 / 任意 URL 请求 / 页面可自行写入白名单”方法直接挂到 `window`。

### 3.2 职责收敛与接口契约

- `preload.js` 遵循 CommonJS 规范，**只负责**三件事：
  1. 早期生命周期监听（如 `onPluginEnter` 事件排队防丢失）。
  2. 将业务逻辑模块（`shared/*.cjs`）封装为**单一命名空间** `window.piBridge` 暴露给渲染层（最小暴露原则，避免污染 `window`）。
  3. 对跨进程入参执行白名单与边界校验。
- 非必要业务逻辑（如缓存策略、配置文件读写、图片落盘清理、路径/URL 校验）沉淀到 `shared/local-store.cjs` 等独立模块，保持 `preload.js` 精简可读。
- **降级桥与 dev 桥对齐**：`preload.js` 的 `!core` 降级分支与 `src/dev-bridge.js` 暴露的 `window.piBridge` 方法签名和返回值结构必须与正常分支完全一致，避免渲染层取到 `undefined` 报错。

### 3.3 PiDeck 安全守卫红线

1. **外链打开（`openExternal`）**：
   - 前端（`usePiEnv.js`、`dev-bridge.js`）与 `preload.js` 双端校验：必须通过 `new URL(url)` 解析，**仅放行 `http:` 与 `https:` 协议**，拒绝 `file:`、`javascript:`、`cmd:`、`ms-msdt:` 等其它协议。
   - `preload.js` 中**仅调用 `utools.shellOpenExternal(safeUrl)`** 并用 `Promise.resolve(...).catch(() => {})` 兜底异步异常，禁止回退到 `shellOpenPath`；前端被拒后禁止再回退 `window.open`。
2. **本地路径定位/打开（`openPath`）**：
   - 渲染层**绝对不能**直接或间接写入允许打开的白名单根目录（严禁在 `run()` / `prewarmRpc()` 中记录渲染层传入的 `cwd`）。`preload.js` 仅信任 Node 侧固定目录及用户原生选择目录：`agentDir()`（`~/.pi/agent`）、`audit.dir()`（`getPluginLocalDataPath()/audit`）、默认工作区（`~/MyPiDeck`），以及通过原生系统对话框 `pickFolder()`（`utools.showOpenDialog`）由用户亲自选取的有效工作区目录。
   - 使用 `shared/local-store.cjs` 的 `resolveSafeOpenTarget()` 对目标与根目录均做 `fs.realpathSync()` 解析（防 `..` 穿越、兄弟前缀碰撞如 `C:\foo` vs `C:\foobar` 以及符号链接逃逸）。
   - **文件夹**调用 `Promise.resolve(utools.shellOpenPath(res.path)).catch(() => {})`；**文件**仅调用 `utools.shellShowItemInFolder(res.path)`（绝不对文件调 `shellOpenPath`，杜绝诱导执行本地可执行文件）。
3. **运行时路径、目录白名单与审计边界**：
   - `setConfig` 仅允许修改 `engine` 等安全偏好，严禁接受渲染层传入的 `nodePath` / `piCliPath` 字符串；Node 与 pi CLI 覆盖路径只能通过原生对话框 `pickExecutable` 选取，并在 `preload.js` 内完成常规文件校验、Node `--version`（`^v\d+` 且 `≥ 22.19`）校验及 `@earendil-works/pi-coding-agent` 包目录校验，失败保留旧值。
   - `listFilesAsync`、`detectContextFiles`、`listSkillsAsync`、`run()`、`prewarmRpc()`、`getDefaults()` 在 `preload.js` 内限制只允许访问默认工作区（`~/MyPiDeck`）或经 `pickFolder` 登记并持久化到本机 `config.json` 的目录，**严禁信任可由渲染层写入的 `utools.dbStorage`**；`run()` 的 `opts.files` 仅放行 `images/` 临时图、已授权工作区内文件及经 `pickFiles()`/`onPluginEnter` 登记的文件。
   - `auditRecord` 仅在 `preload.js` 内部向 `runner.cjs` 注入，不向 `window.piBridge` 暴露；工作台会话删除（本地转录与 pi 会话文件）、清空图片缓存等数据操作的审计同样由 `preload.js` 按真实执行结果写入，渲染层只传会话标识，不得提供渲染层自报审计的接口；快速模式会话存于同步库，由渲染层按用户操作删除，不纳入本机审计；审计中的工具记录只存入参摘要（路径 / 命令 / 检索词，MCP 等未知工具仅保留白名单定位字段）与结果长度，不存文件内容。`writeLocal` 仅限 `pideck.drafts.v1` 与 `pideck.wb.migrated.v1`。
4. **凭证与参数安全**：
   - `shared/config.cjs` 仅向渲染层回传 `hasKey` / `keyKind`，绝不回传 `apiKey` 原文，并禁止在界面配置中保存 `!` 开头的命令型凭证。
   - `shared/pi-core.cjs` 拼装 CLI 参数时，选项值禁止以 `-` 开头，`sessionId` / `mcpServers` / `skillPaths` 做严格白名单校验，所有用户输入置于 `--` 之后。
5. **高风险工具最小默认权限与确认**：
   - 工作台不再有分组：默认会话权限为「只读」预设，`tool.trust` 默认为 `false`（默认传 `--no-approve`，不自动批准项目级 `.pi` 配置）。
   - 设置 → 工作台 → **默认配置** 开启 `edit`/`write`/`bash`/`powershell` 或 `trust` 时需两步确认并标红；会话首次触发含高风险权限（含 MCP 与「扩展」开关）的发送前，须在输入区上方弹出确认条让用户确认生效权限与工作区目录。
   - 工作台运行时必须通过 `--extension extensions/pideck-approval.js` 加载审批门；每个高风险工具调用提供「允许本次 / 本会话允许同类 / 本会话完全放行 / 拒绝」四档，**不提供跨会话的全局“总是允许”记忆**。审批是 UX 护栏，不是 OS 级沙箱。审批门覆盖 `edit` / `write` / `bash` / `powershell` 与 MCP 工具（`codemode` / `mcp__*`），`edit` / `write` 视为同类；`run()` / `prewarmRpc()` / `workbenchCommand()` 在需要审批的权限已开启而审批门扩展缺失时必须拒绝（fail-closed）。
   - 审批策略三档：`standard`（逐次审批，默认）、`auto-edit`（自动放行编辑/写入，命令仍需审批）、`yolo`（完全自主免审批）。切换到 `auto-edit` / `yolo` 以及会话级「可编辑 / 完整」权限预设必须经 UI 明确确认并标红；**preload 仅在检测到真实用户手势（`navigator.userActivation.isActive`）后为 `auto-edit` / `yolo` 发放本次插件进程内有效的票据，`run()` 与 `steer` / `follow_up` 无票据一律拒绝**；即使完全自主，每次工具调用与文件改动仍由 `runner.cjs` / `workspace-fs.cjs` 写入本机审计。
   - 自定义技能目录只能通过原生 `pickSkillDir()` 登记并写入本机 `config.json` 的 `approvedSkillDirs`，渲染层不得直接追加路径；移除只删登记项，不删磁盘文件。
6. **快速模式与工作台新增通道边界**：
   - `quick*` 只接受 `providerId` / 模型 / 消息；API Key 解析与 HTTP 请求全部在 Node 侧完成，消息结构与体积经 `shared/quick-api.cjs` 的 `sanitizeMessages()` 校验，`providerId` 只能命中本机 `quick.json`。快速模式不支持环境变量型（`$VAR`）/ 命令型（`!cmd`）凭证；更换 Base URL 的协议 / 域名 / 端口时必须重新填写 Key；生图结果的远程地址仅允许 https 公网主机或与供应商同源（协议 / 域名 / 端口均相同）。
   - `workbenchCommand` 仅允许白名单命令（`get_session_stats` / `compact` / `get_fork_messages` / `fork` / `clone` / `steer` / `follow_up` / `abort` / `set_session_name` / `get_state` / `get_tree` / `navigate_tree`），`sessionId` 必须匹配 `PI_SESSION_ID_RE`；**禁止提供 `bash` 等任意命令执行通道（uTools 审核 2.2）**：输入框首字符 `!` 触发的命令改为普通用户消息交给 pi 的 `bash` 工具执行，并由审批门逐次确认（不进入 preload 的 RPC 白名单）；`navigate_tree` 的节点参数只允许字符串/数字白名单字段；禁止渲染层注入任意进程 flags。
   - `wb*` 的会话 id 必须匹配 `s-[a-z0-9]{4,60}`，单会话写入上限 16 MB；`git*` 的 snapshot ref 只接受 7–64 位十六进制（兼容 SHA-1 / SHA-256 仓库），只提供快照与本轮 diff、不提供回滚；diff 涉及的路径必须经 `resolveWithin()` 落在已授权工作区内。
   - MCP 配置由 `shared/mcp-store.cjs` 直接读写 `~/.pi/agent/mcp.json` / `<cwd>/.pi/mcp.json`（名称、URL、命令与参数均校验，返回值隐去 env/headers）；`mcpListAsync` 只读取配置、不拉起进程，仅用户主动点击「测试连接」时 `mcpTestAsync` 执行固定的 `pi mcp list --json`（会实际启动已启用的服务器进程），不接受渲染层参数；stdio 的 `command` 仅允许已知启动器（npx / pnpm dlx / uvx / uv tool run / python / node / bun / bunx / deno / docker）且不得内联执行代码（`node -e` / `python -c` / `deno eval`）；该限制用于防止误配置，不是安全边界（启动器本身可运行任意包与镜像）。
   - 内置扩展（`extensions/*.js`）保持明文可读；Plan/Todo/Subagent 仅在工作台「默认配置」显式开启「扩展」时加载。
   - 工作区文件预览仅通过 `readWorkspaceFile(cwd, rel)` 读取已授权工作区内 ≤2 MB 的文本文件（>512 KB 仅返回前 512 KB 预览且 `editable:false`，>2 MB 拒绝；含 NUL 视为二进制并拒绝），不接受绝对路径；`revealWorkspacePath(cwd, rel)` 同样经 `resolveWithinRoot()` 的 realpath 校验，目录调用 `shellOpenPath`、文件仅调用 `shellShowItemInFolder`。本轮变更只统计快照之后的变化，快照前已存在的脏文件与未跟踪文件不得计入。
7. **工作区文件读写（`shared/workspace-fs.cjs`）与 Git Worktree 边界**：
   - 新增的文件树/编辑器/新建/重命名/删除/导入全部走 `shared/workspace-fs.cjs`，渲染层只传 `cwd` + 工作区相对路径；`cwd` 必须命中 `preload.js` 的已授权工作区白名单（默认工作区或 `pickFolder` / `pickFiles` 登记目录），禁止绝对路径入参。
   - 相对路径解析使用 `realpath` 包含校验并要求落在工作区根内，拒绝 `..` 穿越、跨盘符、符号链接逃逸，以及 `.git` / `GIT~1` 等保留段与 NTFS 冒号流；读文本 ≤2 MB（>512 KB 截断预览、>2 MB 拒绝）、读图 ≤4 MB 且禁 `.svg`；写入内容 ≤2 MB 且必须携带 `baseSha256`（不一致返回 `conflict`），保留原文件 BOM 与 CRLF/LF，同目录临时文件原子替换。
   - 删除优先 `utools.shellTrashItem` 移入系统回收站，不可用时才降级永久删除并由前端二次确认；禁止删除工作区根目录；导入单文件 ≤100 MB，冲突策略仅 `ask / replace / skip`；所有写、删、移、导入结果都由 `preload.js` 按真实结果写入本机审计（只记录相对路径、动作与字节数，不记录文件内容）。
   - Git Worktree 的 `list` 只读；`add` 的目标父目录必须先经原生 `pickFolder` 由用户选择并登记授权，再执行 `git worktree add`；`remove` 对脏 Worktree 先返回 `dirty` 由前端二次确认后才允许 `force`，并写入审计。`git*` 调用一律 `execFile` 数组参数，不拼接 shell。
   - `wbUiState*` / `wbNative*` 仅读写 `getPluginLocalDataPath()/workbench` 下的 ui-state 与已授权工作区对应的 pi 原生 `.jsonl`；会话 id 与项目 key 做路径段清洗，禁止 `..` 与路径分隔符；对话正文只读，UI 状态绝不写回 `.jsonl` 或 `utools.dbStorage`；不提供 sidecar 旁路文件（每轮 diff 运行期计算，元数据存 ui-state）。

---

## 4. 数据存储分级与同步规范（核心红线）

依据 `references/development/storage.md` 与审核规范，不同生命周期的数据**必须**严格分级存放：

| 数据类别 | 存储机制 / API | 生命周期 | 账号云同步 | PiDeck 示例 |
| --- | --- | --- | --- | --- |
| **用户数据** | `utools.db` / `utools.dbStorage` | 长期 | **是** | 工作台默认配置（`pideck.wb.presets.v1`：权限预设/审批策略/扩展/附加提示词）、快速分组（`pideck.quickGroups.v1`）、用户偏好、快速会话索引与消息（`pideck.session.<id>` / `pideck.sessions.idx`） |
| **应用本地数据** | `utools.getPluginLocalDataPath()`（降级 `~/.pideck/`） | 长期（本机） | **否** | 工作台会话全文与索引（`workbench/`）、快速供应商配置与 Key（`quick.json`）、操作审计 JSONL（`audit/`）、本地引擎与路径覆盖配置（`config.json`）、高频草稿与迁移标记（`state.json`：`pideck.drafts.v1` / `pideck.wb.migrated.v1`）、粘贴/发送/生成图片（`images/`，30 天 / 200 MB 上限且随会话清理） |
| **临时 / 可重建缓存** | `utools.getPluginTempPath()`（降级 `os.tmpdir()` / 浏览器 `localStorage`） | 运行期 / 短期 | **否** | 模型列表缓存（`models`）、技能列表缓存（`skills`）、默认配置缓存（`defaults`）、终端登录/安装临时脚本 |
| **用户导出文件** | `utools.showSaveDialog()` / `utools.getPath('downloads')` | 用户管理 | **否** | 会话 Markdown 导出、操作记录导出、生成图片另存 |

### 强制规则

1. **严禁向 `utools.db` / `utools.dbStorage` 写入非用户数据**：禁止写入缓存、日志、高频草稿/临时标记、搜索索引、临时数据、Base64 大图片、操作记录或下载文件。
2. **IPC 序列化契约**：向 `utools.dbStorage.setItem` 写入时必须先 `JSON.stringify`，避免 Vue Reactive Proxy 经过 Electron IPC 克隆失败；读取时兼容旧对象与 JSON 字符串。
3. **单文档上限与拆分**：`utools.db` 单文档最大 **1 MB**，更新已有文档需携带最新 `_rev`；集合型数据（如快速历史会话）必须按单条分 key 存储并维护轻量索引（参考 `src/sessions.js`），快速会话写入前通过 `fitSessionBudget()` 控制在 850 KB 以内。工作台会话全文与索引存本机 `workbench/`（`shared/workbench-store.cjs`，16 MB/会话裁剪），**严禁再写入同步库**；v1.0.3 旧会话由 `sessions.js` 一次性迁移到本机目录，确认本地写入成功后才移除同步副本。
4. **本地与临时目录边界**：`getPluginLocalDataPath()` 在卸载后仍可能保留，需自行做版本兼容与空间清理；`getPluginTempPath()` 在插件退出或 uTools 退出时会被系统清理，不得存重要持久数据。

---

## 5. uTools 生命周期与常用原生 API 速查（v8）

### 5.1 生命周期与防丢事件

- **`utools.onPluginReady(cb)`**：插件首次加载完成时触发（支持返回 Promise，Runtime 会等待其完成再进入插件）。
- **`utools.onPluginEnter(action)`**：每次进入插件触发，参数 `{ code, type, payload, from, option }`。
  - **关键约定**：由于 Vue 挂载晚于 `preload.js` 执行，`preload.js` 必须在顶层尽早注册 `onPluginEnter`，将事件推入 `window.__pideckEnterQueue` 并派发 `pideck:enter`，渲染层 `onMounted` 后补放队列。
  - 区分 `action.type`：`type === 'text'` 时 `payload` 是触发词本身（如 `"pi"`）；仅 `over` / `regex` 时 `payload` 是用户选中/输入的文本；`img` 为 Base64 Data URL；`files` 为 `MatchFile[]`。
- **`utools.onPluginOut(isKill)`**：插件隐藏到后台（`isKill === false`）或彻底退出进程（`isKill === true`）时触发。`isKill === false` 时立即保存草稿，保留空闲常驻 RPC 进程交由 5 分钟 `IDLE_TTL` 自动回收；`isKill === true` 时须强制取消运行中任务并停止所有常驻 RPC 子进程，避免遗留孤儿进程。
- **`utools.onPluginDetach()`**：用户分离插件为独立窗口时触发。
- **`utools.onDbPull(docs)`**：云同步数据拉取到本机时触发。

### 5.2 常用系统、窗口与扩展能力

- **窗口控制**：`getWindowType()`、`hideMainWindow()`、`showMainWindow()`、`setExpandHeight(height)`、`setSubInput(...)`、`outPlugin(isKill)`、`createBrowserWindow(...)`（仅独立面板/悬浮窗等特殊场景使用，常规界面留在主 `BrowserView`）。
- **系统与对话框**：`showOpenDialog()`、`showSaveDialog()`、`showNotification()`、`getPath(name)`、`getPluginLocalDataPath()`、`getPluginTempPath()`、`isDarkColors()`、`isWindows()`/`isMacOS()`/`isLinux()`、`getNativeId()`、`getUser()`。
- **剪贴板合规**：仅允许在**用户主动触发动作**（如粘贴事件、点击按钮）时读取剪贴板或调用 `getCopiedFiles()` / `copyText()`；**严禁后台定时器持续监听或轮询剪贴板**。
- **v8 生态能力**（按需查阅对应 `references/api-reference/*.md`）：动态功能（`setFeature`）、定时任务（`requestSchedule` + `onScheduleTrigger`）、搜索框推送（`onMainPush`）、`utools.ai` / `registerTool`、`utools.ubrowser`、`utools.sharp`、`utools.runFFmpeg`。

---

## 6. 前端工程、构建兼容与 Dev 调试规范

1. **禁止远程代码与动态执行**：严禁在 HTML 中引入外部 `<script src="https://...">`、动态 `import(externalUrl)`、以及使用 `eval()` / `new Function()` 执行不可信或远程代码；静态资源全部打包进 `dist/` 本地加载。
2. **`file://` 与 CSP 兼容（`vite.config.mjs`）**：
   - `base: './'`，`cssCodeSplit: false`，`rolldownOptions.output.format: 'iife'`，`modulePreload: false`。
   - 构建后钩子必须：剥离 `<script>` 的 `type="module"`/`crossorigin` 并移至 `</body>` 前（外链保持，不内联以通过 CSP `script-src 'self'`）；剥离 CSS `<link>` 的 `crossorigin`；复制 `shared/*.cjs` 到 `dist/shared/`；剥离 `dist/plugin.json` 的 `development` 段。
3. **首屏性能与渲染安全**：
   - 首屏输入层（T0）仅做同步必要状态初始化，目标 `<100ms` 可输入；模型/技能/环境诊断/默认配置在挂载后异步刷新。
   - 长消息列表分页挂载（`PAGE_SIZE = 60`）。
   - Markdown 渲染（`src/format.js`）先转义 `& < >` 再生成标签，链接仅匹配 `https?://` 且禁止属性注入。
4. **Dev 预览环境安全**：`dev-server-plugin.mjs` 仅在 `apply: 'serve'` 生效，且必须校验 `Origin` 与 `Host` 仅允许 `localhost` / `127.0.0.1` / `[::1]`。

---

## 7. 测试与提审自检流程

### 7.1 本地验证命令

```bash
npm test       # Vitest 单元测试（须 100% 通过）
npm run build  # 构建生产包 dist/（须无报错）
```

### 7.2 提交审核前自检清单（对应 `utools-plugin-selfcheck`）

每次发布新版本前，必须以 **`dist/` 目录**（而非源码根目录）为对象完成以下逐项核验：

- [ ] **图标原创性**：`dist/logo.png` 为原创设计，SHA-256 ≠ `c4a8ac6e06310f40e2512d44f5eace46376351f769ac689519a8ff486c18fe62`，非框架默认图。
- [ ] **同步库纯净度**：检索 `dist/` 中 `utools.db` / `utools.dbStorage` 调用，确认仅存快速分组/快速会话/工作台默认配置/偏好等用户数据，**无**缓存、日志、临时数据或大二进制；不得再出现旧工作台分组键（`pideck.groups.v1`）的读写。
- [ ] **Preload 明文与最小暴露**：`dist/preload.js` 与 `dist/shared/*.cjs` 均未压缩/混淆，无 `.jsc`；未向 `window` 暴露 `fs`/`child_process` 或任意路径/命令/URL 通道。
- [ ] **安全边界**：`openExternal` 仅放行 `http:`/`https:` 且仅调 `shellOpenExternal`；`openPath` 经白名单根目录 + `realpathSync` 校验且文件仅调 `shellShowItemInFolder`；高风险工具权限默认关闭且有显式确认。
- [ ] **无远程脚本与剪贴板轮询**：`dist/index.html` 与 `dist/assets/*.js` 无远程 `<script>`、`eval`/`new Function` 或后台剪贴板轮询。
- [ ] **产物洁净度**：`dist/` 中无 `.git`、`.vscode`、`.idea`、`.agents`、`tests/`、`*.map`、`.exe`/`.dll`/`.so`/`.dylib`/`.node` 等残留或未核验二进制，`dist/plugin.json` 不含 `development` 字段且 `main` 指向本地 `index.html`。
- [ ] **描述与能力一致**：`plugin.json`、`README.md` 与商店介绍/截图与插件实际功能一致，无未实现声明或夸大描述。
