import { execFileSync } from 'node:child_process'
import { posix as path } from 'node:path'
import { parse } from 'yaml'
import { project } from './projects.ts'
import { cases } from './tasks.ts'
type Tree = Record<string, string>
type Skill = {
  name: string
  description: string
  instructions: string
  refs: string[]
  tools: string[]
}
function catalog(tree: Tree) {
  const skills = new Map<string, Skill>()
  for (const [file, text] of Object.entries(tree)) {
    if (path.basename(file) !== 'SKILL.md') continue
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
    if (!match) throw Error('无法解析 ' + file)
    const m = parse(match[1])
    if (typeof m?.name !== 'string' || typeof m.description !== 'string')
      throw Error('清单字段不完整 ' + file)
    const refs = [
      ...text.matchAll(/\]\(([^)\s]+)\)|`((?:scripts|references)\/[^\s`]+)`/g),
    ]
      .map((x) => x[1] ?? x[2])
      .filter((x) => !/^([a-z]+:|#)/i.test(x))
      .map((x) =>
        path.normalize(path.join(path.dirname(file), x.split('#')[0])),
      )
    const tools = String(m['allowed-tools'] ?? '')
      .split(/[ ,]+/)
      .filter(Boolean)
    skills.set(file, {
      name: m.name,
      description: m.description,
      instructions: match[2],
      refs,
      tools,
    })
  }
  return skills
}
function terms(s: string) {
  const terms = new Set<string>()
  for (const w of s.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9]/.test(w)) terms.add(w)
    else for (let i = 1; i < w.length; i++) terms.add(w.slice(i - 1, i + 1))
  }
  return terms
}
export function impact(base: Tree, head: Tree, tasks = cases) {
  const a = catalog(base),
    b = catalog(head),
    reasons = new Map<string, Set<string>>(),
    fields: Record<string, string[]> = {}
  const changed = new Set(
    [...Object.keys(base), ...Object.keys(head)].filter(
      (k) => base[k] !== head[k],
    ),
  )
  const add = (name: string, reason: string) => {
    if (!reasons.has(name)) reasons.set(name, new Set())
    reasons.get(name)!.add(reason)
  }
  const missing = new Set<string>()
  for (const file of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(file),
      y = b.get(file)
    if (changed.has(file)) {
      fields[file] = !x
        ? ['新增']
        : !y
          ? ['删除']
          : Object.keys(x).filter(
              (k) =>
                JSON.stringify(x[k as keyof Skill]) !==
                JSON.stringify(y[k as keyof Skill]),
            )
      if (!fields[file].length) fields[file] = ['其他元数据或格式']
    }
  }
  for (const [tree, map] of [
    [base, a],
    [head, b],
  ] as const) {
    const queue = [...changed],
      seen = new Set(queue)
    for (const [file, s] of map) {
      if (changed.has(file))
        add(s.name, file + ' · ' + fields[file].join(' / '))
      for (const ref of s.refs) if (!Object.hasOwn(tree, ref)) missing.add(ref)
    }
    for (const file of queue)
      for (const [owner, s] of map)
        if (s.refs.includes(file)) {
          add(s.name, owner + ' 引用 ' + file)
          if (!seen.has(owner)) {
            seen.add(owner)
            queue.push(owner)
          }
        }
  }
  const direct = new Set(reasons.keys())
  const all = [...a.values(), ...b.values()]
  for (const x of all.filter((s) => direct.has(s.name)))
    for (const y of b.values()) {
      if (x.name === y.name) continue
      const shared = x.tools.filter((tool) => y.tools.includes(tool))
      if (shared.length)
        add(y.name, '与 ' + x.name + ' 共用工具 ' + shared.join(', '))
      const t = terms(y.description),
        overlap = [...terms(x.description)].filter((w) => t.has(w)).sort()
      if (!direct.has(y.name) && overlap.length >= 2)
        add(
          y.name,
          '与 ' + x.name + ' 描述重叠 ' + overlap.slice(0, 6).join(' / '),
        )
    }
  const fallback =
    missing.size > 0 ||
    [...direct].some(
      (n) => !tasks.some((t) => t.expected === n || t.exclude.includes(n)),
    )
  const selected = tasks.flatMap((t) => {
    const why = [...reasons.keys()].filter(
      (n) => t.expected === n || t.exclude.includes(n),
    )
    return fallback || why.length
      ? [{ id: t.id, why: fallback ? ['依赖或用例映射不完整，回退全量'] : why }]
      : []
  })
  return {
    fields,
    affected: [...reasons].map(([name, r]) => ({ name, reasons: [...r] })),
    missing: [...missing],
    fallback,
    selected,
    total: tasks.length,
  }
}
function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16000000 })
}
function tree(ref: string) {
  const id = git(
    'rev-parse',
    '--verify',
    '--end-of-options',
    ref + '^{commit}',
  ).trim()
  const files: Tree = Object.create(null)
  for (const l of git('ls-tree', '-rz', id).split('\0').filter(Boolean)) {
    const n = l.indexOf('\t'),
      file = l.slice(n + 1),
      [mode, type, hash] = l.slice(0, n).split(' ')
    if (type !== 'blob' || mode === '120000') continue
    files[file] =
      path.basename(file) === 'SKILL.md' ? git('cat-file', 'blob', hash) : hash
  }
  return { id, files }
}
if (import.meta.main) {
  const option = (k: string, d: string) =>
    process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d
  const projectId = option('--project', '')
  const tasks = projectId
    ? project(projectId).tasks.map((t) => ({
        ...t,
        exclude: t.expected ? [] : t.exclude,
      }))
    : cases
  const a = tree(option('--base', 'main')),
    b = tree(option('--head', 'HEAD'))
  console.log(
    JSON.stringify(
      { base: a.id, head: b.id, ...impact(a.files, b.files, tasks) },
      null,
      2,
    ),
  )
}
