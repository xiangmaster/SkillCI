import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createHash } from 'node:crypto'
import type { Files, Hook } from './trace.ts'
export function snapshot(root: string) {
  const out: Files = Object.create(null)
  function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name),
        file = relative(root, path)
      if (file === '.opencode' || file === 'opencode.json' || file === '.git')
        continue
      if (e.isDirectory()) walk(path)
      else if (e.isFile())
        out[file] = createHash('sha256')
          .update(readFileSync(path))
          .digest('hex')
    }
  }
  walk(root)
  return out
}
export function collect(file: string, redact: (s: string) => string) {
  if (!existsSync(file)) return []
  const events: Hook[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue
    try {
      const h = JSON.parse(line)
      if (typeof h.kind !== 'string' || !Number.isFinite(h.at)) continue
      const row: Hook = { kind: h.kind, at: h.at }
      for (const k of ['tool', 'session', 'message', 'call', 'target'] as const)
        if (typeof h[k] === 'string') row[k] = redact(h[k]).slice(0, 120)
      events.push(row)
    } catch {
      /* Partial final line is read on next refresh. */
    }
  }
  return events
}
