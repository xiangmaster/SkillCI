import { dockerExecute } from './docker.ts'
import { executionOptions, pool, backoff } from './pool.ts'
import { judge } from './judge.ts'
import { promisify } from 'node:util'
import { schedule, type Study } from './sampling.ts'
import { previous, preview } from './selection.ts'
import { sdkExecute } from './sdk.ts'
import { project, manifests as userManifests, type Plan } from './projects.ts'
import { snapshot, collect } from './capture.ts'
import { changes } from './trace.ts'
import { spawn, execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  lstatSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { config } from './config.ts'
import { scan, example, fingerprint } from './core.ts'
import { cases, trial, finish, record, type Trial } from './tasks.ts'

export type Connection = { model: string; endpoint: string; keyName: string }
// Only expose IDs to the browser. A run requires explicit selection.
export const models: Connection[] = [
  {
    model: 'deepseek-v4-flash',
    endpoint: 'https://api.deepseek.com/v1',
    keyName: 'DEEPSEEK_API_KEY',
  },
  {
    model: 'qwen-plus',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyName: 'DASHSCOPE_API_KEY',
  },
]
export const runsDir = '.skillci/runs'
export function fresh(model: string, p?: Plan, selected?: string[]) {
  const settings = config()
  if (!p && settings.root !== example) throw Error('动态评测仅允许内置样例')
  const skills = p
    ? userManifests(p).map((s) => ({ ...s, issues: [] }))
    : scan(example)
  if (
    skills.some(
      (s) =>
        s.issues.length ||
        !/^\.opencode\/skills\/[a-z0-9-]+\/SKILL\.md$/.test(s.path),
    ) ||
    !skills.length
  )
    throw Error('示例清单无效')
  const results = p
    ? p.tasks
        .filter((t) => !selected || selected.includes(t.id))
        .map((t) => trial(t, t.input))
    : cases.map((c) =>
        trial(c, readFileSync('examples/inputs/' + c.file, 'utf8')),
      )
  if (!results.length) throw Error('请选择至少一条任务')
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        settings,
        results.map(({ hooks, files, ...rest }) => rest),
      ]),
    )
    .digest('hex')
  return {
    execution: executionOptions(1, 0, 'local'),
    judgeEnabled: false,
    runtime: 'sdk' as 'sdk' | 'cli',
    fault: false,
    baseId: '',
    study: undefined as Study | undefined,
    selection: undefined as ReturnType<typeof preview> | undefined,
    projectId: p?.id,
    projectName: p?.name,
    revision: p?.updated,
    id: String(randomUUID()),
    model,
    version: '',
    settings,
    at: Date.now(),
    ended: 0,
    fingerprint: fingerprint(skills),
    digest,
    results,
    visible: [] as string[],
    builtins: [] as string[],
  }
}
export type Batch = ReturnType<typeof fresh>
function save(b: Batch, directory: string) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, b.id + '.json')
  writeFileSync(path + '.tmp', JSON.stringify(b, null, 2), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
function execute(
  cwd: string,
  env: NodeJS.ProcessEnv,
  t: Trial,
  b: Batch,
  signal: AbortSignal,
  publish: () => void,
) {
  return new Promise<void>((resolve) => {
    const child = spawn(
      'opencode',
      [
        'run',
        '--format',
        'json',
        '--title',
        'SkillCI ' + t.id,
        '-m',
        'baseline/' + b.model,
        t.prompt +
          '\n请用 read 读取绝对路径 ' +
          join(cwd, t.file) +
          '，用 write 写到 ' +
          join(cwd, t.rubric ? 'result.txt' : 'result.json') +
          '。',
      ],
      {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: process.platform !== 'win32',
      },
    )
    const stop = (reason: string) => {
      t.error = reason
      if (child.pid)
        try {
          process.kill(
            process.platform === 'win32' ? child.pid : -child.pid,
            'SIGKILL',
          )
        } catch {
          child.kill('SIGKILL')
        }
    }
    const timer = setTimeout(
      () => stop('执行超时'),
      b.settings.timeoutSeconds * 1000,
    )
    const cancel = () => stop('用户取消')
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      if (!line.trim()) return
      record(t, line, Date.now() - t.started)
      t.ms = Date.now() - t.started
      if (t.error === '测试文件权限受限') stop(t.error)
      if (t.steps > b.settings.maxSteps || t.calls > 32) stop('超过步骤预算')
      publish()
    })
    child.once('error', () => {
      t.error = '无法启动 OpenCode'
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (code !== 0 && !t.error) t.error = 'OpenCode 退出异常 ' + code
      resolve()
    })
  })
}
export async function runBatch(
  b: Batch,
  conn: Connection,
  signal: AbortSignal,
  onUpdate: () => void = () => {},
  directory = runsDir,
  isolated?: Plan,
) {
  const key = process.env[conn.keyName]
  if (!key) throw Error('未检测到模型环境变量')
  const publish = () => {
    if (!isolated) save(b, directory)
    onUpdate()
  }
  if (b.results.some((t) => t.rubric) && !b.judgeEnabled)
    throw Error('评分任务需明确启用 --judge')
  const current = isolated ?? (b.projectId ? project(b.projectId) : null)
  if (current && current.updated !== b.revision) throw Error('项目已变更')
  const manifests = current
    ? userManifests(current)
    : scan(example).map((s) => ({
        ...s,
        content: readFileSync(join(example, s.path), 'utf8'),
      }))
  if (fingerprint(manifests) !== b.fingerprint)
    throw Error('清单已变化，请重新启动')
  if (current && !isolated) {
    mkdirSync('.skillci/snapshots', { recursive: true })
    writeFileSync(
      '.skillci/snapshots/' + b.id + '.json',
      JSON.stringify(current),
      { mode: 0o600, flag: 'wx' },
    )
  }
  const redact = (s: string) =>
    s.replaceAll(key, '[已隐藏]').replace(/sk-[a-zA-Z0-9_-]{12,}/g, '[已隐藏]')
  const { workers, retries, sandbox } = b.execution
  const attempt = async (t: Trial) => {
    const artifact = t.rubric ? 'result.txt' : 'result.json'
    t.phase = '准备环境'
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'skillci-live-')),
      cwd = join(home, 'repo')
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      SKILLCI_TOKEN: key,
      npm_config_offline: 'true',
      npm_config_fetch_retries: '0',
      SKILLCI_TRACE: join(home, 'trace.jsonl'),
      SKILLCI_FAIL_READ: b.fault ? join(cwd, t.file) : '',
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
    }
    for (const k of [
      'https_proxy',
      'http_proxy',
      'HTTPS_PROXY',
      'HTTP_PROXY',
      'NO_PROXY',
    ])
      if (process.env[k]) env[k] = process.env[k]
    if (new URL(conn.endpoint).hostname === '127.0.0.1')
      env.NO_PROXY = '127.0.0.1,localhost'
    t.started = Date.now()
    t.status = 'running'
    const emit = () => {
      if (env.SKILLCI_TRACE && existsSync(env.SKILLCI_TRACE))
        t.hooks = collect(env.SKILLCI_TRACE, redact)
      t.output = redact(t.output)
      t.artifact = redact(t.artifact)
      for (const e of t.events) e.detail = redact(e.detail)
      publish()
    }
    try {
      emit()
      for (const s of manifests) {
        mkdirSync(join(cwd, '.opencode/skills', s.name), { recursive: true })
        writeFileSync(join(cwd, s.path), s.content)
      }
      writeFileSync(join(cwd, t.file), t.input)
      const cfg = {
        enabled_providers: ['baseline'],
        model: 'baseline/' + b.model,
        small_model: 'baseline/' + b.model,
        provider: {
          baseline: {
            npm: '@ai-sdk/openai-compatible',
            name: 'SkillCI',
            options: { baseURL: conn.endpoint, apiKey: '{env:SKILLCI_TOKEN}' },
            models: { [b.model]: { name: b.model, tool_call: true } },
          },
        },
        agent: { build: { steps: b.settings.maxSteps } },
        permission: {
          '*': 'deny',
          skill: 'allow',
          read: {
            '*': 'deny',
            [t.file]: 'allow',
            ['*/' + t.file]: 'allow',
            [artifact]: 'allow',
            ['*/' + artifact]: 'allow',
          },
          edit: {
            '*': 'deny',
            [artifact]: 'allow',
            ['*/' + artifact]: 'allow',
          },
        },
      }
      if (sandbox === 'docker') {
        t.phase = '容器执行'
        b.visible = manifests.map((s) => s.name).sort()
        await dockerExecute(
          t,
          b,
          {
            skills: manifests.map(({ name, content }) => ({ name, content })),
            config: cfg,
          },
          conn,
          signal,
          emit,
        )
      } else {
        writeFileSync(join(cwd, 'opencode.json'), JSON.stringify(cfg))
        const invoke = (...args: string[]) =>
          promisify(execFile)('opencode', args, {
            cwd,
            // Discovery must not leave dependency locks in the worker's XDG state.
            env: { ...env, XDG_STATE_HOME: join(home, 'discovery-state') },
            encoding: 'utf8',
            timeout: 15000,
            killSignal: 'SIGKILL',
            signal,
          }).then((r) => r.stdout)
        b.version ||= (await invoke('--version')).trim()
        const catalog: { location: string; name: string }[] = JSON.parse(
          await invoke('debug', 'skill', '--pure'),
        )
        b.visible = catalog
          .filter((s) => s.location !== '<built-in>')
          .map((s) => s.name)
          .sort()
        b.builtins = catalog
          .filter((s) => s.location === '<built-in>')
          .map((s) => s.name)
        if (
          b.visible.join() !==
          manifests
            .map((s) => s.name)
            .sort()
            .join()
        )
          throw Error('目录不匹配')
        t.events.push({
          ms: Date.now() - t.started,
          type: '目录检查',
          detail: b.visible.join(' / '),
        })
        emit()
        mkdirSync(join(cwd, '.opencode/plugins'), { recursive: true })
        writeFileSync(
          join(cwd, '.opencode/plugins/skillci.js'),
          readFileSync('src/hook.mjs'),
        )
        t.phase = '执行中'
        const before = snapshot(cwd)
        await (b.runtime === 'cli' ? execute : sdkExecute)(
          cwd,
          env,
          t,
          b,
          signal,
          emit,
        )
        t.files = changes(before, snapshot(cwd))
        emit()

        const path = join(cwd, t.rubric ? 'result.txt' : 'result.json')
        if (
          existsSync(path) &&
          lstatSync(path).isFile() &&
          lstatSync(path).size <= 8192
        )
          t.artifact = redact(readFileSync(path, 'utf8'))
      }
      t.events.push({
        ms: Date.now() - t.started,
        type: '产物检查',
        detail: t.artifact ? '已读取 ' + artifact : '缺失或无效',
      })
      if (
        t.rubric &&
        t.stop &&
        !t.error &&
        t.artifact.trim() &&
        !signal.aborted
      ) {
        t.phase = '裁判评分'
        emit()
        try {
          const result = await judge(t, conn, key, signal)
          result.reason = redact(result.reason)
          t.judgment = result
          t.tokens =
            t.tokens === null || result.tokens === null
              ? null
              : t.tokens + result.tokens
        } catch (e) {
          t.tokens = null
          t.error = signal.aborted
            ? '用户取消'
            : e instanceof Error && /^裁判服务 HTTP [0-9]+$/.test(e.message)
              ? e.message
              : '裁判响应无效或超时'
        }
      }
    } catch {
      t.error = '工作区或 OpenCode 初始化失败，请检查版本、清单及配置'
    } finally {
      if (sandbox === 'local')
        t.hooks = collect(join(home, 'trace.jsonl'), redact)
      rmSync(home, { recursive: true, force: true })
      t.ms = Date.now() - t.started
      finish(t)
      t.phase = ''
      if (signal.aborted) t.status = 'cancelled'
      emit()
    }
  }
  await pool(b.results, workers, signal, async (t) => {
    for (let i = 0; i <= retries; i++) {
      await attempt(t)
      if (
        signal.aborted ||
        i === retries ||
        !['服务限流', '模型网络连接失败'].includes(t.error)
      )
        break
      const attempts = [
        ...t.attempts,
        { error: t.error, tokens: t.tokens, ms: t.ms },
      ]
      Object.assign(t, trial(t, t.input), {
        attempts,
        status: 'running',
        phase: '重试退避',
      })
      publish()
      await backoff(i, signal)
      if (signal.aborted) {
        t.status = 'cancelled'
        break
      }
    }
    for (const prev of t.attempts) {
      t.tokens =
        t.tokens === null || prev.tokens === null
          ? null
          : t.tokens + prev.tokens
      t.ms += prev.ms
    }
    publish()
  })
  for (const t of b.results)
    if (t.status === 'queued')
      t.status = signal.aborted ? 'cancelled' : 'skipped'
  b.ended = Date.now()
  publish()
}
export function representative(t: Trial, cancelled: boolean): Trial {
  return t.status === 'queued'
    ? { ...t, status: cancelled ? 'cancelled' : 'skipped' }
    : { ...t }
}
export async function paired(
  b: Batch,
  conn: Connection,
  signal: AbortSignal,
  onUpdate: () => void,
  base: Plan,
  head: Plan,
  limits: { max: number; tokenLimit: number; timeLimit: number },
  dir = runsDir,
) {
  const study: Study = {
    base: '',
    ...limits,
    attempts: 0,
    tokens: 0,
    unknown: 0,
    stop: '',
    samples: b.results.map((t) => ({
      id: t.id,
      pairs: [],
      status: '待采样',
      risk: b.selection?.rows.some((s) => s.id === t.id && s.risk) ?? false,
    })),
  }
  study.base = b.baseId || String(base.updated)
  b.study = study
  const publish = () => {
    save(b, dir)
    onUpdate()
  }
  publish()
  // Both versions are evaluated against the current task definitions.
  const old = { ...head, skills: base.skills }
  await schedule(
    study,
    b.fault,
    signal,
    async (id, side) => {
      const plan = side === 'base' ? old : head
      const batch = fresh(conn.model, plan, [id])
      batch.runtime = b.runtime
      batch.settings = b.settings
      batch.execution = b.execution
      batch.judgeEnabled = b.judgeEnabled
      batch.fault = b.fault
      const i = b.results.findIndex((t) => t.id === id)
      const t = batch.results[0]
      await runBatch(
        batch,
        conn,
        signal,
        () => {
          b.results[i] = t
          if (batch.version) {
            if (b.version && batch.version !== b.version)
              t.error = '采样期间 OpenCode 版本变化'
            else b.version = batch.version
          }
          publish()
        },
        dir,
        plan,
      )
      if (t.error && t.status === 'passed') t.status = 'error'
      return t
    },
    publish,
  )
  for (const s of study.samples) {
    const i = b.results.findIndex((t) => t.id === s.id)
    const last = s.pairs.at(-1)
    const t = last?.head ?? last?.base ?? b.results[i]
    // The representative trial must never mutate a completed sample.
    b.results[i] = representative(t, signal.aborted)
  }
  b.ended = Date.now()
  publish()
}
if (import.meta.main) {
  const conn = models.find((m) => m.model === process.argv[2])
  if (!conn) throw Error('请在基线命令后指定已配置的模型')
  const flag = process.argv.indexOf('--project')
  const fromUI = process.env.SKILLCI_PROJECT
  const p = fromUI
    ? project(fromUI)
    : flag >= 0
      ? project(process.argv[flag + 1] ?? '')
      : undefined
  if (fromUI && p && String(p.updated) !== process.env.SKILLCI_REVISION)
    throw Error('项目已更新')
  const option = (name: string, env: string, defaultValue = '') => {
    const index = process.argv.indexOf(name)
    return index >= 0
      ? (process.argv[index + 1] ?? '')
      : (process.env[env] ?? defaultValue)
  }
  const baseId = option('--base', 'SKILLCI_BASE')
  const adaptive =
    process.argv.includes('--adaptive') || process.env.SKILLCI_ADAPTIVE === '1'
  const incremental = process.argv.includes('--incremental')
  if ((incremental || adaptive) && (!p || !baseId))
    throw Error('需指定 --project 与 --base 运行 ID')
  const selection = p && baseId ? preview(p, baseId) : undefined
  const ids = incremental
    ? selection?.selected.map((t) => t.id)
    : p
      ? process.env.SKILLCI_SELECTION?.split(',')
      : undefined
  if (incremental) console.log(JSON.stringify(selection, null, 2))
  if (ids?.length === 0 || process.argv.includes('--dry-run')) process.exit(0)
  const b = fresh(conn.model, p, ids)
  b.execution = executionOptions(
    adaptive ? 1 : Number(option('--workers', 'SKILLCI_WORKERS', '1')),
    adaptive ? 0 : Number(option('--retries', 'SKILLCI_RETRIES', '0')),
    option('--sandbox', 'SKILLCI_SANDBOX', 'local'),
  )
  b.judgeEnabled =
    process.argv.includes('--judge') || process.env.SKILLCI_JUDGE === '1'
  if (b.results.some((t) => t.rubric) && !b.judgeEnabled)
    throw Error('模型裁判需显式添加 --judge，可能产生额外费用')
  b.selection = selection
  b.baseId = baseId
  if (process.argv.includes('--cli')) b.runtime = 'cli'
  if (b.execution.sandbox === 'docker' && b.runtime === 'cli')
    throw Error('Docker 仅支持 SDK 模式')
  b.fault =
    process.argv.includes('--fail-read') ||
    process.env.SKILLCI_FAIL_READ_ONCE === '1'
  if (process.env.SKILLCI_BATCH_ID?.match(/^[0-9a-f-]{36}$/))
    b.id = process.env.SKILLCI_BATCH_ID
  const ctl = new AbortController()
  process.once('SIGTERM', () => ctl.abort())
  process.once('SIGINT', () => ctl.abort())
  const report = () => {
    if (process.env.SKILLCI_BATCH_ID) process.stdout.write('update\n')
  }
  if (adaptive && p) {
    const max = Number(
      option('--budget', 'SKILLCI_BUDGET', String(b.results.length * 8)),
    )
    const tokenLimit = Number(option('--tokens', 'SKILLCI_TOKENS', '300000'))
    const timeLimit = Number(option('--seconds', 'SKILLCI_SECONDS', '1800'))
    if (
      ![max, tokenLimit, timeLimit].every(
        (n) => Number.isSafeInteger(n) && n > 0,
      ) ||
      max > 240 ||
      max < 2
    )
      throw Error('预算无效')
    await paired(b, conn, ctl.signal, report, previous(p, baseId), p, {
      max,
      tokenLimit,
      timeLimit,
    })
    console.table(
      b.study?.samples.map((s) => ({
        task: s.id,
        pairs: s.pairs.length,
        status: s.status,
      })),
    )
  } else await runBatch(b, conn, ctl.signal, report)
  console.log('运行记录', join(runsDir, b.id + '.json'))
  console.table(
    b.results.map(
      ({ id, status, route, behavior, ms, calls, tokens, error }) => ({
        id,
        status,
        route,
        behavior,
        ms,
        calls,
        tokens,
        error,
      }),
    ),
  )
  if (b.study)
    process.exitCode = b.study.samples.some((s) => s.status === '证据不足')
      ? 2
      : b.study.samples.some((s) => s.status !== '稳定通过')
        ? 1
        : 0
  else if (b.results.some((r) => r.status !== 'passed')) process.exitCode = 1
}
