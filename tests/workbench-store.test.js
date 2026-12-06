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
