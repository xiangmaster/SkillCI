import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { replayStudy, routing, type extract } from '../src/benchmark.ts'
const fixture = (): ReturnType<typeof extract> =>
  JSON.parse(readFileSync('bench/trials.json', 'utf8'))
const report = JSON.parse(readFileSync('bench/report.json', 'utf8'))
test('published ablation uses only the first full base for selection and counts calibration', () => {
  const rows = fixture()
  const result = replayStudy(rows)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), report.study)
  assert.deepEqual(
    result.strategies.map((r) => r.count),
    [32, 18, 20, 14],
  )
  assert.deepEqual(
    result.strategies.map((r) => r.found),
    Array(4).fill(['service']),
  )
  assert(rows.every((r) => r.results.every((t) => t.behavior)))
  rows[7].results[0].status = 'failed'
  rows[7].results[0].route = false
  const later = replayStudy(rows)
  assert.equal(later.tasks[0].selected, false)
  assert.equal(later.tasks[0].need, 2)
})
test('incomplete, inconsistent and incompatible samples fail closed', () => {
  const a = fixture()
  assert.throws(() => replayStudy(a.slice(0, 7)))
  a[2].results[0].tokens = null
  assert.throws(() => replayStudy(a))
  const b = fixture()
  b[4].fingerprint = 'unexpected'
  assert.throws(() => replayStudy(b))
  const c = fixture()
  c[3].results[1].route = false
  assert.throws(() => replayStudy(c))
})
test('offline retrieval and mutation results reproduce from the pinned catalog', () => {
  const r = routing()
  assert.deepEqual(r, report.route)
  assert.equal(r.skills, 30)
  assert.equal(new Set(r.ranks.map((x) => x.id)).size, 210)
  assert.equal(r.changes.length, 150)
  assert(r.changes.every((c) => c.missedDirect === 0))
})
import { impact } from '../src/impact.ts'
test('projected upstream additions and spacing edits require review without asserting model failure', () => {
  const history = JSON.parse(readFileSync('bench/history.json', 'utf8'))
  const catalog = JSON.parse(readFileSync('bench/catalog.json', 'utf8'))
  for (const change of history) {
    const tree = (side: 'before' | 'after') =>
      Object.fromEntries(
        change.names.map((name: string) => {
          const { description } = catalog.skills.find(
            (s: { name: string }) => s.name === name,
          )
          return [
            name + '/SKILL.md',
            '---\nname: ' +
              name +
              '\ndescription: ' +
              JSON.stringify(description) +
              '\n---\n' +
              (change[side] ?? '...'),
          ]
        }),
      )
    const r = impact(
      change.kind === 'addition' ? {} : tree('before'),
      tree('after'),
      change.names.map((expected: string) => ({
        expected,
        id: expected,
        exclude: [],
        file: 'a.txt',
        title: expected,
        kind: 'route',
        question: expected,
        answer: {},
      })),
    )
    assert.equal(r.affected.length, change.names.length)
    assert(
      Object.values(r.fields).every((fields) =>
        fields.includes(change.kind === 'addition' ? '新增' : 'instructions'),
      ),
    )
  }
})
