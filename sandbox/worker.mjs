// The only model transport is the parent pipe. No host credentials or mounts.
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  lstatSync,
  rmSync,
} from 'node:fs'
import { tmpdir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { sdkExecute } from '../src/sdk.ts'
import { trial } from '../src/tasks.ts'
import { collect, snapshot } from '../src/capture.ts'
import { changes } from '../src/trace.ts'
if (process.argv.includes('--isolated')) {
  const root = readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .map((line) => line.split(' '))
    .find((parts) => parts[4] === '/')
  if (
    process.getuid() !== 1000 ||
    !root?.[5].split(',').includes('ro') ||
    Object.values(networkInterfaces())
      .flat()
      .some((address) => address && !address.internal) ||
    !/^NoNewPrivs:\s+1$/m.test(readFileSync('/proc/self/status', 'utf8')) ||
    process.env.SKILLCI_TOKEN
  )
    throw Error('Docker isolation check failed')
}
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
const responses = new Map()
let counter = 0
const server = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions' || req.method !== 'POST')
    return res.writeHead(404).end()
  const id = ++counter
  let raw = ''
  req.setEncoding('utf8')
  for await (const data of req) {
    raw += data
    if (raw.length > 4000000) return res.writeHead(413).end()
  }
  responses.set(id, res)
  res.on('close', () => responses.delete(id))
  send({ type: 'request', id, raw })
})
const input = createInterface({ input: process.stdin })
const controller = new AbortController()
let started = false
input.on('close', () => controller.abort())
input.on('line', (line) => {
  const data = JSON.parse(line)
  if (!started && data.type === 'start') {
    started = true
    run(data)
      .catch(() => {
        send({ type: 'error' })
        process.exitCode = 1
      })
      .finally(() => {
        input.close()
        process.stdin.pause()
        server.closeAllConnections()
        server.close()
      })
    return
  }
  const response = responses.get(data.id)
  if (!response) return
  if (data.type === 'headers')
    response.writeHead(data.status, { 'content-type': data.mime })
  else if (data.type === 'chunk')
    response.write(Buffer.from(data.data, 'base64'))
  else if (data.type === 'end') response.end()
  else response.destroy()
})
async function run({ task, skills, config, batch }) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'skillci-live-')),
    cwd = join(home, 'repo')
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    config.provider.baseline.options = {
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
      apiKey: 'local-only',
    }
    for (const s of skills) {
      if (!/^[a-z0-9-]+$/.test(s.name)) throw Error()
      const dir = join(cwd, '.opencode/skills', s.name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'SKILL.md'), s.content)
    }
    mkdirSync(join(cwd, '.opencode/plugins'), { recursive: true })
    writeFileSync(
      join(cwd, '.opencode/plugins/skillci.js'),
      readFileSync(new URL('../src/hook.mjs', import.meta.url)),
    )
    if (!/^[a-zA-Z0-9_-]+\.(txt|csv|log|md|json)$/i.test(task.file))
      throw Error()
    writeFileSync(join(cwd, task.file), task.input)
    writeFileSync(join(cwd, 'opencode.json'), JSON.stringify(config))
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      SKILLCI_TRACE: join(home, 'trace.jsonl'),
      SKILLCI_FAIL_READ: batch.fault ? join(cwd, task.file) : '',
      npm_config_offline: 'true',
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
    }
    const version = execFileSync('opencode', ['--version'], {
      env,
      cwd,
      encoding: 'utf8',
      timeout: 10000,
    }).trim()
    const t = trial(task, task.input)
    t.started = Date.now()
    const before = snapshot(cwd)
    const emit = (done = false) => {
      t.hooks = collect(env.SKILLCI_TRACE, (x) => x)
      const {
        session,
        streamGap,
        events,
        hooks,
        loaded,
        calls,
        tokens,
        steps,
        output,
        artifact,
        files,
        error,
        stop,
      } = t
      send({
        type: done ? 'done' : 'progress',
        version,
        trial: {
          session,
          streamGap,
          events,
          hooks,
          loaded,
          calls,
          tokens,
          steps,
          output,
          artifact,
          files,
          error,
          stop,
        },
      })
    }
    await sdkExecute(cwd, env, t, batch, controller.signal, () => emit())
    t.files = changes(before, snapshot(cwd))
    const path = join(cwd, task.rubric ? 'result.txt' : 'result.json')
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size <= 8192)
      t.artifact = readFileSync(path, 'utf8')
    emit(true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
