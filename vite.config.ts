import { executionOptions } from './src/pool.ts'
import { dockerReady } from './src/docker.ts'
import { preview, previous } from './src/selection.ts'
import {
  list,
  project,
  saveProject,
  starter,
  documentOf,
  check,
} from './src/projects.ts'
import { defineConfig } from 'vite'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import type { ServerResponse } from 'node:http'
import { scan, example, fingerprint } from './src/core.ts'
import { models, fresh, runsDir, type Batch } from './src/baseline.ts'
export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 4317,
    strictPort: true,
    cors: false,
    fs: {
      deny: [
        '**/.env',
        '**/.env.*',
        '**/*.{crt,pem}',
        '**/.git/**',
        '**/.skillci/**',
      ],
    },
    watch: { ignored: ['**/.skillci/**'] },
  },
  plugins: [
    {
      name: 'skillci-local',
      configureServer(server) {
        let busy = '',
          failure = '',
          ctl: AbortController | undefined
        const watchers = new Set<ServerResponse>()
        function notify() {
          for (const s of watchers) s.write('data: changed\n\n')
        }
        server.httpServer?.once('close', () => {
          ctl?.abort()
          for (const s of watchers) s.end()
        })
        server.middlewares.use('/api', async (req, res) => {
          const host = '127.0.0.1:4317'
          const url = new URL(req.url ?? '/', 'http://' + host)
          if (
            req.headers.host !== host ||
            (req.headers.origin && req.headers.origin !== 'http://' + host)
          )
            return res.writeHead(403).end()
          if (url.pathname === '/events' && req.method === 'GET') {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-store',
            })
            res.write(': ready\n\n')
            watchers.add(res)
            res.once('close', () => watchers.delete(res))
            return
          }
          if (req.headers['x-skillci'] !== 'local')
            return res.writeHead(403).end()
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')
          try {
            const id = url.searchParams.get('project') ?? ''
            const send = (v: unknown) => res.end(JSON.stringify(v))
            if (req.method === 'GET') {
              if (url.pathname === '/docker')
                return send({ ready: await dockerReady() })
              if (url.pathname === '/selection') {
                try {
                  return send(
                    preview(project(id), url.searchParams.get('base') ?? ''),
                  )
                } catch {
                  res.statusCode = 400
                  return send({
                    message: '基线缺少可用快照，请重新运行一次普通评测。',
                  })
                }
              }
              if (url.pathname === '/projects') return send(list())
              if (url.pathname === '/project') return send(project(id))
              if (url.pathname === '/starter') return send(starter())
            }
            if (req.method === 'POST') {
              if (['/save', '/import', '/check'].includes(url.pathname)) {
                try {
                  let raw = ''
                  req.setEncoding('utf8')
                  for await (const chunk of req) {
                    raw += chunk
                    if (raw.length > 2000000)
                      throw Error('请求过大，请分批导入')
                  }
                  const body = JSON.parse(raw || '{}')
                  if (url.pathname === '/import')
                    return send(body.contents.map(documentOf))
                  if (url.pathname === '/save') return send(saveProject(body))
                  return send(await check(project(id)))
                } catch (e) {
                  res.statusCode = 400
                  return send({
                    message:
                      url.pathname === '/check'
                        ? 'OpenCode 检查未完成，请确认已安装并可用。'
                        : (e as Error).message,
                  })
                }
              }

              if (url.pathname === '/cancel') {
                ctl?.abort()
                return res.end('{}')
              }
              if (busy) return res.writeHead(409).end('{}')
              failure = ''
              if (url.pathname === '/exercise') {
                busy = 'exercise'
                notify()
                return execFile(process.execPath, ['src/demo.ts'], (e) => {
                  busy = ''
                  if (e) {
                    failure =
                      '离线对照失败，请检查 OpenCode 和 npm run demo 输出'
                    res.statusCode = 500
                  }
                  send({ message: failure })
                  notify()
                })
              }
              if (url.pathname === '/probe') {
                busy = 'probe'
                execFile(process.execPath, ['src/run.ts'], (e) => {
                  busy = ''
                  if (e) failure = '协议验证失败，请运行 npm run probe 查看详情'
                  notify()
                })
              } else if (url.pathname === '/run') {
                const conn = models.find(
                  (m) => m.model === url.searchParams.get('model'),
                )
                if (!conn) return res.writeHead(400).end('{}')
                if (!id || req.headers['x-confirm-run'] !== 'yes')
                  return res.writeHead(400).end('{}')
                const plan = project(id)
                if (String(plan.updated) !== url.searchParams.get('revision'))
                  return res.writeHead(409).end('{}')
                const selected = (url.searchParams.get('tasks') ?? '').split(
                  ',',
                )
                const b = fresh(conn.model, plan, selected)
                const base = url.searchParams.get('base') || ''
                const adaptive = url.searchParams.get('adaptive') === '1'
                const max = Number(url.searchParams.get('budget')),
                  tokens = Number(url.searchParams.get('tokens'))
                let options
                try {
                  options = executionOptions(
                    adaptive ? 1 : Number(url.searchParams.get('workers') ?? 1),
                    adaptive ? 0 : Number(url.searchParams.get('retries') ?? 0),
                    url.searchParams.get('sandbox') ?? 'local',
                  )
                } catch {
                  res.statusCode = 400
                  return send({ message: '运行配置无效' })
                }
                const judge = b.results.some((t) => !!t.rubric)
                if (judge && url.searchParams.get('judge') !== '1') {
                  res.statusCode = 400
                  return send({ message: '请确认模型裁判的额外调用' })
                }
                if (base) previous(plan, base)
                if (
                  selected.length !== b.results.length ||
                  (adaptive &&
                    (!base ||
                      !Number.isSafeInteger(max) ||
                      max < 2 ||
                      max > selected.length * 8 ||
                      !Number.isSafeInteger(tokens) ||
                      tokens < 1))
                )
                  return res.writeHead(400).end('{}')
                busy = b.id
                ctl = new AbortController()
                const signal = ctl.signal
                // Launch a fresh worker so a long-lived Vite server never evaluates stale runner code.
                const work = new Promise<void>((resolve, reject) => {
                  const direct = !!process.env[conn.keyName]
                  const child = spawn(
                    direct ? process.execPath : '/bin/zsh',
                    direct
                      ? ['src/baseline.ts', conn.model]
                      : [
                          '-ic',
                          'cd -- "$1" && exec "$2" src/baseline.ts "$3"',
                          'skillci',
                          process.cwd(),
                          process.execPath,
                          conn.model,
                        ],
                    {
                      env: {
                        ...process.env,
                        SKILLCI_WORKERS: String(options.workers),
                        SKILLCI_RETRIES: String(options.retries),
                        SKILLCI_SANDBOX: options.sandbox,
                        SKILLCI_JUDGE: judge ? '1' : '0',
                        SKILLCI_BASE: base,
                        SKILLCI_ADAPTIVE: adaptive ? '1' : '0',
                        SKILLCI_BUDGET: String(max),
                        SKILLCI_TOKENS: String(tokens),
                        SKILLCI_SECONDS: '1800',
                        SKILLCI_BATCH_ID: b.id,
                        SKILLCI_FAIL_READ_ONCE:
                          url.searchParams.get('fault') === '1' ? '1' : '0',
                        SKILLCI_PROJECT: id,
                        SKILLCI_REVISION: String(plan.updated),
                        SKILLCI_SELECTION: selected.join(','),
                      },
                      stdio: ['ignore', 'pipe', 'ignore'],
                    },
                  )
                  const timer = setTimeout(
                    () => child.kill('SIGTERM'),
                    (b.settings.timeoutSeconds + 40 + (judge ? 45 : 0)) *
                      (options.retries + 1) *
                      (adaptive ? max : b.results.length) *
                      1000,
                  )
                  signal.addEventListener(
                    'abort',
                    () => child.kill('SIGTERM'),
                    { once: true },
                  )
                  child.stdout.on('data', notify)
                  child.once('error', reject)
                  child.once('close', () => {
                    clearTimeout(timer)
                    const path = runsDir + '/' + b.id + '.json'
                    if (existsSync(path) || signal.aborted) resolve()
                    else reject(Error('未启动'))
                  })
                })
                work
                  .catch(
                    () =>
                      (failure =
                        '启动失败，请检查终端模型环境变量与 OpenCode。'),
                  )
                  .finally(() => {
                    busy = ''
                    ctl = undefined
                    notify()
                  })
                return send({ id: b.id })
              } else return res.writeHead(404).end('{}')
              return res.end('{}')
            }
            if (url.pathname === '/demo') {
              const file = '.skillci/demo/pair.json'
              return res.end(
                existsSync(file) ? readFileSync(file, 'utf8') : '[]',
              )
            }
            if (url.pathname !== '/state') return res.writeHead(404).end('{}')
            const skills = scan(example)
            const probe = existsSync('.skillci/latest.json')
              ? JSON.parse(readFileSync('.skillci/latest.json', 'utf8'))
              : null
            const history: Batch[] = existsSync(runsDir)
              ? readdirSync(runsDir)
                  .filter((f) => /^[0-9a-f-]{36}\.json$/.test(f))
                  .map((f) =>
                    JSON.parse(readFileSync(runsDir + '/' + f, 'utf8')),
                  )
                  .filter((b) => b.model !== 'fixture')
                  .sort((a, b) => b.at - a.at)
              : []
            const run =
              history.find((b) => b.id === url.searchParams.get('id')) ??
              history[0]
            let stale = false,
              invalid = false
            try {
              const now = fresh('')
              stale =
                !!run &&
                (run.digest !== now.digest ||
                  run.fingerprint !== now.fingerprint)
            } catch {
              invalid = true
            }
            res.end(
              JSON.stringify({
                skills,
                probe,
                probeStale: probe && probe.fingerprint !== fingerprint(skills),
                run,
                history: history.map(
                  ({
                    id,
                    at,
                    model,
                    version,
                    results,
                    ended,
                    projectId,
                    projectName,
                    fault,
                    study,
                  }) => ({
                    study: study?.stop || study?.active,
                    snapshot: existsSync('.skillci/snapshots/' + id + '.json'),
                    fault,
                    projectId,
                    projectName,
                    ended,
                    passed: results.filter((t) => t.status === 'passed').length,
                    total: results.length,
                    interrupted: results.some((t) =>
                      ['cancelled', 'error', 'skipped'].includes(t.status),
                    ),
                    version,
                    complete:
                      !study &&
                      !!ended &&
                      results.every((r) =>
                        ['passed', 'failed'].includes(r.status),
                      ),
                    id,
                    at,
                    model,
                  }),
                ),
                models: models.map((m) => ({
                  model: m.model,
                  available: !!process.env[m.keyName] || existsSync('/bin/zsh'),
                  shell: !process.env[m.keyName],
                })),
                busy,
                failure,
                stale,
                invalid,
              }),
            )
          } catch {
            res.writeHead(500).end('{}')
          }
        })
      },
    },
  ],
})
