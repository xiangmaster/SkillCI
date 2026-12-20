import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { scan, example, fingerprint, evaluate } from './core.ts'

const run = promisify(execFile)
const cases = [
  {
    title: '流水线失败定位',
    kind: '正例',
    prompt: 'CI 的 test 步骤退出码为 2，请定位失败步骤。',
    expected: 'ci-diagnosis',
    call: 'ci-diagnosis',
    answer: 'test: exit 2',
  },
  {
    title: '提取请求标识',
    kind: '正例',
    prompt: '从服务日志 ERROR request_id=req-42 提取请求 ID。',
    expected: 'log-analysis',
    call: 'log-analysis',
    answer: 'req-42',
  },
  {
    title: '跳过无关任务',
    kind: '负例',
    prompt: '计算 17 + 25，只输出数字。',
    expected: null,
    call: null,
    answer: '42',
  },
  {
    title: '区分日志与构建失败',
    kind: '竞争',
    prompt: '从 CI 日志中定位失败步骤，build 返回 1，deploy 已取消。',
    expected: 'ci-diagnosis',
    call: 'ci-diagnosis',
    answer: 'build: exit 1',
  },
]
export async function probe() {
  const skills = scan(example)
  if (skills.some((s) => s.issues.length))
    throw Error('请先修复 Skill 目录中的错误')
  const home = mkdtempSync(join(tmpdir(), 'skillci-'))
  const cwd = join(home, 'repo')
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: 'true',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
  }
  const invoke = async (...args: string[]) => {
    const proc = run('opencode', args, {
      cwd,
      env,
      killSignal: 'SIGKILL',
      timeout: 20000,
      maxBuffer: 4000000,
    })
    proc.child.stdin?.end()
    return (await proc).stdout
  }
  let current = cases[0]
  const server = createServer(async (req, res) => {
    try {
      let raw = ''
      for await (const b of req) raw += b
      const { messages, tools } = JSON.parse(raw)
      const tool = tools?.find((t: any) => t.function.name === 'skill')
      const call =
        current.call && tool && !messages.some((m: any) => m.role === 'tool')
      const arg = tool?.function.parameters?.properties?.id ? 'id' : 'name'
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'skill',
                  arguments: JSON.stringify({ [arg]: current.call }),
                },
              },
            ],
          }
        : { content: current.answer }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const [d, f] of [
        [{ role: 'assistant' }, null],
        [delta, null],
        [{}, call ? 'tool_calls' : 'stop'],
      ]) {
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'chatcmpl-1',
              model: 'fixture',
              object: 'chat.completion.chunk',
              created: 1,
              choices: [{ index: 0, delta: d, finish_reason: f }],
            }) +
            '\n\n',
        )
      }
      res.end('data: [DONE]\n\n')
    } catch {
      res.writeHead(400).end()
    }
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = (server.address() as { port: number }).port
    for (const s of skills) {
      if (!/^\.opencode\/skills\/[a-z0-9-]+\/SKILL\.md$/.test(s.path))
        throw Error('探针仅接受示例目录的一级 Skill')
      mkdirSync(join(cwd, '.opencode/skills', s.name), { recursive: true })
      writeFileSync(join(cwd, s.path), readFileSync(join(example, s.path)))
    }
    writeFileSync(
      join(cwd, 'opencode.json'),
      JSON.stringify({
        enabled_providers: ['localtest'],
        model: 'localtest/fixture',
        small_model: 'localtest/fixture',
        provider: {
          localtest: {
            npm: '@ai-sdk/openai-compatible',
            name: 'Fixture',
            options: {
              baseURL: 'http://127.0.0.1:' + port + '/v1',
              apiKey: 'fixture',
            },
            models: { fixture: { name: 'Fixture' } },
          },
        },
        permission: { '*': 'deny', skill: 'allow' },
      }),
    )
    const version = (await invoke('--version')).trim()
    const catalog: { name: string; location: string }[] = JSON.parse(
      await invoke('debug', 'skill', '--pure'),
    )
    const visible = catalog
      .filter((s) => s.location !== '<built-in>')
      .map((s) => s.name)
    const builtins = catalog
      .filter((s) => s.location === '<built-in>')
      .map((s) => s.name)
    if (
      visible.sort().join() !==
      skills
        .map((s) => s.name)
        .sort()
        .join()
    )
      throw Error('OpenCode 目录与扫描结果不一致')
    const results = []
    for (const c of cases) {
      current = c
      const start = Date.now()
      const raw = await invoke(
        'run',
        '--pure',
        '--format',
        'json',
        '-m',
        'localtest/fixture',
        c.prompt,
      )
      results.push({
        ...c,
        ...evaluate(raw, c.expected, c.answer),
        ms: Date.now() - start,
      })
    }
    return {
      version,
      visible,
      builtins,
      results,
      at: Date.now(),
      fingerprint: fingerprint(skills),
    }
  } finally {
    server.close()
    rmSync(home, { recursive: true, force: true })
  }
}
