/**
 * PiDeck 审批门（内置扩展）
 * 默认采用只读工具白名单（read/grep/find/ls/plan/todo/subagent 免审批），
 * 其余工具（写文件 / 执行命令 / MCP / 第三方扩展工具）在调用前通过 RPC 扩展 UI 询问用户。
 *
 * 审批策略由 PiDeck 主进程通过 PIDECK_APPROVAL_MODE 注入（切换策略会重建进程）：
 * - standard（默认）：所有非白名单工具触发审批门
 * - auto-edit：edit/write 免审批，Shell / MCP / 其它扩展工具仍触发
 * - yolo：本会话完全自主，所有工具直接放行（用户显式开启；执行仍写入本机审计）
 *
 * 仅作为 UX 护栏，不是 OS 级沙箱；扩展本身仍拥有当前用户权限。
 */
const SAFE_TOOLS = new Set(['read', 'grep', 'find', 'ls', 'plan', 'todo', 'subagent'])
const EDIT_TOOLS = new Set(['edit', 'write'])
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

function approvalMode() {
  const raw = String((typeof process !== 'undefined' && process.env && process.env.PIDECK_APPROVAL_MODE) || 'standard')
  return raw === 'auto-edit' || raw === 'yolo' ? raw : 'standard'
}

function summarize(event) {
  const input = (event && event.input && typeof event.input === 'object') ? event.input : {}
  if (event.toolName === 'bash' || event.toolName === 'powershell') {
    return String(input.command || input.script || '').replace(/\s+/g, ' ').slice(0, 180)
  }
  if (EDIT_TOOLS.has(event.toolName)) {
    const p = input.path || input.filePath || input.file_path || input.file || ''
    return String(p).slice(0, 180)
  }
  // MCP / codemode / 其他扩展工具没有统一入参：给出单行入参摘要
  try { return JSON.stringify(input).replace(/\s+/g, ' ').slice(0, 180) } catch (_) { return '' }
}

export default function (pi) {
  const allowed = new Set()

  // 本会话内放行过的工具；进程/会话结束后自动失效
  pi.on('session_start', () => { allowed.clear() })

  pi.on('tool_call', async (event, ctx) => {
    const mode = approvalMode()
    if (mode === 'yolo') return undefined
    if (SAFE_TOOLS.has(event.toolName)) return undefined
    if (allowed.has('*') || allowed.has(event.toolName)) return undefined
    if (mode === 'auto-edit' && EDIT_TOOLS.has(event.toolName)) return undefined
    if (!ctx.hasUI) {
      return { block: true, reason: 'PiDeck 未连接审批界面，已阻止高风险工具' }
    }
    const summary = summarize(event)
    // 稳定的工具标记：PiDeck 渲染层会解析并从展示文案中移除，同时写入本地审计
    const toolTag = String(event.toolName || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80)
    const marker = toolTag ? `[tool:${toolTag}] ` : ''
    const question = marker + (summary ? `允许执行 ${event.toolName}？ ${summary}` : `允许执行 ${event.toolName}？`)
    const sameClass = EDIT_TOOLS.has(event.toolName) ? '本会话允许编辑类' : '本会话允许同类'
    let choice
    try {
      choice = await ctx.ui.select(question, ['允许本次', sameClass, '本会话完全放行', '拒绝'], { timeout: APPROVAL_TIMEOUT_MS })
    } catch (_) {
      return { block: true, reason: '审批界面异常，已阻止本次调用' }
    }
    if (choice === '本会话完全放行') {
      allowed.add('*')
      return undefined
    }
    if (choice === sameClass) {
      if (EDIT_TOOLS.has(event.toolName)) { allowed.add('edit'); allowed.add('write') }
      else allowed.add(event.toolName)
      return undefined
    }
    if (choice === '允许本次') return undefined
    if (choice === undefined) return { block: true, reason: '审批超时，已阻止本次调用' }
    return { block: true, reason: '用户拒绝了本次工具调用' }
  })
}
