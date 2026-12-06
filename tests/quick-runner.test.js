import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref, reactive, computed, watch, nextTick } from 'vue'
import { useQuickRunner } from '../src/composables/useQuickRunner.js'
import { getSession } from '../src/sessions.js'

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function setupRunner(quickImageImpl) {
  const activeQuickGroup = ref({
    id: 'q-image',
    name: '生图',
    kind: 'image',
    providerId: 'openai',
    imageModel: 'gpt-image-1',
    size: '1024x1024',
    n: 1,
  })
  const currentSession = ref(null)
  const sessions = ref([])
  const runStates = reactive(new Map())
  const inputText = ref('')
  const images = ref([])
  const errorMsg = ref('')
  const composerEl = ref(null)

  window.piBridge = {
    quickState: () => ({
      version: 1,
      activeId: 'openai',
      providers: [
        { id: 'openai', name: 'OpenAI', hasKey: true, optionalKey: false, model: 'gpt-4o-mini', imageModel: 'gpt-image-1' },
      ],
      presets: [],
    }),
    quickImage: quickImageImpl,
  }

  const newRunState = (session, assistant) => ({
    sessionId: session.id,
    session,
    assistant,
    phase: 'spawning',
    queuePos: 0,
    pendingText: '',
    pendingThinking: '',
    rafId: 0,
    rafKind: '',
    cancelled: false,
    finalized: false,
    handle: null,
    gitSnapshot: null,
    widgets: {},
  })

  const runner = useQuickRunner({
    activeQuickGroup,
    currentSession,
    sessions,
    runStates,
    inputText,
    images,
    errorMsg,
    composerEl,
    showToast: vi.fn(),
    scrollChat: vi.fn(),
    scrollChatThrottled: vi.fn(),
    resetPaging: vi.fn(),
    clearActiveDraft: vi.fn(),
    clearAttachments: vi.fn(),
    waitPendingImageReads: () => Promise.resolve(),
    openSettingsTab: vi.fn(),
    newRunState,
    scheduleRunFlush: vi.fn(),
    finalizeRun: vi.fn(),
    notifyBackground: vi.fn(),
    getEditingIndex: () => -1,
    resetEditing: vi.fn(),
    deleteUnreferencedImages: vi.fn(),
    refreshSessionsKeep: vi.fn(),
  })
  runner.loadQuickState()
  return { runner, currentSession, runStates, inputText, errorMsg }
}

describe('useQuickRunner 生图流程', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    delete window.piBridge
  })

  it('生图成功后立即清理 runStates，并响应式更新当前消息的图片与状态', async () => {
    const deferred = createDeferred()
    const { runner, currentSession, runStates, inputText } = setupRunner(() => deferred.promise)

    const running = computed(() => !!(currentSession.value && runStates.has(currentSession.value.id)))
    const snapshots = []
    const stopWatch = watch(
      () => {
        const msgs = currentSession.value ? currentSession.value.messages : []
        const last = msgs[msgs.length - 1]
        return last ? { pending: !!last.pending, count: (last.images || []).length, revised: last.revisedPrompt || '' } : null
      },
      v => snapshots.push(v),
      { immediate: true },
    )

    inputText.value = '一只橘猫'
    await runner.sendQuick()
    await nextTick()

    const sid = currentSession.value.id
    expect(running.value).toBe(true)
    expect(runStates.has(sid)).toBe(true)
    expect(currentSession.value.messages[1].pending).toBe(true)

    deferred.resolve({
      ok: true,
      images: [{ path: 'C:/images/cat.png', dataUrl: 'data:image/png;base64,ZmFrZQ==', revisedPrompt: 'orange cat' }],
    })
    await Promise.resolve()
    await nextTick()

    expect(running.value).toBe(false)
    expect(runStates.has(sid)).toBe(false)
    const last = currentSession.value.messages[1]
    expect(last.pending).toBeUndefined()
    expect(last.images).toEqual([{ path: 'C:/images/cat.png', dataUrl: 'data:image/png;base64,ZmFrZQ==' }])
    expect(last.revisedPrompt).toBe('orange cat')
    expect(snapshots[snapshots.length - 1]).toEqual({ pending: false, count: 1, revised: 'orange cat' })

    // 持久化中已剥离 dataUrl、保留本地 path
    const saved = getSession(sid)
    expect(saved.messages[1].images).toEqual([{ path: 'C:/images/cat.png' }])
    stopWatch()
  })

  it('生图失败或被取消时清理 runStates 并响应式更新错误或中止标记', async () => {
    const failDeferred = createDeferred()
    const failCtx = setupRunner(() => failDeferred.promise)
    const failRunning = computed(() => !!(failCtx.currentSession.value && failCtx.runStates.has(failCtx.currentSession.value.id)))

    failCtx.inputText.value = '风景画'
    await failCtx.runner.sendQuick()
    expect(failRunning.value).toBe(true)

    failDeferred.resolve({ ok: false, error: '请求超时' })
    await Promise.resolve()
    await nextTick()

    expect(failRunning.value).toBe(false)
    expect(failCtx.runStates.size).toBe(0)
    expect(failCtx.currentSession.value.messages[1].pending).toBeUndefined()
    expect(failCtx.currentSession.value.messages[1].error).toBe('请求超时')

    localStorage.clear()
    const cancelDeferred = createDeferred()
    const cancelCtx = setupRunner(() => cancelDeferred.promise)
    const cancelRunning = computed(() => !!(cancelCtx.currentSession.value && cancelCtx.runStates.has(cancelCtx.currentSession.value.id)))

    cancelCtx.inputText.value = '太空站'
    await cancelCtx.runner.sendQuick()
    const sid = cancelCtx.currentSession.value.id
    expect(cancelRunning.value).toBe(true)
    // 模拟 App cancel() 标 cancelled 后后端返回 canceled
    cancelCtx.runStates.get(sid).cancelled = true
    cancelDeferred.resolve({ ok: false, canceled: true })
    await Promise.resolve()
    await nextTick()

    expect(cancelRunning.value).toBe(false)
    expect(cancelCtx.runStates.has(sid)).toBe(false)
    expect(cancelCtx.currentSession.value.messages[1].pending).toBeUndefined()
    expect(cancelCtx.currentSession.value.messages[1].aborted).toBe(true)
  })
})
