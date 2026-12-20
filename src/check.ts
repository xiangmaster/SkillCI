import { scan } from './core.ts'
import { config } from './config.ts'
import { cases } from './tasks.ts'
const skills = scan(process.argv[2] ?? config().root)
for (const s of skills) {
  if (!cases.some((c) => c.expected === s.name)) s.warnings.push('缺少内置正例')
  if (!cases.some((c) => c.exclude.includes(s.name)))
    s.warnings.push('缺少内置负例')
}
console.log(JSON.stringify(skills, null, 2))
if (!skills.length || skills.some((s) => s.issues.length)) process.exitCode = 1
