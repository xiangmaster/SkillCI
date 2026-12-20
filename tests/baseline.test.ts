import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cases, trial, record, finish } from '../src/tasks.ts'
import { scan } from '../src/core.ts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
function grade(i: number, name: string, artifact: string, valid = true) {
  const t = trial(cases[i], '')
  if (name)
    record(
      t,
      JSON.stringify({
        type: 'tool_use',
        part: {
          tool: 'skill',
          state: { status: 'completed', metadata: { name } },
        },
      }),
      120,
    )
  if (valid)
    record(
      t,
      JSON.stringify({
        type: 'step_finish',
        part: { reason: 'stop', tokens: { input: 72, output: 15 } },
      }),
      400,
    )
  t.artifact = artifact
  finish(t)
  return t
}
test('独立按 JSON 字段和类型检查产物', () => {
  const t = grade(0, 'ci-diagnosis', '{"exit":17,"step":"unit-test"}')
  assert.equal(t.status, 'passed')
  assert.equal(t.tokens, 87)
  assert.equal(
    grade(0, 'ci-diagnosis', '{"exit":"17","step":"unit-test"}').behavior,
    false,
  )
})
test('错误路由不抹去正确的产物', () => {
  const t = grade(2, 'log-analysis', '{"sum":61}')
  assert.equal(t.route, false)
  assert.equal(t.behavior, true)
})
test('缺失产物不通过，进程异常不计入负例', () => {
  assert.equal(grade(2, '', '').status, 'failed')
  assert.equal(grade(2, '', '{"sum":61}', false).route, null)
})
test('失败加载和 API 故障保持未知', () => {
  for (const line of [
    '{"type":"error","error":{"code":401}}',
    '{"type":"tool_use","part":{"tool":"skill","state":{"status":"error"}}}',
  ]) {
    const t = trial(cases[2], '')
    record(t, line, 5)
    t.stop = true
    finish(t)
    assert.equal(t.status, 'error')
    assert.equal(t.route, null)
  }
})
test('缺失脚本与引用形成诊断', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skillci-check-'))
  try {
    writeFileSync(
      join(dir, 'SKILL.md'),
      '---\nname: demo\ndescription: Test\n---\n[参考](references/missing.md) [脚本](scripts/test.py)',
    )
    assert.equal(
      scan(dir)[0].issues.filter((m) => m.startsWith('引用')).length,
      2,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('样例输入被权限阻断时不判模型退化', () => {
  const t = trial(cases[0], '')
  record(
    t,
    JSON.stringify({
      type: 'tool_use',
      part: {
        tool: 'read',
        state: {
          status: 'error',
          input: { filePath: '/tmp/repo/ci.log' },
          error: 'Permission denied',
        },
      },
    }),
    12,
  )
  finish(t)
  assert.equal(t.error, '测试文件权限受限')
  assert.equal(t.behavior, null)
})
