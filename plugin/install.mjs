import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  existsSync,
  realpathSync,
  lstatSync,
} from 'node:fs'
import { join } from 'node:path'
const target = process.argv[2]
if (!target) throw Error('用法 node plugin/install.mjs 项目目录 [--remove]')
const root = realpathSync(target)
let dir = root
for (const name of ['.opencode', 'plugins']) {
  dir = join(dir, name)
  if (!existsSync(dir)) mkdirSync(dir)
  if (!lstatSync(dir).isDirectory()) throw Error('插件目录不允许符号链接')
}
const file = join(dir, 'skillci.js')
const content =
  'export { default } from ' +
  JSON.stringify(new URL('./index.mjs', import.meta.url).href) +
  '\n'
if (
  existsSync(file) &&
  (lstatSync(file).isSymbolicLink() || readFileSync(file, 'utf8') !== content)
)
  throw Error('已存在其他插件，保留原文件 ' + file)
if (process.argv[3] === '--remove') {
  if (existsSync(file)) unlinkSync(file)
  console.log('已移除插件入口，保留任务与报告')
} else {
  if (!existsSync(file)) writeFileSync(file, content, { flag: 'wx' })
  console.log(file + '\n重启 OpenCode，输入 /skillci init 或 /skillci demo')
}
