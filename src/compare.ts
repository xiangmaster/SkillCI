import { readFileSync } from 'node:fs'
import { compareRuns } from './regression.ts'
try {
  const [a, b] = process.argv.slice(2)
  if (!a || !b) throw Error('用法 npm run compare -- base.json head.json')
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
  const report = compareRuns(read(a), read(b))
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.exitCode
} catch (e) {
  console.error((e as Error).message)
  process.exitCode = 2
}
