import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../plugin/worker.ts'
function workspace(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'skillci-plugin-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, '.agents/skills/receipt')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'SKILL.md'),
    '---\nname: receipt\ndescription: Read receipts\n---\nRead an invoice.',
  )
  return root
}
test('plugin installer loads seven tools and removes only its own entry', async (t) => {
  const root = workspace(t)
  const install = (...args: string[]) =>
    execFileSync(process.execPath, ['plugin/install.mjs', root, ...args], {
      stdio: 'pipe',
    })
  install()
  install()
  const file = join(root, '.opencode/plugins/skillci.js')
  const plugin = await (await import(file)).default({ directory: root })
  const config: any = {}
  await plugin.config(config)
  assert.equal(config.command.skillci.agent, 'skillci')
  assert.equal(config.agent.skillci.permission.skillci_paid, 'ask')
  assert.equal(Object.keys(plugin.tool).length, 7)
  const ctx = {
    agent: 'skillci',
    abort: new AbortController().signal,
    metadata() {},
    ask: async () => {
      throw Error('denied')
    },
  }
  assert.match(await plugin.tool.skillci_init.execute({}, ctx), /receipt/)
  await assert.rejects(plugin.tool.skillci_test.execute({}, ctx), /denied/)
  await assert.rejects(plugin.tool.skillci_generate.execute({}, ctx), /denied/)
  install('--remove')
  assert.equal(existsSync(file), false)
  writeFileSync(file, 'custom')
  assert.throws(() => install())
  assert.throws(() => install('--remove'))
  assert.equal(readFileSync(file, 'utf8'), 'custom')
})
test('draft generation is non-destructive and unfinished tests cannot run', async (t) => {
  const root = workspace(t)
  assert.match(await main('report', root), /暂无报告/)
  await main('generate', root)
  const file = join(root, 'skillci.tasks.json')
  const raw = readFileSync(file, 'utf8')
  assert.deepEqual(
    JSON.parse(raw).map((r: any) => r.expected),
    ['receipt', null],
  )
  assert.match(await main('generate', root), /保留/)
  assert.equal(readFileSync(file, 'utf8'), raw)
  await assert.rejects(main('test', root), /补全/)
  writeFileSync(file, raw.replaceAll('TODO', 'example'))
  await assert.rejects(main('incremental', root), /缺少完整基线/)
})
test('plugin refuses linked state directories', async (t) => {
  const root = workspace(t)
  symlinkSync(join(root, '.agents'), join(root, '.skillci'), 'dir')
  await assert.rejects(main('report', root), /拒绝链接/)
})
