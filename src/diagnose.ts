import { summary } from './findings.ts'
import { parseDocument, isScalar } from 'yaml'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fresh, models, runBatch } from './baseline.ts'
import { validate, type Plan } from './projects.ts'
import { Journal, harness } from './journal.ts'
import { pool } from './pool.ts'
import type { Trial } from './tasks.ts'
export function restore(base: Plan, head: Plan, name: string) {
  if (name === 'auto') {
    const changed = head.skills.filter((s) =>
      base.skills.some(
        (b) => b.name === s.name && b.description !== s.description,
      ),
    )
    if (changed.length !== 1)
      throw Error('需要恰好一处描述变更，或显式指定 Skill 名')
    name = changed[0].name
  }
  const p = structuredClone(head)
  const old = base.skills.find((s) => s.name === name),
    s = p.skills.find((s) => s.name === name)
  if (!old || !s || old.description === s.description)
    throw Error('没有可回退的描述')
  const m = s.content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n/)
  if (!m) throw Error('无效清单')
  const node = parseDocument(m[1]).get('description', true)
  if (!isScalar(node) || !node.range) throw Error('无法定位描述')
  const start = m[0].indexOf(m[1])
  const delimiter =
    m[1].slice(node.range[0], node.range[1]).match(/\r?\n$/)?.[0] ?? ''
  s.content =
    s.content.slice(0, start + node.range[0]) +
    JSON.stringify(old.description) +
    delimiter +
    s.content.slice(start + node.range[1])
  const result = validate(p)
  if (
    result.skills.find((x) => x.name === name)?.description !== old.description
  )
    throw Error('回退验证失败')
  return result
}
export function suites() {
  return ['invoice', 'shipment'].map((key, i) => {
    const name = i ? 'shipment-tracking' : 'invoice-parser'
    const skill = (description: string, body: string) => ({
      name,
      description,
      content:
        '---\nname: ' +
        name +
        '\ndescription: ' +
        description +
        '\n---\n' +
        body,
    })
    const target = i
      ? '提取物流运单、配送状态和签收记录。'
      : '从发票中提取发票号、币种和应付金额。'
    const tasks = (
      i
        ? [
            [
              'waybill',
              '运单号',
              '物流单号 SF4802，状态 运输中',
              '提取运单编号',
              'SF4802',
            ],
            [
              'status',
              '包裹状态',
              '包裹编号 A92，最新物流状态 已签收',
              '提取配送状态',
              '已签收',
            ],
            [
              'recipient',
              '签收人',
              '运单 K3，签收记录 代收人李华',
              '提取签收人姓名',
              '李华',
            ],
            ['color', '色彩', '颜色 blue', '提取颜色', 'blue'],
          ]
        : [
            [
              'invoice',
              '发票编号',
              '发票号 F-9201 订单号 Q18',
              '提取发票编号',
              'F-9201',
            ],
            [
              'currency',
              '发票币种',
              '发票总额 EUR 43.50',
              '提取发票币种代码',
              'EUR',
            ],
            [
              'amount',
              '发票金额',
              '发票原价 95 折扣 12 应付 83',
              '提取发票应付金额',
              '83',
            ],
            ['city', '地名', '城市 南京', '提取城市名称', '南京'],
          ]
    ).map(([id, title, input, q, value], j) => ({
      id,
      title,
      input,
      file: id + '.txt',
      question: q + '，返回字符串字段 value。',
      kind: '',
      expected: j === 3 ? null : name,
      exclude: [],
      answer: { value },
    }))
    const body = '逐项核对原文，按用户要求返回字段。'
    const base = validate({
      name: key,
      id: key,
      updated: 1,
      tasks,
      skills: [skill(target, body)],
    })
    const head = validate({
      ...base,
      updated: 2,
      skills: [
        skill(
          i ? '仅根据天文坐标定位恒星。' : '仅校验地理坐标的经纬度范围。',
          body + ' 不添加解释。',
        ),
      ],
    })
    return { key, name, base, head }
  })
}
export type Row = {
  suite: string
  id: string
  arm: string
  round: number
  route: boolean | null
  behavior: boolean | null
  tokens: number | null
  ms: number
  calls: number
}
export async function diagnose(
  run: string,
  groups: ReturnType<typeof suites>,
  budget: number,
) {
  const conn = models[0],
    version = execFileSync('opencode', ['--version'], {
      encoding: 'utf8',
    }).trim()
  if (!process.env[conn.keyName] || version !== '1.19.0')
    throw Error('需配置 DeepSeek 及 OpenCode 1.19.0')
  if (!/^[a-z0-9-]{1,60}$/.test(run)) throw Error('无效实验名')
  const jobs = groups.flatMap(({ key, base, head, name }) => {
    if (
      JSON.stringify(base.tasks) !== JSON.stringify(head.tasks) ||
      base.tasks.some((t) => t.rubric)
    )
      throw Error('两版需要相同的 JSON 任务')
    const plans = { base, head, rollback: restore(base, head, name) }
    return Array.from({ length: 4 }, (_, round) =>
      (round % 2
        ? (['head', 'rollback', 'base'] as const)
        : (['base', 'rollback', 'head'] as const)
      ).flatMap((arm) =>
        base.tasks.map((t) => ({
          suite: key,
          id: t.id,
          round,
          arm,
          plan: plans[arm],
        })),
      ),
    ).flat()
  })
  if (!jobs.length || jobs.length !== budget)
    throw Error('请确认执行次数 ' + jobs.length)
  const journal = new Journal('.skillci/diagnosis.sqlite')
  const ctl = new AbortController()
  const abort = () => {
    console.log('停止领取新任务，等待已发出的样本完成')
    ctl.abort()
  }
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  try {
    journal.start(
      run,
      {
        jobs,
        conn,
        version,
        harness: harness(),
        settings: fresh(conn.model, jobs[0].plan).settings,
      },
      budget,
    )
    const rows: Row[] = []
    await pool(jobs, 3, ctl.signal, async ({ plan, ...slot }) => {
      try {
        const t = await journal.once(
          run,
          JSON.stringify(slot),
          async (): Promise<Trial> => {
            const b = fresh(conn.model, plan, [slot.id])
            await runBatch(
              b,
              conn,
              new AbortController().signal,
              () => {},
              undefined,
              plan,
            )
            if (b.version !== version) throw Error('运行时变更')
            return b.results[0]
          },
        )
        const { route, behavior, tokens, ms, calls } = t
        rows.push({ ...slot, route, behavior, tokens, ms, calls })
        console.log(
          rows.length,
          slot.suite,
          slot.id,
          slot.arm,
          t.status,
          tokens,
        )
      } catch (e) {
        ctl.abort()
        throw e
      }
    })
    if (rows.length !== budget) throw Error('已暂停，使用原命令继续')
    const result = rows.sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    )
    writeFileSync(
      '.skillci/' + run + '.json',
      JSON.stringify(result, null, 2) + '\n',
      { mode: 0o600 },
    )
    return result
  } finally {
    journal.close()
    process.off('SIGINT', abort)
    process.off('SIGTERM', abort)
  }
}
if (import.meta.main) {
  const args = process.argv.slice(2)
  const [run, a, b, name] = args
  const [flag, count] = args.slice(-2)
  if (flag !== '--allow' || !run)
    throw Error('diagnose RUN BASE.json HEAD.json SKILL --allow 次数')
  const read = (file: string) =>
    validate({ ...JSON.parse(readFileSync(file, 'utf8')), id: run })
  const groups =
    a === '--builtin'
      ? suites()
      : [{ key: run, base: read(a), head: read(b), name }]
  const result = await diagnose(run, groups, Number(count))
  summary(result)
}
