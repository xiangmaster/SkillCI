import {
  existsSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  lstatSync,
  mkdirSync,
  renameSync,
  readdirSync,
} from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { documentOf, starter, validate, type Plan } from '../src/projects.ts'
import { fresh, models, runBatch, type Batch } from '../src/baseline.ts'
import { selectChanges } from '../src/selection.ts'
import { compareRuns } from '../src/regression.ts'
import { tools, diagnostics } from '../src/trace.ts'
import { fixture } from '../src/fixture.ts'

const ctl = new AbortController()
process.once('SIGTERM', () => ctl.abort())
process.once('SIGINT', () => ctl.abort())
function regular(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 32_000_000)
    throw Error('请使用普通文件，最大 32 MB')
  return readFileSync(path, 'utf8')
}
export function discover(root: string) {
  const skills = []
  for (const parent of ['.opencode', '.agents', '.claude']) {
    for (const sub of [
      'skills',
      ...(parent === '.opencode' ? ['skill'] : []),
    ]) {
      const dir = join(root, parent, sub)
      if (!existsSync(dir)) continue
      if (realpathSync(dir) !== dir) throw Error('不支持链接目录 ' + dir)
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, ent.name, 'SKILL.md')
        if (!ent.isDirectory() || !existsSync(path)) continue
        const skill = documentOf(regular(path))
        if (skill.name !== ent.name)
          throw Error('目录名称与 Skill 不匹配 ' + ent.name)
        skills.push(skill)
      }
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}
export function summary(batch: Batch, base?: Batch) {
  const diff = base && compareRuns(base, batch)
  const rows = batch.results.map((t) => {
    const old = base?.results.find((r) => r.id === t.id)
    const label = diff?.tasks.find((r) => r.id === t.id)?.result
    const path = (r: typeof t) =>
      tools(r)
        .map((e) => e.type)
        .join(' → ') || '无'
    return [
      t.id + ' · ' + t.status + (label ? ' · ' + label : ''),
      '预期 ' +
        (t.expected ?? '不加载') +
        ' / 实际 ' +
        (t.loaded.join(',') || '未加载') +
        ' / 产物 ' +
        (t.behavior === null ? '未知' : t.behavior ? '正确' : '错误'),
      ...(old ? ['基线 ' + path(old)] : []),
      '本次 ' +
        path(t) +
        ' · ' +
        t.ms +
        ' ms · ' +
        (t.tokens ?? '未知') +
        ' tokens',
      ...diagnostics(t),
      t.error,
    ]
      .filter(Boolean)
      .join('\n')
  })
  return [
    batch.model === 'fixture'
      ? '脚本模拟模型 · 真实 OpenCode · 注入漏加载'
      : '真实模型 · ' + batch.model,
    'OpenCode ' +
      batch.version +
      ' · ' +
      batch.results.filter((t) => t.status === 'passed').length +
      '/' +
      batch.results.length +
      ' 通过',
    diff
      ? diff.reasons.length
        ? '不可直接比较 · ' + diff.reasons.join('、')
        : '识别 ' + diff.regressions + ' 项退化'
      : '首次全量运行',
    ...rows,
    ...(batch.selection?.rows.map(
      (r) => r.id + ' · ' + (r.selected ? r.why.join('、') : '未受影响，跳过'),
    ) ?? []),
  ].join('\n')
}
export async function main(action: string, root: string) {
  const dir = join(root, '.skillci')
  const spec = join(root, 'skillci.tasks.json')
  if (existsSync(dir) && !lstatSync(dir).isDirectory())
    throw Error('拒绝链接目录')
  const read = (name: string) => JSON.parse(regular(join(dir, name + '.json')))
  const save = (name: string, value: unknown) => {
    if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 })
    const tmp = join(dir, randomUUID())
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, join(dir, name + '.json'))
  }
  if (action === 'report' || action === 'diagnose') {
    if (!existsSync(join(dir, 'plugin-latest.json')))
      return '暂无报告。运行 /skillci demo 体验路由回归。'
    const { batch, base } = read('plugin-latest')
    return (
      summary(batch, base) +
      (action === 'diagnose'
        ? '\n' +
          batch.results
            .map(
              (t: Batch['results'][number]) =>
                t.id +
                ' · ' +
                (t.route === false
                  ? '路由不符，核查 description 与竞争 Skill'
                  : t.behavior === false
                    ? '核查输出与断言'
                    : t.status === 'passed'
                      ? '断言通过'
                      : '证据不足'),
            )
            .join('\n')
        : '')
    )
  }
  let phase = ''
  const progress = (b: Batch) => {
    const t = b.results.find((t) => t.status === 'running')
    if (!t) return
    const next = t.id + ' · ' + t.phase + ' · ' + t.calls + ' 次调用'
    if (phase !== next) console.error((phase = next))
  }
  if (action === 'demo') {
    const plan = validate(starter())
    let miss = false
    const server = fixture(() => ({ extra: false, miss }))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw Error('本地端口不可用')
      process.env.SKILLCI_DEMO = 'fixture-only'
      const run = async () => {
        const b = fresh('fixture', plan, ['ci'])
        await runBatch(
          b,
          {
            model: 'fixture',
            endpoint: 'http://127.0.0.1:' + addr.port + '/v1',
            keyName: 'SKILLCI_DEMO',
          },
          ctl.signal,
          () => progress(b),
          dir,
          plan,
        )
        ctl.signal.throwIfAborted()
        return b
      }
      const base = await run()
      miss = true
      const batch = await run()
      save('plugin-latest', { batch, base })
      return summary(batch, base)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }
  const skills = discover(root)
  if (!skills.length)
    return '未发现项目 Skill。请添加 .opencode/skills/<name>/SKILL.md 或运行 /skillci demo'
  const tasks = existsSync(spec) ? JSON.parse(regular(spec)) : []
  const plan = validate({
    name: 'Workspace',
    id: 'workspace',
    updated: Date.now(),
    skills,
    tasks,
  })
  if (action === 'init')
    return (
      skills.map((s) => s.name).join(', ') +
      ' · ' +
      plan.tasks.length +
      ' 条用例\n' +
      (JSON.stringify(tasks).includes('TODO')
        ? '请先补全 skillci.tasks.json 中的 TODO'
        : plan.tasks.length
          ? '审核 skillci.tasks.json 后运行 /skillci test'
          : '下一步 /skillci generate')
    )
  if (action === 'generate') {
    if (existsSync(spec)) return '保留已有 skillci.tasks.json。请直接编辑用例。'
    const draft = skills.slice(0, 29).map((s) => ({
      id: s.name,
      title: s.name,
      expected: s.name,
      file: 'sample.txt',
      input: 'TODO',
      question: 'TODO · ' + s.description,
      answer: { result: 'TODO' },
    }))
    writeFileSync(
      spec,
      JSON.stringify(
        [
          ...draft,
          {
            id: 'negative-' + randomUUID().slice(0, 8),
            title: '无关任务',
            expected: null,
            file: 'numbers.txt',
            input: '3 5',
            question: '计算整数之和，返回 sum',
            answer: { sum: 8 },
          },
        ],
        null,
        2,
      ),
      { flag: 'wx' },
    )
    return (
      '已生成 skillci.tasks.json · ' +
      draft.length +
      ' 条正例草稿和 1 条负例。请补全 TODO 并审核负例。'
    )
  }
  if (!['test', 'incremental'].includes(action)) throw Error('未知操作')
  if (
    !plan.tasks.length ||
    JSON.stringify(plan.tasks).includes('TODO') ||
    plan.tasks.some((t) => t.rubric)
  )
    throw Error('请补全用例，仅支持 JSON 断言')
  const prior: { plan: Plan; batch: Batch } | undefined = existsSync(
    join(dir, 'plugin-base.json'),
  )
    ? read('plugin-base')
    : undefined
  if (action === 'incremental' && !prior)
    throw Error('缺少完整基线，请先运行 /skillci test。')
  const selection =
    action === 'incremental' && prior
      ? selectChanges(prior.plan, plan, [prior.batch])
      : undefined
  if (selection && !selection.selected.length)
    return '无受影响任务，未调用模型。报告仍为上一次运行。'
  const batch = fresh(
    models[0].model,
    plan,
    selection?.selected.map((t) => t.id),
  )
  batch.selection = selection
  batch.baseId = prior?.batch.id ?? ''
  if (process.env.SKILLCI_LIVE !== '1' || !process.env.DEEPSEEK_API_KEY)
    throw Error(
      '未启用付费评测。请审核全部 Skill 和任务，再设置 SKILLCI_LIVE=1 与 DEEPSEEK_API_KEY。',
    )
  await runBatch(batch, models[0], ctl.signal, () => progress(batch), dir, plan)
  ctl.signal.throwIfAborted()
  save('plugin-latest', { batch, base: prior?.batch })
  if (
    !selection &&
    batch.results.every((t) => ['passed', 'failed'].includes(t.status))
  )
    save('plugin-base', { plan, batch })
  return summary(batch, prior?.batch)
}
if (import.meta.main)
  main(process.argv[2], realpathSync(process.argv[3] || '.'))
    .then(console.log)
    .catch((err) => {
      console.error(err.message)
      process.exitCode = 1
    })
