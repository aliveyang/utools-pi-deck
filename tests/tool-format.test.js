import { describe, it, expect } from 'vitest'
import {
  stripAnsi, shortenHomePath, toolInputPreview, extractScalarFields,
  extractWrittenFiles, shouldCollapseProcess, formatUsageLine, toolState,
} from '../src/tool-format.js'

describe('stripAnsi', () => {
  it('清洗 CSI 颜色码与 OSC 标题序列', () => {
    const raw = '\u001b[31mred\u001b[0m normal \u001b]0;title\u0007done'
    expect(stripAnsi(raw)).toBe('red normal done')
  })

  it('保留换行与制表符，统一 CRLF', () => {
    expect(stripAnsi('a\r\nb\tc')).toBe('a\nb\tc')
  })

  it('清掉残余 ESC 与 C0 控制字符', () => {
    expect(stripAnsi('x\u001b\u0007y')).toBe('xy')
  })
})

describe('shortenHomePath', () => {
  it('折叠 Windows / Unix home 用户名段', () => {
    expect(shortenHomePath('C:\\Users\\alice\\project\\a.js')).toBe('~\\project\\a.js')
    expect(shortenHomePath('/home/bob/work/a.js')).toBe('~/work/a.js')
    expect(shortenHomePath('/Users/carol/a.js')).toBe('~/a.js')
    expect(shortenHomePath('src/a.js')).toBe('src/a.js')
  })
})

describe('toolInputPreview', () => {
  it('grep/find 优先 pattern', () => {
    expect(toolInputPreview({ name: 'grep', args: { pattern: 'TODO', path: 'src' } })).toBe('TODO')
    expect(toolInputPreview({ name: 'find', args: { pattern: '*.vue', command: 'x' } })).toBe('*.vue')
  })

  it('bash 优先 command，并按路径缩写', () => {
    expect(toolInputPreview({ name: 'bash', args: { command: 'npm test' } })).toBe('npm test')
    expect(toolInputPreview({ name: 'read', args: { path: 'C:\\Users\\alice\\a.txt' } })).toBe('~\\a.txt')
  })

  it('回退 query 与首个标量/标量数组', () => {
    expect(toolInputPreview({ name: 'search', args: { query: 'foo' } })).toBe('foo')
    expect(toolInputPreview({ name: 'x', args: { alpha: 1, beta: 'two' } })).toBe('1')
    expect(toolInputPreview({ name: 'x', args: { tags: ['a', 'b'] } })).toBe('a b')
  })

  it('空值/嵌套对象返回空串，超长摘要截断', () => {
    expect(toolInputPreview({ name: 'x', args: {} })).toBe('')
    expect(toolInputPreview({ name: 'x', args: null })).toBe('')
    expect(toolInputPreview({ name: 'x', args: { nested: { a: 1 } } })).toBe('')
    expect(toolInputPreview({ name: 'bash', args: { command: 'x'.repeat(300) } })).toHaveLength(180)
  })
})

describe('extractScalarFields', () => {
  it('全标量对象转键值表', () => {
    expect(extractScalarFields({ path: 'a.js', startLine: 1, ok: true, none: null })).toEqual([
      ['path', 'a.js'], ['startLine', '1'], ['ok', 'true'], ['none', 'null'],
    ])
  })

  it('含嵌套对象或数组时返回 null', () => {
    expect(extractScalarFields({ a: { b: 1 } })).toBeNull()
    expect(extractScalarFields({ a: [1, 2] })).toBeNull()
    expect(extractScalarFields(null)).toBeNull()
  })
})

describe('extractWrittenFiles', () => {
  it('仅提取成功的 write/edit 路径并去重', () => {
    const tools = [
      { name: 'write', args: { path: 'src/a.js' }, result: 'ok' },
      { name: 'edit', args: { file_path: 'src/b.js' }, result: 'ok' },
      { name: 'edit', args: { path: 'src/a.js' }, result: 'ok' },
      { name: 'write', args: { path: 'src/c.js' }, result: 'ok', isError: true },
      { name: 'write', args: { path: 'src/d.js' } },
      { name: 'read', args: { path: 'src/e.js' }, result: 'ok' },
    ]
    expect(extractWrittenFiles(tools)).toEqual(['src/a.js', 'src/b.js'])
  })

  it('空输入安全', () => {
    expect(extractWrittenFiles(null)).toEqual([])
    expect(extractWrittenFiles([null, {}])).toEqual([])
  })
})

describe('shouldCollapseProcess', () => {
  it('运行中的最后一条保持展开', () => {
    expect(shouldCollapseProcess({ text: 'done' }, true)).toBe(false)
  })

  it('无正文且报错/中止时保持展开', () => {
    expect(shouldCollapseProcess({ text: '', error: 'boom' }, false)).toBe(false)
    expect(shouldCollapseProcess({ text: '', aborted: true }, false)).toBe(false)
    expect(shouldCollapseProcess({ text: '', interrupted: true }, false)).toBe(false)
  })

  it('有正文或正常结束时折叠', () => {
    expect(shouldCollapseProcess({ text: 'ok' }, false)).toBe(true)
    expect(shouldCollapseProcess({ text: '', error: '' }, false)).toBe(true)
  })
})

describe('formatUsageLine', () => {
  it('按示例输出紧凑单行', () => {
    const usage = {
      input: 1200, output: 567, reasoning: 0, cacheRead: 8900, cacheWrite: 12,
      cost: { total: 0.0036 },
    }
    expect(formatUsageLine(usage, { durationMs: 12000 })).toBe('↑1.2k ↓567 R8.9k W12 $0.0036 · 12s')
  })

  it('停止标记与零项省略', () => {
    expect(formatUsageLine({ input: 10, cost: { total: 0 } }, { aborted: true })).toBe('已停止 · ↑10')
    expect(formatUsageLine(null)).toBe('')
  })

  it('无缓存读时用 reasoning 占位', () => {
    expect(formatUsageLine({ input: 5, reasoning: 300 })).toBe('↑5 R300')
  })
})

describe('toolState', () => {
  it('运行/成功/失败三态', () => {
    expect(toolState({ name: 'x' })).toBe('running')
    expect(toolState({ name: 'x', result: 'ok' })).toBe('ok')
    expect(toolState({ name: 'x', result: 'bad', isError: true })).toBe('error')
  })
})
