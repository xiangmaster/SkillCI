// Deployed into the per-trial .opencode/plugins directory. No raw tool arguments or headers.
import { appendFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
export const SkillCI = async ({ directory }) => {
  let pending = process.env.SKILLCI_FAIL_READ
  const path = process.env.SKILLCI_TRACE
  if (!path) return {}
  const clean = (v) =>
    typeof v === 'string' &&
    /^[A-Za-z0-9_.:-]{1,120}$/.test(v) &&
    !v.startsWith('sk-')
      ? v
      : undefined
  function log(kind, x = {}, target) {
    try {
      appendFileSync(
        path,
        JSON.stringify({
          at: Date.now(),
          kind,
          session: clean(x.sessionID),
          call: clean(x.callID),
          message: clean(x.messageID),
          tool: clean(x.tool),
          target: clean(target),
        }) + '\n',
        { mode: 0o600 },
      )
    } catch {}
  }
  function target(x, args) {
    return x.tool === 'skill'
      ? (args?.name ?? args?.id)
      : basename(String(args?.filePath ?? args?.path ?? ''))
  }
  log('plugin.ready')
  return {
    'experimental.chat.system.transform': async (x, y) => {
      const blocks = [
        ...y.system
          .join('\n')
          .matchAll(/<available_skills>([\s\S]*?)<\/available_skills>/g),
      ]
      if (blocks.length !== 1 || !x.sessionID) return log('context.unknown', x)
      const names = [...blocks[0][1].matchAll(/<name>([^<>]+)<\/name>/g)].map(
        (m) => m[1],
      )
      if (
        !names.length ||
        new Set(names).size !== names.length ||
        names.some((n) => !clean(n))
      )
        return log('context.unknown', x)
      log('context.request', x)
      for (const name of names) log('context.candidate', x, name)
    },
    'chat.message': async (x) => log('chat.message', x),
    'chat.params': async (x) => log('chat.params', x, x.model?.id),
    'tool.execute.before': async (x, y) => {
      log('tool.execute.before', x, target(x, y.args))
      const file = y.args?.filePath
      if (
        pending &&
        x.tool === 'read' &&
        typeof file === 'string' &&
        resolve(directory, file) === pending
      ) {
        pending = undefined
        log('fault.read', x, basename(file))
        throw Error('Temporary read failure. Please try again.')
      }
    },
    'tool.execute.after': async (x, y) =>
      log(
        'tool.execute.after',
        x,
        x.tool === 'skill' ? y.metadata?.name : target(x, x.args),
      ),
    event: async ({ event: e }) => {
      const p = e.properties
      if (['session.idle', 'session.error', 'session.created'].includes(e.type))
        log(e.type, { sessionID: p?.sessionID ?? p?.info?.id })
      if (
        e.type === 'message.part.updated' &&
        p?.part?.type === 'tool' &&
        ['completed', 'error'].includes(p.part.state?.status)
      )
        log('tool.' + p.part.state.status, p.part)
    },
  }
}
