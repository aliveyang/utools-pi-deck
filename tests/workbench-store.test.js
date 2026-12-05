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
    expect(removed.title).toBe('测试会话')
    expect(store.get('s-abc123')).toBeNull()
    expect(store.list().map(e => e.id)).toEqual(['s-def456'])

    const cleared = store.clear()
    expect(cleared).toHaveLength(1)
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
  })

  it('索引文件损坏时返回空列表而非抛错', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'index.json'), '{bad')
    expect(store.list()).toEqual([])
  })
})
