import { describe, it, expect, beforeEach } from 'vitest'
import { write, remove } from '../src/storage.js'
import {
  listSessions, getSession, createSession, updateSession, deleteSession,
  collectSessionImagePaths, titleFromText, exportMarkdown, fitSessionBudget, clearSessionsByMode, clearAllSessions,
  branchTitle, splitTitleSuffix,
} from '../src/sessions.js'

const IDX_KEY = 'pideck.sessions.idx'
const ITEM_PREFIX = 'pideck.session.'

beforeEach(() => {
  remove(IDX_KEY)
  for (const k of Object.keys(localStorage)) {
    if (k.startsWith(ITEM_PREFIX)) remove(k)
  }
})

describe('会话 CRUD 与索引', () => {
  it('创建 → 读取 → 更新 → 列表 → 删除', () => {
    const s = createSession('chat', { model: 'm1' })
    expect(s.piSessionId).toMatch(/^pideck-/)
    expect(getSession(s.id).config.model).toBe('m1')

    updateSession(s.id, { title: '新标题' })
    const fresh = getSession(s.id)
    expect(fresh.title).toBe('新标题')
    expect(fresh.updatedAt).toBeGreaterThanOrEqual(s.createdAt)

    const listed = listSessions('chat')
    expect(listed.find(e => e.id === s.id)).toBeTruthy()
    expect(listed[0].messages).toBeUndefined()

    deleteSession(s.id)
    expect(getSession(s.id)).toBeNull()
    expect(listSessions('chat').find(e => e.id === s.id)).toBeUndefined()
  })

  it('updateSession 可持久化会话覆盖项', () => {
    const s = createSession('g1', { model: 'm1' })
    updateSession(s.id, { overrides: { model: 'm2', skills: 'off', mcp: 'all' } })
    expect(getSession(s.id).overrides).toEqual({ model: 'm2', skills: 'off', mcp: 'all' })
  })

  it('listSessions 按分组过滤并按 updatedAt 倒序', () => {
    const a = createSession('g1', {})
    const b = createSession('g2', {})
    createSession('g1', {})
    updateSession(a.id, { title: 'a' })
    expect(listSessions('g1').map(s => s.id)).toEqual([a.id, expect.any(String)])
    expect(listSessions('g2').map(s => s.id)).toEqual([b.id])
  })

  it('快速会话保存时剥离生成图片的 Base64，只保留本机路径', () => {
    const s = createSession('q-image', {}, { mode: 'quick', kind: 'image' })
    const dataUrl = 'data:image/png;base64,AAAA'
    s.messages.push({ role: 'user', text: '画一只猫' })
    s.messages.push({ role: 'assistant', text: '', images: [{ path: '/tmp/a.png', dataUrl }] })

    updateSession(s.id, { messages: s.messages })

    const saved = getSession(s.id)
    expect(saved.messages[1].images[0].path).toBe('/tmp/a.png')
    expect(saved.messages[1].images[0].dataUrl).toBeUndefined()
    // 内存中的对象不被改写，当前画面仍可直接显示
    expect(s.messages[1].images[0].dataUrl).toBe(dataUrl)
  })
})

describe('索引重建', () => {
  it('索引被清空后：从单会话 key 重建，不丢会话', () => {
    const a = createSession('chat', {})
    const b = createSession('agent', {})
    remove(IDX_KEY)
    const list = listSessions()
    expect(list.map(s => s.id).sort()).toEqual([a.id, b.id].sort())
    expect(list[0].messages).toBeUndefined()
  })

  it('索引损坏（非数组）→ 同样触发重建', () => {
    const a = createSession('chat', {})
    write(IDX_KEY, 'garbage')
    expect(listSessions().map(s => s.id)).toContain(a.id)
  })

  it('空索引 [] 直接返回空数组，不重复触发扫描重建', () => {
    write(IDX_KEY, [])
    write(ITEM_PREFIX + 'orphan-1', { id: 'orphan-1', groupId: 'chat', title: '孤立', messages: [] })
    expect(listSessions()).toEqual([])
  })

  it('无索引且为空库时，首次 listSessions 写回 []，后续不再重复调用 utools.db.allDocs', () => {
    const origUtools = globalThis.window.utools
    let allDocsCalls = 0
    const mem = new Map()
    globalThis.window.utools = {
      dbStorage: {
        getItem: k => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => { mem.set(k, v) },
        removeItem: k => { mem.delete(k); return true },
      },
      db: {
        allDocs: () => { allDocsCalls++; return [] },
      },
    }
    try {
      expect(listSessions()).toEqual([])
      expect(allDocsCalls).toBe(1)
      expect(JSON.parse(mem.get(IDX_KEY))).toEqual([])
      expect(listSessions()).toEqual([])
      expect(allDocsCalls).toBe(1)
    } finally {
      globalThis.window.utools = origUtools
    }
  })
})

