import { describe, it, expect } from 'vitest'
import { buildTree, flattenFilter, defaultWrap, isMarkdown, rememberExpanded, ancestorsOf, findNode, toWorkspaceRel } from '../src/file-tree.js'

describe('buildTree', () => {
  it('按路径层级构建嵌套树，目录优先且稳定排序', () => {
    const t = buildTree([
      { path: 'src/b.js', dir: false, size: 2 },
      { path: 'README.md', dir: false, size: 1 },
      { path: 'src/components/A.vue', dir: false, size: 3 },
      { path: 'src', dir: true },
      { path: 'lib', dir: true },
    ])
    expect(t.children.map(c => c.name)).toEqual(['lib', 'src', 'README.md'])
    const src = t.children.find(c => c.name === 'src')
    expect(src.children.map(c => c.name)).toEqual(['components', 'b.js'])
    const comp = src.children.find(c => c.name === 'components')
    expect(comp.children[0]).toMatchObject({ name: 'A.vue', path: 'src/components/A.vue', dir: false })
  })

  it('缺失父目录条目时自动补目录节点，重复条目不重复', () => {
    const t = buildTree([
      { path: 'a/b/c.txt', dir: false },
      { path: 'a/b/c.txt', dir: false },
    ])
    const a = t.children.find(c => c.name === 'a')
    const b = a.children.find(c => c.name === 'b')
    expect(b.children.filter(c => c.name === 'c.txt')).toHaveLength(1)
  })

  it('空输入安全', () => {
    expect(buildTree(null).children).toEqual([])
    expect(buildTree([]).children).toEqual([])
  })
})

describe('flattenFilter', () => {
  it('搜索时返回扁平匹配项并保留目录', () => {
    const t = buildTree([
      { path: 'src/a.js', dir: false },
      { path: 'src/components/B.vue', dir: false },
      { path: 'README.md', dir: false },
    ])
    const all = flattenFilter(t, '')
    expect(all.map(x => x.path)).toEqual(['src', 'src/components', 'README.md', 'src/a.js', 'src/components/B.vue'])
    const hit = flattenFilter(t, 'components')
    expect(hit.map(x => x.path)).toEqual(['src/components', 'src/components/B.vue'])
  })
})

describe('默认换行与预览类型', () => {
  it('.md/.txt 自动换行，代码与 .log 不换行', () => {
    expect(defaultWrap('README.md')).toBe(true)
    expect(defaultWrap('notes.txt')).toBe(true)
    expect(defaultWrap('src/a.js')).toBe(false)
    expect(defaultWrap('logs/build.log')).toBe(false)
    expect(defaultWrap('dir', true)).toBe(false)
    expect(isMarkdown('README.md')).toBe(true)
    expect(isMarkdown('a.js')).toBe(false)
  })
})

describe('展开态与祖先路径', () => {
  it('LRU 只保留最近 N 个工作区', () => {
    let m = {}
    for (let i = 0; i < 25; i++) m = rememberExpanded(m, 'p' + i, ['src'], 20)
    expect(Object.keys(m)).toHaveLength(20)
    expect(m.p24).toEqual(['src'])
    expect(m.p0).toBeUndefined()
    m = rememberExpanded(m, 'p24', null, 20)
    expect(m.p24).toBeUndefined()
  })

  it('祖先路径与查找节点', () => {
    expect(ancestorsOf('src/components/A.vue')).toEqual(['', 'src', 'src/components'])
    const t = buildTree([{ path: 'src/components/A.vue', dir: false }])
    expect(findNode(t, 'src/components').name).toBe('components')
    expect(findNode(t, 'nope')).toBeNull()
  })
})

describe('绝对路径归一化', () => {
  it('工作区内绝对路径转相对路径，工作区外返回空', () => {
    expect(toWorkspaceRel('D:\\proj', 'D:\\proj\\src\\a.js')).toBe('src/a.js')
    expect(toWorkspaceRel('D:/proj', 'd:/PROJ/src/a.js')).toBe('src/a.js')
    expect(toWorkspaceRel('D:/proj', 'D:/other/a.js')).toBe('')
    expect(toWorkspaceRel('', 'D:/proj/a.js')).toBe('')
    expect(toWorkspaceRel('D:/proj', 'src/a.js')).toBe('src/a.js')
    expect(toWorkspaceRel('D:/proj', './src/a.js')).toBe('src/a.js')
  })
})
