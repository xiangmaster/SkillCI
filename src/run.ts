import { probe } from './probe.ts'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
const result = await probe()
mkdirSync('.skillci', { recursive: true })
const tmp = '.skillci/' + process.pid + '.tmp'
writeFileSync(tmp, JSON.stringify(result, null, 2))
renameSync(tmp, '.skillci/latest.json')
console.table(
  result.results.map(({ title, loaded, pass, ms, error }) => ({
    title,
    loaded: loaded.join(),
    pass,
    ms,
    error,
  })),
)
if (result.results.some((r) => !r.pass)) process.exitCode = 1
