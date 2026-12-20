import { createRequire } from 'node:module'
import { statSync, realpathSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, dirname, resolve, isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import { parse } from 'yaml'
const upstream = createRequire(import.meta.url)('skills-evals')
export const example = 'examples/triage'
export function scan(root: string) {
  const skills: {
    name: string
    path: string
    description: string
    issues: string[]
    warnings: string[]
    body: string
    hash: string
  }[] = []
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (
        entry.isDirectory() &&
        !['node_modules', '.git', 'dist', '.skillci', '.venv'].includes(
          entry.name,
        )
      )
        walk(file)
      if (!entry.isFile() || entry.name !== 'SKILL.md') continue
      const path = relative(root, file),
        content = readFileSync(file, 'utf8')
      const a = upstream.parse('skill', content, file, path)
      const issues: string[] = [],
        warnings: string[] = []
      try {
        const data = parse(
          content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? '',
        )
        if (
          typeof data?.name !== 'string' ||
          typeof data?.description !== 'string'
        )
          issues.push('name 与 description 应为字符串')
        else {
          a.name = data.name.trim()
          a.description = data.description.trim()
          a.meta = data
        }
      } catch {
        issues.push('YAML 格式错误')
      }
      for (const v of upstream.validateCatalog([a]).perArtifact.get(a.key)) {
        if (
          v.code === 'skill/no-trigger-phrase' &&
          /[\u4e00-\u9fff]/.test(a.description)
        )
          continue
        ;(v.level === 'error' ? issues : warnings).push(v.message)
      }
      const folder = dirname(file)
      const links = new Set(
        [
          ...content.matchAll(
            /\]\(([^)\s]+)\)|`((?:scripts|references)\/[^\s`]+)`/g,
          ),
        ].map((m) => m[1] ?? m[2]),
      )
      for (const link of links) {
        if (/^(?:[a-z]+:|#)/i.test(link)) continue
        try {
          const asset = realpathSync(
            resolve(folder, decodeURIComponent(link.split('#')[0])),
          )
          const rel = relative(realpathSync(root), asset)
          if (
            rel.startsWith('..') ||
            isAbsolute(rel) ||
            !statSync(asset).isFile()
          )
            throw Error()
          if (link.includes('scripts/') && statSync(asset).size === 0)
            issues.push('脚本为空 ' + link)
        } catch {
          issues.push('引用缺失或超出仓库 ' + link)
        }
      }
      skills.push({
        name: a.name,
        path,
        description: a.description,
        body: a.body.trim(),
        issues,
        warnings,
        hash: createHash('sha256').update(content).digest('hex'),
      })
    }
  }
  walk(root)
  for (const s of skills)
    if (skills.some((x) => x !== s && x.name === s.name))
      s.issues.push('存在同名 Skill')
  return skills.sort((a, b) => a.path.localeCompare(b.path))
}
export const fingerprint = (items: { path: string; hash: string }[]) =>
  items.map((s) => s.path + ':' + s.hash).join('|')
export function evaluate(raw: string, expected: string | null, answer: string) {
  const loaded: string[] = [],
    events: { type: string; detail: string }[] = []
  let output = '',
    error = '',
    finished = false
  for (const line of raw.trim().split('\n')) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      error = '事件流无法解析'
      break
    }
    if (
      !event ||
      typeof event.type !== 'string' ||
      ![
        'step_start',
        'step_finish',
        'tool_use',
        'text',
        'reasoning',
        'error',
      ].includes(event.type)
    ) {
      error = '未知事件类型'
      break
    }
    const p = event?.part
    if (event?.type === 'error') error = 'OpenCode 返回错误'
    if (event.type === 'tool_use' && !p?.tool) error = '无效工具事件'
    if (event?.type === 'tool_use' && p?.tool === 'skill') {
      const name = p.state?.metadata?.name
      if (p.state?.status !== 'completed' || !name) error = '缺少成功加载证据'
      else loaded.push(name)
      events.push({
        type: 'tool_use',
        detail: 'skill · ' + (name ?? '未知') + ' · ' + p.state?.status,
      })
    }
    if (event?.type === 'text' && typeof p?.text === 'string') output += p.text
    if (event?.type === 'step_finish') {
      finished = p?.reason === 'stop'
      events.push({ type: 'step_finish', detail: p?.reason ?? 'unknown' })
    }
  }
  if (!finished && !error) error = '缺少正常结束事件'
  const route =
    expected === null
      ? loaded.length === 0
      : loaded.length === 1 && loaded[0] === expected
  const behavior = output.trim() === answer
  return {
    loaded,
    events,
    output,
    error,
    route: error ? null : route,
    behavior: error ? null : behavior,
    pass: !error && route && behavior,
  }
}
