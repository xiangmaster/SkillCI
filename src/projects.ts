import { parse } from 'yaml'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  readdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cases, type Task } from './tasks.ts'
import { example, scan } from './core.ts'
export type Document = { name: string; description: string; content: string }
export type Plan = {
  id: string
  name: string
  skills: Document[]
  tasks: (Task & { input: string })[]
  updated: number
}
const folder = '.skillci/projects'
const uuid = /^[a-f0-9-]{36}$/
function valid(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
function field(v: unknown, max: number, label: string) {
  valid(
    typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0'),
    label + '不能为空，最多 ' + max + ' 个字符',
  )
  return v
}
export function documentOf(content: string): Document {
  const text = field(content, 80000, 'SKILL.md').replace(/^\uFEFF/, '')
  const m = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]+)$/)
  valid(
    m && m[2].trim(),
    'SKILL.md 需要 YAML 头部和执行指令，可点击「填入模板」查看格式',
  )
  let data
  try {
    data = parse(m[1], { maxAliasCount: 0 })
  } catch {
    throw Error('YAML 格式不正确，请检查缩进与引号')
  }
  const name = field(data?.name, 64, 'Skill 名称')
  valid(
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name),
    'Skill 名称仅支持小写英文、数字与连接符',
  )
  return {
    name,
    description: field(data.description, 1024, '描述'),
    content: text,
  }
}
export function validate(p: Plan): Plan {
  const name = field(p.name, 60, '项目名称').trim()
  valid(
    Array.isArray(p.skills) && p.skills.length > 0 && p.skills.length <= 30,
    '请添加 1 至 30 个 Skill',
  )
  const skills = p.skills.map((s) => documentOf(s.content))
  const names = skills.map((s) => s.name)
  valid(new Set(names).size === names.length, '同名 Skill 不能重复添加')
  valid(
    Array.isArray(p.tasks) && p.tasks.length <= 30,
    '每个项目最多 30 条任务',
  )
  const tasks = p.tasks.map((t) => {
    const id = field(t.id, 64, '任务 ID')
    valid(/^[a-z0-9-]+$/.test(id), '任务 ID 无效')
    valid(
      t.expected === null || names.includes(t.expected),
      '任务「' + t.title + '」的目标 Skill 已移除，请重新选择',
    )
    valid(
      typeof t.file === 'string' &&
        /^[a-zA-Z0-9_-]{1,60}\.(txt|csv|log|json|md)$/i.test(t.file) &&
        ![
          'result.json',
          'result.txt',
          'opencode.json',
          'agents.md',
          'claude.md',
          'skill.md',
        ].includes(t.file.toLowerCase()),
      '输入文件名须为英文、数字、下划线或短横线，不能使用配置或输出文件名',
    )
    valid(
      t.rubric ||
        (t.answer &&
          typeof t.answer === 'object' &&
          !Array.isArray(t.answer) &&
          Object.keys(t.answer).length > 0 &&
          Object.keys(t.answer).length <= 30 &&
          Object.entries(t.answer).every(
            ([k, v]) =>
              k.trim() &&
              k.length < 80 &&
              (typeof v === 'string' ||
                (typeof v === 'number' && Number.isFinite(v))),
          )),
      '预期结果应为非空 JSON 对象，字段值仅支持文字或数字',
    )
    return {
      id,
      title: field(t.title, 100, '任务名称'),
      expected: t.expected,
      kind: t.expected ? '正例' : '负例',
      exclude: names.filter((n) => n !== t.expected),
      file: t.file,
      input: field(t.input, 50000, '输入内容'),
      question: field(t.question, 3000, '任务要求'),
      rubric: t.rubric ? field(t.rubric, 2000, '评分标准').trim() : undefined,
      answer: t.rubric ? {} : t.answer,
    }
  })
  valid(new Set(tasks.map((t) => t.id)).size === tasks.length, '任务 ID 重复')
  return {
    id: p.id || randomUUID(),
    name,
    skills,
    tasks,
    updated: p.updated || 0,
  }
}
function pathFor(id: string) {
  valid(uuid.test(id), '项目编号有误')
  return join(folder, id + '.json')
}
export function project(id: string): Plan {
  return validate(JSON.parse(readFileSync(pathFor(id), 'utf8')))
}
export function saveProject(data: Plan) {
  const p = validate(data)
  if (data.id)
    valid(
      project(data.id).updated === data.updated,
      '项目已在其他窗口更新，请刷新后重试',
    )
  p.updated = Date.now()
  mkdirSync(folder, { recursive: true })
  const dest = pathFor(p.id)
  writeFileSync(dest + '.tmp', JSON.stringify(p), { mode: 0o600 })
  renameSync(dest + '.tmp', dest)
  return p
}
export function list() {
  mkdirSync(folder, { recursive: true })
  return readdirSync(folder)
    .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
    .map((f) => {
      const p = project(f.slice(0, -5))
      return { id: p.id, name: p.name, updated: p.updated }
    })
    .sort((a, b) => b.updated - a.updated)
}
export function starter() {
  return {
    id: '',
    updated: 0,
    name: '日志与流水线排障',
    skills: scan(example).map((s) =>
      documentOf(readFileSync(join(example, s.path), 'utf8')),
    ),
    tasks: cases.map((t) => ({
      ...t,
      input: readFileSync('examples/inputs/' + t.file, 'utf8'),
    })),
  }
}
export function manifests(p: Plan) {
  return p.skills.map((s) => ({
    ...s,
    path: '.opencode/skills/' + s.name + '/SKILL.md',
    hash: createHash('sha256').update(s.content).digest('hex'),
  }))
}
export async function check(p: Plan) {
  const home = mkdtempSync(join(tmpdir(), 'skillci-check-')),
    cwd = join(home, 'repo')
  try {
    for (const s of manifests(p)) {
      mkdirSync(join(cwd, '.opencode/skills', s.name), { recursive: true })
      writeFileSync(join(cwd, s.path), s.content)
    }
    const catalog = scan(cwd)
    const errors = catalog.flatMap((s) =>
      s.issues.map((i) => s.name + ' · ' + i),
    )
    const notes = catalog.flatMap((s) =>
      s.warnings.map((i) => s.name + ' · ' + i),
    )
    for (const s of p.skills)
      if (!p.tasks.some((t) => t.expected === s.name))
        notes.push(s.name + ' 尚未设置正例')
    if (!p.tasks.some((t) => !t.expected))
      notes.push('建议增加一条不应加载任何 Skill 的负例。')
    const { stdout } = await promisify(execFile)(
      'opencode',
      ['debug', 'skill', '--pure'],
      {
        cwd,
        env: {
          HOME: home,
          PATH: process.env.PATH,
          OPENCODE_DISABLE_AUTOUPDATE: 'true',
          OPENCODE_DISABLE_MODELS_FETCH: 'true',
          OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
          npm_config_offline: 'true',
        },
        timeout: 15000,
        maxBuffer: 4000000,
      },
    )
    const visible = JSON.parse(stdout)
      .filter((s: any) => s.location !== '<built-in>')
      .map((s: any) => s.name)
      .sort()
    if (
      visible.join() !==
      p.skills
        .map((s) => s.name)
        .sort()
        .join()
    )
      errors.push('OpenCode 发现的 Skill 与项目不一致')
    return { errors, notes, visible }
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
}
