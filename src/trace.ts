import type { Trial, Trace } from './tasks.ts'
export type Hook = {
  at: number
  kind: string
  session?: string
  message?: string
  tool?: string
  call?: string
  target?: string
}
export type Files = Record<string, string>
export function changes(a: Files, b: Files) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((f) => a[f] !== b[f])
    .map((file) => ({
      file,
      action: !(file in a) ? '新增' : !(file in b) ? '删除' : '修改',
    }))
}
export function replay(t: Trial) {
  const rows = [...t.events]
  for (const h of t.hooks ?? []) {
    const begin =
      h.kind === 'tool.execute.after' &&
      t.hooks?.find(
        (x) =>
          x.kind === 'tool.execute.before' &&
          x.session === h.session &&
          x.call &&
          x.call === h.call,
      )
    rows.push({
      ms: Math.max(0, h.at - t.started),
      type: h.kind,
      detail: [h.tool, h.target, begin ? h.at - begin.at + ' ms' : '']
        .filter(Boolean)
        .join(' '),
      call: h.call,
    })
  }
  return rows.sort((a, b) => a.ms - b.ms)
}
export function tools(t: Trial): Trace[] {
  return t.events.filter(
    (e) =>
      !['目录检查', '步骤结束', '模型请求', '产物检查', '异常'].includes(
        e.type,
      ),
  )
}
export function diagnostics(t: Trial) {
  const rows = tools(t)
  const notes: string[] = []
  const seen = new Set<string>()
  for (const [i, e] of rows.entries()) {
    const [target, status] = e.detail.split(' · ')
    const k = e.type + ' ' + target
    const prefix = '第 ' + (i + 1) + ' 次工具调用 · '
    const hooks = (t.hooks ?? []).filter(
      (h) =>
        e.call && h.call === e.call && (!t.session || h.session === t.session),
    )
    if (
      t.session &&
      (!hooks.some((h) => h.kind === 'tool.execute.before') ||
        !hooks.some(
          (h) =>
            h.kind ===
            (status === '失败' ? 'tool.error' : 'tool.execute.after'),
        ))
    )
      notes.push(prefix + '插件证据不完整')
    if (status === '失败') notes.push(prefix + k + ' 失败')
    if (e.type === 'read' && seen.has(k))
      notes.push(prefix + '再次读取 ' + target)
    if (e.type === 'skill' && target !== t.expected)
      notes.push(prefix + '非预期加载 ' + target)
    if (e.type === 'write' || e.type === 'edit') seen.clear()
    seen.add(k)
  }
  for (const f of t.files ?? [])
    if (f.file !== (t.rubric ? 'result.txt' : 'result.json'))
      notes.push('非预期文件变化 · ' + f.action + ' ' + f.file)
  return notes
}
export function contexts(t: Trial) {
  const rounds: (string[] | null)[] = []
  for (const h of t.hooks ?? []) {
    if (t.session && h.session !== t.session) continue
    if (h.kind === 'context.request') rounds.push([])
    if (h.kind === 'context.unknown') rounds.push(null)
    if (h.kind === 'context.candidate' && h.target)
      rounds.at(-1)?.push(h.target)
  }
  return rounds
}
export function equivalentReads(a: Trace[], b: Trace[]) {
  const canonical = (rows: Trace[]) => {
    const steps: string[] = [],
      reads: string[] = []
    const flush = () => {
      steps.push(...reads.sort())
      reads.length = 0
    }
    for (const r of rows) {
      if (r.type === 'read' && r.detail.endsWith(' · 完成'))
        reads.push('read:' + r.detail)
      else {
        flush()
        steps.push(r.type + ':' + r.detail)
      }
    }
    flush()
    return JSON.stringify(steps)
  }
  return canonical(a) === canonical(b)
}
export function align(a: Trace[], b: Trace[]) {
  const dp = Array.from({ length: a.length + 1 }, () =>
    Array<number>(b.length + 1).fill(0),
  )
  const cost = (x: Trace, y: Trace) =>
    x.type === y.type ? (x.detail === y.detail ? 0 : 1) : 2
  for (let i = 0; i <= a.length; i++)
    for (let j = 0; j <= b.length; j++) {
      dp[i][j] = !i
        ? j
        : !j
          ? i
          : Math.min(
              dp[i - 1][j - 1] + cost(a[i - 1], b[j - 1]),
              1 + dp[i - 1][j],
              1 + dp[i][j - 1],
            )
    }
  let i = a.length,
    j = b.length
  const out: { left?: Trace; right?: Trace; kind: string }[] = []
  while (i || j) {
    const x = a[i - 1],
      y = b[j - 1]
    if (
      i &&
      j &&
      dp[i][j] !== dp[i][j - 1] + 1 &&
      dp[i][j] !== dp[i - 1][j] + 1 &&
      x.type === y.type &&
      dp[i][j] === dp[i - 1][j - 1] + cost(x, y)
    ) {
      out.push({ left: x, right: y, kind: cost(x, y) ? '变化' : '一致' })
      i--
      j--
    } else if (j && dp[i][j] === dp[i][j - 1] + 1) {
      out.push({ right: y, kind: '新增' })
      j--
    } else {
      out.push({ left: x, kind: '移除' })
      i--
    }
  }
  return out.reverse()
}
export function verdict(a: Trial, b: Trial) {
  if ([a, b].some((t) => t.route == null || t.behavior == null))
    return '证据不足'
  if (
    a.input !== b.input ||
    a.prompt !== b.prompt ||
    a.expected !== b.expected ||
    a.rubric !== b.rubric ||
    JSON.stringify(a.answer) !== JSON.stringify(b.answer)
  )
    return '任务变化，需复核'
  if (a.behavior && !b.behavior) return '产物退化'
  if (a.route && !b.route) return '路由退化'
  if (
    b.files?.some((f) => f.file !== (b.rubric ? 'result.txt' : 'result.json'))
  )
    return '检查文件副作用'
  if ((!a.behavior && b.behavior) || (!a.route && b.route)) return '结果改善'
  if (b.calls > a.calls || tools(b).some((e) => e.detail.includes('失败')))
    return '检查额外调用'
  const x = tools(a),
    y = tools(b)
  if (!align(x, y).some((r) => r.kind !== '一致')) return '结果一致'
  if (
    a.route &&
    b.route &&
    a.behavior &&
    b.behavior &&
    a.files &&
    b.files &&
    JSON.stringify(a.files) === JSON.stringify(b.files) &&
    equivalentReads(x, y)
  )
    return '等价读取顺序'
  return '路径不同'
}
