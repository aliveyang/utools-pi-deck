/**
 * PiDeck Plan 扩展：注册 plan 工具，把当前执行计划同步到界面。
 */
import { Type } from 'typebox'

export default function (pi) {
  let steps = []

  function render(ctx) {
    const lines = steps.length ? ['计划：', ...steps.map((s, i) => `${i + 1}. ${s}`)] : ['计划：暂无']
    try { ctx.ui.setWidget('pideck-plan', lines, { widgetPlacement: 'aboveEditor' }) } catch (_) {}
  }

  pi.on('session_start', () => { steps = [] })

  pi.registerTool({
    name: 'plan',
    label: 'Plan',
    description: '设置或更新当前任务的执行计划（按顺序的步骤列表）',
    parameters: Type.Object({
      steps: Type.Array(Type.String({ description: '一个步骤' }), { description: '完整替换的计划步骤' }),
    }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      steps = Array.isArray(params && params.steps)
        ? params.steps.map(s => String(s).trim().slice(0, 300)).filter(Boolean).slice(0, 30)
        : []
      render(ctx)
      return {
        content: [{ type: 'text', text: steps.length ? steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : '计划已清空' }],
        details: { steps: steps.slice() },
      }
    },
  })
}
