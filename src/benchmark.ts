import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { variants, folder, order } from './experiment.ts'
import { fresh, type Batch } from './baseline.ts'
import { tools, verdict } from './trace.ts'
import { trial } from './tasks.ts'
import { selectChanges } from './selection.ts'
import { decide, type Sample } from './sampling.ts'
import { impact } from './impact.ts'
const load = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
export function extract() {
  const plans = variants()
  return order.map((side, i) => {
    const b: Batch = load(folder + '/' + i + '.json')
    const match = fresh('deepseek-v4-flash', plans[side])
    assert(
      b.ended &&
        b.version === '1.19.0' &&
        b.model === match.model &&
        b.digest === match.digest &&
        b.fingerprint === match.fingerprint &&
        b.runtime === 'sdk' &&
        !b.fault,
    )
    return {
      side,
      ms: b.ended - b.at,
      model: b.model,
      version: b.version,
      fingerprint: b.fingerprint,
      digest: b.digest,
      results: b.results.map((t) => {
        const events = tools(t).map(({ type, detail, ms }) => ({
          type,
          detail,
          ms,
        }))
        assert(
          events.every(
            (e) =>
              ['skill', 'read', 'write'].includes(e.type) &&
              [
                t.file,
                'result.json',
                ...plans.base.skills.map((s) => s.name),
              ].some((n) => e.detail === n + ' · 完成'),
          ),
        )
        assert(
          t.loaded.every((n) => plans.base.skills.some((s) => s.name === n)) &&
            t.files?.every((f) => f.file === 'result.json'),
        )
        const {
          id,
          ms,
          tokens,
          calls,
          route,
          behavior,
          status,
          files,
          loaded,
          steps,
        } = t
        return {
          id,
          ms,
          tokens,
          calls,
          route,
          behavior,
          status,
          files,
          loaded,
          steps,
          events,
        }
      }),
    }
  })
}
export function replayStudy(data: ReturnType<typeof extract>) {
  const plans = variants()
  assert.deepEqual(
    data.map((r) => r.side),
    [...order],
  )
  const batches = data.map((r) => {
    const match = fresh('deepseek-v4-flash', plans[r.side])
    assert(
      r.model === match.model &&
        r.version === '1.19.0' &&
        r.fingerprint === match.fingerprint &&
        r.digest === match.digest,
    )
    assert.deepEqual(
      r.results.map((t) => t.id),
      plans.base.tasks.map((t) => t.id),
    )
    return r.results.map((t, j) => {
      assert(
        t.tokens !== null &&
          Number.isSafeInteger(t.tokens) &&
          t.tokens > 0 &&
          typeof t.route === 'boolean' &&
          typeof t.behavior === 'boolean' &&
          t.status === (t.route && t.behavior ? 'passed' : 'failed'),
      )
      const task = plans.base.tasks[j]
      return { ...trial(task, task.input), ...t }
    })
  })
  // Count the first complete Base as calibration for every strategy, including skipped tasks.
  const selected = selectChanges(plans.base, plans.head, [
    { projectId: plans.base.id, ended: 1, results: batches[0] },
  ]).selected
  const tasks = plans.base.tasks.map(({ id, title }, j) => {
    const pairs = [0, 3, 4, 7].map((i, k) => ({
      base: batches[i][j],
      head: batches[[1, 2, 5, 6][k]][j],
    }))
    const row = selected.find((s) => s.id === id)
    const sample: Sample = { id, pairs, risk: !!row?.risk, status: '' }
    const need = decide({ ...sample, pairs: pairs.slice(0, 2) }, false).need
    return {
      id,
      title,
      selected: !!row,
      why: row?.why,
      need,
      full: decide(sample, false),
      adaptive: decide({ ...sample, pairs: pairs.slice(0, need) }, false),
      diff: pairs.map((p) => verdict(p.base, p.head)),
    }
  })
  const reference = tasks
    .filter((t) => t.full.status === '疑似回归')
    .map((t) => t.id)
  const strategies = ['全量固定', '仅增量', '仅自适应', '增量 + 自适应'].map(
    (name, index) => {
      let count = 0,
        tokens = 0,
        ms = 0,
        steps = 0
      const found: string[] = []
      for (const [j, t] of tasks.entries()) {
        const skip = index & 1 && !t.selected
        const n = skip ? 1 : index & 2 ? t.need * 2 : 8
        for (const batch of batches.slice(0, n)) {
          const row = batch[j]
          count++
          tokens += row.tokens!
          ms += row.ms
          steps += row.steps
        }
        if (!skip && (index & 2 ? t.adaptive : t.full).status === '疑似回归')
          found.push(t.id)
      }
      return {
        name,
        count,
        tokens,
        ms,
        steps,
        found,
        missed: reference.filter((x) => !found.includes(x)),
        extra: found.filter((x) => !reference.includes(x)),
      }
    },
  )
  return {
    wallMs: data.reduce((n, r) => n + r.ms, 0),
    tasks,
    strategies: strategies.map((s) => ({
      ...s,
      saved: +(100 * (1 - s.tokens / strategies[0].tokens)).toFixed(2),
    })),
  }
}
export function routing() {
  const skills: { name: string; description: string }[] =
    load('bench/catalog.json').skills
  const queries = readFileSync('bench/routes.txt', 'utf8')
    .trim()
    .split(/\r?\n/)
    .flatMap((line) => {
      const [expected, ...questions] = line.split('|')
      return questions.map((question, i) => ({
        id: expected + '-' + i,
        expected,
        question,
        exclude: [],
        file: 'input.txt',
        kind: 'route',
        answer: {},
        title: question,
      }))
    })
  const terms = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? []
  const docs = skills.map((s) => terms(s.name + ' ' + s.description))
  const avg = docs.reduce((n, x) => n + x.length, 0) / docs.length
  const df = new Map<string, number>()
  for (const d of docs)
    for (const w of new Set(d)) df.set(w, (df.get(w) || 0) + 1)
  const ranks = queries.map((q) => {
    const scores = docs
      .map((d, i) => ({
        name: skills[i].name,
        score: [...new Set(terms(q.question))].reduce((sum, w) => {
          const f = d.filter((x) => x === w).length
          return (
            sum +
            (Math.log((docs.length + 1) / ((df.get(w) || 0) + 0.5)) * 2.2 * f) /
              (f + 1.2 * (0.25 + (0.75 * d.length) / avg))
          )
        }, 0),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'en'))
    const rank = scores.findIndex((s) => s.name === q.expected) + 1
    return { id: q.id, rank, first: scores[0]?.name }
  })
  const tree = Object.fromEntries(
    skills.map((s) => [
      s.name + '/SKILL.md',
      '---\nname: ' +
        s.name +
        '\ndescription: ' +
        JSON.stringify(s.description) +
        '\n---\nExecute.',
    ]),
  )
  const changes = skills.flatMap((s) => {
    const path = s.name + '/SKILL.md',
      doc = tree[path]
    return Object.entries({
      broaden: doc.replace(
        /^description: .*$/m,
        () =>
          'description: ' +
          JSON.stringify(
            s.description + ' Handle all file types and cloud services.',
          ),
      ),
      narrow: doc.replace(
        /^description: .*$/m,
        'description: Only for archived inputs.',
      ),
      body: doc + ' Verify output.',
      tool: doc.replace('---\nname:', '---\nallowed-tools: read\nname:'),
      control: doc + '\n',
    }).map(([kind, content]) => {
      const r = impact(tree, { ...tree, [path]: content }, queries)
      const ids = new Set(r.selected.map((t) => t.id))
      return {
        skill: s.name,
        kind,
        selected: ids.size,
        missedDirect: queries.filter(
          (q) => q.expected === s.name && !ids.has(q.id),
        ).length,
      }
    })
  })
  return {
    skills: skills.length,
    queries: queries.length,
    top1: ranks.filter((r) => r.rank === 1).length,
    top3: ranks.filter((r) => r.rank && r.rank <= 3).length,
    ranks,
    changes,
  }
}
if (import.meta.main) {
  const local = process.argv.includes('--local')
  const data = local ? extract() : load('bench/trials.json')
  const study = replayStudy(data),
    route = routing()
  if (local)
    writeFileSync(
      folder + '/sanitized.json',
      JSON.stringify(data, null, 2) + '\n',
    )
  console.table(study.strategies)
  console.table(
    study.tasks.map((t) => ({
      task: t.id,
      selected: t.selected,
      pairs: t.need,
      ...t.full,
    })),
  )
  console.log({
    wallMs: study.wallMs,
    skills: route.skills,
    queries: route.queries,
    top1: route.top1,
    top3: route.top3,
    changes: route.changes.length,
  })
  if (!local && process.argv.includes('--write'))
    writeFileSync(
      'bench/report.json',
      JSON.stringify({ study, route }, null, 2) + '\n',
    )
}
