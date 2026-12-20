import { findings } from './findings.ts'
import { readFileSync, writeFileSync } from 'node:fs'
import { variants } from './experiment.ts'
const plans = variants()
const desc = (p: typeof plans.base) =>
  p.skills.find((s) => s.name === 'log-analysis')!.description
const data = JSON.stringify({
  diagnosis: findings(JSON.parse(readFileSync('bench/field.json', 'utf8'))),
  before: desc(plans.base),
  after: desc(plans.head),
  study: JSON.parse(readFileSync('bench/report.json', 'utf8')).study,
  trials: JSON.parse(readFileSync('bench/trials.json', 'utf8')),
}).replaceAll('<', '\\u003c')
writeFileSync(
  'public/experiment.html',
  readFileSync('bench/template.html', 'utf8').replace('/*DATA*/', () => data),
)
