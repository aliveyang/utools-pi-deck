import { describe, it, expect } from 'vitest'
import {
  detectTokenTrigger, isShellMode, shellCommandOf, resolveComposerKey, guardRunEndClick,
  RUN_END_CLICK_GUARD_MS,
} from '../src/composer-keys.js'

describe('detectTokenTrigger', () => {
  it('识别 / @ # 触发与查询词', () => {
    expect(detectTokenTrigger('/sk', 3)).toEqual({ kind: '/', query: 'sk', start: 0 })
    expect(detectTokenTrigger('看 @src/a', 8)).toMatchObject({ kind: '@', query: 'src/a' })
    expect(detectTokenTrigger('引用 #会话', 7)).toMatchObject({ kind: '#', query: '会话' })
  })

  it('光标的 token 优先于后续文本，且必须位于边界', () => {
    expect(detectTokenTrigger('a /b c', 4)).toMatchObject({ kind: '/', query: 'b' })
    expect(detectTokenTrigger('foo/bar', 7)).toBeNull()
    expect(detectTokenTrigger('@x', 0)).toBeNull()
  })
})

describe('Shell 模式', () => {
  it('仅首字符 ! 进入 Shell 模式', () => {
    expect(isShellMode('!npm test')).toBe(true)
    expect(isShellMode(' !npm')).toBe(false)
    expect(shellCommandOf('!  npm test ')).toBe('npm test')
  })
})

describe('resolveComposerKey · IME 与菜单', () => {
  it('IME 组合态不触发发送或菜单', () => {
    expect(resolveComposerKey({}, { key: 'Enter', isComposing: true })).toEqual({ action: 'none', reason: 'ime' })
    expect(resolveComposerKey({}, { key: 'Enter', keyCode: 229 })).toEqual({ action: 'none', reason: 'ime' })
  })

  it('菜单展开时方向键循环、Tab/Enter 接受、Esc 关闭', () => {
    const s = { menuOpen: true, menuIndex: 1, menuCount: 3 }
    expect(resolveComposerKey(s, { key: 'ArrowDown' })).toEqual({ action: 'menu-down', index: 2 })
    expect(resolveComposerKey(s, { key: 'ArrowDown', shiftKey: true })).toEqual({ action: 'menu-down', index: 2 })
    expect(resolveComposerKey({ ...s, menuIndex: 2 }, { key: 'ArrowDown' })).toEqual({ action: 'menu-down', index: 0 })
    expect(resolveComposerKey(s, { key: 'ArrowUp' })).toEqual({ action: 'menu-up', index: 0 })
    expect(resolveComposerKey(s, { key: 'Tab' })).toEqual({ action: 'menu-accept', index: 1 })
    expect(resolveComposerKey(s, { key: 'Enter' })).toEqual({ action: 'menu-accept', index: 1 })
    expect(resolveComposerKey(s, { key: 'Enter', ctrlKey: true })).toEqual({ action: 'none', reason: 'menu-open' })
    expect(resolveComposerKey(s, { key: 'Escape' })).toEqual({ action: 'menu-close' })
  })
})

describe('resolveComposerKey · 发送与中止', () => {
  it('ctrl 模式：Ctrl/Cmd+Enter 发送，Enter 换行', () => {
    const s = { sendKeyMode: 'ctrl', text: 'hi' }
    expect(resolveComposerKey(s, { key: 'Enter', ctrlKey: true })).toEqual({ action: 'send' })
    expect(resolveComposerKey(s, { key: 'Enter', metaKey: true })).toEqual({ action: 'send' })
    expect(resolveComposerKey(s, { key: 'Enter' })).toEqual({ action: 'none' })
  })

  it('enter 模式：Enter 发送，Shift/Ctrl+Enter 换行', () => {
    const s = { sendKeyMode: 'enter', text: 'hi' }
    expect(resolveComposerKey(s, { key: 'Enter' })).toEqual({ action: 'send' })
    expect(resolveComposerKey(s, { key: 'Enter', shiftKey: true })).toEqual({ action: 'none' })
    expect(resolveComposerKey(s, { key: 'Enter', ctrlKey: true })).toEqual({ action: 'none' })
  })

  it('! 开头走 send-shell；Esc 在无菜单时中止', () => {
    expect(resolveComposerKey({ sendKeyMode: 'enter', text: '!npm test' }, { key: 'Enter' })).toEqual({ action: 'send-shell' })
    expect(resolveComposerKey({}, { key: 'Escape' })).toEqual({ action: 'cancel' })
  })

  it('空草稿上下键回溯历史，有内容时不拦截', () => {
    const s = { text: '', historyLength: 3, historyIndex: -1 }
    expect(resolveComposerKey(s, { key: 'ArrowUp' })).toEqual({ action: 'history-prev', index: 0 })
    expect(resolveComposerKey({ ...s, historyIndex: 1 }, { key: 'ArrowDown' })).toEqual({ action: 'history-next', index: 0 })
    expect(resolveComposerKey({ ...s, text: 'x' }, { key: 'ArrowUp' })).toEqual({ action: 'none' })
  })
})

describe('guardRunEndClick', () => {
  it('运行结束 600ms 内只拦截鼠标点击，键盘放行', () => {
    const end = 1000
    expect(guardRunEndClick(end, 1100, 'mouse')).toBe(true)
    expect(guardRunEndClick(end, 1000 + RUN_END_CLICK_GUARD_MS, 'mouse')).toBe(false)
    expect(guardRunEndClick(end, 1100, 'keyboard')).toBe(false)
    expect(guardRunEndClick(0, 1100, 'mouse')).toBe(false)
  })
})
