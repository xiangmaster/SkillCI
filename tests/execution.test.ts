import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pool, executionOptions } from '../src/pool.ts'
import { parseJudgment } from '../src/judge.ts'
import { dockerArgs } from '../src/docker.ts'
import { starter, validate } from '../src/projects.ts'
import { fresh, runBatch } from '../src/baseline.ts'
import { finish } from '../src/tasks.ts'
import { verdict } from '../src/trace.ts'

test('并发上限、排队取消与配置校验', async () => {
  const ctrl = new AbortController()
  let active = 0,
    peak = 0,
    total = 0
  await pool([1, 2, 3, 4], 2, ctrl.signal, async () => {
    peak = Math.max(peak, ++active)
    total++
    await delay(5)
    ctrl.abort()
    active--
  })
  assert.deepEqual([peak, total], [2, 2])
  for (const n of [0, 5, 1.5, NaN])
    assert.throws(() => executionOptions(n, 1, 'local'))
  assert.throws(() => executionOptions(1, 3, 'local'))
  assert.throws(() => executionOptions(1, 1, 'bad'))
})
test('裁判格式严格，标准不进入任务提示，Skill 路由独立判定', () => {
  assert.throws(() => parseJudgment('{"pass":"true","reason":"yes"}', 1))
  assert.throws(() => parseJudgment('{"pass":false,"reason":""}', 1))
  const p = validate(starter())
  p.tasks[0].rubric = '隐藏评分依据XYZ'
  const saved = validate(p)
  const t = fresh('fixture', saved).results[0]
  assert.deepEqual(t.answer, {})
  assert.ok(!t.prompt.includes('XYZ') && t.prompt.includes('result.txt'))
  t.judgment = parseJudgment('{"pass":true,"reason":"说明充分"}', 5)
  t.stop = true
  t.artifact = 'test'
  finish(t)
  assert.equal(t.status, 'failed')
  assert.equal(t.behavior, true)
  assert.equal(t.route, false)
  assert.equal(verdict(t, { ...t, rubric: 'new' }), '任务变化，需复核')
})
test('沙箱参数限制权限、内存、进程和网络，避免宿主挂载', () => {
  const args = dockerArgs('trial')
  for (const flag of [
    '--network=none',
    '--cap-drop=ALL',
    '--read-only',
    '--memory=1g',
    '--pids-limit=192',
    '--security-opt=no-new-privileges',
    '--pull=never',
    '--user=1000:1000',
  ])
    assert.ok(args.includes(flag))
  assert.ok(!args.some((x) => /^(-v|--mount|--privileged|--env|-e$)/.test(x)))
})
test('限流仅重试异常项，重新创建工作区并保留首次证据', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'retry-'))
  const prev = process.env.PATH
  const conn = {
    model: 'fixture',
    endpoint: 'http://127.0.0.1',
    keyName: 'SKILLCI_RETRY_TEST',
  }
  try {
    process.env.PATH = dir + ':' + prev
    process.env[conn.keyName] = 'not-a-secret'
    writeFileSync(
      join(dir, 'opencode'),
      `#!/usr/bin/env node
 const fs=require('node:fs')
 const log=x=>console.log(JSON.stringify(x))
 const file=__filename+'.trial'
 if(process.argv.includes('--version'))console.log('test')
 else if(process.argv.includes('debug'))log([{name:'ci-diagnosis',location:'.'},{name:'log-analysis',location:'.'}])
 else if(!fs.existsSync(file)){
 fs.writeFileSync(file,process.cwd())
 log({type:'error',error:{message:'429'}})
 }else{
 if(fs.readFileSync(file,'utf8')===process.cwd())process.exit(2)
 fs.writeFileSync('result.json','{"sum":61}')
 log({type:'step_finish',part:{reason:'stop',tokens:{total:5}}})
 }`,
      { mode: 0o700 },
    )
    const b = fresh('fixture')
    b.runtime = 'cli'
    b.results = [b.results[2]]
    b.execution = executionOptions(1, 1, 'local')
    await runBatch(b, conn, new AbortController().signal, () => {}, dir)
    const t = b.results[0]
    assert.equal(t.status, 'passed')
    assert.equal(t.attempts.length, 1)
    assert.equal(t.attempts[0].error, '服务限流')
    assert.equal(t.tokens, null)
    assert.ok(
      !readFileSync(join(dir, b.id + '.json'), 'utf8').includes(
        process.env[conn.keyName]!,
      ),
    )
  } finally {
    process.env.PATH = prev
    delete process.env[conn.keyName]
    rmSync(dir, { recursive: true, force: true })
  }
})
