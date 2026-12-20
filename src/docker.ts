import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { Batch, Connection } from './baseline.ts'
import type { Trial } from './tasks.ts'

export const image = 'skillci-runtime:1.19.0'
export function dockerArgs(name: string) {
  return [
    'run',
    '--rm',
    '--pull=never',
    '--name',
    name,
    '--init',
    '--network=none',
    '--read-only',
    '--user=1000:1000',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=192',
    '--cpus=1',
    '--memory=1g',
    '--memory-swap=1g',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=256m,mode=1777',
    '-i',
    image,
  ]
}
export async function dockerReady() {
  try {
    await promisify(execFile)(
      'docker',
      ['image', 'inspect', image, '--format', '{{.Id}}'],
      { timeout: 5000 },
    )
    return true
  } catch {
    return false
  }
}
type Seed = { skills: { name: string; content: string }[]; config: unknown }
export async function dockerExecute(
  t: Trial,
  b: Batch,
  seed: Seed,
  conn: Connection,
  signal: AbortSignal,
  emit: () => void,
) {
  if (!(await dockerReady())) {
    t.error = 'Docker 未就绪，请启动 Docker 并运行 npm run docker:build'
    return
  }
  if (signal.aborted) return
  const name = 'skillci-' + randomUUID()
  const child = spawn('docker', dockerArgs(name))
  await bridge(child, t, b, seed, conn, signal, emit, async () => {
    await promisify(execFile)('docker', ['rm', '-f', name], {
      timeout: 8000,
    }).catch(() => {})
  })
}
export async function bridge(
  child: ChildProcessWithoutNullStreams,
  t: Trial,
  b: Batch,
  seed: Seed,
  conn: Connection,
  parent: AbortSignal,
  emit: () => void,
  remove: () => Promise<void>,
) {
  const ctrl = new AbortController()
  const signal = AbortSignal.any([
    ctrl.signal,
    parent,
    AbortSignal.timeout((b.settings.timeoutSeconds + 20) * 1000),
  ])
  const closed = new Promise<number | null>((resolve) => {
    child.once('close', resolve)
    child.once('error', () => resolve(null))
  })
  const send = (data: unknown) => {
    if (!child.stdin.destroyed && !child.stdin.writableEnded)
      child.stdin.write(JSON.stringify(data) + '\n')
  }
  child.stdin.on('error', () => {})
  child.stderr.resume()
  let done = false,
    requests = 0
  const stop = () => child.kill('SIGKILL')
  signal.addEventListener('abort', stop, { once: true })
  const forward = async (id: number, raw: string) => {
    try {
      if (++requests > b.settings.maxSteps + 4 || raw.length > 4000000)
        throw Error()
      const payload = JSON.parse(raw)
      if (payload.model !== conn.model || !Array.isArray(payload.messages))
        throw Error()
      const r = await fetch(conn.endpoint + '/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: 'Bearer ' + process.env[conn.keyName],
          'Content-Type': 'application/json',
        },
        body: raw,
      })
      send({
        id,
        type: 'headers',
        status: r.status,
        mime: r.headers.get('content-type') || 'application/json',
      })
      if (r.body)
        for await (const chunk of r.body)
          send({
            type: 'chunk',
            id,
            data: Buffer.from(chunk).toString('base64'),
          })
      send({ type: 'end', id })
    } catch {
      send({ type: 'headers', id, status: 502, mime: 'application/json' })
      send({ type: 'end', id })
    }
  }
  try {
    signal.throwIfAborted()
    const lines = createInterface({ input: child.stdout })
    const { id, title, file, question, input } = t
    send({
      type: 'start',
      ...seed,
      task: {
        id,
        title,
        file,
        question,
        input,
        rubric: t.rubric ? 'text' : undefined,
      },
      batch: {
        model: b.model,
        visible: b.visible,
        fault: b.fault,
        settings: b.settings,
      },
    })
    for await (const line of lines) {
      const data = JSON.parse(line)
      if (data.type === 'request') {
        void forward(data.id, data.raw)
        continue
      }
      if (!['progress', 'done'].includes(data.type)) throw Error()
      b.version = data.version
      for (const field of [
        'session',
        'streamGap',
        'events',
        'hooks',
        'loaded',
        'calls',
        'tokens',
        'steps',
        'output',
        'artifact',
        'files',
        'error',
        'stop',
      ] as const) {
        if (Object.hasOwn(data.trial, field))
          Reflect.set(t, field, data.trial[field])
      }
      emit()
      done = data.type === 'done'
    }
    if ((await closed) !== 0 || !done) throw Error()
  } catch {
    t.error = parent.aborted
      ? '用户取消'
      : signal.aborted
        ? '容器执行超时'
        : 'Docker 任务失败，请检查镜像与服务'
  } finally {
    signal.removeEventListener('abort', stop)
    ctrl.abort()
    if (!done || child.exitCode !== 0) {
      stop()
      await remove()
    }
  }
}
