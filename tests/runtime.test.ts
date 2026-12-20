import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fresh, runBatch } from '../src/baseline.ts'

test('独立临时目录、事件顺序、脱敏与磁盘结果一致', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skillci-test-'))
  const original = process.env.PATH
  const b = fresh('fixture')
  b.runtime = 'cli'
  b.results = b.results.slice(0, 1)
  const file = join(dir, b.id + '.json')
  try {
    writeFileSync(
      join(dir, 'opencode'),
      `#!/usr/bin/env node
const fs=require('node:fs')
if(process.argv.includes('--version'))console.log('test')
else if(process.argv.includes('debug'))console.log(JSON.stringify([{location:'.',name:'ci-diagnosis'},{location:'.',name:'log-analysis'}]))
else {
 if(!fs.existsSync('ci.log')||fs.existsSync('src/tasks.ts')||process.argv.join().includes('unit-test'))process.exit(2)
 console.log(JSON.stringify({type:'tool_use',part:{tool:'skill',state:{status:'completed',metadata:{name:'ci-diagnosis'}}}}))
 fs.writeFileSync('result.json',JSON.stringify({step:'unit-test',exit:17}))
 console.log(JSON.stringify({type:'text',part:{text:process.env.SKILLCI_TOKEN}}))
 console.log(JSON.stringify({type:'step_finish',part:{reason:'stop',tokens:{input:16,output:12}}}))
}`,
      { mode: 0o700 },
    )
    process.env.PATH = dir + ':' + original
    process.env.SKILLCI_TEST_ONLY = 'dummy-secret-do-not-save'
    let partial = false
    await runBatch(
      b,
      {
        keyName: 'SKILLCI_TEST_ONLY',
        endpoint: 'http://127.0.0.1',
        model: 'fixture',
      },
      new AbortController().signal,
      () => {
        if (b.results[0].loaded.length && b.results[0].status === 'running')
          partial = true
      },
      dir,
    )
    assert.ok(partial)
    const saved = readFileSync(file, 'utf8')
    assert.ok(!saved.includes('dummy-secret-do-not-save'))
    assert.equal(JSON.parse(saved).results[0].status, 'passed')
    assert.equal(b.results[0].tokens, 28)
  } finally {
    delete process.env.SKILLCI_TEST_ONLY
    process.env.PATH = original
    rmSync(dir, { recursive: true, force: true })
  }
})
