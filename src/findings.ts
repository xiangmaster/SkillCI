import type { Row } from './diagnose.ts'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
export function findings(rows: Row[]) {
  const groups = new Map<string, Row[]>()
  for (const t of rows) {
    const label = t.suite + '/' + t.id
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(t)
  }
  return [...groups.entries()].map(([task, group]) => {
    const arm = (key: string) => {
      const trials = group.filter((t) => t.arm === key)
      assert.deepEqual(trials.map((t) => t.round).sort(), [0, 1, 2, 3])
      assert(
        trials.every(
          (t) =>
            typeof t.behavior === 'boolean' &&
            typeof t.route === 'boolean' &&
            t.tokens != null &&
            Number.isSafeInteger(t.tokens) &&
            t.tokens >= 0,
        ),
      )
      return {
        passed: trials.filter((t) => t.route && t.behavior).length,
        route: trials.filter((t) => t.route).length,
        artifact: trials.filter((t) => t.behavior).length,
      }
    }
    assert.equal(group.length, 12)
    const base = arm('base'),
      head = arm('head'),
      rollback = arm('rollback')
    const regression = base.passed - head.passed >= 2
    const recovered =
      regression &&
      rollback.passed >= base.passed &&
      rollback.passed - head.passed >= 2
    const status = recovered
      ? '回退后恢复，描述为疑点'
      : regression
        ? '回退证据不足'
        : base.passed === 4 && head.passed === 4 && rollback.passed === 4
          ? '稳定通过'
          : '结果波动或持续失败'
    return { task, base, head, rollback, regression, recovered, status }
  })
}
export function summary(rows: Row[]) {
  const report = findings(rows)
  console.table(
    report.map(({ task, base, head, rollback, status }) => ({
      task,
      base: base.passed,
      head: head.passed,
      rollback: rollback.passed,
      status,
    })),
  )
  console.log(
    'Tokens',
    rows.reduce((n, t) => n + t.tokens!, 0),
    '回退额外用量',
    rows.filter((t) => t.arm === 'rollback').reduce((n, t) => n + t.tokens!, 0),
  )
}
if (import.meta.main)
  summary(
    JSON.parse(readFileSync(process.argv[2] ?? 'bench/field.json', 'utf8')),
  )
