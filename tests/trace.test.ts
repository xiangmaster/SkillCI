import { test } from 'node:test'
import assert from 'node:assert/strict'
import { align, changes, replay, verdict } from '../src/trace.ts'
import { cases, trial } from '../src/tasks.ts'
import { impact } from '../src/impact.ts'
const read = { type: 'read', ms: 1, detail: 'ci.log · 完成' }
const write = { type: 'write', ms: 2, detail: 'result.json · 完成' }
test('重复读取定位到第二次，后续写入仍对齐', () => {
  assert.deepEqual(
    align([read, write], [read, read, write]).map((r) => r.kind),
    ['一致', '新增', '一致'],
  )
  assert.equal(align([read], [])[0].kind, '移除')
  assert.equal(align([read], [{ ...read, detail: 'a' }])[0].kind, '变化')
})
test('只关联同一会话的工具开始和结束', () => {
  const t = trial(cases[0], '')
  t.started = 100
  t.hooks = [
    { kind: 'tool.execute.before', call: 'x', session: 'a', at: 102 },
    { kind: 'tool.execute.before', call: 'x', session: 'b', at: 104 },
    { kind: 'tool.execute.after', call: 'x', session: 'b', at: 111 },
  ]
  assert.equal(replay(t)[2].detail, '7 ms')
})
test('区分证据不足、文件副作用和功能退化', () => {
  const a = trial(cases[0], '')
  const b = trial(cases[0], '')
  assert.equal(verdict(a, b), '证据不足')
  a.route = b.route = a.behavior = b.behavior = true
  b.files = changes({ a: '1', b: '2' }, { a: '2', c: '3' })
  assert.deepEqual(
    b.files.map((f) => f.action),
    ['修改', '删除', '新增'],
  )
  assert.equal(verdict(a, b), '检查文件副作用')
  b.behavior = false
  assert.equal(verdict(a, b), '产物退化')
})
const skill = (name: string, desc: string, body = '') =>
  '---\nname: ' + name + '\ndescription: ' + desc + '\n---\n' + body
const catalog = {
  'a/SKILL.md': skill('ci-diagnosis', '定位构建故障', '[工具](../common.py)'),
  'b/SKILL.md': skill('log-analysis', '分析日志', '[工具](../common.py)'),
  'common.py': '1',
}
test('共享依赖更新触达两个 Skill', () => {
  const d = impact(catalog, { ...catalog, 'common.py': '2' })
  assert.equal(d.affected.length, 2)
  assert.deepEqual(impact(catalog, catalog).selected, [])
})
test('删除、改名、描述扩大与断链回退', () => {
  assert.equal(impact(catalog, {}).fields['a/SKILL.md'][0], '删除')
  const changed = impact(catalog, {
    ...catalog,
    'a/SKILL.md': skill('ci-diagnosis', '定位构建故障分析日志'),
  })
  assert.ok(changed.fields['a/SKILL.md'].includes('description'))
  assert.ok(changed.affected.some((x) => x.name === 'log-analysis'))
  const renamed = impact(catalog, {
    ...catalog,
    'a/SKILL.md': skill('new-name', 'other'),
  })
  assert.ok(renamed.fields['a/SKILL.md'].includes('name'))
  assert.equal(renamed.fallback, true)
  assert.equal(
    impact(catalog, { 'a/SKILL.md': catalog['a/SKILL.md'] }).fallback,
    true,
  )
})
