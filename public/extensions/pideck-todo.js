/**
 * PiDeck Todo 扩展：注册 todo 工具，状态存于工具结果 details（随会话分支自然正确）
 * 通过 setWidget 把清单同步到 PiDeck 界面。
 */
import { Type } from 'typebox'

export default function (pi) {
  let todos = []
  let nextId = 1

  function lines() {
    if (!todos.length) return ['待办：暂无']
    return ['待办：', ...todos.map(t => `${t.done ? '✓' : '○'} ${t.id}. ${t.text}`)]
  }
  function render(ctx) {
    try { ctx.ui.setWidget('pideck-todo', lines(), { widgetPlacement: 'belowEditor' }) } catch (_) {}
  }
  function reset(ctx) {
    todos = []
    nextId = 1
    render(ctx)
  }

  pi.on('session_start', () => { todos = []; nextId = 1 })

  pi.registerTool({
    name: 'todo',
    label: 'Todo',
    description: '管理当前任务的待办清单：list / add / toggle / clear',
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal('list'), Type.Literal('add'), Type.Literal('toggle'), Type.Literal('clear'),
      ]),
      text: Type.Optional(Type.String({ description: 'add 时的待办内容' })),
      id: Type.Optional(Type.Number({ description: 'toggle 时的待办编号' })),
    }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      let error = ''
      const action = params && params.action
      if (action === 'add') {
        const text = String((params && params.text) || '').trim()
        if (!text) error = '缺少 text'
        else todos.push({ id: nextId++, text: text.slice(0, 200), done: false })
      } else if (action === 'toggle') {
        const t = todos.find(x => x.id === Number(params && params.id))
        if (!t) error = '未找到该待办'
        else t.done = !t.done
      } else if (action === 'clear') {
        reset(ctx)
      }
      if (action !== 'clear') render(ctx)
      const summary = error || (todos.length ? lines().slice(1).join('\n') : '待办为空')
      return {
        content: [{ type: 'text', text: summary }],
        details: { todos: todos.map(t => ({ ...t })), nextId },
      }
    },
  })
}
