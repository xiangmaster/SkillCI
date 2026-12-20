import { bridge } from './docker.ts'
import { spawn } from 'node:child_process'
import { executionOptions } from './pool.ts'
// Offline transport fixture. OpenCode still performs every filesystem operation.
import { createServer } from 'node:http'
import { recovery } from './regression.ts'
import { once } from 'node:events'
import { paired, fresh, runBatch } from './baseline.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { cases } from './tasks.ts'
import { starter, validate } from './projects.ts'
import { contexts } from './trace.ts'
import assert from 'node:assert/strict'
let hang: AbortController | undefined
const server = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const data of req) raw += data
    const { messages, tools } = JSON.parse(raw)
    if (JSON.parse(raw).response_format?.type === 'json_object') {
      const data = JSON.parse(messages[1].content)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  pass: data.response === 'first error: unit-test',
                  reason: '核对失败步骤',
                }),
              },
            },
          ],
          usage: { total_tokens: 23 },
        }),
      )
      return
    }
    const text = raw.includes('/result.txt')
    const root = JSON.stringify(messages).match(
      /(\/[^ "\\\n]*skillci-live-[^/]+\/repo)/,
    )?.[1]
    const step = messages.filter((x: any) => x.role === 'tool').length
    const id = tools?.find((x: any) => x.function.name === 'skill')?.function
      .parameters.properties.id
      ? 'id'
      : 'name'
    if (hang) {
      hang.abort()
      return
    }
    const task = cases.find((t) => raw.includes('/' + t.file)) ?? cases[0]
    const read = ['read', { filePath: root + '/' + task.file }]
    const calls = [
      ...(task.expected ? [['skill', { [id]: task.expected }]] : []),
      read,
      ...(extra ? [read] : []),
      [
        'write',
        {
          filePath: root + (text ? '/result.txt' : '/result.json'),
          content: text
            ? 'first error: unit-test'
            : JSON.stringify(task.answer),
        },
      ],
    ]
    const call = root && tools?.length ? calls[step] : null
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'call_' + step,
              type: 'function',
              function: { name: call[0], arguments: JSON.stringify(call[1]) },
            },
          ],
        }
      : { content: 'done' }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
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
  } catch {
    res.writeHead(400).end()
  }
})
let extra = false
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
if (!address || typeof address === 'string') throw Error('本地端口不可用')
process.env.SKILLCI_DEMO = 'fixture-only'
const pair = []
try {
  if (process.argv.includes('--stage3')) {
    const conn = {
      model: 'fixture',
      keyName: 'SKILLCI_DEMO',
      endpoint: 'http://127.0.0.1:' + address.port + '/v1',
    }
    const batch = fresh('fixture')
    batch.results = batch.results.slice(0, 2)
    const t = batch.results[0]
    t.rubric = '识别出 unit-test'
    t.prompt = t.prompt.replace('result.json', 'result.txt')
    batch.judgeEnabled = true
    batch.execution = executionOptions(
      2,
      0,
      process.argv.includes('--docker') ? 'docker' : 'local',
    )
    const signal = new AbortController().signal
    let peak = 0
    await runBatch(
      batch,
      conn,
      signal,
      () => {
        peak = Math.max(
          peak,
          batch.results.filter((r) => r.status === 'running').length,
        )
      },
      '.skillci/verify',
    )
    console.log(
      'parallel',
      peak,
      batch.results.map((r) => [r.status, r.error, r.judgment]),
    )
    for (const r of batch.results)
      if (r.error)
        console.log(
          r.id,
          r.events.map((e) => [e.type, e.detail]),
          r.hooks.map((h) => h.kind),
        )
    assert.equal(peak, 2)
    assert.ok(batch.results.every((r) => r.status === 'passed'))
    assert.equal(t.judgment?.tokens, 23)
    if (!process.argv.includes('--docker')) {
      const trial = fresh('fixture').results[0]
      const skills = starter().skills
      const config = {
        model: 'baseline/fixture',
        small_model: 'baseline/fixture',
        enabled_providers: ['baseline'],
        provider: {
          baseline: {
            npm: '@ai-sdk/openai-compatible',
            name: 'SkillCI',
            models: { fixture: { name: 'fixture', tool_call: true } },
          },
        },
        permission: {
          '*': 'deny',
          skill: 'allow',
          read: 'allow',
          edit: 'allow',
        },
      }
      const child = spawn(process.execPath, ['sandbox/worker.mjs'], {
        env: { PATH: process.env.PATH },
      })
      await bridge(
        child,
        trial,
        batch,
        { config, skills },
        conn,
        signal,
        () => {},
        async () => {},
      )
      console.log('worker transport', trial.error, trial.calls, trial.artifact)
      assert.ok(!trial.error && trial.stop && trial.calls === 3)
      assert.deepEqual(JSON.parse(trial.artifact), trial.answer)
    }
  } else if (process.argv.includes('--verify')) {
    const conn = {
      model: 'fixture',
      keyName: 'SKILLCI_DEMO',
      endpoint: 'http://127.0.0.1:' + address.port + '/v1',
    }
    const dir = '.skillci/verify'
    const normal = new AbortController()
    for (const runtime of ['sdk', 'cli'] as const) {
      const batch = fresh('fixture')
      batch.runtime = runtime
      await runBatch(batch, conn, normal.signal, () => {}, dir)
      console.log(
        batch.version,
        runtime,
        batch.results.map((t) => [t.id, t.status, t.error]),
      )
      for (const t of batch.results) {
        assert.equal(t.status, 'passed')
        if (runtime === 'sdk')
          assert.ok(
            t.session && contexts(t).some((x) => x?.includes('ci-diagnosis')),
          )
      }
    }
    const plan = validate(starter())
    const head = structuredClone(plan)
    head.skills[0].content += '\nCheck carefully.'
    const test = fresh('fixture', head, ['ci'])
    await paired(
      test,
      conn,
      normal.signal,
      () => {},
      plan,
      head,
      { max: 8, tokenLimit: 10000, timeLimit: 120 },
      dir,
    )
    console.log(
      'paired',
      test.study?.stop,
      test.study?.samples[0].status,
      test.study?.attempts,
    )
    assert.equal(test.study?.attempts, 4)
    assert.equal(test.study?.samples[0].status, '稳定通过')
    const gap = fresh('fixture')
    gap.results = gap.results.slice(0, 1)
    const realFetch = globalThis.fetch
    let submits = 0
    globalThis.fetch = async (input, options) => {
      const req = new Request(input, options)
      if (req.url.includes('/prompt_async')) submits++
      const response = await realFetch(req)
      if (!req.url.endsWith('/event') || !response.body) return response
      const reader = response.body.getReader()
      const first = await reader.read()
      await reader.cancel()
      return new Response(first.value, { headers: response.headers })
    }
    try {
      await runBatch(gap, conn, normal.signal, () => {}, dir)
    } finally {
      globalThis.fetch = realFetch
    }
    console.log(
      'stream gap recovered',
      gap.results[0].streamGap,
      'submissions',
      submits,
    )
    assert.equal(gap.results[0].streamGap, true)
    assert.equal(gap.results[0].status, 'passed')
    assert.equal(gap.results[0].calls, 3)
    assert.equal(submits, 1)
    const stop = fresh('fixture')
    hang = new AbortController()
    await runBatch(stop, conn, hang.signal, () => {}, dir)
    assert.equal(stop.results[0].status, 'cancelled')
    console.log('cancelled', stop.results[0].session)
    hang = undefined
  } else
    for (extra of [false, true]) {
      const b = fresh('fixture')
      b.results = b.results.slice(0, 1)
      b.fault = extra
      await runBatch(
        b,
        {
          model: 'fixture',
          keyName: 'SKILLCI_DEMO',
          endpoint: 'http://127.0.0.1:' + address.port + '/v1',
        },
        new AbortController().signal,
        () => {},
        '.skillci/demo',
      )
      const t = b.results[0]
      console.log(
        b.version,
        extra ? 'Head' : 'Base',
        t.status,
        t.calls,
        t.hooks.length,
        t.ms,
        t.error,
      )
      if (
        t.status !== 'passed' ||
        t.calls !== (extra ? 4 : 3) ||
        !t.hooks.some((h) => h.kind === 'chat.params') ||
        (extra && recovery(t) !== '故障后通过') ||
        !t.events
          .filter(
            (e) =>
              e.call &&
              !t.hooks.some(
                (h) => h.kind === 'fault.read' && h.call === e.call,
              ),
          )
          .every((e) =>
            ['tool.execute.before', 'tool.execute.after'].every((kind) =>
              t.hooks.some((h) => h.call === e.call && h.kind === kind),
            ),
          )
      )
        throw Error('轨迹验收失败')
      t.tokens = null
      pair.push(b)
    }
  mkdirSync('.skillci/demo', { recursive: true })
  if (pair.length)
    writeFileSync('.skillci/demo/pair.json', JSON.stringify(pair, null, 2))
} finally {
  server.close()
}
