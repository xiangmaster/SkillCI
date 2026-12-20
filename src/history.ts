import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { impact } from './impact.ts'
import assert from 'node:assert/strict'
export const revisions = [
  [
    'github/awesome-copilot',
    '4670d47c22f9da99038ceb7039e4572c344a77c8',
    '78e0b5a91662a97b6355ab3921a8678ff032b7ac',
    'azure-role-selector',
  ],
  [
    'obra/superpowers',
    '3fb75974186ea7fada621d8ab77b3b02169baf57',
    'b9e75dddec7a384f42ce08532ec17bb1ef5d9459',
    'test-driven-development',
  ],
]
function manifests(ref: string) {
  const root = '.skillci/revisions/' + ref
  const index = JSON.parse(readFileSync(root + '/tree.json', 'utf8'))
  assert.equal(index.truncated, false)
  const tree: Record<string, string> = Object.fromEntries(
    index.files.filter(
      ([file]: string[]) => !file.endsWith('/SKILL.md') && file !== 'SKILL.md',
    ),
  )
  const skills = Object.fromEntries(
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter(
        (path) => path.startsWith('skills/') && path.endsWith('/SKILL.md'),
      )
      .sort()
      .map((path) => [path, readFileSync(root + '/' + path, 'utf8')]),
  )
  for (const [path, sha] of index.files) {
    if (!path.startsWith('skills/') || !path.endsWith('/SKILL.md')) continue
    const raw = skills[path]
    assert(
      raw &&
        createHash('sha1')
          .update('blob ' + Buffer.byteLength(raw) + '\0' + raw)
          .digest('hex') === sha,
    )
  }
  return { ...tree, ...skills }
}
export function history() {
  return revisions.map(([repo, base, head, target]) => {
    const left = manifests(base),
      right = manifests(head)
    const path = 'skills/' + target + '/SKILL.md'
    assert(left[path] && right[path] && left[path] !== right[path])
    const r = impact(left, right, [
      {
        expected: target,
        id: target,
        question: target,
        title: target,
        file: 'input.txt',
        answer: {},
        exclude: [],
        kind: 'route',
      },
    ])
    assert(r.affected.some((row) => row.name === target))
    const digest = (s: string) => createHash('sha256').update(s).digest('hex')
    return {
      repo,
      base,
      head,
      path,
      baseHash: digest(left[path]),
      headHash: digest(right[path]),
      before: Object.keys(left).filter((k) => k.endsWith('/SKILL.md')).length,
      after: Object.keys(right).filter((k) => k.endsWith('/SKILL.md')).length,
      fields: r.fields,
      affected: r.affected.map((a) => a.name),
      fallback: r.fallback,
      missing: r.missing,
    }
  })
}
if (import.meta.main) {
  const data = history()
  if (process.argv.includes('--write'))
    writeFileSync('bench/revisions.json', JSON.stringify(data, null, 2) + '\n')
  else
    assert.deepEqual(
      data,
      JSON.parse(readFileSync('bench/revisions.json', 'utf8')),
    )
  console.table(
    data.map(({ repo, before, after, affected, fallback }) => ({
      repo,
      before,
      after,
      affected: affected.length,
      fallback,
    })),
  )
}
