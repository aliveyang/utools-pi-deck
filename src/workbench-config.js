// 工作台全局默认配置（pideck.wb.presets.v1）与新会话继承逻辑
import { read, write } from './storage.js'
import { makeTool } from './workbench-presets.js'

const DEFAULTS_KEY = 'pideck.wb.presets.v1'
const LAST_CHOICE_KEY = 'pideck.wb.lastChoice.v1'

const PRESET_IDS = ['text', 'read', 'edit', 'full']
const APPROVAL_MODES = ['standard', 'auto-edit', 'yolo']
const SKILL_MODES = ['off', 'all', 'some']
const MCP_MODES = ['off', 'all', 'servers']
// approvalMode 不参与“最近一次选择”继承：审批策略只能由全局默认或会话内显式选择决定，
// 避免一次 yolo 选择被跨会话记忆成默认放行。
const CHOICE_KEYS = ['toolPreset', 'model', 'thinking', 'skills', 'mcp']

export const DEFAULT_WORKBENCH_DEFAULTS = {
  toolPreset: 'read',
  model: '',
  thinking: '',
  prompt: '',
  approvalMode: 'standard',
  skills: 'all',
  mcp: 'off',
  ext: false,
  context: false,
  templates: false,
  trust: false,
}

export function normalizeWorkbenchDefaults(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {}
  return {
    toolPreset: PRESET_IDS.includes(src.toolPreset) ? src.toolPreset : DEFAULT_WORKBENCH_DEFAULTS.toolPreset,
    model: typeof src.model === 'string' ? src.model : '',
    thinking: typeof src.thinking === 'string' ? src.thinking : '',
    prompt: typeof src.prompt === 'string' ? src.prompt : '',
    approvalMode: APPROVAL_MODES.includes(src.approvalMode) ? src.approvalMode : 'standard',
    skills: SKILL_MODES.includes(src.skills) ? src.skills : DEFAULT_WORKBENCH_DEFAULTS.skills,
    mcp: MCP_MODES.includes(src.mcp) ? src.mcp : DEFAULT_WORKBENCH_DEFAULTS.mcp,
    ext: !!src.ext,
    context: !!src.context,
    templates: !!src.templates,
    trust: !!src.trust,
  }
}

export function loadWorkbenchDefaults() {
  const raw = read(DEFAULTS_KEY, null)
  return normalizeWorkbenchDefaults(raw)
}

export function saveWorkbenchDefaults(patch) {
  const next = normalizeWorkbenchDefaults({ ...loadWorkbenchDefaults(), ...(patch || {}) })
  write(DEFAULTS_KEY, next)
  return next
}

export function loadLastChoice() {
  if (typeof localStorage === 'undefined') return {}
  try {
    const raw = localStorage.getItem(LAST_CHOICE_KEY)
    const obj = raw ? JSON.parse(raw) : null
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {}
  } catch (_) {
    return {}
  }
}

export function saveLastChoice(patch) {
  if (typeof localStorage === 'undefined' || !patch || typeof patch !== 'object') return
  const next = { ...loadLastChoice() }
  for (const k of CHOICE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue
    const v = patch[k]
    if (v === '' || v == null) delete next[k]
    else next[k] = v
  }
  try { localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify(next)) } catch (_) {}
}

export function buildWorkbenchTool(choice) {
  const src = (choice && typeof choice === 'object') ? choice : {}
  const preset = PRESET_IDS.includes(src.toolPreset) ? src.toolPreset : 'read'
  const base = makeTool(preset)
  return {
    ...base,
    mcp: MCP_MODES.includes(src.mcp) ? src.mcp : base.mcp,
    skills: SKILL_MODES.includes(src.skills) ? src.skills : base.skills,
    ext: src.ext === undefined ? base.ext : !!src.ext,
    context: src.context === undefined ? base.context : !!src.context,
    templates: src.templates === undefined ? base.templates : !!src.templates,
    trust: !!src.trust,
  }
}

// 新会话：最近一次显式选择 > 全局默认 > 只读预设
export function resolveNewSessionConfig(cwd) {
  const defaults = loadWorkbenchDefaults()
  const last = loadLastChoice()
  const choice = { ...defaults, ...last }
  const tool = buildWorkbenchTool(choice)
  const config = {
    cwd: cwd || '',
    tool,
    model: typeof choice.model === 'string' ? choice.model : '',
    thinking: typeof choice.thinking === 'string' ? choice.thinking : '',
    prompt: defaults.prompt || '',
  }
  const overrides = {}
  for (const k of CHOICE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(last, k) && last[k] !== '' && last[k] != null) overrides[k] = last[k]
  }
  return { config, overrides }
}
