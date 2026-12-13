import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWorkbenchStore, isSafeId } from '../shared/workbench-store.cjs'

let dir
let store

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-wb-'))
  store = createWorkbenchStore({ root: dir })
})
afterEach(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
})

function session(id, extra) {
  return {
    id,
    groupId: 'agent',
    mode: 'workbench',
    piSessionId: 'pideck-abc123',
    title: '测试会话',
    messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'ok' }],
    createdAt: 1,
    updatedAt: 2,
    ...(extra || {}),
  }
}

describe('workbench-store', () => {
  it('保存后可从索引列出并读取全文', () => {
    expect(store.save(session('s-abc123'))).toBe(true)
    const list = store.list()
    expect(list).toHaveLength(1)
    expect(list[0].messages).toBeUndefined()
    expect(list[0].mode).toBe('workbench')
    const full = store.get('s-abc123')
    expect(full.messages).toHaveLength(2)
    expect(full.title).toBe('测试会话')
  })

  it('主目录不可写时回退 recovery，并与 list/get 合并', () => {
    // 用同名文件占住 sessions 目录，强制主写入失败
    fs.writeFileSync(path.join(dir, 'sessions'), 'block')
    expect(store.save(session('s-rec123'))).toBe(true)
    expect(store.get('s-rec123').title).toBe('测试会话')
    expect(store.list().map(s => s.id)).toContain('s-rec123')
    const recoveryFile = path.join(dir, 'recovery', 's-rec123.json')
    expect(fs.existsSync(recoveryFile)).toBe(true)

    // 主目录恢复后再次保存：写主文件并清理 recovery
    fs.unlinkSync(path.join(dir, 'sessions'))
    expect(store.save(session('s-rec123', { title: '已落盘', updatedAt: 3 }))).toBe(true)
    expect(fs.existsSync(recoveryFile)).toBe(false)
    expect(store.get('s-rec123').title).toBe('已落盘')

    const removed = store.remove('s-rec123')
    expect(removed.removed).toBeGreaterThan(0)
    expect(store.list().find(s => s.id === 's-rec123')).toBeUndefined()
  })

  it('clear 同时清理主文件与 recovery 副本', () => {
    fs.writeFileSync(path.join(dir, 'sessions'), 'block')
    expect(store.save(session('s-rec456'))).toBe(true)
    const recoveryFile = path.join(dir, 'recovery', 's-rec456.json')
    expect(fs.existsSync(recoveryFile)).toBe(true)
    const cleared = store.clear()
    expect(cleared.sessions.map(s => s.id)).toEqual(['s-rec456'])
    expect(cleared.removed).toBeGreaterThan(0)
    expect(fs.existsSync(recoveryFile)).toBe(false)
  })

  it('更新同一会话会覆盖索引而不是重复', () => {
    store.save(session('s-abc123'))
    store.save(session('s-abc123', { title: '新标题', updatedAt: 9 }))
    expect(store.list()).toHaveLength(1)
    expect(store.get('s-abc123').title).toBe('新标题')
  })

  it('删除与清空同时维护索引和文件', () => {
    store.save(session('s-abc123'))
    store.save(session('s-def456'))
    const removed = store.remove('s-abc123')
    expect(removed.removed).toBe(1)
    expect(removed.session.title).toBe('测试会话')
    expect(store.get('s-abc123')).toBeNull()
    expect(store.list().map(e => e.id)).toEqual(['s-def456'])

    const cleared = store.clear()
    expect(cleared.removed).toBe(1)
    expect(cleared.sessions).toHaveLength(1)
    expect(store.list()).toEqual([])
    expect(fs.existsSync(path.join(dir, 'sessions', 's-def456.json'))).toBe(false)
  })

  it('拒绝非法 id，避免路径穿越', () => {
    expect(isSafeId('s-abc123')).toBe(true)
    expect(isSafeId('../evil')).toBe(false)
    expect(isSafeId('s-')).toBe(false)
    expect(store.save({ id: '../evil', messages: [] })).toBe(false)
    expect(store.get('../evil')).toBeNull()
    expect(store.remove('../evil')).toBeNull()
  })

  it('超大转录按预算裁剪最早消息', () => {
    const msgs = []
    for (let i = 0; i < 40; i++) msgs.push({ role: 'user', text: 'x'.repeat(500 * 1024) })
    store.save(session('s-big123', { messages: msgs }))
    const full = store.get('s-big123')
    expect(full.messages.length).toBeLessThan(40)
    expect(Buffer.byteLength(JSON.stringify(full), 'utf8')).toBeLessThanOrEqual(16 * 1024 * 1024)
    expect(full.messages.length).toBeGreaterThan(0)
    // 最少裁剪：保留的消息已贴合预算，再放回一条就会超限
    const LIMIT = 16 * 1024 * 1024
    const keptBytes = Buffer.byteLength(JSON.stringify(full), 'utf8')
    const oneMsg = Buffer.byteLength(JSON.stringify({ role: 'user', text: 'x'.repeat(500 * 1024) }), 'utf8')
    expect(keptBytes + oneMsg + 1).toBeGreaterThan(LIMIT)
  })

  it('末条消息自身超限时裁剪其正文而不是丢弃全部消息', () => {
    const msgs = [
      { role: 'user', text: 'early' },
      { role: 'assistant', text: 'ok' },
      { role: 'assistant', text: 'y'.repeat(17 * 1024 * 1024), tools: [{ name: 'read', args: { path: 'x' }, result: 'big' }] },
    ]
    expect(store.save(session('s-last999', { messages: msgs }))).toBe(true)
    const full = store.get('s-last999')
    expect(full.messages).toHaveLength(1)
    expect(full.messages[0].text).toContain('最早消息已裁剪')
    expect(full.messages[0].tools[0].result).not.toBe('big')
    expect(Buffer.byteLength(JSON.stringify(full), 'utf8')).toBeLessThanOrEqual(16 * 1024 * 1024)
  })

  it('末条文本裁剪后已满足预算时不再误剥离图片 dataUrl', () => {
    const imgUrl = 'data:image/png;base64,iVBORw0KGgo='
    const msgs = [
      {
        role: 'assistant',
        text: 'y'.repeat(17 * 1024 * 1024),
        images: [{ path: '/tmp/a.png', dataUrl: imgUrl }],
      },
    ]
    expect(store.save(session('s-imgkeep1', { messages: msgs }))).toBe(true)
    const full = store.get('s-imgkeep1')
    expect(full.messages[0].images[0].dataUrl).toBe(imgUrl)
  })

  it('索引文件损坏时返回空列表而非抛错', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'index.json'), '{bad')
    expect(store.list()).toEqual([])
  })
})

