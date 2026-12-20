import type { Batch } from './baseline.ts'
import type { Trial } from './tasks.ts'
import { verdict } from './trace.ts'

export function recovery(t: Trial) {
  const fault = t.hooks?.find((h) => h.kind === 'fault.read')
  if (!fault) return '未命中'
  if (
    !fault.call ||
    !t.events.some(
      (e) =>
        e.call === fault.call && e.type === 'read' && e.detail.includes('失败'),
    )
  )
    return '缺少失败证据'
  if (t.status === 'passed') return '故障后通过'
  if (t.status === 'failed') return '故障后未通过'
  return '尚无有效结果'
}

export function compareRuns(a: Batch, b: Batch) {
  const reasons: string[] = []
  if (a.study || b.study) reasons.push('配对实验请查看采样汇总')
  if ((a.runtime ?? 'cli') !== (b.runtime ?? 'cli')) reasons.push('执行器不同')
  if ((a.execution?.sandbox ?? 'local') !== (b.execution?.sandbox ?? 'local'))
    reasons.push('隔离环境不同')
  if (a.id === b.id) reasons.push('请选择不同的运行')
  if (a.projectId !== b.projectId) reasons.push('项目不同')
  if (
    a.model !== b.model ||
    a.version !== b.version ||
    !a.version ||
    JSON.stringify(a.settings) !== JSON.stringify(b.settings)
  )
    reasons.push('模型、运行时或配置不同')
  if (!!a.fault !== !!b.fault) reasons.push('故障设置不同')
  if (
    [a, b].some(
      (r) =>
        !r.id ||
        !r.ended ||
        new Set(r.results.map((t) => t.id)).size !== r.results.length ||
        !r.results.length ||
        r.results.some(
          (t) =>
            !['passed', 'failed'].includes(t.status) ||
            !t.id ||
            typeof t.route !== 'boolean' ||
            typeof t.behavior !== 'boolean' ||
            typeof t.input !== 'string' ||
            typeof t.prompt !== 'string' ||
            !t.answer,
        ),
    )
  )
    reasons.push('存在未完成或无效任务')
  if (
    [a, b].some(
      (r) =>
        r.fault && r.results.some((t) => !recovery(t).startsWith('故障后')),
    )
  )
    reasons.push('未确认故障命中')
  const scoped =
    !!a.id &&
    b.baseId === a.id &&
    b.selection?.baseRevision === a.revision &&
    b.selection?.selected.every((row) => b.results.some((t) => t.id === row.id))
  const tasks = Array.from(
    new Set([...a.results, ...b.results].map((t) => t.id)),
  ).map((id) => {
    const x = a.results.find((t) => t.id === id),
      y = b.results.find((t) => t.id === id)
    const omitted =
      scoped && b.selection?.rows.some((row) => row.id === id && !row.selected)
    const result =
      x && y
        ? verdict(x, y)
        : x
          ? omitted
            ? '选测跳过'
            : '缺少复测'
          : '新增任务'
    return { id, title: (x ?? y)!.title, result }
  })
  if (
    tasks.some((t) =>
      ['缺少复测', '新增任务', '任务变化，需复核'].includes(t.result),
    )
  )
    reasons.push('任务范围或断言有变化')
  const regressions = tasks.filter((t) =>
    ['产物退化', '路由退化'].includes(t.result),
  ).length
  return {
    base: a.id,
    head: b.id,
    reasons,
    tasks,
    regressions: reasons.length ? null : regressions,
    exitCode: reasons.length ? 2 : regressions ? 1 : 0,
  }
}
