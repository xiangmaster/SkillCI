import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh, representative } from '../src/baseline.ts'
import { starter, validate } from '../src/projects.ts'
import { selectChanges } from '../src/selection.ts'
import { contexts, verdict } from '../src/trace.ts'
import { ingest } from '../src/sdk.ts'
import { schedule, decide, type Study } from '../src/sampling.ts'
import { trial, cases } from '../src/tasks.ts'
import type { Part } from '@opencode-ai/sdk/v2/client'

function result(ok = true) {
  const t = trial(cases[0], 'input')
  t.status = ok ? 'passed' : 'failed'
  t.route = true
  t.behavior = ok
  t.tokens = 10
  t.files = []
  return t
}
function study(): Study {
  return {
    base: '1',
    attempts: 0,
    tokens: 0,
    unknown: 0,
    max: 8,
    timeLimit: 60,
    tokenLimit: 100,
    stop: '',
    samples: [{ id: 'ci', risk: false, pairs: [], status: '' }],
  }
}
test('初筛交替顺序，稳定两对停止，退化跑满四对', async () => {
  for (const regression of [false, true]) {
    const s = study(),
      order: string[] = []
    await schedule(
      s,
      false,
      new AbortController().signal,
      async (_, side) => {
        order.push(side)
        return result(!regression || side === 'base')
      },
      () => {},
    )
    assert.deepEqual(order.slice(0, 4), ['base', 'head', 'head', 'base'])
    assert.equal(s.attempts, regression ? 8 : 4)
    assert.equal(s.samples[0].status, regression ? '疑似回归' : '稳定通过')
    assert.equal(s.tokens, s.attempts * 10)
  }
})
test('预算、未知用量和取消不会冒充有效配对', async () => {
  for (const mode of ['time', 'token', 'cancel', 'missing', 'count']) {
    const c = new AbortController(),
      s = study()
    if (mode === 'token') s.tokenLimit = 5
    if (mode === 'time') s.timeLimit = 0
    if (mode === 'count') s.max = 1
    await schedule(
      s,
      false,
      c.signal,
      async () => {
        const t = result()
        if (mode === 'cancel') c.abort()
        if (mode === 'missing') t.tokens = null
        return t
      },
      () => {},
    )
    assert.ok(s.attempts <= 1)
    assert.equal(decide(s.samples[0], false).n, 0)
    assert.equal(s.samples[0].status, '证据不足')
  }
})
test('按项目与历史选择，未改动正例可以跳过，负例保留', () => {
  const a = validate(starter())
  for (const s of a.skills)
    s.content = s.content.replace(
      /^description:.+$/m,
      'description: ' + (s.name === 'ci-diagnosis' ? 'pipeline' : 'service'),
    )
  const b = structuredClone(a)
  b.skills.find((s) => s.name === 'ci-diagnosis')!.content += '\nextra'
  const h = fresh('fixture', a)
  h.ended = Date.now()
  for (const t of h.results) {
    t.status = 'passed'
    t.loaded = t.expected ? [t.expected] : []
  }
  assert.deepEqual(
    selectChanges(a, b, [h]).selected.map((t) => t.id),
    ['ci', 'math', 'mixed'],
  )
  h.results[1].loaded = ['ci-diagnosis']
  assert.equal(selectChanges(a, b, [h]).selected.length, 4)
  assert.equal(selectChanges(a, b, []).selected.length, 4)
  assert.equal(selectChanges(a, a, [h]).selected.length, 0)
  b.skills[0].content += '\n[broken](none.txt)'
  assert.ok(selectChanges(a, b, [h]).fallback)
})
test('跨会话事件过滤，重复终态去重，保留相对路径及候选', () => {
  const t = result()
  t.session = 's'
  const part = {
    type: 'tool',
    tool: 'read',
    sessionID: 's',
    id: 'p',
    callID: 'c',
    messageID: 'm',
    state: {
      status: 'completed',
      output: '',
      title: 'read',
      metadata: {},
      time: { start: 0, end: 1 },
      input: { filePath: '/repo/lib/a.txt' },
    },
  } as Part
  ingest(
    t,
    [part, part, { ...part, id: 'q', sessionID: 'other' }],
    '/repo',
    new Set(),
  )
  assert.equal(t.calls, 1)
  assert.equal(t.events[0].detail, 'lib/a.txt · 完成')
  t.hooks = [
    { kind: 'context.request', at: 1, session: 's' },
    { kind: 'context.candidate', at: 2, session: 's', target: 'a' },
    { kind: 'context.unknown', at: 3, session: 's' },
  ]
  assert.deepEqual(contexts(t), [['a'], null])
})
test('仅连续成功读可交换，跨写入不可交换', () => {
  const a = result(),
    b = result()
  const x = { type: 'read', detail: 'a · 完成', ms: 1 },
    y = { ...x, detail: 'b · 完成' },
    z = { ...x, type: 'write' }
  a.events = [x, y, z]
  b.events = [y, x, z]
  assert.equal(verdict(a, b), '等价读取顺序')
  b.events = [y, z, x]
  assert.equal(verdict(a, b), '路径不同')
})

test('预算耗尽后保留已完成的有效对，汇总行与样本状态互不影响', async () => {
  const s = study()
  s.max = 2
  await schedule(
    s,
    false,
    new AbortController().signal,
    async () => result(),
    () => {},
  )
  const sample = s.samples[0]
  const row = representative(sample.pairs[0].head!, false)
  row.status = 'skipped'
  assert.equal(decide(sample, false).n, 1)
  assert.equal(sample.status, '证据不足')
})
import { compareRuns } from '../src/regression.ts'
test('增量对比只放行明确排除的任务，手动漏选仍提示复核', () => {
  const a = validate(starter())
  for (const s of a.skills)
    s.content = s.content.replace(
      /^description:.+$/m,
      'description: ' + (s.name === 'ci-diagnosis' ? 'pipeline' : 'service'),
    )
  const head = structuredClone(a)
  head.skills.find((s) => s.name === 'ci-diagnosis')!.content += '\nextra'
  const b = fresh('m', a)
  b.ended = Date.now()
  b.version = 'v'
  for (const t of b.results) {
    t.status = 'passed'
    t.route = t.behavior = true
  }
  const h = structuredClone(b)
  h.id = 'head'
  h.baseId = b.id
  h.selection = selectChanges(a, head, [b])
  h.results = h.results.filter((t) => t.id !== 'service')
  assert.equal(compareRuns(b, h).exitCode, 0)
  h.results.pop()
  assert.equal(compareRuns(b, h).exitCode, 2)
})
