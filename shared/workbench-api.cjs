// 工作台会话 / UI 状态桥接封装（明文可读）
// 只做参数收敛、授权过滤与审计，实际读写由 workbench-store.cjs 完成。
'use strict'

function errText(e) {
  return String((e && e.message) || e)
}

function createWorkbenchApi({ getWbStore, resolveAllowedWorkspaceCwd, auditRecord }) {
  const audit = typeof auditRecord === 'function' ? auditRecord : () => {}

  function safeCwdList(cwds) {
    const out = []
    for (const cwd of (Array.isArray(cwds) ? cwds : [])) {
      const ok = resolveAllowedWorkspaceCwd(cwd)
      if (ok) out.push(ok)
    }
    return out
  }

  return {
    wbList: () => { const s = getWbStore(); return s ? s.list() : [] },
    wbGet: id => { const s = getWbStore(); return s ? s.get(id) : null },
    wbSave: session => { const s = getWbStore(); return s ? s.save(session) : false },
    wbRemove: id => {
      const s = getWbStore()
      const r = s ? s.remove(id) : null
      // 审计按会话记录（count=1），同时保留实际删除的文件数，便于定位被删的是哪个会话
      if (r && r.removed) {
        audit({ type: 'data', action: 'delete-session', count: 1, sessionId: String(id || '').slice(0, 80), files: Number(r.removed) || 0 })
      }
      return r ? r.session : null
    },
    wbClear: () => {
      const s = getWbStore()
      const r = s ? s.clear() : null
      if (r && r.removed) {
        const count = Array.isArray(r.sessions) ? r.sessions.length : 1
        audit({ type: 'data', action: 'clear-sessions', count, files: Number(r.removed) || 0 })
      }
      return r ? r.sessions : []
    },
    wbUiStateGet: () => {
      const s = getWbStore()
      return s && s.uiGet ? s.uiGet() : { version: 1, projects: {}, sessions: {}, updatedAt: 0 }
    },
    wbUiStateUpdate: patch => {
      const s = getWbStore()
      return s && s.uiUpdate ? s.uiUpdate(patch) : false
    },
    wbListNativeSessions: cwds => {
      const s = getWbStore()
      if (!s || !s.nativeList) return []
      const safe = safeCwdList(cwds)
      if (!safe.length) return []
      try { return s.nativeList(safe) } catch (_) { return [] }
    },
    wbNativeGet: (piSessionId, cwds) => {
      const s = getWbStore()
      if (!s || !s.nativeRead) return { ok: false, error: '工作台存储模块加载失败' }
      const safe = safeCwdList(cwds)
      if (!safe.length) return { ok: false, error: '工作目录尚未授权' }
      try { return s.nativeRead(piSessionId, safe) } catch (e) { return { ok: false, error: errText(e) } }
    },
    wbBuildExcerpt: (id, opts) => {
      const s = getWbStore()
      if (!s || !s.excerptFor) return { ok: false, error: '工作台存储模块加载失败' }
      const o = (opts && typeof opts === 'object') ? { ...opts } : {}
      o.cwds = safeCwdList(o.cwds)
      if (typeof o.maxChars === 'number') o.maxChars = Math.max(1000, Math.min(16000, o.maxChars))
      try { return s.excerptFor(id, o) } catch (e) { return { ok: false, error: errText(e) } }
    },
  }
}

module.exports = { createWorkbenchApi }
