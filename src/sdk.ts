import { createOpencodeClient, type Part } from '@opencode-ai/sdk/v2/client'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { relative, isAbsolute } from 'node:path'
import type { Batch } from './baseline.ts'
import { record, type Trial } from './tasks.ts'

// Rebuild from persisted messages after streaming so a reconnect cannot double-count a part.
export function ingest(
  t: Trial,
  parts: Part[],
  cwd: string,
  seen: Set<string>,
) {
  for (const p of parts) {
    if (p.sessionID !== t.session || seen.has(p.id)) continue
    const type = p.type === 'tool' ? 'tool_use' : p.type.replace('-', '_')
    if (!['step_start', 'step_finish', 'tool_use', 'text'].includes(type))
      continue
    if (p.type === 'tool' && !['completed', 'error'].includes(p.state.status))
      continue
    if (p.type === 'text' && !p.time?.end) continue
    seen.add(p.id)
    const ms = Date.now() - t.started
    record(t, JSON.stringify({ type, part: p }), ms)
    const row = t.events.at(-1)
    if (row && p.type === 'tool') {
      row.message = p.messageID
      row.part = p.id
      const path = p.state.input.filePath ?? p.state.input.path
      if (typeof path === 'string') {
        const file = isAbsolute(path)
          ? relative(cwd, path)
          : relative(cwd, cwd + '/' + path)
        row.detail =
          (file.startsWith('../') ? '[工作区外]' : file) +
          ' · ' +
          row.detail.split(' · ').slice(1).join(' · ')
      }
    }
  }
}
export async function sdkExecute(
  cwd: string,
  env: NodeJS.ProcessEnv,
  t: Trial,
  b: Batch,
  parent: AbortSignal,
  emit: () => void,
) {
  const password = randomUUID()
  const child = spawn(
    'opencode',
    ['serve', '--hostname', '127.0.0.1', '--port', '0'],
    {
      cwd,
      env: { ...env, OPENCODE_SERVER_PASSWORD: password },
      stdio: ['ignore', 'pipe', 'ignore'],
      detached: process.platform !== 'win32',
    },
  )
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  )
  const ctrl = new AbortController()
  const signal = AbortSignal.any([
    parent,
    ctrl.signal,
    AbortSignal.timeout(b.settings.timeoutSeconds * 1000),
  ])
  const opts = { signal, throwOnError: true as const }
  let client: ReturnType<typeof createOpencodeClient> | undefined
  let stage = '启动服务'
  try {
    const baseUrl = await new Promise<string>((resolve, reject) => {
      let output = ''
      const fail = () => reject(Error('serve'))
      signal.throwIfAborted()
      signal.addEventListener('abort', fail, { once: true })
      child.once('error', fail)
      child.once('close', fail)
      child.stdout.on('data', (chunk) => {
        output = (output + chunk).slice(-4096)
        const url = output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/)?.[0]
        if (url) resolve(url)
      })
    })
    const c = (client = createOpencodeClient({
      baseUrl,
      headers: {
        Authorization:
          'Basic ' + Buffer.from('opencode:' + password).toString('base64'),
      },
    }))
    stage = '建立事件订阅'
    const { stream } = await c.event.subscribe(
      {},
      { ...opts, sseMaxRetryAttempts: 1 },
    )
    if ((await stream.next()).value?.type !== 'server.connected') throw Error()
    stage = '核对 Skill 注册表'
    const skills = (await c.app.skills({}, opts)).data
    const visible = skills
      .filter((s) => s.location !== '<built-in>')
      .map((s) => s.name)
      .sort()
    if (visible.join() !== b.visible.join()) throw Error()
    stage = '创建会话'
    const sessionID = (
      await c.session.create({ title: 'SkillCI ' + t.id }, opts)
    ).data.id
    t.session = sessionID
    emit()
    const seen = new Set<string>()
    let idle = false
    const listen = async () => {
      for await (const e of stream) {
        if (signal.aborted) return
        if (
          e.type === 'message.part.updated' &&
          e.properties.part.sessionID === sessionID
        ) {
          const n = seen.size
          ingest(t, [e.properties.part], cwd, seen)
          if (seen.size !== n) emit()
        } else if (
          e.type === 'permission.asked' &&
          e.properties.sessionID === sessionID
        ) {
          await c.permission.reply(
            { requestID: e.properties.id, reply: 'reject' },
            opts,
          )
        } else if (
          e.type === 'session.error' &&
          e.properties.sessionID === sessionID
        ) {
          record(
            t,
            JSON.stringify({ type: 'error', error: e.properties.error }),
            Date.now() - t.started,
          )
        } else if (
          e.type === 'session.idle' &&
          e.properties.sessionID === sessionID
        )
          idle = true
      }
    }
    void listen()
      .catch(() => {})
      .finally(() => {
        if (!signal.aborted) t.streamGap = true
      })
    stage = '提交任务'
    await c.session.promptAsync(
      {
        sessionID,
        agent: 'build',
        model: { providerID: 'baseline', modelID: b.model },
        parts: [
          {
            type: 'text',
            text:
              t.prompt +
              '\n请用 read 读取绝对路径 ' +
              cwd +
              '/' +
              t.file +
              '，用 write 写到 ' +
              cwd +
              (t.rubric ? '/result.txt。' : '/result.json。'),
          },
        ],
      },
      opts,
    )
    stage = '读取会话结果'
    let next = 0
    while (!signal.aborted) {
      if (t.error) return
      if (t.steps > b.settings.maxSteps || t.calls > 32) {
        t.error = '超过步骤预算'
        return
      }
      if (idle || Date.now() >= next) {
        next = Date.now() + 800
        const rows = (
          await c.session.messages({ sessionID }, opts)
        ).data.filter((m) => m.info.role === 'assistant')
        const last = rows.at(-1)?.info
        const status = (await c.session.status({}, opts)).data[sessionID]
        if (last?.role === 'assistant' && last.error) {
          record(
            t,
            JSON.stringify({ type: 'error', error: last.error }),
            Date.now() - t.started,
          )
          return
        }
        if (
          last?.role === 'assistant' &&
          last.time.completed &&
          (!status || status.type === 'idle')
        ) {
          ctrl.abort()
          const parts = rows.flatMap((m) => m.parts)
          const stamps = new Map(t.events.map((e) => [e.part, e.ms]))
          t.events = t.events.filter((e) => e.type === '目录检查')
          t.calls = t.steps = 0
          t.tokens = null
          t.loaded = []
          t.output = ''
          t.stop = false
          ingest(t, parts, cwd, new Set())
          for (const e of t.events)
            if (e.part) e.ms = stamps.get(e.part) ?? e.ms
          if (t.steps > b.settings.maxSteps || t.calls > 32)
            t.error = '超过步骤预算'
          if (
            parts.some(
              (p) =>
                p.type === 'tool' &&
                ['running', 'pending'].includes(p.state.status),
            )
          )
            t.error = '工具缺少终态'
          emit()
          return
        }
        idle = false
      }
      await sleep(60, undefined, { signal })
    }
    signal.throwIfAborted()
  } catch {
    t.error = parent.aborted
      ? '用户取消'
      : signal.aborted
        ? '执行超时'
        : 'SDK ' + stage + '失败'
  } finally {
    ctrl.abort()
    if (client && t.session && (t.error || parent.aborted)) {
      await client.session
        .abort({ sessionID: t.session }, { signal: AbortSignal.timeout(1500) })
        .catch(() => {})
    }
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const kill = (s: NodeJS.Signals) => {
        try {
          process.kill(
            process.platform === 'win32' ? child.pid! : -child.pid!,
            s,
          )
        } catch {
          child.kill(s)
        }
      }
      kill('SIGTERM')
      const timer = setTimeout(() => kill('SIGKILL'), 1200)
      await closed
      clearTimeout(timer)
    }
  }
}
