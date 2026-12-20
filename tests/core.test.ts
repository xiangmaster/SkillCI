import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, scan, example, fingerprint } from '../src/core.ts'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const stop = JSON.stringify({ type: 'step_finish', part: { reason: 'stop' } })
const answer = JSON.stringify({ type: 'text', part: { text: '42' } })
const skill = (status: string) =>
  JSON.stringify({
    type: 'tool_use',
    part: { tool: 'skill', state: { status, metadata: { name: 'demo' } } },
  })
const grade = (...events: string[]) => evaluate(events.join('\n'), null, '42')
test('发现 .opencode 下两个清单', () =>
  assert.deepEqual(
    scan(example).map((s) => s.name),
    ['ci-diagnosis', 'log-analysis'],
  ))
test('正常结束且无加载的负例通过', () =>
  assert.equal(grade(answer, stop).pass, true))
test('失败的加载不能算成功或负例通过', () =>
  assert.equal(grade(skill('error'), answer, stop).route, null))
test('加载了禁止的 Skill 时输出正确仍失败', () =>
  assert.equal(grade(skill('completed'), answer, stop).pass, false))
test('路由与输出独立', () =>
  assert.equal(
    evaluate([skill('completed'), answer, stop].join('\n'), 'demo', '43')
      .behavior,
    false,
  ))
test('缺失结束、错误和损坏事件均无法通过', () => {
  for (const seq of [
    [answer],
    ['bad', answer, stop],
    ['{}', answer, stop],
    ['{"type":"error"}', answer, stop],
  ])
    assert.equal(grade(...seq).pass, false)
})
test('修改内容后指纹变化，错误描述产生诊断', () => {
  const root = mkdtempSync(join(tmpdir(), 'fixture-'))
  try {
    const path = join(root, 'SKILL.md')
    writeFileSync(path, '---\nname: a\n---\n')
    const before = scan(root)
    assert.ok(before[0].issues.length)
    writeFileSync(path, '---\nname: b\n---\n')
    assert.notEqual(fingerprint(before), fingerprint(scan(root)))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
