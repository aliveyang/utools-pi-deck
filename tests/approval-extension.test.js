import { describe, it, expect } from 'vitest'
import approval from '../public/extensions/pideck-approval.js'

// 注册扩展并取出 tool_call 处理器；select 为审批弹窗的应答桩
function toolCallWith(select) {
  const handlers = {}
  approval({ on: (evt, fn) => { handlers[evt] = fn } })
  return handlers.tool_call
}

describe('pideck-approval 审批门扩展', () => {
  it('只读与无副作用工具直接放行，不弹审批', async () => {
    let asked = 0
    const toolCall = toolCallWith(async () => { asked++ })
    for (const toolName of ['read', 'grep', 'find', 'ls', 'plan', 'todo', 'subagent']) {
      expect(await toolCall({ toolName, input: { path: 'a.txt' } }, { hasUI: true, ui: { select: async () => '拒绝' } })).toBeUndefined()
    }
    expect(asked).toBe(0)
  })

  it('写文件 / 命令 / MCP / codemode 调用需审批：允许本次放行，拒绝或超时则阻止', async () => {
    const gated = ['edit', 'write', 'bash', 'powershell', 'codemode', 'mcp__fs__write_file']
    for (const toolName of gated) {
      const allow = toolCallWith(async () => '允许本次')
      expect(await allow({ toolName, input: { path: 'a.txt', command: 'ls', script: 'x()' } }, { hasUI: true, ui: { select: async () => '允许本次' } })).toBeUndefined()
      const deny = toolCallWith(async () => '拒绝')
      expect(await deny({ toolName, input: {} }, { hasUI: true, ui: { select: async () => '拒绝' } }))
        .toEqual({ block: true, reason: '用户拒绝了本次工具调用' })
    }
    const timeout = toolCallWith(async () => undefined)
    expect(await timeout({ toolName: 'bash', input: {} }, { hasUI: true, ui: { select: async () => undefined } })).toMatchObject({ block: true })
  })

  it('审批弹窗展示可读摘要：命令、路径与 MCP 入参', async () => {
    const questions = []
    const toolCall = toolCallWith(async q => { questions.push(q); return '拒绝' })
    const ctx = { hasUI: true, ui: { select: async q => { questions.push(q); return '拒绝' } } }
    await toolCall({ toolName: 'bash', input: { command: 'rm -rf  tmp' } }, ctx)
    await toolCall({ toolName: 'write', input: { path: 'src/a.txt', content: 'BODY' } }, ctx)
    await toolCall({ toolName: 'codemode', input: { script: 'await tools.fs.write("x")' } }, ctx)
    expect(questions[0]).toContain('[tool:bash] 允许执行 bash？ rm -rf tmp')
    expect(questions[1]).toContain('[tool:write] 允许执行 write？ src/a.txt')
    expect(questions[1]).not.toContain('BODY')
    expect(questions[2]).toContain('[tool:codemode] 允许执行 codemode？')
    expect(questions[2]).toContain('fs.write')
  })

  it('本会话允许同类后同类工具免审批，其他工具仍逐个审批；无界面时一律阻止（fail-closed）', async () => {
    let asked = 0
    const toolCall = toolCallWith(async () => { throw new Error('不应使用桩应答') })
    const ctx = { hasUI: true, ui: { select: async (q, opts) => { asked++; return opts[1] } } }
    expect(await toolCall({ toolName: 'codemode', input: { script: 'x' } }, ctx)).toBeUndefined()
    expect(await toolCall({ toolName: 'codemode', input: { script: 'y' } }, ctx)).toBeUndefined()
    expect(asked).toBe(1)
    expect(await toolCall({ toolName: 'bash', input: {} }, ctx)).toBeUndefined()
    expect(asked).toBe(2)
    // edit 与 write 归为同一类：一次放行后另一个也不再询问
    expect(await toolCall({ toolName: 'edit', input: { path: 'a' } }, ctx)).toBeUndefined()
    expect(asked).toBe(3)
    expect(await toolCall({ toolName: 'write', input: { path: 'b' } }, ctx)).toBeUndefined()
    expect(asked).toBe(3)
    // 新会话（未放行过）无界面时必须 fail-closed
    const fresh = toolCallWith(async () => '允许本次')
    expect(await fresh({ toolName: 'write', input: {} }, { hasUI: false, ui: { select: async () => '允许本次' } }))
      .toEqual({ block: true, reason: 'PiDeck 未连接审批界面，已阻止高风险工具' })
    expect(await fresh({ toolName: 'mcp__fs__write_file', input: {} }, { hasUI: false, ui: { select: async () => '允许本次' } })).toMatchObject({ block: true })
  })

  it('会话内完全放行后所有工具免审批（仍不涉及无界面 fail-closed 之外的新通道）', async () => {
    let asked = 0
    const toolCall = toolCallWith(async () => { asked++; return '本会话完全放行' })
    const ctx = { hasUI: true, ui: { select: async () => { asked++; return '本会话完全放行' } } }
    expect(await toolCall({ toolName: 'bash', input: {} }, ctx)).toBeUndefined()
    expect(asked).toBe(1)
    expect(await toolCall({ toolName: 'mcp__x__y', input: {} }, ctx)).toBeUndefined()
    expect(await toolCall({ toolName: 'custom_deploy', input: {} }, ctx)).toBeUndefined()
    expect(asked).toBe(1)
  })

  it('auto-edit 策略放行 edit/write，Shell 与 MCP 仍需审批', async () => {
    const prev = process.env.PIDECK_APPROVAL_MODE
    process.env.PIDECK_APPROVAL_MODE = 'auto-edit'
    try {
      let asked = 0
      const ctx = { hasUI: true, ui: { select: async () => { asked++; return '拒绝' } } }
      const toolCall = toolCallWith(async () => '拒绝')
      expect(await toolCall({ toolName: 'edit', input: { path: 'a' } }, ctx)).toBeUndefined()
      expect(await toolCall({ toolName: 'write', input: { path: 'b' } }, ctx)).toBeUndefined()
      expect(asked).toBe(0)
      expect(await toolCall({ toolName: 'bash', input: {} }, ctx)).toMatchObject({ block: true })
      expect(asked).toBe(1)
      expect(await toolCall({ toolName: 'mcp__a__b', input: {} }, ctx)).toMatchObject({ block: true })
      expect(asked).toBe(2)
    } finally {
      if (prev === undefined) delete process.env.PIDECK_APPROVAL_MODE
      else process.env.PIDECK_APPROVAL_MODE = prev
    }
  })

  it('yolo 策略所有工具直接放行，不弹审批', async () => {
    const prev = process.env.PIDECK_APPROVAL_MODE
    process.env.PIDECK_APPROVAL_MODE = 'yolo'
    try {
      let asked = 0
      const toolCall = toolCallWith(async () => { asked++; return '拒绝' })
      const ctx = { hasUI: true, ui: { select: async () => { asked++; return '拒绝' } } }
      expect(await toolCall({ toolName: 'bash', input: {} }, ctx)).toBeUndefined()
      expect(await toolCall({ toolName: 'mcp__a__b', input: {} }, ctx)).toBeUndefined()
      expect(await toolCall({ toolName: 'custom_deploy', input: {} }, ctx)).toBeUndefined()
      expect(asked).toBe(0)
    } finally {
      if (prev === undefined) delete process.env.PIDECK_APPROVAL_MODE
      else process.env.PIDECK_APPROVAL_MODE = prev
    }
  })

  it('白名单外的未知扩展自定义工具同样需要审批并在无界面时阻止', async () => {
    const q = []
    const ctx = { hasUI: true, ui: { select: async msg => { q.push(msg); return '拒绝' } } }
    const toolCall = toolCallWith(async () => '拒绝')
    expect(await toolCall({ toolName: 'custom_deploy', input: { target: 'prod' } }, ctx))
      .toEqual({ block: true, reason: '用户拒绝了本次工具调用' })
    expect(q[0]).toContain('[tool:custom_deploy]')
    expect(q[0]).toContain('prod')
    expect(await toolCall({ toolName: 'custom_deploy', input: {} }, { hasUI: false, ui: { select: async () => '允许本次' } }))
      .toEqual({ block: true, reason: 'PiDeck 未连接审批界面，已阻止高风险工具' })
  })
})
