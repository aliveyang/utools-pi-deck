// 工作区路径归一化与项目键（分组移除后，项目以 cwd 为唯一归属）
export const DEFAULT_PROJECT_KEY = '@default'

export function normCwd(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function projectKeyOf(cwd) {
  return normCwd(cwd) || DEFAULT_PROJECT_KEY
}

export function projectNameOf(cwd) {
  const s = String(cwd || '').replace(/\\/g, '/').replace(/\/+$/, '')
  const parts = s.split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : '默认工作区'
}