describe('workbench-store · UI 状态 / pi 原生互通', () => {
  it('ui-state 按项目/会话浅合并并限制非法键', () => {
    expect(store.uiUpdate({ projects: { 'C:/proj': { pinned: true, alias: '主项目' } } })).toBe(true)
    expect(store.uiUpdate({ projects: { 'C:/proj': { order: 2 }, '../evil': { pinned: true } }, sessions: { 's-abc123': { archived: true }, '../bad': { pinned: true } } })).toBe(true)
    const nativeId = 's-nat-pideck-abcd1234'
    expect(store.uiUpdate({ projects: { 'C:/proj': { showArchived: true } }, sessions: { [nativeId]: { archived: true, archivedAt: 123, alias: '改名后的原生会话' } } })).toBe(true)
    const st = store.uiGet()
    expect(st.projects['C:/proj']).toMatchObject({ pinned: true, alias: '主项目', order: 2, showArchived: true })
    expect(st.projects['../evil']).toBeUndefined()
    expect(st.sessions['s-abc123'].archived).toBe(true)
    expect(st.sessions[nativeId]).toMatchObject({ archived: true, archivedAt: 123, alias: '改名后的原生会话' })
    expect(st.sessions['../bad']).toBeUndefined()
  })

  it('ui-state 超限时裁剪最早的会话标记并继续落盘', () => {
    for (let round = 0; round < 14; round++) {
      const sessions = {}
      for (let i = 0; i < 500; i++) {
        sessions['s-a' + round + String(i).padStart(4, '0')] = { alias: 'x'.repeat(60), lastReadAt: round * 500 + i }
      }
      expect(store.uiUpdate({ sessions })).toBe(true)
    }
    const before = store.uiGet()
    expect(Object.keys(before.sessions).length).toBeGreaterThan(3000)
    expect(store.uiUpdate({ sessions: { 's-zzzz1': { alias: 'newest', lastReadAt: Date.now() } } })).toBe(true)
    const after = store.uiGet()
    expect(after.trimmedAt).toBeGreaterThan(0)
    expect(after.sessions['s-a00000']).toBeUndefined()
    expect(after.sessions['s-zzzz1']).toBeTruthy()
    expect(Buffer.byteLength(JSON.stringify(after), 'utf8')).toBeLessThanOrEqual(512 * 1024)
  })

  it('扫描 pi 原生 .jsonl：按已授权 cwd 过滤、解析工具结果', () => {
    const piRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-pi-'))
    const dir = path.join(piRoot, '--C--proj--')
    fs.mkdirSync(dir, { recursive: true })
    const id = 'pideck-nat12345'
    const lines = [
      JSON.stringify({ type: 'session', version: 1, id, timestamp: '2026-01-01T00:00:00.000Z', cwd: String.raw`C:\proj` }),
      JSON.stringify({ type: 'model_change', id: 'm1', provider: 'magpie', modelId: 'deepseek' }),
      JSON.stringify({ type: 'message', id: 'u1', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: '帮我看看构建' }] } }),
      JSON.stringify({
        type: 'message', id: 'a1', parentId: 'u1', timestamp: '2026-01-01T00:00:02.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '分析中' },
            { type: 'text', text: '已检查' },
            { type: 'toolCall', id: 'call1', name: 'read', arguments: { path: 'a.js' } },
          ],
          usage: { input: 10, output: 20, cost: { total: 0.001 } },
          durationMs: 1200,
        },
      }),
      JSON.stringify({ type: 'message', id: 'r1', parentId: 'a1', timestamp: '2026-01-01T00:00:03.000Z', message: { role: 'toolResult', toolCallId: 'call1', content: [{ type: 'text', text: '文件内容' }], isError: false, durationMs: 4 } }),
    ].join('\n') + '\n'
    fs.writeFileSync(path.join(dir, id + '.jsonl'), lines)
    // 未授权 cwd 的会话
    fs.writeFileSync(path.join(dir, 'pideck-unlisted1.jsonl'), JSON.stringify({ type: 'session', id: 'pideck-unlisted1', cwd: String.raw`C:\other` }) + '\n')

    const local = createWorkbenchStore({ root: dir + '-store', piSessionsRoot: piRoot })
    const list = local.nativeList([String.raw`C:\proj`])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ piSessionId: id, cwd: String.raw`C:\proj`, title: '帮我看看构建', messageCount: 2 })
    expect(local.nativeList([String.raw`C:\other`]).map(x => x.piSessionId)).toEqual(['pideck-unlisted1'])

    const r = local.nativeRead(id, [String.raw`C:\proj`])
    expect(r.ok).toBe(true)
    expect(r.session.messages).toHaveLength(2)
    expect(r.session.messages[1].tools[0]).toMatchObject({ name: 'read', result: '文件内容', durationMs: 4 })
    expect(r.session.config).toEqual({ model: 'magpie/deepseek' })
    expect(local.nativeRead(id, [String.raw`C:\nope`]).ok).toBe(false)
    expect(local.nativeRead('../evil', [String.raw`C:\proj`]).ok).toBe(false)

    const ex = local.excerptFor('s-nat-' + id, { cwds: [String.raw`C:\proj`] })
    expect(ex.ok).toBe(true)
    expect(ex.excerpt).toContain('用户：帮我看看构建')
    expect(ex.excerpt).toContain('助手：已检查')
    expect(ex.excerpt).not.toContain('分析中')
    fs.rmSync(piRoot, { recursive: true, force: true })
    try { fs.rmSync(dir + '-store', { recursive: true, force: true }) } catch (_) {}
  })

  it('超长会话摘要有界裁剪：头 1/4 + 尾 3/4，保留完整轮次', () => {
    const msgs = []
    for (let i = 0; i < 60; i++) {
      msgs.push({ role: 'user', text: `问题 ${i} ` + 'x'.repeat(100) })
      msgs.push({ role: 'assistant', text: `回答 ${i} ` + 'y'.repeat(300) })
    }
    const s = session('s-long123', { messages: msgs })
    store.save(s)
    const ex = store.excerptFor('s-long123', { maxChars: 4000 })
    expect(ex.ok).toBe(true)
    expect(ex.truncated).toBe(true)
    expect(ex.excerpt.length).toBeLessThanOrEqual(4000)
    expect(ex.excerpt).toContain('用户：问题 0')
    expect(ex.excerpt).toContain('回答 59')
    expect(ex.excerpt).toContain('省略')
  })
})
