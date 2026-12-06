import { describe, it, expect } from 'vitest'
import {
  isRiskyTool, hasExecRisk, hasExtraToolset, riskKeysOf, activeRiskSummary,
  editRiskReasons, hasAdvancedOptions, toolSummary, fmtSize, sendKeyLabel,
  DEFAULT_WORKSPACE_DISPLAY, parseApprovalTitle, displayCwdText,
} from '../src/constants.js'

describe('constants 共享纯函数', () => {
  it('审批标题解析工具标记并从展示文案移除', () => {
    expect(parseApprovalTitle('[tool:bash] 允许执行 bash？ rm -rf tmp'))
      .toEqual({ tool: 'bash', title: '允许执行 bash？ rm -rf tmp' })
    expect(parseApprovalTitle('[tool:mcp__fs__write_file] 允许执行 write？ x'))
      .toEqual({ tool: 'mcp__fs__write_file', title: '允许执行 write？ x' })
    expect(parseApprovalTitle('普通确认')).toEqual({ tool: '', title: '普通确认' })
    expect(parseApprovalTitle('')).toEqual({ tool: '', title: '' })
  })

  it('默认工作区展示不依赖 home 绝对路径', () => {
    expect(DEFAULT_WORKSPACE_DISPLAY).toBe('~/MyPiDeck')
    expect(displayCwdText('')).toBe('~/MyPiDeck')
    expect(displayCwdText('   ')).toBe('~/MyPiDeck')
    expect(displayCwdText('C:\\work')).toBe('C:\\work')
  })

  it('启用 MCP 或扩展视为高风险：触发首次发送确认条并在文案中说明', () => {
    expect(isRiskyTool({ list: ['read'], mcp: 'all' })).toBe(true)
    expect(isRiskyTool({ list: [], mcp: 'servers', mcpServers: 'github' })).toBe(true)
    expect(isRiskyTool({ list: ['read'], ext: true })).toBe(true)
    // 未填 server 名的「指定 MCP」按关闭处理
    expect(isRiskyTool({ list: [], mcp: 'servers', mcpServers: '  ' })).toBe(false)
    expect(isRiskyTool({ list: ['read'], mcp: 'off', ext: false })).toBe(false)
    expect(hasExtraToolset({ list: ['read'], mcp: 'all', ext: false })).toBe(true)
    expect(activeRiskSummary({ list: ['read'], mcp: 'all', ext: true })).toBe('启用全部 MCP 工具、加载内置扩展（含 Subagent）')
    expect(activeRiskSummary({ list: ['read'], mcp: 'servers', mcpServers: 'github, fs' })).toBe('启用指定 MCP（github, fs）')
  })

  it('正确识别风险工具与执行权限', () => {
    expect(isRiskyTool({ list: ['read', 'grep'] })).toBe(false)
    expect(isRiskyTool({ list: ['read', 'edit'] })).toBe(true)
    expect(isRiskyTool({ list: [], trust: true })).toBe(true)
    expect(hasExecRisk({ list: ['edit'] })).toBe(false)
    expect(hasExecRisk({ list: ['bash'] })).toBe(true)
    expect([...riskKeysOf({ list: ['read', 'write', 'bash'], trust: true })]).toEqual(['write', 'bash', 'trust'])
  })

  it('activeRiskSummary 与 editRiskReasons 准确生成提示文案', () => {
    expect(activeRiskSummary({ list: ['edit', 'powershell'], trust: true }))
      .toBe('修改文件（edit/write）、执行命令（bash/powershell）、信任项目级 .pi 配置（--approve）')
    expect(editRiskReasons({ list: [] })).toEqual(['不暴露任何工具'])
    expect(editRiskReasons({ list: [], mcp: 'all' })).toEqual(['MCP 全部（不受白名单约束）'])
  })

  it('hasAdvancedOptions 与 toolSummary 准确判断', () => {
    expect(hasAdvancedOptions({ list: ['read'], mcp: 'off', skills: 'all', ext: false, context: false, templates: false, trust: false })).toBe(false)
    expect(hasAdvancedOptions({ list: ['read'], mcp: 'all' })).toBe(true)
    expect(toolSummary({ list: ['read'], mcp: 'off', skills: 'off' })).toBe('read · MCP 关 · 技能关')
    expect(fmtSize(512)).toBe('512B')
    expect(fmtSize(2048)).toBe('2.0KB')
  })

  it('sendKeyLabel 统一 Enter / Ctrl+Enter / ⌘+Enter', () => {
    expect(sendKeyLabel('enter', false)).toBe('Enter')
    expect(sendKeyLabel('enter', true)).toBe('Enter')
    expect(sendKeyLabel('ctrl', false)).toBe('Ctrl+Enter')
    expect(sendKeyLabel('ctrl', true)).toBe('⌘+Enter')
  })
})