describe('辅助函数', () => {
  it('titleFromText：截断 24 字并加省略号', () => {
    expect(titleFromText('短标题')).toBe('短标题')
    expect(titleFromText('x'.repeat(30))).toBe('x'.repeat(24) + '…')
    expect(titleFromText('  \n ')).toBe('新对话')
  })

  it('exportMarkdown：用户/AI 分节、图片计数、非图片附件、错误行', () => {
    const md = exportMarkdown({
      title: '测试',
      messages: [
        { role: 'user', text: '问题', imageCount: 2, fileNames: ['a.md', 'b.pdf'] },
        { role: 'assistant', text: '回答' },
        { role: 'assistant', text: '', error: '超时' },
      ],
    })
    expect(md).toContain('# 测试')
    expect(md).toContain('## 用户')
    expect(md).toContain('> 2 张图片')
    expect(md).toContain('> 附件：a.md、b.pdf')
    expect(md).toContain('## Pi')
    expect(md).toContain('回答')
    expect(md).toContain('> 错误：超时')
  })

  it('fitSessionBudget：超大工具结果与思考文本优先被裁剪，超限时丢弃最旧消息以守住 1MB 上限', () => {
    const bigSession = {
      id: 's-big',
      messages: [
        { role: 'user', text: 'first' },
        { role: 'assistant', text: 'ok1', thinking: 't'.repeat(2000), tools: [{ name: 'read', result: 'r'.repeat(4000) }] },
        { role: 'user', text: 'latest' },
        { role: 'assistant', text: 'x'.repeat(2000) },
      ],
    }
    const fitted = fitSessionBudget(bigSession, 3000)
    expect(Buffer.byteLength(JSON.stringify(fitted), 'utf8')).toBeLessThanOrEqual(3000)
    expect(fitted.messages.at(-1).text).toBe('x'.repeat(2000))

    // 单条超大消息也必须裁剪到预算以内，且应尽可能保留最长前缀（二分不破坏原串）
    const origLong = Array.from({ length: 1000 }, (_, i) => `${i % 10}`).join('')
    const singleHuge = {
      id: 's-huge-one',
      messages: [{ role: 'assistant', text: origLong }],
    }
    const fittedOne = fitSessionBudget(singleHuge, 500)
    expect(Buffer.byteLength(JSON.stringify(fittedOne), 'utf8')).toBeLessThanOrEqual(500)
    expect(fittedOne.messages).toHaveLength(1)
    expect(fittedOne.messages[0].text).toContain('已裁剪')
    expect(fittedOne.messages[0].text.match(/已裁剪/g)).toHaveLength(1)
    expect(fittedOne.messages[0].text.length).toBeGreaterThan(200)

    // 单条消息含超大 tool.args 时也必须裁剪回预算以内
    const hugeArgsSession = {
      id: 's-huge-args',
      messages: [{
        role: 'assistant',
        text: 'ok',
        tools: [{ id: 't1', name: 'write', args: { content: 'a'.repeat(5000) }, result: 'done' }],
      }],
    }
    const fittedArgs = fitSessionBudget(hugeArgsSession, 400)
    expect(Buffer.byteLength(JSON.stringify(fittedArgs), 'utf8')).toBeLessThanOrEqual(400)
  })

  it('collectSessionImagePaths：提取多轮消息中的有效图片路径并忽略空值', () => {
    expect(collectSessionImagePaths(null)).toEqual([])
    expect(collectSessionImagePaths({})).toEqual([])
    expect(collectSessionImagePaths({
      messages: [
        { role: 'user', text: '无图' },
        { role: 'user', text: '图1', imagePaths: ['/a/1.png', '', null, '  '] },
        { role: 'assistant', text: '收到' },
        { role: 'user', text: '图2', imagePaths: ['C:\\img\\2.jpg', 123] },
      ],
    })).toEqual(['/a/1.png', 'C:\\img\\2.jpg'])
  })

  it('collectSessionImagePaths：同时收集生图结果 images[].path 并去重', () => {
    expect(collectSessionImagePaths({
      messages: [
        { role: 'user', imagePaths: ['/a/1.png'] },
        { role: 'assistant', images: [{ path: '/out/1.png' }, { path: '' }, null, { path: '/out/2.png' }] },
        { role: 'assistant', images: [{ path: '/out/1.png' }] },
      ],
    })).toEqual(['/a/1.png', '/out/1.png', '/out/2.png'])
  })
})

