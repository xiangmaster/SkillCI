import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const home = mkdtempSync(join(realpathSync(tmpdir()), 'skillci-host-'))
const cwd = join(home, 'repo')
mkdirSync(cwd)
const env = {
  HOME: home,
  PATH: process.env.PATH,
  OPENCODE_DISABLE_AUTOUPDATE: 'true',
  OPENCODE_DISABLE_MODELS_FETCH: 'true',
  OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
  npm_config_offline: 'true',
}
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const d of req) raw += d
  const { messages, tools } = JSON.parse(raw)
  const names = tools?.map((t) => t.function.name) ?? []
  const call =
    names.includes('skillci_demo') && !messages.some((m) => m.role === 'tool')
  console.log(
    'registered',
    names.filter((n) => n.startsWith('skillci_')),
  )
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const delta = call
    ? {
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'skillci_demo', arguments: '{}' },
          },
        ],
      }
    : { content: 'done' }
  for (const [d, f] of [
    [{ role: 'assistant' }, null],
    [delta, null],
    [{}, call ? 'tool_calls' : 'stop'],
  ])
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
  res.end('data: [DONE]\n\n')
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  execFileSync('node', ['plugin/install.mjs', cwd])
  writeFileSync(
    join(cwd, 'opencode.json'),
    JSON.stringify({
      model: 'local/fixture',
      small_model: 'local/fixture',
      enabled_providers: ['local'],
      provider: {
        local: {
          npm: '@ai-sdk/openai-compatible',
          name: 'mock',
          options: {
            baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
            apiKey: 'mock',
          },
          models: { fixture: { name: 'fixture', tool_call: true } },
        },
      },
    }),
  )
  const proc = spawn('opencode', ['run', '--command', 'skillci', 'demo'], {
    cwd,
    env,
    stdio: 'inherit',
    timeout: 85000,
  })
  assert.equal((await once(proc, 'close'))[0], 0)
  const { base, batch } = JSON.parse(
    readFileSync(join(cwd, '.skillci/plugin-latest.json')),
  )
  assert.deepEqual(
    [base.results[0].route, batch.results[0].route, batch.results[0].behavior],
    [true, false, true],
  )
  console.log('SkillCI slash command verified', batch.version)
} finally {
  server.close()
  rmSync(home, { recursive: true, force: true })
}
