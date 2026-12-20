import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suites, restore, type Row } from '../src/diagnose.ts'
import { Journal } from '../src/journal.ts'
import { findings } from '../src/findings.ts'
import { trial } from '../src/tasks.ts'
test('reverting one field preserves candidate instructions and control tasks', () => {
  const { base, head, name } = suites()[0]
  const old = structuredClone(head)
  const p = restore(base, head, name)
  assert.deepEqual(head, old)
  assert.deepEqual(p.tasks, head.tasks)
  assert.equal(p.skills[0].description, base.skills[0].description)
  assert.match(p.skills[0].content, /不添加解释/)
  assert.throws(() => restore(base, base, name))
})
test('SQLite resume reuses finished slots but never pays twice for uncertain slots', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skillci-resume-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'test.sqlite')
  let db = new Journal(path),
    calls = 0
  const task = suites()[0].base.tasks[0]
  const sample = async () => {
    calls++
    return { ...trial(task, task.input), status: 'passed', tokens: 34 }
  }
  db.start('a', { model: 1 }, 3)
  await db.once('a', '0', sample)
  await assert.rejects(
    db.once('a', '1', async () => {
      throw Error('interrupted')
    }),
  )
  db.close()
  db = new Journal(path)
  db.start('a', { model: 1 }, 3)
  assert.throws(() => db.start('a', { model: 2 }, 3))
  assert.equal((await db.once('a', '0', sample)).tokens, 34)
  await assert.rejects(db.once('a', '1', sample))
  await db.once('a', '2', sample)
  await assert.rejects(db.once('a', '3', sample))
  assert.equal(calls, 2)
  db.close()
})
test('a failed rollback stays uncertain and incomplete trials cannot establish attribution', () => {
  const rows: Row[] = ['base', 'head', 'rollback'].flatMap((arm) =>
    [0, 1, 2, 3].map((round) => ({
      arm,
      round,
      suite: 'x',
      id: 'a',
      route: arm === 'base',
      behavior: true,
      tokens: 100,
      ms: 1,
      calls: 2,
    })),
  )
  assert.equal(findings(rows)[0].recovered, false)
  assert.throws(() => findings(rows.slice(1)))
  for (const row of rows) if (row.arm === 'rollback') row.route = true
  assert.equal(findings(rows)[0].recovered, true)
})
import { readFileSync } from 'node:fs'
test('96 independent observations reproduce the three-arm result with two controls', () => {
  const rows: Row[] = JSON.parse(readFileSync('bench/field.json', 'utf8'))
  assert.equal(rows.length, 96)
  assert(rows.every((t) => t.behavior === true))
  const cases = findings(rows)
  const goals = suites().flatMap((s) =>
    s.base.tasks.filter((t) => t.expected).map((t) => s.key + '/' + t.id),
  )
  assert.deepEqual(
    cases
      .filter((c) => c.recovered)
      .map((c) => c.task)
      .sort(),
    goals.sort(),
  )
  assert.equal(cases.filter((c) => c.regression).length, 6)
  assert.equal(rows.filter((t) => t.arm === 'head' && !t.route).length, 21)
  assert.equal(
    rows.reduce((n, t) => n + t.tokens!, 0),
    1308709,
  )
})
test('automatic diagnosis preserves fields after a multiline YAML description', () => {
  const { base, head } = suites()[0]
  head.skills[0].content = head.skills[0].content.replace(
    /^description: .*$/m,
    'description: |\n  new scope\nallowed-tools: read',
  )
  const result = restore(base, head, 'auto')
  assert.match(result.skills[0].content, /\nallowed-tools: read\n/)
})
