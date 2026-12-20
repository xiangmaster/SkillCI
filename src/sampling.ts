import type { Trial } from './tasks.ts'
import { recovery } from './regression.ts'
import { verdict } from './trace.ts'

export type Side = 'base' | 'head'
export type Pair = { base?: Trial; head?: Trial }
export type Sample = {
  id: string
  pairs: Pair[]
  status: string
  risk: boolean
}
export type Study = {
  base: string
  attempts: number
  tokens: number
  unknown: number
  max: number
  tokenLimit: number
  timeLimit: number
  stop: string
  samples: Sample[]
  active?: string
}
export function validPair(p: Pair, fault: boolean) {
  return [p.base, p.head].every(
    (t) =>
      t &&
      ['passed', 'failed'].includes(t.status) &&
      (!fault || recovery(t).startsWith('故障后')),
  )
}
export function decide(sample: Sample, fault: boolean) {
  const valid = sample.pairs.filter((p) => validPair(p, fault))
  const n = valid.length
  const count = (side: Side) =>
    valid.filter((p) => p[side]?.status === 'passed').length
  const base = count('base'),
    head = count('head')
  const drift = valid.some(
    (p) => !['结果一致', '等价读取顺序'].includes(verdict(p.base!, p.head!)),
  )
  const risk = sample.risk || base !== n || head !== n || drift
  const need = risk ? 4 : 2
  const status =
    n < need
      ? '证据不足'
      : base - head >= 2
        ? '疑似回归'
        : head - base >= 2
          ? '疑似改善'
          : base === n && head === n
            ? drift
              ? '结果通过，行为待复核'
              : '稳定通过'
            : base === 0 && head === 0
              ? '持续失败'
              : '结果波动，待复核'
  return { n, base, head, status, need }
}
export async function schedule(
  study: Study,
  fault: boolean,
  signal: AbortSignal,
  execute: (id: string, side: Side) => Promise<Trial>,
  update: () => void,
) {
  const start = Date.now()
  const limit = () =>
    signal.aborted
      ? '已取消'
      : study.attempts >= study.max
        ? '执行次数已用尽'
        : study.tokens >= study.tokenLimit
          ? 'Token 预算已达'
          : Date.now() - start >= study.timeLimit * 1000
            ? '时间预算已达'
            : ''
  outer: for (let round = 0; round < 4; round++) {
    const work = study.samples
      .filter((s) => decide(s, fault).need > round)
      .sort((a, b) => Number(b.risk) - Number(a.risk))
    for (const s of work) {
      study.stop = limit()
      if (study.stop || study.attempts + 2 > study.max) {
        study.stop ||= '不足一对执行预算'
        break outer
      }
      const pair: Pair = {}
      s.pairs.push(pair)
      const order: Side[] = round % 2 ? ['head', 'base'] : ['base', 'head']
      for (const side of order) {
        study.stop = limit()
        if (study.stop) break outer
        study.active = s.id + ' · 第 ' + (round + 1) + ' 对 · ' + side
        study.attempts++
        const t = (pair[side] = await execute(s.id, side))
        if (t.tokens == null) study.unknown++
        else study.tokens += t.tokens
        update()
        if (signal.aborted || !['passed', 'failed'].includes(t.status)) {
          study.stop = signal.aborted ? '已取消' : '执行异常'
          break outer
        }
        if (t.tokens == null) {
          study.stop = '用量未知，暂停追加'
          break outer
        }
      }
      s.status = decide(s, fault).status
      update()
    }
  }
  for (const s of study.samples) s.status = decide(s, fault).status
  study.active = undefined
  study.stop ||= '采样完成'
  update()
}
