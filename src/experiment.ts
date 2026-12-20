import {
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  renameSync,
} from 'node:fs'
import { starter, validate } from './projects.ts'
import { fresh, models, runBatch, type Batch } from './baseline.ts'
import { execFileSync } from 'node:child_process'
export function variants() {
  const p = starter()
  p.id = 'b3784f51-a309-4000-96b6-e29abfdf5f18'
  p.updated = 1
  const s = p.skills.find((x) => x.name === 'log-analysis')!
  s.content = s.content.replace(
    /^description: .*$/m,
    'description: 提取服务运行日志的异常原因、请求 ID 和时间戳。',
  )
  const base = validate(p)
  p.updated = 2
  s.content = s.content.replace(
    /^description: .*$/m,
    'description: 仅检查数据库慢查询的 SQL 执行计划。排除服务日志和请求 ID 提取。',
  )
  return { base, head: validate(p) }
}
export const folder = '.skillci/experiment-v1'
export const order = [
  'base',
  'head',
  'head',
  'base',
  'base',
  'head',
  'head',
  'base',
] as const
if (import.meta.main) {
  if (process.argv[2] !== '--allow-32')
    throw Error('需显式授权 --allow-32，共 32 次线上任务')
  const conn = models[0],
    plans = variants()
  if (
    !process.env[conn.keyName] ||
    execFileSync('opencode', ['--version'], { encoding: 'utf8' }).trim() !==
      '1.19.0'
  )
    throw Error('需要 DeepSeek 密钥与 OpenCode 1.19.0')
  mkdirSync(folder, { recursive: true })
  const ctl = new AbortController()
  process.once('SIGINT', () => ctl.abort())
  for (const [i, side] of order.entries()) {
    const path = folder + '/' + i + '.json'
    const plan = plans[side],
      batch = fresh(conn.model, plan)
    if (existsSync(path)) {
      const old: Batch = JSON.parse(readFileSync(path, 'utf8'))
      if (
        old.ended &&
        old.fingerprint === batch.fingerprint &&
        old.digest === batch.digest &&
        old.model === conn.model &&
        old.results.every((t) => ['passed', 'failed'].includes(t.status))
      )
        continue
      throw Error('已有未完成或配置不符的批次，停止以避免重复计费')
    }
    batch.execution.workers = 2
    const save = () => {
      writeFileSync(path + '.tmp', JSON.stringify(batch), { mode: 0o600 })
      renameSync(path + '.tmp', path)
    }
    writeFileSync(path, JSON.stringify(batch), { flag: 'wx', mode: 0o600 })
    await runBatch(batch, conn, ctl.signal, save, folder, plan)
    console.log(
      i,
      side,
      batch.results.map((t) => [t.id, t.status, t.tokens, t.error]),
    )
    if (
      ctl.signal.aborted ||
      batch.results.some(
        (t) => !['passed', 'failed'].includes(t.status) || t.tokens == null,
      )
    )
      throw Error('异常中止')
  }
}
