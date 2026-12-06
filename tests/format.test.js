import { describe, it, expect } from 'vitest'
import { formatText } from '../src/format.js'

describe('formatText XSS 防护', () => {
  it('HTML 标签被转义，不产生可执行元素', () => {
    const out = formatText('<img src=x onerror=alert(1)>')
    expect(out).not.toContain('<img')
    expect(out).toContain('&lt;img')
  })

  it('script 标签被转义', () => {
    expect(formatText('<script>alert(1)</script>')).not.toContain('<script')
  })

  it('链接 URL 含引号/空格时不生成 <a>（防属性注入）', () => {
    const out = formatText('[x](https://a.com" onmouseover="alert(1))')
    expect(out).not.toContain('<a ')
  })

  it('javascript: 协议不生成链接', () => {
    expect(formatText('[x](javascript:alert(1))')).not.toContain('<a ')
  })

  it('正常 http(s) 链接生成 <a> 且带 rel=noopener', () => {
    expect(formatText('[官网](https://x.com)')).toBe(
      '<a href="https://x.com" class="md-link" rel="noopener">官网</a>',
    )
  })

  it('拦截占位符注入 + 引号属性逃逸攻击', () => {
    const payload = '`" autofocus onfocus="alert(1)` [x](https://a.com/\u0001IC0\u0001)'
    const out = formatText(payload)
    expect(out).not.toContain('onfocus="')
    expect(out).not.toContain('" autofocus')
    const urlQuote = formatText('[x](https://a.com"onfocus="alert(1))')
    expect(urlQuote).not.toContain('<a ')
  })
})

describe('formatText 渲染规则', () => {
  it('代码块内容不被行内规则改写，保留换行、剥离围栏语言名并带复制按钮', () => {
    const out = formatText('```\n<b> **bold** </b>\n```')
    expect(out).toBe('<div class="code-block"><button type="button" class="code-copy-btn" data-copy-code="1">复制</button><pre><code>&lt;b&gt; **bold** &lt;/b&gt;\n</code></pre></div>')

    const withLang = formatText('```js\nconst a = 1\n```')
    expect(withLang).toBe('<div class="code-block"><button type="button" class="code-copy-btn" data-copy-code="1">复制</button><pre><code>const a = 1\n</code></pre></div>')
  })

  it('列表紧跟标题时正常渲染标题', () => {
    const out = formatText('- a\n- b\n## 标题')
    expect(out).toBe('<ul><li>a</li><li>b</li></ul><h2>标题</h2>')
  })

  it('行内代码内的加粗/链接标记不被二次渲染', () => {
    const out = formatText('前 `**a** [x](https://b.com)` 后')
    expect(out).toContain('<code>**a** [x](https://b.com)</code>')
    expect(out).not.toContain('<strong>')
    expect(out).not.toContain('<a ')
  })

  it('加粗、标题、换行', () => {
    expect(formatText('**粗**')).toBe('<strong>粗</strong>')
    expect(formatText('# 一级')).toContain('<h1>一级</h1>')
    expect(formatText('## 二级')).toContain('<h2>二级</h2>')
    expect(formatText('### 三级')).toContain('<h3>三级</h3>')
    expect(formatText('a\nb')).toContain('a<br>b')
  })

  it('无序/有序列表', () => {
    expect(formatText('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>')
    expect(formatText('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>')
  })

  it('空输入返回空串', () => {
    expect(formatText('')).toBe('')
    expect(formatText(null)).toBe('')
  })

  it('链接 URL 中的 ** 不被加粗规则破坏', () => {
    const out = formatText('[doc](https://example.com/**a**/**b**)')
    expect(out).toBe('<a href="https://example.com/**a**/**b**" class="md-link" rel="noopener">doc</a>')
    expect(out).not.toContain('<strong>')
  })
})
