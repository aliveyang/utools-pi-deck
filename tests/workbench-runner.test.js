import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref, reactive, computed, nextTick } from 'vue'
import { useWorkbenchRunner } from '../src/composables/useWorkbenchRunner.js'

function setupRunner() {
  const session = {
    id: 's-test',
    title: '测试会话',
    mode: 'workbench',
    piSessionId: 'pideck-test',
    projectKey: 'test',
    config: { cwd: 'D:\\work' },
    overrides: {},
    messages: [],
  }
  const currentSession = ref(session)
  const activeProject = ref({ key: 'test', name: 'test', cwd: 'D:\\work' })
  const workbenchDefaults = ref({})
  const runStates = reactive(new Map())
  const inputText = ref('hello')
  const images = ref([])
  const attachedFiles = ref([])
  const errorMsg = ref('')

  let capturedHandlers = null
  window.piBridge = {
    isWorkspaceApproved: () => true,
    run: vi.fn((_opts, handlers) => {
      capturedHandlers = handlers
      return { cancel: vi.fn(), mode: 'rpc', queued: false }
    }),
  }

  const runner = useWorkbenchRunner({
    mode: ref('workbench'),
    activeProject,
    workbenchDefaults,
    activeQuickGroup: ref(null),
    currentSession,
    sessions: ref([]),
    runStates,
    inputText,
    images,
    attachedFiles,
    errorMsg,
    notifyEnabled: ref(false),
    envInfo: ref(null),
    skills: ref([]),
    composerEl: ref(null),
    isPluginHidden: () => false,
    prewarmActive: () => Promise.resolve(true),
    showToast: vi.fn(),
    scrollChat: vi.fn(),
    scrollChatThrottled: vi.fn(),
    refreshSessionsKeep: vi.fn(),
    resetPaging: vi.fn(),
    clearActiveDraft: vi.fn(),
    clearAttachments: vi.fn(),
    waitPendingImageReads: () => Promise.resolve(),
    installPi: vi.fn(),
    restartEngineForConfig: vi.fn(),
  })

  const runPhase = computed(() => {
    const state = runStates.get(session.id)
    return state ? state.phase : ''
  })

  return {
    runner,
    session,
    currentSession,
    inputText,
    runStates,
    runPhase,
    getHandlers: () => capturedHandlers,
  }
}

describe('useWorkbenchRunner 运行阶段', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    delete window.piBridge
  })

  it('收到 agent_start 与文本增量后，runPhase 应依次更新', async () => {
    const { runner, session, inputText, runStates, runPhase, getHandlers } = setupRunner()

    inputText.value = 'hello'
    await runner.sendWorkbench({ value: false })

    expect(runStates.has(session.id)).toBe(true)
    expect(runPhase.value).toBe('spawning')

    const handlers = getHandlers()
    handlers.onEvent({ type: 'agent_start' })
    await nextTick()
    expect(runPhase.value).toBe('connecting')

    handlers.onText('收到')
    await nextTick()
    expect(runPhase.value).toBe('generating')
  })
})
