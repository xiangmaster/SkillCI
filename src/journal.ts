import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Trial } from './tasks.ts'
export function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export function harness() {
  return hash(
    [
      'baseline.ts',
      'sdk.ts',
      'tasks.ts',
      'hook.mjs',
      'capture.ts',
      'trace.ts',
      '../package-lock.json',
    ].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')),
  )
}
export class Journal {
  db: DatabaseSync
  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(file)
    this.db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, signature TEXT NOT NULL, budget INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS trials(run TEXT, slot TEXT, state TEXT NOT NULL, result TEXT, PRIMARY KEY(run,slot));`)
  }
  start(run: string, config: unknown, budget: number) {
    if (!Number.isSafeInteger(budget) || budget < 1) throw Error('预算无效')
    const signature = hash(config)
    this.db
      .prepare('INSERT OR IGNORE INTO runs VALUES(?,?,?)')
      .run(run, signature, budget)
    if (
      !this.db
        .prepare('SELECT 1 FROM runs WHERE id=? AND signature=? AND budget=?')
        .get(run, signature, budget)
    )
      throw Error('同名实验配置或预算已改变')
  }
  async once(run: string, slot: string, execute: () => Promise<Trial>) {
    const row = this.db
      .prepare('SELECT * FROM trials WHERE run=? AND slot=?')
      .get(run, slot)
    if (row) {
      if (row.state !== 'done')
        throw Error('该样本曾中断或异常，费用未确认，禁止自动重发 ' + slot)
      return JSON.parse(String(row.result)) as Trial
    }
    const reserved = this.db
      .prepare(
        "INSERT OR IGNORE INTO trials SELECT id,?,'running',NULL FROM runs WHERE id=? AND budget>(SELECT count(*) FROM trials WHERE run=?)",
      )
      .run(slot, run, run)
    if (!reserved.changes) throw Error('任务已领取或预算耗尽')
    const t = await execute()
    const valid = ['passed', 'failed'].includes(t.status) && t.tokens !== null
    this.db
      .prepare('UPDATE trials SET state=?, result=? WHERE run=? AND slot=?')
      .run(valid ? 'done' : 'error', JSON.stringify(t), run, slot)
    if (!valid) throw Error('任务异常 ' + slot + ' ' + t.error)
    return t
  }
  close() {
    this.db.close()
  }
}