describe('双模式会话隔离', () => {
  it('快速会话不分配 Pi 会话 ID；工作台会话默认视为 workbench', () => {
    const quick = createSession('q-chat', {}, { mode: 'quick', kind: 'chat' })
    const wb = createSession('agent', {})
    expect(quick.mode).toBe('quick')
    expect(quick.piSessionId).toBe('')
    expect(wb.mode).toBe('workbench')
    expect(wb.piSessionId).toMatch(/^pideck-/)

    expect(listSessions({ mode: 'quick' }).map(s => s.id)).toEqual([quick.id])
    expect(listSessions({ mode: 'workbench' }).map(s => s.id)).toEqual([wb.id])
  })

  it('clearSessionsByMode 只清目标模式，另一模式会话保留', () => {
    const quick = createSession('q-chat', {}, { mode: 'quick' })
    const wb = createSession('agent', {})
    const removed = clearSessionsByMode('quick')
    expect(removed.map(s => s.id)).toEqual([quick.id])
    expect(getSession(quick.id)).toBeNull()
    expect(getSession(wb.id)).toBeTruthy()
    expect(listSessions({ mode: 'workbench' }).map(s => s.id)).toEqual([wb.id])
  })

  it('exportMarkdown 对快速会话使用“助手”角色名并输出生成图片计数', () => {
    const md = exportMarkdown({
      title: '生图',
      mode: 'quick',
      messages: [
        { role: 'user', text: '一只猫' },
        { role: 'assistant', text: '', images: [{ path: '/a.png' }, { path: '/b.png' }] },
      ],
    })
    expect(md).toContain('## 助手')
    expect(md).toContain('> 2 张生成图片')
    expect(md).not.toContain('## Pi')
  })
})

