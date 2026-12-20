import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { parse, stringify } from 'yaml'
import { scan, example } from './core.ts'
import { resolve, relative, isAbsolute } from 'node:path'
export function init() {
  if (existsSync('skillci.yaml')) return '保留已有 skillci.yaml'
  const root = existsSync(example) ? example : '.'
  writeFileSync(
    'skillci.yaml',
    stringify({ root, timeoutSeconds: 120, maxSteps: 8 }),
    { flag: 'wx' },
  )
  return '已创建 skillci.yaml'
}
export function config() {
  const c = parse(readFileSync('skillci.yaml', 'utf8'))
  if (
    !c ||
    typeof c.root !== 'string' ||
    isAbsolute(c.root) ||
    relative('.', resolve(c.root)).startsWith('..')
  )
    throw Error('root 必须为仓库内目录')
  for (const [k, v] of [
    ['timeoutSeconds', 600],
    ['maxSteps', 25],
  ] as const)
    if (!Number.isInteger(c[k]) || c[k] < 1 || c[k] > v)
      throw Error(k + ' 配置超出范围')
  return {
    root: String(c.root),
    timeoutSeconds: Number(c.timeoutSeconds),
    maxSteps: Number(c.maxSteps),
  }
}
if (import.meta.main) {
  console.log(init())
  console.table(scan(config().root).map(({ name, path }) => ({ name, path })))
}
