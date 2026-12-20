import test from 'node:test'
import assert from 'node:assert/strict'
import { fresh } from '../src/baseline.ts'
import { compareRuns, recovery } from '../src/regression.ts'
function run() {
  const r = fresh('fixture')
  r.version = '1.19.0'
  r.ended = Date.now()
  for (const t of r.results) {
    t.status = 'passed'
    t.behavior = t.route = true
  }
  return r
}
test('仅相同条件下的路由或产物退化导致回归退出码', () => {
  const a = run(),
    b = run()
  b.fingerprint = 'edited'
  b.results[0].calls++
  assert.equal(compareRuns(a, b).exitCode, 0)
  b.results[0].route = false
  b.results[1].behavior = false
  assert.equal(compareRuns(a, b).regressions, 2)
  assert.equal(compareRuns(a, b).exitCode, 1)
  b.results.pop()
  assert.equal(compareRuns(a, b).exitCode, 2)
})
test('环境、任务、取消和故障条件不一致时不做归因', () => {
  const a = run()
  for (const change of [
    { version: 'other' },
    { projectId: 'other' },
    { fault: true },
    { ended: 0 },
    { id: a.id },
  ]) {
    assert.equal(compareRuns(a, { ...run(), ...change }).regressions, null)
  }
  const b = run()
  b.results[0].input += '!'
  assert.equal(compareRuns(a, b).exitCode, 2)
  b.results[0].status = 'cancelled'
  assert.equal(compareRuns(a, b).exitCode, 2)
})
test('恢复需要匹配注入事件、失败调用和完成状态', () => {
  const a = run(),
    t = a.results[0]
  assert.equal(recovery(t), '未命中')
  t.hooks = [{ at: 1, call: '1', kind: 'fault.read' }]
  assert.equal(recovery(t), '缺少失败证据')
  t.events = [{ ms: 1, call: '1', type: 'read', detail: 'ci.log · 失败' }]
  assert.equal(recovery(t), '故障后通过')
  t.status = 'failed'
  assert.equal(recovery(t), '故障后未通过')
})
