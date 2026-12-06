import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAudit, redactString, describe as describeAudit } from '../shared/audit.cjs'

let root

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pideck-audit-'))
})
afterEach(() => {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
})

describe('audit', () => {
  it('写入后倒序读出，并附带人话摘要', async () => {
    let t = Date.UTC(2026, 10, 23, 1, 0, 0)
    const a = createAudit({ root, now: () => t })
    a.record({ type: 'tool', groupName: '智能体', tool: { name: 'bash', args: { command: 'ls' } } })
    t += 1000
    a.record({ type: 'run', groupName: '智能体', usage: { totalTokens: 10 } })

    const rows = await a.tailAsync(10)
    expect(rows).toHaveLength(2)
    expect(rows[0].type).toBe('run')
    expect(rows[1].summary).toContain('执行命令')
  })

  it('脱敏 JSON 引号键、Bearer、JWT 与常见前缀', () => {
    const json = redactString('{"apiKey": "fake-json-key", "access_token": "fake-access-token"}')
    expect(json).not.toContain('fake-json-key')
    expect(json).not.toContain('fake-access-token')

    const bearer = redactString('Authorization: Bearer fake-bearer-token-123456')
    expect(bearer).not.toContain('fake-bearer-token-123456')

    const sk = redactString('x sk-fakefakefake123456')
    expect(sk).not.toContain('sk-fakefakefake123456')
    expect(sk).toContain('***')

    const jwt = redactString('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.fake-signature-123456')
    expect(jwt).not.toContain('fake-signature-123456')
    expect(redactString('正常文本 abc')).toBe('正常文本 abc')
  })

  it('截断超长字段', async () => {
    const a = createAudit({ root, now: () => Date.UTC(2026, 10, 23) })
    a.record({ type: 'tool', tool: { name: 'bash', args: 'x'.repeat(5000) } })
    const rows = await a.tailAsync(1)
    expect(rows[0].tool.args.length).toBeLessThan(1000)
    expect(rows[0].tool.args).toContain('已截断')
  })

  it('超过单片上限时自动分片，仍能按顺序读回', async () => {
    const a = createAudit({ root, maxFileBytes: 200, now: () => Date.UTC(2026, 10, 23) })
    for (let i = 0; i < 10; i++) a.record({ type: 'run', groupName: 'g' + i })
    expect(fs.readdirSync(root).length).toBeGreaterThan(1)
    const rows = await a.tailAsync(20)
    expect(rows).toHaveLength(10)
    expect(rows[0].groupName).toBe('g9')
  })

  it('按保留期清理过期文件', () => {
    let t = Date.UTC(2026, 9, 1)
    const a = createAudit({ root, now: () => t, retentionDays: 1 })
    a.record({ type: 'run' })
    t = Date.UTC(2026, 9, 3)
    a.record({ type: 'run' })
    expect(fs.readdirSync(root)).toHaveLength(1)
  })

  it('clear 返回删除结果并清空记录文件', async () => {
    const a = createAudit({ root, now: () => Date.UTC(2026, 10, 23) })
    a.record({ type: 'run' })
    a.record({ type: 'tool', tool: { name: 'edit', args: 'a.txt' } })
    const r = a.clear()
    expect(r.removed).toBeGreaterThan(0)
    expect(fs.readdirSync(root)).toHaveLength(0)
    expect(await a.tailAsync(10)).toHaveLength(0)
  })

  it('导出 Markdown 含表头与摘要', async () => {
    const a = createAudit({ root, now: () => Date.UTC(2026, 10, 23, 8, 30) })
    a.record({ type: 'tool', groupName: '智能体', tool: { name: 'write', args: 'a.txt' } })
    const md = await a.exportMdAsync(30)
    expect(md).toContain('# PiDeck 操作记录')
    expect(md).toContain('| 时间 | 分组 | 类型 | 内容 |')
    expect(md).toContain('修改文件')
  })

  it('工具入参只保留路径 / 命令 / 检索词，结果正文不落盘；其他字段的嵌套敏感键仍整体打码', async () => {
    const a = createAudit({ root, now: () => Date.UTC(2026, 10, 23, 9, 0) })
    a.record({
      type: 'tool',
      tool: {
        name: 'bash',
        args: { command: 'ls -la', authorization: { value: 'raw-nested-secret' }, secret: 123456, normal: 'safe-value' },
        result: 'COMMAND OUTPUT THAT MUST NOT BE STORED',
        durationMs: 12,
      },
    })
    a.record({ type: 'tool', tool: { name: 'write', args: { path: 'src/a.txt', content: 'FILE BODY' }, result: 'ok' } })
    a.record({ type: 'tool', tool: { name: 'read', args: { path: '.env' }, result: 'FILE CONTENT', isError: false } })
    a.record({ type: 'tool', tool: { name: 'mcp__fs__write_file', args: { path: 'x', data: 'MCP ARG BODY' }, result: 'r' } })
    const rows = await a.tailAsync(10)
    const [mcp, read, write, bash] = rows
    expect(bash.tool.args).toEqual({ command: 'ls -la' })
    expect(bash.tool.durationMs).toBe(12)
    expect(write.tool.args).toEqual({ path: 'src/a.txt' })
    expect(read.tool.args).toEqual({ path: '.env' })
    expect(read.tool.resultChars).toBe('FILE CONTENT'.length)
    // 结果正文与文件内容不落盘
    expect(rows.every(r => r.tool.result === undefined)).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('MUST NOT BE STORED')
    expect(JSON.stringify(rows)).not.toContain('FILE BODY')
    expect(JSON.stringify(rows)).not.toContain('raw-nested-secret')
    // 未知工具（MCP 等）只保留白名单定位字段，文件内容与任意参数串不落盘
    expect(mcp.tool.args).toEqual({ path: 'x' })
    expect(JSON.stringify(rows)).not.toContain('MCP ARG BODY')
    expect(bash.summary).toBe('执行命令 ls -la')
    expect(write.summary).toBe('修改文件 src/a.txt')
    expect(mcp.summary).toBe('调用 MCP 工具 mcp__fs__write_file')

    a.record({ type: 'tool', tool: { name: 'mcp__x__y', args: 'RAW ARG BODY' } })
    expect((await a.tailAsync(1))[0].tool.args).toEqual({})
    expect(JSON.stringify(await a.tailAsync(1))).not.toContain('RAW ARG BODY')

    // 通用脱敏对非工具字段仍然生效
    a.record({
      type: 'perm',
      detail: { authorization: { value: 'raw-nested-secret' }, secret: 123456, normal: 'safe-value', access_key: 'k'.repeat(8) },
    })
    const perm = (await a.tailAsync(1))[0]
    expect(perm.detail.authorization).toBe('***')
    expect(perm.detail.secret).toBe('***')
    expect(perm.detail.access_key).toBe('***')
    expect(perm.detail.normal).toBe('safe-value')
  })

  it('脱敏环境变量风格键名、任意协议 URL 凭据与 Basic，并保留 token 用量字段', () => {
    expect(redactString('AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG')).toBe('AWS_SECRET_ACCESS_KEY=***')
    expect(redactString('GITHUB_TOKEN: ghp_fakefakefakefake')).toBe('GITHUB_TOKEN: ***')
    expect(redactString('DATABASE_URL=postgres://app:s3cret@db.internal:5432/x')).toBe('DATABASE_URL=postgres://app:***@db.internal:5432/x')
    expect(redactString('curl -H Basic dXNlcjpwYXNzd29yZA==')).toBe('curl -H Basic ***')
    expect(redactString('MAX_TOKENS=4096 INPUT_TOKENS=80')).toBe('MAX_TOKENS=4096 INPUT_TOKENS=80')
    expect(redactString('NODE_ENV=production HOME=/Users/x')).toBe('NODE_ENV=production HOME=/Users/x')
    // 敏感词开头的键名（旧规则要求敏感词前至少一个字符，会漏掉这些）
    expect(redactString('export SECRET_KEY=abcdef123')).toBe('export SECRET_KEY=***')
    expect(redactString('SECRET_KEY_BASE=xyz')).toBe('SECRET_KEY_BASE=***')
    expect(redactString('ACCESS_KEY=AK123')).toBe('ACCESS_KEY=***')
    expect(redactString('PRIVATE_KEY=zzz')).toBe('PRIVATE_KEY=***')
    // 不含敏感词的 *_KEY / 普通变量不误伤
    expect(redactString('PUBLIC_KEY=abc MONKEY=banana')).toBe('PUBLIC_KEY=abc MONKEY=banana')
    // 路径:行号不是键值对
    expect(redactString('src/token.ts:42')).toBe('src/token.ts:42')
    expect(redactString('tests/secret.test.js:12')).toBe('tests/secret.test.js:12')
  })

  it('数据操作记录有人话摘要', () => {
    expect(describeAudit({ type: 'data', action: 'delete-session' })).toBe('数据操作：删除会话')
    expect(describeAudit({ type: 'data', action: 'clear-images', count: 5 })).toBe('数据操作：清空图片缓存（5）')
    expect(describeAudit({ type: 'data', action: 'clear-sessions' })).toBe('清空所有对话')
    expect(describeAudit({ type: 'data', action: 'custom-x' })).toBe('数据操作：custom-x')
    // 兼容旧记录：未摘要化的 args 对象只展示路径
    expect(describeAudit({ type: 'tool', tool: { name: 'write', args: { path: 'old.txt', content: 'x'.repeat(5000) } } })).toBe('修改文件 old.txt')
  })

  it('支持 tailAsync / exportMdAsync、脱敏 AWS/URL凭据/PEM 并保留 token 用量字段', async () => {
    expect(redactString('AKIAIOSFODNN7EXAMPLE')).toBe('***')
    expect(redactString('https://user:s3cret@proxy.example.com/v1')).toBe('https://user:***@proxy.example.com/v1')
    expect(redactString('-----BEGIN RSA PRIVATE KEY-----\nMIIE')).toBe('***[PRIVATE_KEY]***')

    const a = createAudit({ root, now: () => Date.UTC(2026, 10, 23, 10, 0) })
    a.record({
      type: 'run',
      groupName: '测试',
      usage: { totalTokens: 120, max_tokens: 4096, input_tokens: 80 },
    })
    const rows = await a.tailAsync(10)
    expect(rows).toHaveLength(1)
    expect(rows[0].usage.max_tokens).toBe(4096)
    expect(rows[0].usage.input_tokens).toBe(80)
    const md = await a.exportMdAsync(30)
    expect(md).toContain('# PiDeck 操作记录')
  })
})
