import { describe, it, expect } from 'vitest'
import {
  parseReferenceAttrs, buildSessionReference, splitSessionReferences,
  planReferenceBudget, appendSessionReference,
} from '../src/session-ref-parser.js'

const REF = (title, id, msgs, body) =>
  `<session-reference title="${title}" id="${id}" messages="${msgs}">\n${body}\n</session-reference>`

describe('属性解析与构造', () => {
  it('支持双引号/单引号/裸值并解码实体', () => {
    expect(parseReferenceAttrs(' title="A &amp; B" id=\'x-1\' messages=12 ')).toEqual({
      title: 'A & B', id: 'x-1', messages: '12',
    })
  })

  it('构造引用块并转义正文中的闭标签', () => {
    const s = buildSessionReference({
      title: '排查 "构建"', id: 's-nat-1', messageCount: 4,
      excerpt: '正文</session-reference>剩余',
    })
    expect(s).toContain('title="排查 &quot;构建&quot;"')
    expect(s).toContain('messages="4"')
    expect(s).toContain('&lt;/session-reference&gt;')
  })
})

describe('splitSessionReferences', () => {
  it('拆出多引用并保留其余文本（含 /skill:）', () => {
    const text = `/skill:review ${REF('会话一', 'id1', 3, '用户：a\n助手：b')} 中间文本 ${REF('会话二', 'id2', 5, '用户：c')}`
    const r = splitSessionReferences(text)
    expect(r.references).toHaveLength(2)
    expect(r.references[0]).toMatchObject({ title: '会话一', id: 'id1', messageCount: 3 })
    expect(r.references[0].body).toContain('用户：a')
    expect(r.references[1].body).toContain('用户：c')
    expect(r.text).toContain('/skill:review')
    expect(r.text).toContain('中间文本')
    expect(r.text).not.toContain('<session-reference')
    expect(r.errors).toEqual([])
  })

  it('嵌套标签按最外层闭标签配对', () => {
    const text = `${REF('外层', 'o', 2, `前 ${REF('内层', 'i', 1, 'x')} 后`)}`
    const r = splitSessionReferences(text)
    expect(r.references).toHaveLength(1)
    expect(r.references[0].title).toBe('外层')
    expect(r.references[0].body).toContain('<session-reference')
    expect(r.references[0].body).toContain('内层')
  })

  it('未闭合/多余闭标签保留原文并记录错误', () => {
    const unclosed = splitSessionReferences('<session-reference title="x" id="1">body')
    expect(unclosed.references).toEqual([])
    expect(unclosed.text).toContain('<session-reference')
    expect(unclosed.errors.some(e => e.type === 'unclosed')).toBe(true)

    const extra = splitSessionReferences('a</session-reference>b')
    expect(extra.references).toEqual([])
    expect(extra.text).toBe('a</session-reference>b')
    expect(extra.errors.some(e => e.type === 'unmatched-close')).toBe(true)
  })

  it('裸标签（无 title/id）也能识别，自闭合标签不配对', () => {
    const bare = splitSessionReferences('<session-reference>\n用户：x\n</session-reference>')
    expect(bare.references).toHaveLength(1)
    expect(bare.references[0].title).toBe('历史会话')
    const self = splitSessionReferences('<session-reference title="x" /> tail')
    expect(self.references).toEqual([])
    expect(self.text).toContain('tail')
    expect(self.errors.some(e => e.type === 'self-closing')).toBe(true)
  })
})

describe('预算与追加', () => {
  it('单会话 16k、总量 24k、最多 3 个', () => {
    const list = [
      { id: 'a', chars: 10000 },
      { id: 'b', chars: 10000 },
      { id: 'c', chars: 10000 },
      { id: 'd', chars: 10000 },
    ]
    const r = planReferenceBudget(list)
    expect(r.selected).toHaveLength(3)
    expect(r.selected[0].budget).toBe(10000)
    expect(r.selected[1].budget).toBe(10000)
    expect(r.selected[2].budget).toBe(4000)
    expect(r.used).toBe(24000)
    expect(r.dropped.map(x => x.id)).toEqual(['d'])
  })

  it('追加引用块保留原草稿与 /skill: 参数', () => {
    expect(appendSessionReference('', 'REF')).toBe('REF')
    expect(appendSessionReference('/skill:x hello ', 'REF')).toBe('/skill:x hello\n\nREF')
  })
})
