// 草稿防抖持久化、按分组附件缓存与快速模式历史消息编辑状态
import { ref, watch, nextTick } from 'vue'
import { loadDrafts, saveDrafts } from '../groups.js'

const DRAFT_DEBOUNCE_MS = 5000

export function useDraftsAndAttachments({
  activeKey, inputText, currentSession, runStates, composerEl, showToast, isInitialMountDone,
}) {
  const images = ref([])
  const attachedFiles = ref([])
  const attachmentCache = new Map()
  let editSnapshot = null
  let editingIndex = -1
  const editingMessage = ref(false)
  let pendingImageReads = []

  let draftTimer = null
  let draftCache = {}
  let draftLoaded = false
  let draftDirty = false
  let restoringDraft = false
  let userTouchedInput = false

  function ensureDraftCache() {
    if (!draftLoaded) {
      draftCache = { ...loadDrafts() }
      draftLoaded = true
    }
    return draftCache
  }

  function syncDraftInMemory() {
    const cache = ensureDraftCache()
    const nextVal = inputText.value || ''
    if ((cache[activeKey.value] || '') !== nextVal) {
      cache[activeKey.value] = nextVal
      draftDirty = true
    }
  }

  function flushDraft() {
    clearTimeout(draftTimer)
    draftTimer = null
    if (!draftDirty) return
    draftDirty = false
    saveDrafts({ ...ensureDraftCache() })
  }

  function clearActiveDraft(key = activeKey.value) {
    const cache = ensureDraftCache()
    if (cache[key]) {
      cache[key] = ''
      draftDirty = true
      flushDraft()
    }
  }

  function restoreDraft() {
    const cache = ensureDraftCache()
    restoringDraft = true
    inputText.value = cache[activeKey.value] || ''
    restoringDraft = false
  }

  function hydrateDrafts(drafts, { enteredOnMount, enteredGroupId }) {
    const baseDrafts = (drafts && typeof drafts === 'object' && !Array.isArray(drafts)) ? drafts : {}
    draftCache = draftLoaded ? { ...baseDrafts, ...draftCache } : { ...baseDrafts }
    draftLoaded = true
    if (enteredOnMount) {
      clearActiveDraft(enteredGroupId || activeKey.value)
    } else if (!userTouchedInput && !inputText.value && draftCache[activeKey.value]) {
      restoringDraft = true
      inputText.value = draftCache[activeKey.value]
      restoringDraft = false
    }
  }

  watch(inputText, () => {
    if (restoringDraft) return
    if (isInitialMountDone()) userTouchedInput = true
    syncDraftInMemory()
    if (!draftDirty) return
    clearTimeout(draftTimer)
    draftTimer = setTimeout(flushDraft, DRAFT_DEBOUNCE_MS)
  })

  function saveAttachments() {
    attachmentCache.set(activeKey.value, { images: images.value.slice(), files: attachedFiles.value.slice() })
  }
  function loadAttachmentsFor(key) {
    const cached = attachmentCache.get(key)
    images.value = cached ? cached.images.slice() : []
    attachedFiles.value = cached ? cached.files.slice() : []
  }
  function restoreAttachments() { loadAttachmentsFor(activeKey.value) }
  function clearAttachments() {
    images.value = []
    attachedFiles.value = []
    attachmentCache.delete(activeKey.value)
  }
  function deleteGroupAttachments(groupId) {
    attachmentCache.delete(groupId)
  }

  function addImage(dataUrl) {
    if (!dataUrl || images.value.some(i => i.dataUrl === dataUrl)) return
    images.value.push({ name: 'pasted-image', dataUrl })
  }
  function addAttachedFile(filePath) {
    const p = String(filePath || '').trim()
    if (p && !attachedFiles.value.includes(p)) attachedFiles.value.push(p)
  }
  function readImageFile(file) {
    const MAX = 20 * 1024 * 1024
    if (file.size > MAX) { showToast(`图片过大（${(file.size / 1048576).toFixed(1)}MB），上限 20MB`); return }
    const readTask = new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => { addImage(reader.result); resolve() }
      reader.onerror = () => { showToast('图片读取失败'); resolve() }
      reader.readAsDataURL(file)
    })
    pendingImageReads.push(readTask)
    readTask.finally(() => { pendingImageReads = pendingImageReads.filter(p => p !== readTask) })
  }
  async function waitPendingImageReads() {
    if (!pendingImageReads.length) return
    await Promise.all(pendingImageReads)
  }

  function editUserMessage(msg) {
    const s = currentSession.value
    if (!s || s.mode !== 'quick' || runStates.has(s.id)) return
    const idx = s.messages.indexOf(msg)
    if (idx < 0) return
    editingIndex = idx
    editingMessage.value = true
    editSnapshot = { text: inputText.value, images: images.value.slice(), files: attachedFiles.value.slice() }
    images.value = []
    attachedFiles.value = []
    // 编辑带图消息时把原图重新挂回输入区，避免重发时静默丢图
    for (const p of (msg.imagePaths || [])) {
      try {
        const d = window.piBridge && window.piBridge.quickReadImage ? window.piBridge.quickReadImage(p) : ''
        if (d) addImage(d)
      } catch (_) {}
    }
    inputText.value = msg.text === '(图片)' ? '' : (msg.text || '')
    nextTick(() => composerEl.value && composerEl.value.focusInput(inputText.value.length))
  }
  function cancelEditing() {
    editingIndex = -1
    editingMessage.value = false
    if (editSnapshot) {
      inputText.value = editSnapshot.text
      images.value = editSnapshot.images
      attachedFiles.value = editSnapshot.files
    }
    editSnapshot = null
  }
  function resetEditing() {
    editingIndex = -1
    editingMessage.value = false
    editSnapshot = null
  }
  function getEditingIndex() {
    return editingIndex
  }

  function cleanupDraftTimers() {
    clearTimeout(draftTimer)
    draftTimer = null
  }

  return {
    images, attachedFiles, editingMessage,
    saveAttachments, restoreAttachments, loadAttachmentsFor, clearAttachments, deleteGroupAttachments,
    addImage, addAttachedFile, readImageFile, waitPendingImageReads,
    editUserMessage, cancelEditing, resetEditing, getEditingIndex,
    syncDraftInMemory, flushDraft, clearActiveDraft, restoreDraft, hydrateDrafts, cleanupDraftTimers,
  }
}