describe('v1.0.3 工作台会话迁移', () => {
  it('旧同步库工作台会话搬到本机存储，快速会话仍留在同步库', () => {
    localStorage.clear()
    const legacy = {
      id: 's-legacy1', groupId: 'agent', title: '旧会话',
      messages: [{ role: 'user', text: 'hi' }], piSessionId: 'pideck-old1',
      createdAt: 1, updatedAt: 2,
    }
    write(ITEM_PREFIX + 's-legacy1', legacy)
    write(IDX_KEY, [{ id: 's-legacy1', groupId: 'agent', title: '旧会话', piSessionId: 'pideck-old1', updatedAt: 2 }])

    const wb = new Map()
    const orig = globalThis.window.piBridge
    globalThis.window.piBridge = {
      wbList: () => [...wb.values()].map(s => ({ ...s, messages: undefined })),
      wbGet: id => wb.get(id) || null,
      wbSave: s => { wb.set(s.id, s); return true },
      wbRemove: id => { const s = wb.get(id) || null; wb.delete(id); return s },
      wbClear: () => { const all = [...wb.values()]; wb.clear(); return all },
    }
    try {
      const wbList = listSessions({ mode: 'workbench' })
      expect(wbList.map(s => s.id)).toEqual(['s-legacy1'])
      expect(wb.get('s-legacy1').messages).toHaveLength(1)
      // 本地写入成功后同步库副本被移除
      expect(getSession('s-legacy1').mode).toBe('workbench')
      expect(JSON.parse(localStorage.getItem(IDX_KEY))).toEqual([])

      const quick = createSession('q-chat', {}, { mode: 'quick' })
      expect(listSessions({ mode: 'quick' }).map(s => s.id)).toEqual([quick.id])
      expect(wb.has(quick.id)).toBe(false)
      expect(listSessions({ mode: 'workbench' }).map(s => s.id)).toEqual(['s-legacy1'])
    } finally {
      globalThis.window.piBridge = orig
    }
  })

  it('工作台本地保存失败时不回退同步库，内存副本仍可读写', () => {
    localStorage.clear()
    const wb = new Map()
    let fail = true
    const orig = globalThis.window.piBridge
    globalThis.window.piBridge = {
      wbList: () => [...wb.values()].map(s => ({ ...s, messages: undefined })),
      wbGet: id => wb.get(id) || null,
      wbSave: s => { if (fail) return false; wb.set(s.id, s); return true },
      wbRemove: id => { const s = wb.get(id) || null; wb.delete(id); return s },
      wbClear: () => { const all = [...wb.values()]; wb.clear(); return all },
    }
    try {
      const s = createSession('agent', {}, { mode: 'workbench' })
      expect(getSession(s.id)).toBeTruthy()
      expect(listSessions({ mode: 'workbench' }).some(e => e.id === s.id)).toBe(true)
      // 失败时不能写入同步库
      expect(localStorage.getItem(ITEM_PREFIX + s.id)).toBe(null)
      expect(JSON.parse(localStorage.getItem(IDX_KEY) || '[]')).toEqual([])

      updateSession(s.id, { title: '内存标题' })
      expect(getSession(s.id).title).toBe('内存标题')
      expect(localStorage.getItem(ITEM_PREFIX + s.id)).toBe(null)

      // 本地恢复后可落盘，并移除内存副本
      fail = false
      updateSession(s.id, { title: '落盘标题' })
      expect(wb.get(s.id).title).toBe('落盘标题')
      expect(getSession(s.id).title).toBe('落盘标题')

      deleteSession(s.id)
      expect(getSession(s.id)).toBeNull()
      expect(wb.has(s.id)).toBe(false)
      expect(localStorage.getItem(ITEM_PREFIX + s.id)).toBe(null)
    } finally {
      globalThis.window.piBridge = orig
      localStorage.clear()
    }
  })

  it('迁移标记经 readLocal / writeLocal 存本机状态，而不是直接写 localStorage', () => {
    localStorage.clear()
    const legacy = { id: 's-legacy2', groupId: 'agent', title: '旧会话2', messages: [{ role: 'user', text: 'hi' }], createdAt: 1, updatedAt: 2 }
    write(ITEM_PREFIX + 's-legacy2', legacy)
    write(IDX_KEY, [{ id: 's-legacy2', groupId: 'agent', title: '旧会话2', updatedAt: 2 }])
    const local = new Map()
    const saved = []
    const orig = globalThis.window.piBridge
    globalThis.window.piBridge = {
      wbList: () => saved.map(s => ({ ...s, messages: undefined })),
      wbSave: s => { saved.push(s); return true },
      readLocal: (k, fb) => (local.has(k) ? local.get(k) : fb),
      writeLocal: (k, v) => { local.set(k, v); return true },
    }
    try {
      expect(listSessions({ mode: 'workbench' }).map(s => s.id)).toEqual(['s-legacy2'])
      expect(local.get('pideck.wb.migrated.v1')).toBe('1')
      expect(localStorage.getItem('pideck.wb.migrated.v1')).toBe(null)
    } finally {
      globalThis.window.piBridge = orig
    }
  })

  it('清空全部对话会返回写入失败而暂存在内存的会话，便于删除其 Pi 会话文件', () => {
    localStorage.clear()
    const orig = globalThis.window.piBridge
    const bridge = { wbList: () => [], wbSave: () => false, wbClear: () => [] }
    globalThis.window.piBridge = bridge
    try {
      const s = createSession('agent')
      expect(s.piSessionId).toBeTruthy()
      // 同一会话既落过盘（wbClear 返回）又在后续更新失败时暂存：只能返回一次
      bridge.wbClear = () => [s]
      const list = clearAllSessions()
      expect(list.filter(x => x && x.id === s.id)).toHaveLength(1)
      expect(list.some(x => x && x.piSessionId === s.piSessionId)).toBe(true)

      const s2 = createSession('agent')
      const list2 = clearSessionsByMode('workbench')
      expect(list2.some(x => x && x.id === s2.id && x.piSessionId === s2.piSessionId)).toBe(true)
    } finally {
      globalThis.window.piBridge = orig
    }
  })

  it('快速模式索引超过 300 条上限时自动淘汰最旧会话与条目', () => {
    localStorage.clear()
    for (let i = 0; i < 305; i++) {
      createSession('q-chat', {}, { mode: 'quick' })
    }
    const list = listSessions({ mode: 'quick' })
    expect(list).toHaveLength(300)
    expect(JSON.parse(localStorage.getItem(IDX_KEY))).toHaveLength(300)
  })
})

describe('分叉标题后缀', () => {
  it('追加 4 位十六进制后缀并避免重复', () => {
    const seen = new Set()
    const a = branchTitle('修复登录', seen, () => 0.1)
    seen.add(a)
    expect(a).toMatch(/ · [0-9a-f]{4}$/)
    const b = branchTitle('修复登录', seen, () => 0.1)
    expect(b).not.toBe(a)
    expect(b).toMatch(/ · [0-9a-f]{4}$/)
  })

  it('重复分叉时替换旧后缀而不是叠加', () => {
    const t = branchTitle('修复登录 · abcd', new Set(), () => 0.5)
    expect(t.startsWith('修复登录 · ')).toBe(true)
    expect(t.match(/ · [0-9a-f]{4}/g)).toHaveLength(1)
  })

  it('拆分正文与后缀，非 4 位后缀保持原样', () => {
    expect(splitTitleSuffix('修复登录 · a1b2')).toEqual({ body: '修复登录', suffix: ' · a1b2' })
    expect(splitTitleSuffix('修复登录 · 分叉')).toEqual({ body: '修复登录 · 分叉', suffix: '' })
    expect(splitTitleSuffix('')).toEqual({ body: '', suffix: '' })
  })
})
