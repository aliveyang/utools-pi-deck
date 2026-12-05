/**
 * PiDeck Subagent 扩展：把子任务委派给独立上下文的只读 pi 子进程。
 * 只开放 read/grep/find/ls，避免子代理绕过主会话的审批门。
 */
import { spawn } from 'node:child_process'
import { Type } from 'typebox'

const TIMEOUT_MS = 5 * 60 * 1000
const MAX_OUTPUT = 200 * 1024

export default function (pi) {
  const activeTasks = new Set()

  // 用户从 PiDeck 子代理卡片点「取消」时，通过固定扩展命令终止所有运行中的子代理
  pi.registerCommand('cancel-subagent', {
    description: '取消正在运行的子代理',
    handler: async (_args, ctx) => {
      if (!activeTasks.size) {
        try { ctx.ui.notify('没有正在运行的子代理', 'info') } catch (_) {}
        return
      }
      for (const task of activeTasks) {
        task.cancelled = true
        try { task.child && task.child.kill() } catch (_) {}
      }
      try { ctx.ui.notify('已取消运行中的子代理', 'warning') } catch (_) {}
    },
  })

  pi.registerTool({
    name: 'subagent',
    label: 'Subagent',
    description: '把独立的只读分析子任务交给子代理执行，返回其结论',
    parameters: Type.Object({
      task: Type.String({ description: '子任务描述，需自包含' }),
    }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const task = String((params && params.task) || '').trim()
      if (!task) return { content: [{ type: 'text', text: '缺少 task' }], details: { error: true } }
      const cli = process.argv[1]
      if (!cli) return { content: [{ type: 'text', text: '无法定位 pi CLI' }], details: { error: true } }
      const args = [
        cli, '--mode', 'text', '--print', '--no-session',
        '--tools', 'read,grep,find,ls',
        '-ne', '-ns', '-nc', '-np', '--no-mcp', '--no-approve',
        '--', task,
      ]
      return await new Promise(resolve => {
        let finished = false
        const task = { child: null, cancelled: false }
        const finish = result => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          activeTasks.delete(task)
          resolve(result)
        }
        const child = spawn(process.execPath, args, {
          cwd: ctx.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        })
        task.child = child
        activeTasks.add(task)
        let out = '', err = ''
        const timer = setTimeout(() => {
          task.cancelled = true
          try { child.kill() } catch (_) {}
          finish({ content: [{ type: 'text', text: '子代理超时（5 分钟）' }], details: { error: true } })
        }, TIMEOUT_MS)
        child.stdout.on('data', d => { if (out.length < MAX_OUTPUT) out += d })
        child.stderr.on('data', d => { if (err.length < 8000) err += d })
        child.on('error', e => finish({
          content: [{ type: 'text', text: '子代理启动失败：' + String((e && e.message) || e) }],
          details: { error: true },
        }))
        child.on('close', code => {
          const text = task.cancelled
            ? '子代理已取消'
            : (out.trim() || err.trim().slice(-2000) || '子代理无输出')
          finish({ content: [{ type: 'text', text }], details: { code, cancelled: task.cancelled } })
        })
        if (signal && signal.addEventListener) {
          signal.addEventListener('abort', () => {
            task.cancelled = true
            try { child.kill() } catch (_) {}
          }, { once: true })
        }
      })
    },
  })
}
