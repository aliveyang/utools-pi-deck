// 快速模式运行调度：OpenAI 兼容流式对话、翻译与生图
import { ref, computed } from 'vue'
import { resolveQuickModel } from '../quick/groups.js'
import { createSession, updateSession, listSessions, collectSessionImagePaths, titleFromText, newMsgId } from '../sessions.js'

export function useQuickRunner({
  activeQuickGroup, currentSession, sessions, runStates,
  inputText, images, errorMsg, composerEl, showToast,
  scrollChat, scrollChatThrottled, resetPaging,
  clearActiveDraft, clearAttachments, waitPendingImageReads,
  openSettingsTab, newRunState, scheduleRunFlush, finalizeRun, notifyBackground,
  getEditingIndex, resetEditing, deleteUnreferencedImages, refreshSessionsKeep,
}) {
  const quickState = ref({ version: 1, activeId: '', providers: [], presets: [] })
  const quickProvider = computed(() => {
    const g = activeQuickGroup.value
    if (!g) return null
    const id = g.providerId || quickState.value.activeId
    return quickState.value.providers.find(p => p.id === id) || null
  })
  const quickConfigured = computed(() => !!(quickProvider.value && (quickProvider.value.hasKey || quickProvider.value.optionalKey)))
  const quickProviderName = computed(() => (quickProvider.value && quickProvider.value.name) || '')
  const quickModelName = computed(() => resolveQuickModel(activeQuickGroup.value, quickProvider.value))
  const quickInvalid = computed(() => !!(activeQuickGroup.value && activeQuickGroup.value.providerId && !quickProvider.value))

  let sending = false

  function loadQuickState() {
    try {
      if (window.piBridge && window.piBridge.quickState) {
        quickState.value = window.piBridge.quickState() || quickState.value
      }
    } catch (_) {}
  }

  function onQuickStateUpdated(state) {
    if (state && state.providers) quickState.value = state
    else loadQuickState()
  }

  function providerIdFor(g) {
    return (g && g.providerId) || quickState.value.activeId || ''
  }

  function ensureQuickReady(g) {
    const provider = quickProvider.value
    let error = ''
    if (!provider) {
      error = g && g.providerId
        ? '当前分组指定的供应商不存在或已删除，请在 设置 → 快速 中重新选择'
        : '快速模式还没有可用的默认供应商，请在 设置 → 快速 中选择'
    } else if (!(provider.hasKey || provider.optionalKey)) {
      error = `供应商「${provider.name}」尚未配置 API Key，请在 设置 → 快速 中填写`
    } else if (!resolveQuickModel(g, provider)) {
      error = g && g.kind === 'image'
        ? '请先在 设置 → 快速 中填写生图模型 ID（仅支持 OpenAI Images 兼容端点）'
        : '请先在 设置 → 快速 中选择或填写模型 ID'
    }
    return { ok: !error, provider, error }
  }

  function failQuickReady(error) {
    if (!error) return false
    errorMsg.value = error
    showToast(error)
    openSettingsTab('quick')
    return true
  }

  function ensureQuickSession(g) {
    const pid = providerIdFor(g)
    if (!currentSession.value || currentSession.value.mode !== 'quick' || currentSession.value.groupId !== g.id) {
      currentSession.value = createSession(g.id, {
        providerId: pid, model: resolveQuickModel(g, quickProvider.value), kind: g.kind,
      }, { mode: 'quick', kind: g.kind })
      sessions.value = listSessions({ mode: 'quick', groupId: g.id })
      resetPaging()
    }
    return currentSession.value
  }

  async function saveQuickImages(dataUrls) {
    const paths = []
    for (const url of dataUrls) {
      try { paths.push(window.piBridge.saveImage(url)) } catch (e) {
        if (paths.length && window.piBridge.deleteImages) { try { window.piBridge.deleteImages(paths) } catch (_) {} }
        throw e
      }
    }
    return paths
  }

  function buildQuickApiMessages(g, session, currentUser, imageDataUrls) {
    const msgs = []
    if (g.prompt && g.prompt.trim()) msgs.push({ role: 'system', content: g.prompt.trim() })
    if (g.kind === 'translate') {
      const lang = (g.targetLang || '').trim()
      const langHint = !lang
        ? '自动判断源语言并翻译为对应语言。'
        : (lang === '中英互译'
          ? '若输入主要为中文则译为英文，若为外文则译为中文。'
          : `目标语言：${lang}。`)
      msgs.push({ role: 'system', content: `只输出译文，保留原文结构与换行。${langHint}` })
      if (imageDataUrls && imageDataUrls.length) {
        const parts = []
        if (currentUser) parts.push({ type: 'text', text: currentUser })
        for (const url of imageDataUrls) parts.push({ type: 'image_url', image_url: { url } })
        msgs.push({ role: 'user', content: parts })
      } else {
        msgs.push({ role: 'user', content: currentUser || '' })
      }
      return msgs
    }
    const all = session.messages || []
    let end = all.length
    if (end && all[end - 1].role === 'assistant' && !all[end - 1].text) end--
    const history = all.slice(0, end)
    const prior = history.slice(0, -1)
    let budget = 60000
    for (const m of prior) {
      if (m.role === 'user') {
        const t = (m.text && m.text !== '(图片)') ? m.text : ''
        if (!t || t.length > budget) continue
        budget -= t.length
        msgs.push({ role: 'user', content: t })
      } else if (m.role === 'assistant' && m.text && !m.error && !m.aborted) {
        if (m.text.length > budget) break
        budget -= m.text.length
        msgs.push({ role: 'assistant', content: m.text })
      }
    }
    if (imageDataUrls && imageDataUrls.length) {
      const parts = []
      if (currentUser) parts.push({ type: 'text', text: currentUser })
      for (const url of imageDataUrls) parts.push({ type: 'image_url', image_url: { url } })
      msgs.push({ role: 'user', content: parts })
    } else {
      msgs.push({ role: 'user', content: currentUser || '' })
    }
    return msgs
  }

  function dispatchQuickChat(session, g, apiMessages) {
    if (runStates.has(session.id)) return
    const assistant = session.messages[session.messages.length - 1]
    const state = newRunState(session, assistant)
    state.phase = 'connecting'
    runStates.set(session.id, state)
    scrollChat(true)
    composerEl.value && composerEl.value.focusInput()
    try {
      state.handle = window.piBridge.quickChat({
        providerId: providerIdFor(g),
        model: resolveQuickModel(g, quickProvider.value),
        messages: apiMessages,
      }, {
        onText: delta => {
          if (state.finalized || !state.assistant) return
          state.phase = 'generating'
          state.pendingText += delta
          scheduleRunFlush(state)
        },
        onThinking: delta => {
          if (state.finalized || !state.assistant) return
          if (state.phase !== 'generating') state.phase = 'generating'
          state.pendingThinking += delta
          scheduleRunFlush(state)
        },
        onUsage: usage => { if (!state.finalized) session.usage = usage },
        onDone: payload => finalizeRun(session.id, !!(payload && payload.aborted), ''),
        onError: msg => finalizeRun(session.id, state.cancelled, state.cancelled ? '' : msg),
      })
    } catch (e) {
      finalizeRun(session.id, false, String((e && e.message) || e))
    }
  }

  async function runQuickImage(g, session, prompt) {
    if (runStates.has(session.id)) return
    errorMsg.value = ''
    session.messages.push({ id: newMsgId('a'), role: 'assistant', text: '', images: [], error: '', aborted: false, pending: true })
    // 从响应式数组/Map 取回 Proxy 引用，避免绕过响应式更新及 runStates.get === state 恒为 false
    const assistant = session.messages[session.messages.length - 1]
    const requestId = 'img-' + session.id + '-' + Date.now().toString(36)
    const rawState = newRunState(session, assistant)
    rawState.phase = 'image'
    rawState.imageRequestId = requestId
    runStates.set(session.id, rawState)
    const state = runStates.get(session.id) || rawState
    updateSession(session.id, { messages: session.messages })
    scrollChat()
    let r
    try {
      r = await window.piBridge.quickImage({
        providerId: providerIdFor(g),
        model: resolveQuickModel(g, quickProvider.value),
        prompt,
        n: g.n || 1,
        size: g.size || '1024x1024',
        requestId,
      })
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) }
    }
    if (runStates.get(session.id) === state) runStates.delete(session.id)
    delete assistant.pending
    if (state.finalized) return
    state.finalized = true
    if (state.cancelled || (r && r.canceled)) {
      assistant.aborted = true
    } else if (!r || !r.ok) {
      assistant.error = (r && r.error) || '生成失败'
    } else {
      assistant.images = r.images.map(i => ({ path: i.path, dataUrl: i.dataUrl }))
      assistant.revisedPrompt = (r.images[0] && r.images[0].revisedPrompt) || ''
    }
    updateSession(session.id, { messages: session.messages, title: session.title })
    refreshSessionsKeep()
    scrollChat()
    const isCurrent = !!(currentSession.value && currentSession.value.id === session.id)
    if (!isCurrent && !state.cancelled) {
      notifyBackground(session, assistant.aborted ? '已停止' : assistant.error ? '生成失败' : '生图完成')
    }
  }

  function sendQuickImage(g) {
    const prompt = inputText.value.trim()
    if (!prompt) return
    if (currentSession.value && runStates.has(currentSession.value.id)) return
    const ready = ensureQuickReady(g)
    if (!ready.ok) { failQuickReady(ready.error); return }
    const provider = ready.provider
    const session = ensureQuickSession(g)
    session.messages.push({ id: newMsgId('u'), role: 'user', text: prompt })
    if (session.title === '新对话') session.title = titleFromText(prompt)
    updateSession(session.id, {
      config: { providerId: providerIdFor(g), imageModel: resolveQuickModel(g, provider) },
      messages: session.messages,
      title: session.title,
    })
    inputText.value = ''
    clearAttachments()
    resetPaging()
    // 异步运行生图，不阻塞 sendQuick() 的 sending 锁，保证快速对话/翻译可并行
    void runQuickImage(g, session, prompt)
  }

  async function sendQuick() {
    const g = activeQuickGroup.value
    if (!g || sending) return
    sending = true
    try {
      if (g.kind === 'image') return sendQuickImage(g)
      if (!window.piBridge || !window.piBridge.quickChat) {
        errorMsg.value = '快速模式桥未加载，需在 uTools 中运行'
        return
      }
      if (currentSession.value && runStates.has(currentSession.value.id)) return
      await waitPendingImageReads()
      if (currentSession.value && runStates.has(currentSession.value.id)) return
      if (!inputText.value.trim() && !images.value.length) return
      const ready = ensureQuickReady(g)
      if (!ready.ok) { failQuickReady(ready.error); return }
      const provider = ready.provider
      if (images.value.length && !provider.vision) {
        errorMsg.value = '当前供应商未标记支持视觉，请移除图片或更换供应商'
        return
      }
      const userText = inputText.value.trim()
      const dataUrls = images.value.map(i => i.dataUrl)
      let imagePaths = []
      try { imagePaths = await saveQuickImages(dataUrls) } catch (e) {
        errorMsg.value = String((e && e.message) || e)
        return
      }
      let editedRemoved = null
      const editIdx = getEditingIndex()
      if (editIdx >= 0 && currentSession.value && currentSession.value.mode === 'quick') {
        editedRemoved = currentSession.value.messages.splice(editIdx)
        resetEditing()
      }
      const session = ensureQuickSession(g)
      if (runStates.has(session.id)) return
      session.messages.push({
        id: newMsgId('u'), role: 'user', text: userText || '(图片)',
        ...(imagePaths.length ? { imageCount: imagePaths.length, imagePaths } : {}),
      })
      if (session.title === '新对话') session.title = titleFromText(userText || '图片')
      session.messages.push({ id: newMsgId('a'), role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })
      updateSession(session.id, {
        config: { providerId: providerIdFor(g), model: resolveQuickModel(g, provider) },
        messages: session.messages,
        title: session.title,
      })
      if (editedRemoved) deleteUnreferencedImages(collectSessionImagePaths({ messages: editedRemoved }))
      inputText.value = ''
      clearAttachments()
      errorMsg.value = ''
      composerEl.value && composerEl.value.closeMenus()
      clearActiveDraft()
      dispatchQuickChat(session, g, buildQuickApiMessages(g, session, userText, dataUrls))
    } finally {
      sending = false
    }
  }

  async function regenerateQuick() {
    const g = activeQuickGroup.value
    const session = currentSession.value
    if (!g || !session || session.mode !== 'quick') return
    if (runStates.has(session.id) || sending) return
    const msgs = session.messages || []
    let userIdx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user') { userIdx = i; break }
    }
    if (userIdx < 0) return
    const userMsg = msgs[userIdx]
    const userText = (userMsg.text === '(图片)' || userMsg.text === '(附件)') ? '' : (userMsg.text || '')
    const ready = ensureQuickReady(g)
    if (!ready.ok) { failQuickReady(ready.error); return }
    sending = true
    try {
      if (g.kind === 'image') {
        if (!userText) return
        const removed = session.messages.splice(userIdx + 1)
        updateSession(session.id, { messages: session.messages })
        deleteUnreferencedImages(collectSessionImagePaths({ messages: removed }))
        void runQuickImage(g, session, userText)
        return
      }
      if (!window.piBridge || !window.piBridge.quickChat) return
      const dataUrls = []
      for (const p of (userMsg.imagePaths || [])) {
        const d = window.piBridge.quickReadImage(p)
        if (d) dataUrls.push(d)
      }
      if (runStates.has(session.id)) return
      const removed = session.messages.splice(userIdx + 1)
      session.messages.push({ id: newMsgId('a'), role: 'assistant', text: '', thinking: '', tools: [], error: '', aborted: false })
      updateSession(session.id, { messages: session.messages })
      deleteUnreferencedImages(collectSessionImagePaths({ messages: removed }))
      dispatchQuickChat(session, g, buildQuickApiMessages(g, session, userText, dataUrls))
    } finally {
      sending = false
    }
  }

  function resolveImageDataUrl(img) {
    if (!img) return ''
    if (img.dataUrl) return img.dataUrl
    if (img.path && window.piBridge && window.piBridge.quickReadImage) {
      return window.piBridge.quickReadImage(img.path) || ''
    }
    return ''
  }

  function copyGeneratedImage(img) {
    const dataUrl = resolveImageDataUrl(img)
    if (!dataUrl) return showToast('图片不可用')
    try {
      if (window.utools && window.utools.copyImage) {
        const ok = window.utools.copyImage(dataUrl)
        showToast(ok === false ? '复制失败' : '已复制图片')
        return
      }
    } catch (_) {}
    showToast('当前环境不支持复制图片')
  }

  function saveGeneratedImage(img) {
    const dataUrl = resolveImageDataUrl(img)
    if (!dataUrl) return showToast('图片不可用')
    const detail = (dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);/) || [])[1] || 'png'
    const ext = detail === 'jpeg' ? 'jpg' : detail
    const name = `pideck-${Date.now().toString(36)}.${ext}`
    if (window.piBridge && window.piBridge.quickSaveImageAs) {
      const r = window.piBridge.quickSaveImageAs(dataUrl, name)
      if (r && r.ok) return showToast('已保存：' + r.path)
      if (r && r.canceled) return
      if (r && !r.unsupported) return showToast('保存失败：' + (r.error || '未知错误'))
    }
    try {
      const a = document.createElement('a')
      a.href = dataUrl
      a.download = name
      a.click()
      showToast('已保存图片')
    } catch (_) {
      showToast('当前环境不支持保存图片')
    }
  }

  return {
    quickState, quickProvider, quickConfigured, quickProviderName, quickModelName, quickInvalid,
    loadQuickState, onQuickStateUpdated, copyGeneratedImage, saveGeneratedImage,
    sendQuick, regenerateQuick,
  }
}
