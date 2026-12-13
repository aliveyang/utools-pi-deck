// 工作台工具权限预设（分组模型已移除，权限基座只剩四档预设 + 会话覆盖）

export const TOOL_NAMES = ['read', 'grep', 'find', 'ls', 'edit', 'write', 'bash', 'powershell']

const PRESET_DEFS = {
  text: { list: [], mcp: 'off', ext: false, skills: 'off', context: false, templates: false },
  read: { list: ['read', 'grep', 'find', 'ls'], mcp: 'off', ext: false, skills: 'all', context: false, templates: false },
  edit: { list: ['read', 'grep', 'find', 'ls', 'edit', 'write'], mcp: 'off', ext: false, skills: 'all', context: false, templates: false },
  full: {
    list: ['read', 'grep', 'find', 'ls', 'edit', 'write', 'bash', 'powershell'],
    mcp: 'all', ext: true, skills: 'all', context: true, templates: true,
  },
}

export function makeTool(id = 'read') {
  const def = PRESET_DEFS[id] || PRESET_DEFS.read
  return {
    ...def,
    list: def.list.slice(),
    mcpServers: '',
    skillNames: [],
    trust: false,
  }
}

export const TOOL_PRESETS = {
  text: makeTool('text'),
  read: makeTool('read'),
  edit: makeTool('edit'),
  full: makeTool('full'),
}

export const PRESET_LIST = [
  { id: 'text', label: '纯文本' },
  { id: 'read', label: '只读' },
  { id: 'edit', label: '可编辑' },
  { id: 'full', label: '完整' },
]

export const PRESET_LABEL = { text: '纯文本', read: '只读', edit: '可编辑', full: '完整', custom: '自定义' }

export function presetOf(tool) {
  const t = tool || TOOL_PRESETS.read
  for (const id of ['text', 'read', 'edit', 'full']) {
    const p = PRESET_DEFS[id]
    const sameList = p.list.length === (t.list || []).length && p.list.every(n => (t.list || []).includes(n))
    if (sameList &&
      p.mcp === (t.mcp || 'off') &&
      !!p.ext === !!t.ext &&
      p.skills === (t.skills || 'off') &&
      !!p.context === !!t.context &&
      !!p.templates === !!t.templates &&
      !t.trust) return id
  }
  return 'custom'
}
