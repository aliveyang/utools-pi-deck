// 分组配置持久化
import { read, write, readLocal, writeLocal, savePrefsPatch } from './storage.js'
import { TRANSLATE_PROMPT } from './constants.js'

const KEY = 'pideck.groups.v1'
const DRAFT_KEY = 'pideck.drafts.v1'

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

export const DEFAULT_GROUPS = [
  {
    id: 'chat', kind: 'chat', name: '对话',
    prompt: '', model: '', thinking: '', cwd: '', targetLang: '',
    tool: makeTool('text'),
  },
  {
    id: 'translate', kind: 'translate', name: '翻译',
    prompt: TRANSLATE_PROMPT,
    model: '', thinking: 'off', cwd: '', targetLang: '中英互译',
    tool: makeTool('text'),
  },
  {
    id: 'agent', kind: 'agent', name: '智能体',
    prompt: '', model: '', thinking: '', cwd: '', targetLang: '',
    tool: makeTool('read'),
  },
]

export function normalizeGroup(g) {
  const src = g && typeof g === 'object' ? g : {}
  const id = src.id || ('g-' + Date.now().toString(36))
  const kind = src.kind || (id === 'chat' ? 'chat' : id === 'translate' ? 'translate' : id === 'agent' ? 'agent' : 'custom')
  const rawTool = src.tool && Array.isArray(src.tool.list) ? src.tool : makeTool(kind === 'agent' ? 'read' : 'text')
  return {
    id,
    kind,
    name: src.name || '未命名分组',
    prompt: src.prompt || '',
    model: src.model || '',
    thinking: src.thinking || '',
    cwd: src.cwd || '',
    targetLang: src.targetLang || '',
    // 项目分组只存在于本机内存：cwd 为绝对路径，绝不写回同步库
    localOnly: !!src.localOnly,
    tool: {
      list: rawTool.list.filter(n => TOOL_NAMES.includes(n)),
      mcp: rawTool.mcp === 'all' || rawTool.mcp === 'servers' ? rawTool.mcp : 'off',
      mcpServers: typeof rawTool.mcpServers === 'string' ? rawTool.mcpServers : '',
      ext: !!rawTool.ext,
      skills: rawTool.skills === 'all' || rawTool.skills === 'some' ? rawTool.skills : 'off',
      skillNames: Array.isArray(rawTool.skillNames) ? rawTool.skillNames.filter(Boolean) : [],
      context: !!rawTool.context,
      templates: !!rawTool.templates,
      trust: !!rawTool.trust,
    },
  }
}

export function loadGroups() {
  const groups = read(KEY, null)
  if (Array.isArray(groups) && groups.length) {
    return groups.map(normalizeGroup)
  }
  const defaults = DEFAULT_GROUPS.map(g => normalizeGroup(g))
  write(KEY, defaults)
  return defaults
}

export function saveGroups(groups) {
  // 项目分组携带本机绝对路径 cwd，只存在内存；旧分组/预设才写入同步库
  const persistable = (groups || []).filter(g => g && !g.localOnly)
  write(KEY, persistable.map(normalizeGroup))
}

export function saveActiveId(id) {
  savePrefsPatch({ activeId: id || 'chat' })
}

export function loadDrafts() {
  const d = readLocal(DRAFT_KEY, {})
  return (d && typeof d === 'object') ? d : {}
}

export function saveDrafts(drafts) {
  writeLocal(DRAFT_KEY, drafts)
}

export function newGroup() {
  return {
    id: 'g-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    kind: 'custom',
    name: '新分组',
    prompt: '',
    model: '',
    thinking: '',
    cwd: '',
    targetLang: '',
    tool: makeTool('read'),
  }
}
