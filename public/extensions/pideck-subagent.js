/**
 * PiDeck Subagent 扩展：把子任务委派给独立上下文的只读 pi 子进程。
 * 只允许当前分组已授权的只读工具（与 read/grep/find/ls 求交集），避免绕过分组工具白名单。
 */
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { Type } from 'typebox'

const TIMEOUT_MS = 5 * 60 * 1000
const MAX_OUTPUT = 200 * 1024
const READONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls'])

function resolveAllowedTools() {
  const raw = String(process.env.PIDECK_SUBAGENT_TOOLS || '').trim()
  if (!raw) return []
  return [...new Set(raw.split(',').map(x => x.trim()).filter(x => READONLY_TOOLS.has(x)))]
}

export default function (pi) {
  pi.registerTool({
    name: 'subagent',
    label: 'Subagent',
    description: '把独立的只读分析子任务交给子代理执行，返回其结论',
    parameters: Type.Object({
      task: Type.String({ description: '子任务描述，需自包含' }),
    }),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const rawTask = String((params && params.task) || '').trim()
      if (!rawTask) return { content: [{ type: 'text', text: '缺少 task' }], details: { error: true } }
      if (signal && signal.aborted) {
        return { content: [{ type: 'text', text: '子代理已取消' }], details: { cancelled: true } }
      }
      const cli = process.argv[1]
      if (!cli) return { content: [{ type: 'text', text: '无法定位 pi CLI' }], details: { error: true } }
      const task = rawTask.startsWith('@') ? '\u200B' + rawTask : rawTask
      const allowed = resolveAllowedTools()
      const toolArgs = allowed.length ? ['--tools', allowed.join(',')] : ['-nt']
      const args = [
        cli, '--mode', 'text', '--print', '--no-session',
        ...toolArgs,
        '-ne', '-ns', '-nc', '-np', '--no-mcp', '--no-approve',
        '--', task,
      ]
      return await new Promise(resolve => {
        let finished = false
        const entry = { child: null, cancelled: false }
        let onAbort = null
        const timer = setTimeout(() => {
          entry.cancelled = true
          try { entry.child && entry.child.kill() } catch (_) {}
          finish({ content: [{ type: 'text', text: '子代理超时（5 分钟）' }], details: { error: true } })
        }, TIMEOUT_MS)
        const finish = result => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          if (signal && onAbort && signal.removeEventListener) {
            try { signal.removeEventListener('abort', onAbort) } catch (_) {}
          }
          resolve(result)
        }
        const child = spawn(process.execPath, args, {
          cwd: ctx.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        })
        entry.child = child
        const outDec = new StringDecoder('utf8')
        const errDec = new StringDecoder('utf8')
        let out = '', err = ''
        child.stdout.on('data', d => { if (out.length < MAX_OUTPUT) out += outDec.write(d) })
        child.stderr.on('data', d => { if (err.length < 8000) err += errDec.write(d) })
        child.on('error', e => finish({
          content: [{ type: 'text', text: '子代理启动失败：' + String((e && e.message) || e) }],
          details: { error: true },
        }))
        child.on('close', code => {
          if (out.length < MAX_OUTPUT) out += outDec.end()
          if (err.length < 8000) err += errDec.end()
          const text = entry.cancelled
            ? '子代理已取消'
            : (out.trim() || err.trim().slice(-2000) || '子代理无输出')
          finish({ content: [{ type: 'text', text }], details: { code, cancelled: entry.cancelled } })
        })
        if (signal && signal.addEventListener) {
          onAbort = () => {
            entry.cancelled = true
            try { child.kill() } catch (_) {}
          }
          signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    },
  })
}
