import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { impact } from './impact.ts'
import { validate, manifests, type Plan } from './projects.ts'
import { fingerprint } from './core.ts'
import type { Batch } from './baseline.ts'
import { prompt, type Trial } from './tasks.ts'

const directory = '.skillci/snapshots'
export function previous(p: Plan, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('请选择有效基线')
  const b: Batch = JSON.parse(
    readFileSync('.skillci/runs/' + id + '.json', 'utf8'),
  )
  if (
    b.projectId !== p.id ||
    !b.ended ||
    !b.results.every((t) => ['passed', 'failed'].includes(t.status))
  )
    throw Error('需要同项目完整基线')
  const file = directory + '/' + id + '.json'
  if (!existsSync(file)) throw Error('此记录没有快照，请先运行一次新版基线')
  const base = validate(JSON.parse(readFileSync(file, 'utf8')))
  if (
    base.id !== p.id ||
    base.updated !== b.revision ||
    fingerprint(manifests(base)) !== b.fingerprint
  )
    throw Error('基线快照不一致')
  return base
}
export function selectChanges(
  base: Plan,
  p: Plan,
  history: {
    projectId?: string
    ended: number
    study?: unknown
    results: Trial[]
  }[],
) {
  const tree = (plan: Plan) =>
    Object.fromEntries(manifests(plan).map((s) => [s.path, s.content]))
  // Exclusions in Studio describe forbidden routes, not static dependencies.
  const graph = impact(
    tree(base),
    tree(p),
    p.tasks.map((t) => ({ ...t, exclude: [] })),
  )
  const affected = new Map(graph.affected.map((x) => [x.name, x.reasons]))
  const changed = Object.keys(graph.fields).length > 0
  const evidence = history.filter(
    (b) => b.projectId === p.id && b.ended && b.ended <= Date.now() && !b.study,
  )
  const rows = p.tasks.map((t) => {
    const why: string[] = []
    const old = base.tasks.find((o) => o.id === t.id)
    if (
      !old ||
      old.expected !== t.expected ||
      old.rubric !== t.rubric ||
      old.input !== t.input ||
      prompt(old) !== prompt(t) ||
      JSON.stringify(old.answer) !== JSON.stringify(t.answer)
    )
      why.push('任务新增或变更')
    if (t.expected && affected.has(t.expected))
      why.push(...affected.get(t.expected)!)
    if (!t.expected && changed) why.push('负例检查误触发')
    const past = evidence.flatMap((b) =>
      b.results.filter(
        (r) =>
          r.id === t.id &&
          r.input === t.input &&
          r.prompt === prompt(t) &&
          ['passed', 'failed'].includes(r.status),
      ),
    )
    const loaded = [
      ...new Set(
        past.flatMap((r) => r.loaded).filter((name) => affected.has(name)),
      ),
    ]
    if (loaded.length) why.push('历史加载 ' + loaded.join('、'))
    if (past.some((r) => r.status === 'failed')) why.push('历史失败')
    if (!past.length) why.push('无有效历史')
    if (graph.fallback) why.push('依赖或任务映射不完整，全量回退')
    return {
      id: t.id,
      title: t.title,
      why,
      selected: why.length > 0,
      risk:
        past.some((r) => r.status === 'failed') ||
        loaded.some((name) => name !== t.expected),
    }
  })
  return {
    ...graph,
    selected: rows.filter((t) => t.selected),
    rows,
    baseRevision: base.updated,
    baseSkills: base.skills.map((s) => s.name),
  }
}
export function preview(p: Plan, id: string): ReturnType<typeof selectChanges> {
  const base = previous(p, id)
  const cutoff = JSON.parse(
    readFileSync('.skillci/runs/' + id + '.json', 'utf8'),
  ).ended
  const history = readdirSync('.skillci/runs')
    .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync('.skillci/runs/' + f, 'utf8')) as Batch)
  return selectChanges(
    base,
    p,
    history.filter((b) => b.ended <= cutoff),
  )
}
