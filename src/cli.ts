import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { list } from './projects.ts'
import type { Batch } from './baseline.ts'
import { decide } from './sampling.ts'
const [command, ...args] = process.argv.slice(2)
const entries = new Map([
  ['init', 'src/config.ts'],
  ['diagnose', 'src/diagnose.ts'],
  ['findings', 'src/findings.ts'],
  ['bench', 'src/benchmark.ts'],
  ['check', 'src/check.ts'],
  ['diff', 'src/impact.ts'],
  ['test', 'src/baseline.ts'],
  ['compare', 'src/compare.ts'],
  ['studio', 'node_modules/vite/bin/vite.js'],
  ['demo', 'src/demo.ts'],
])
function report(b: Batch) {
  if (!b.results?.length || !b.ended) throw Error('请选择完整的运行记录')
  const safe = (value: string) =>
    value.replace(/[^a-zA-Z0-9_\u4e00-\u9fff .-]/g, ' ').slice(0, 120)
  console.log('## SkillCI · ' + safe(b.projectName || '内置任务'))
  console.log(
    [
      safe(b.model),
      'OpenCode ' + safe(b.version),
      b.execution?.sandbox || 'local',
    ].join(' · ') + '\n',
  )
  if (b.selection)
    console.log(
      '建议 ' +
        b.selection.selected.length +
        ' / ' +
        b.selection.total +
        ' 项，实际选择 ' +
        b.results.length +
        ' 项。\n',
    )
  if (b.study) {
    console.log('|任务|基线通过|候选通过|结论|\n|---|---|---|---|')
    for (const s of b.study.samples) {
      const stats = decide(s, b.fault)
      console.log(
        '|' +
          [
            safe(s.id),
            stats.base + '/' + stats.n,
            stats.head + '/' + stats.n,
            safe(stats.status),
          ].join('|') +
          '|',
      )
    }
    console.log(
      '\n执行 ' +
        b.study.attempts +
        ' 次，已报告 ' +
        b.study.tokens +
        ' tokens，未知 ' +
        b.study.unknown +
        ' 次。',
    )
    return
  }
  console.log('|任务|状态|调用|产物|重试|Tokens|\n|---|---|---|---|---|---|')
  const grade = (value: boolean | null) =>
    value == null ? '未知' : value ? '通过' : '失败'
  for (const t of b.results)
    console.log(
      '|' +
        [
          safe(t.title),
          safe(t.status),
          grade(t.route),
          grade(t.behavior),
          t.attempts?.length ?? 0,
          t.tokens ?? '未知',
        ].join('|') +
        '|',
    )
}
if (command === 'projects') console.log(JSON.stringify(list(), null, 2))
else if (command === 'report') report(JSON.parse(readFileSync(args[0], 'utf8')))
else if (entries.has(command)) {
  const child = spawn(process.execPath, [entries.get(command)!, ...args], {
    stdio: 'inherit',
  })
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => child.kill(signal))
  child.once('close', (code) => (process.exitCode = code ?? 1))
} else {
  console.log(
    'npm run skillci -- init | projects | bench | diagnose RUN BASE.json HEAD.json SKILL --allow N | findings [file] | check [目录] | studio | demo | diff --base main --head HEAD | test 模型 [--project ID] | compare BASE.json HEAD.json | report RUN.json',
  )
  if (command && !['help', '--help', '-h'].includes(command))
    process.exitCode = 2
}
