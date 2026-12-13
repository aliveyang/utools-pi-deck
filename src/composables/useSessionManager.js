// 会话列表、历史抽屉、模式切换、删除/导出与批量清理
import { ref, nextTick } from 'vue'
import { savePrefsPatch } from '../storage.js'
import { projectKeyOf } from '../project-key.js'
import {
  listSessions, getSession, updateSession, deleteSession,
  clearAllSessions, clearSessionsByMode, collectSessionImagePaths, exportMarkdown,
  ensureMessageIds,
} from '../sessions.js'

function removePiSessionFiles(piIds) {
  if (!piIds.length || !window.piBridge) return
  if (window.piBridge.deletePiSessions) {
    try { window.piBridge.deletePiSessions(piIds) } catch (_) {}
  } else if (window.piBridge.deletePiSession) {
    for (const id of piIds) {
      try { window.piBridge.deletePiSession(id) } catch (_) {}
    }
  }
}

export function useSessionManager({
  mode, quickGroups, activeQuickId, activeKey,
  currentSession, sessions, runStates, errorMsg, showHistory,
  legacyReadOnly, contextInfo, inputText, images, attachedFiles,
  composerEl, lastSessionByMode, showToast, resetPaging, scrollChat,
  syncDraftInMemory, flushDraft, saveAttachments, loadAttachmentsFor,
  restoreDraft, restoreAttachments, resetEditing, resetFilePanel,
  resetSessionRisk, loadQuickState, ensureWorkbenchEnv,
  refreshContextStats, loadTemplates, maybePrewarmRpc, setActiveProject,
}) {
  const historySessions = ref([])
  // 工作台项目侧边栏需要全部会话（项目由会话 cwd 聚合，不再按分组过滤）
  const allWorkbenchSessions = ref([])

  function refreshSessionsKeep() {
    sessions.value = mode.value === 'quick'
      ? listSessions({ mode: 'quick', groupId: activeQuickId.value })
      : listSessions({ mode: 'workbench' })
    allWorkbenchSessions.value = listSessions({ mode: 'workbench' })
  }

  function refreshSessions() {
    refreshSessionsKeep()
    currentSession.value = null
  }

  function openHistory() {
    const list = listSessions({ mode: mode.value })
    if (!list.length) { showToast(mode.value === 'quick' ? '还没有快速会话' : '还没有工作台会话'); return }
    historySessions.value = list
    showHistory.value = true
  }

  function loadSession(id) {
    const s = getSession(id)
    if (!s) return
    const prevKey = activeKey.value
    resetEditing()
    resetFilePanel()
    syncDraftInMemory()
    flushDraft()
    saveAttachments()
    if (s.mode === 'quick') {
      if (mode.value !== 'quick') { mode.value = 'quick'; savePrefsPatch({ mode: 'quick' }) }
      const gid = s.groupId || 'q-chat'
      if (quickGroups.value.some(g => g.id === gid)) {
        activeQuickId.value = gid
        savePrefsPatch({ activeQuickId: gid })
      }
      sessions.value = listSessions({ mode: 'quick', groupId: activeQuickId.value })
      loadQuickState()
    } else {
      if (mode.value !== 'workbench') { mode.value = 'workbench'; savePrefsPatch({ mode: 'workbench' }) }
      const cwd = s.cwd || (s.config && s.config.cwd) || ''
      if (cwd) {
        // 旧会话/原生会话补齐项目归属所需的 cwd 与 projectKey
        s.config = { ...(s.config || {}), cwd }
        if (!s.projectKey) s.projectKey = projectKeyOf(cwd)
      }
      if (setActiveProject && cwd) setActiveProject(cwd)
      sessions.value = listSessions({ mode: 'workbench' })
    }
    const live = runStates.get(s.id)
    currentSession.value = (live && live.session) ? live.session : s
    // 历史消息可能没有稳定 id：首次加载补 id 并落盘，供 v-for key 与折叠态稳定
    if (!live && ensureMessageIds(s)) updateSession(s.id, { messages: s.messages }, { touch: false })
    errorMsg.value = ''
    contextInfo.value = null
    legacyReadOnly.value = false
    if (!live && s.mode === 'workbench' && s.piSessionId && Array.isArray(s.messages) && s.messages.length &&
        window.piBridge && window.piBridge.hasPiSessionFile) {
      try { legacyReadOnly.value = !window.piBridge.hasPiSessionFile(s.piSessionId) } catch (_) {}
    }
    resetSessionRisk()
    resetPaging()
    showHistory.value = false
    if (activeKey.value !== prevKey) { restoreDraft(); restoreAttachments() }
    nextTick(() => scrollChat(true))
    if (mode.value === 'workbench') {
      refreshContextStats()
      loadTemplates()
      maybePrewarmRpc()
    }
  }

  function restoreLastSessionForMode(target) {
    const id = lastSessionByMode[target]
    if (!id) return false
    const s = getSession(id)
    if (!s || s.mode !== target) { lastSessionByMode[target] = ''; return false }
    loadSession(id)
    return true
  }

  function applyModeSwitch(next, { keepHistory = false } = {}) {
    const target = next === 'workbench' ? 'workbench' : 'quick'
    if (target === mode.value) return
    resetEditing()
    legacyReadOnly.value = false
    syncDraftInMemory()
    flushDraft()
    saveAttachments()
    mode.value = target
    savePrefsPatch({ mode: target })
    resetFilePanel()
    resetSessionRisk()
    currentSession.value = null
    errorMsg.value = ''
    contextInfo.value = null
    if (!keepHistory) showHistory.value = false
    else resetPaging()
    loadAttachmentsFor(activeKey.value)
    restoreDraft()
    refreshSessions()
    const restored = restoreLastSessionForMode(target)
    if (!restored) restoreAttachments()
    if (keepHistory) {
      historySessions.value = listSessions({ mode: target })
      if (restored) showHistory.value = true
    }
    if (target === 'quick') loadQuickState()
    else ensureWorkbenchEnv()
  }

  function switchMode(next) { applyModeSwitch(next, { keepHistory: false }) }
  function switchHistoryMode(next) { applyModeSwitch(next, { keepHistory: true }) }

  function selectGroup(id, opts) {
    const fromEnter = !!(opts && opts.fromEnter)
    if (mode.value !== 'quick') return
    if (id === activeQuickId.value) return
    if (!fromEnter) {
      syncDraftInMemory()
      flushDraft()
      saveAttachments()
    }
    resetEditing()
    legacyReadOnly.value = false
    activeQuickId.value = id
    savePrefsPatch({ activeQuickId: id })
    lastSessionByMode[mode.value] = ''
    if (fromEnter) return
    resetSessionRisk()
    resetFilePanel()
    errorMsg.value = ''
    contextInfo.value = null
    refreshSessions()
    restoreDraft()
    restoreAttachments()
  }

  function newChat() {
    syncDraftInMemory()
    flushDraft()
    resetEditing()
    legacyReadOnly.value = false
    const kept = !!(inputText.value.trim() || images.value.length || attachedFiles.value.length)
    currentSession.value = null
    lastSessionByMode[mode.value] = ''
    resetPaging()
    errorMsg.value = ''
    contextInfo.value = null
    resetSessionRisk()
    showHistory.value = false
    if (kept) showToast('已开始新对话，输入内容已保留')
    composerEl.value && composerEl.value.focusInput()
  }

  function deleteUnreferencedImages(paths) {
    const uniq = [...new Set((paths || []).filter(Boolean))]
    if (!uniq.length || !window.piBridge || !window.piBridge.deleteImages) return
    const referenced = new Set()
    for (const e of listSessions({})) {
      if (Array.isArray(e.imagePaths)) {
        for (const p of e.imagePaths) referenced.add(p)
        continue
      }
      const full = getSession(e.id)
      if (!full) continue
      for (const p of collectSessionImagePaths(full)) referenced.add(p)
    }
    const toDelete = uniq.filter(p => !referenced.has(p))
    if (!toDelete.length) return
    try { window.piBridge.deleteImages(toDelete) } catch (_) {}
  }

  function removeSession(id) {
    if (runStates.has(id)) { showToast('该会话正在运行，请先停止'); return }
    const s = getSession(id)
    if (!s) return
    deleteSession(id)
    deleteUnreferencedImages(collectSessionImagePaths(s))
    if (s.piSessionId && window.piBridge && window.piBridge.stopSessionRpc) {
      try { window.piBridge.stopSessionRpc(s.piSessionId) } catch (_) {}
    }
    if (s.piSessionId && window.piBridge && window.piBridge.deletePiSession) {
      try { window.piBridge.deletePiSession(s.piSessionId) } catch (_) {}
    }
    refreshSessionsKeep()
    historySessions.value = listSessions({ mode: mode.value })
    if (currentSession.value && currentSession.value.id === id) {
      const nextMeta = sessions.value[0]
      const nextLive = nextMeta ? runStates.get(nextMeta.id) : null
      const nextSession = nextMeta ? ((nextLive && nextLive.session) || getSession(nextMeta.id)) : null
      currentSession.value = nextSession
      contextInfo.value = null
      legacyReadOnly.value = false
      // 会话已跨项目聚合：回退到其他项目的会话时同步切换项目，避免发送落到旧目录
      if (nextSession && nextSession.mode !== 'quick') {
        const nextCwd = nextSession.cwd || (nextSession.config && nextSession.config.cwd) || ''
        if (nextCwd && setActiveProject) setActiveProject(nextCwd)
        if (mode.value === 'workbench' && maybePrewarmRpc) maybePrewarmRpc()
      }
      if (!nextLive && nextSession && nextSession.mode === 'workbench' && nextSession.piSessionId &&
          Array.isArray(nextSession.messages) && nextSession.messages.length &&
          window.piBridge && window.piBridge.hasPiSessionFile) {
        try { legacyReadOnly.value = !window.piBridge.hasPiSessionFile(nextSession.piSessionId) } catch (_) {}
      }
      resetSessionRisk()
      resetPaging()
    }
    if (!historySessions.value.length) showHistory.value = false
  }

  function renameSession(id, title) {
    const s = getSession(id)
    if (!s) return
    updateSession(id, { title })
    if (currentSession.value && currentSession.value.id === id) currentSession.value.title = title
    refreshSessionsKeep()
    historySessions.value = listSessions({ mode: mode.value })
  }

  function exportCurrent() {
    if (!currentSession.value) return showToast('没有可导出的会话')
    const md = exportMarkdown(currentSession.value)
    const name = `${(currentSession.value.title || 'session').replace(/[\\/:*?"<>|]/g, '_')}.md`
    if (window.piBridge && window.piBridge.saveTextFile) {
      const r = window.piBridge.saveTextFile(name, md)
      if (r && r.ok) return showToast('已保存：' + r.path)
      if (r && r.canceled) return
      if (r && !r.unsupported) return showToast('保存失败：' + (r.error || '未知错误'))
    }
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = name
    a.click()
    URL.revokeObjectURL(url)
    showToast('已导出 Markdown')
  }

  function collectModeImagePaths(targetMode) {
    const list = listSessions({ mode: targetMode })
    const paths = []
    for (const e of list) {
      if (Array.isArray(e.imagePaths)) {
        paths.push(...e.imagePaths)
      } else {
        const s = getSession(e.id)
        if (s) paths.push(...collectSessionImagePaths(s))
      }
    }
    return { list, paths: [...new Set(paths)] }
  }

  function clearQuickHistory() {
    if (runStates.size > 0) return showToast('请先停止正在运行的任务')
    const { paths } = collectModeImagePaths('quick')
    clearSessionsByMode('quick')
    deleteUnreferencedImages(paths)
    if (mode.value === 'quick') {
      currentSession.value = null
      lastSessionByMode.quick = ''
      errorMsg.value = ''
      sessions.value = []
      historySessions.value = []
    }
    showToast('已清空快速历史')
  }

  function clearWorkbenchHistory() {
    if (runStates.size > 0) return showToast('请先停止正在运行的任务')
    const { list, paths } = collectModeImagePaths('workbench')
    const piIds = list.map(s => s.piSessionId).filter(Boolean)
    clearSessionsByMode('workbench')
    deleteUnreferencedImages(paths)
    if (window.piBridge && window.piBridge.stopRpc) {
      try { window.piBridge.stopRpc() } catch (_) {}
    }
    removePiSessionFiles(piIds)
    if (mode.value === 'workbench') {
      currentSession.value = null
      lastSessionByMode.workbench = ''
      contextInfo.value = null
      legacyReadOnly.value = false
      sessions.value = []
      historySessions.value = []
    }
    showToast('已清空工作台转录')
  }

  function clearImagesOnly() {
    try { if (window.piBridge && window.piBridge.clearImages) window.piBridge.clearImages() } catch (_) {}
    showToast('已清空图片缓存')
  }

  function clearAllConversations() {
    if (runStates.size > 0) { showToast('请先停止正在运行的任务'); return }
    const list = clearAllSessions()
    if (window.piBridge && window.piBridge.clearImages) {
      try { window.piBridge.clearImages() } catch (_) {}
    }
    removePiSessionFiles(list.map(s => s && s.piSessionId).filter(Boolean))
    currentSession.value = null
    lastSessionByMode.quick = ''
    lastSessionByMode.workbench = ''
    contextInfo.value = null
    sessions.value = []
    historySessions.value = []
    showHistory.value = false
    showToast(`已清空 ${list.length} 个对话`)
  }

  function continueLegacy() {
    legacyReadOnly.value = false
    showToast('将从新上下文继续；历史记录保持只读')
  }

  return {
    historySessions, allWorkbenchSessions, refreshSessions, refreshSessionsKeep, openHistory,
    loadSession, restoreLastSessionForMode, switchMode, switchHistoryMode, selectGroup, newChat,
    deleteUnreferencedImages, removeSession, renameSession, exportCurrent,
    clearQuickHistory, clearWorkbenchHistory, clearImagesOnly, clearAllConversations,
    continueLegacy, removePiSessionFiles,
  }
}
