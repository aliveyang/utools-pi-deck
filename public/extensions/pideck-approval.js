/**
 * PiDeck 审批门（内置扩展）
 * 在写文件 / 执行命令 / 调用 MCP 工具前通过 RPC 扩展 UI 询问用户：允许本次 / 允许本会话 / 拒绝。
 * 仅作为 UX 护栏，不是 OS 级沙箱；扩展本身仍拥有当前用户权限。
 */
const RISKY_TOOLS = new Set(['edit', 'write', 'bash', 'powershell'])
// pi 默认以 codemode 暴露 MCP 工具（经 codemode 工具调用）；exposure 为 direct 时工具名为 mcp__<server>__<tool>
const isMcpTool = name => name === 'codemode' || /^mcp__.+__.+$/.test(name)
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

function summarize(event) {
  const input = (event && event.input && typeof event.input === 'object') ? event.input : {}
  if (event.toolName === 'bash' || event.toolName === 'powershell') {
    return String(input.command || input.script || '').replace(/\s+/g, ' ').slice(0, 180)
  }
  if (isMcpTool(event.toolName)) {
    // MCP / codemode 调用没有统一入参：给出单行入参摘要
    try { return JSON.stringify(input).replace(/\s+/g, ' ').slice(0, 180) } catch (_) { return '' }
  }
  const p = input.path || input.filePath || input.file_path || input.file || ''
  return String(p).slice(0, 180)
}

export default function (pi) {
  const allowed = new Set()

  // 本会话内放行过的工具；进程/会话结束后自动失效
  pi.on('session_start', () => { allowed.clear() })

  pi.on('tool_call', async (event, ctx) => {
    if (!RISKY_TOOLS.has(event.toolName) && !isMcpTool(event.toolName)) return undefined
    if (allowed.has(event.toolName)) return undefined
    if (!ctx.hasUI) {
      return { block: true, reason: 'PiDeck 未连接审批界面，已阻止高风险工具' }
    }
    const summary = summarize(event)
    // 稳定的工具标记：PiDeck 渲染层会解析并从展示文案中移除，同时写入本地审计
    const toolTag = String(event.toolName || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80)
    const marker = toolTag ? `[tool:${toolTag}] ` : ''
    const question = marker + (summary ? `允许执行 ${event.toolName}？ ${summary}` : `允许执行 ${event.toolName}？`)
    let choice
    try {
      choice = await ctx.ui.select(question, ['允许本次', '允许本会话', '拒绝'], { timeout: APPROVAL_TIMEOUT_MS })
    } catch (_) {
      return { block: true, reason: '审批界面异常，已阻止本次调用' }
    }
    if (choice === '允许本会话') {
      allowed.add(event.toolName)
      return undefined
    }
    if (choice === '允许本次') return undefined
    if (choice === undefined) return { block: true, reason: '审批超时，已阻止本次调用' }
    return { block: true, reason: '用户拒绝了本次工具调用' }
  })
}
