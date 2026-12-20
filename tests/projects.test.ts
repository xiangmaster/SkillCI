import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  documentOf,
  starter,
  validate,
  project,
  saveProject,
  list,
} from '../src/projects.ts'
import { fresh } from '../src/baseline.ts'
import { matches } from '../src/tasks.ts'

test('only accept self-contained, uniquely named skill definitions', () => {
  assert.throws(() => documentOf('missing metadata'))
  assert.throws(() =>
    documentOf('---\nname: ../escape\ndescription: test\n---\ntest'),
  )
  const p = starter()
  p.skills.push(p.skills[0])
  assert.throws(() => validate(p), /同名/)
})
test('reject reserved paths, orphaned routes and invalid expectations', () => {
  const p = starter()
  for (const file of [
    '../test.txt',
    'AGENTS.md',
    'result.json',
    'opencode.json',
  ]) {
    assert.throws(
      () => validate({ ...p, tasks: [{ ...p.tasks[0], file }] }),
      /文件名/,
    )
  }
  assert.throws(
    () => validate({ ...p, skills: p.skills.slice(1) }),
    /目标 Skill/,
  )
  assert.throws(
    () => validate({ ...p, tasks: [{ ...p.tasks[0], answer: {} }] }),
    /预期结果/,
  )
})
test('selected tasks only, without reference answers in the prompt', () => {
  const p = validate(starter())
  const b = fresh('fixture', p, ['math'])
  assert.equal(b.projectId, p.id)
  assert.deepEqual(
    b.results.map((t) => t.id),
    ['math'],
  )
  assert.equal(b.results[0].expected, null)
  assert.ok(!b.results[0].prompt.includes('61'))
  assert.throws(() => fresh('fixture', p, []))
  assert.ok(matches('{"sum":61}', b.results[0].answer))
  assert.ok(!matches('{"sum":"61"}', b.results[0].answer))
  assert.ok(!matches('{"sum":61,"extra":1}', b.results[0].answer))
})
test('local project round trip and stale editor conflict', () => {
  const p = starter(),
    cwd = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), 'studio-test-'))
  try {
    process.chdir(dir)
    const saved = saveProject(p)
    assert.deepEqual(project(saved.id), saved)
    assert.equal(list()[0].id, saved.id)
    assert.throws(() => saveProject({ ...saved, updated: 0 }), /其他窗口/)
    assert.throws(() => project('../outside'))
  } finally {
    process.chdir(cwd)
    rmSync(dir, { recursive: true, force: true })
  }
})
