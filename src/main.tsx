import { decide } from './sampling.ts'
import { recovery } from './regression.ts'
import { Answer } from './Answer.tsx'
import { matches } from './tasks.ts'
import React, { useEffect, useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import type { Plan, Document } from './projects.ts'
import type { Batch } from './baseline.ts'
import { Compare, Player } from './TraceView.tsx'
import './style.css'
import './studio.css'
type Row = Plan['tasks'][number]
type History = Pick<
  Batch,
  'id' | 'at' | 'version' | 'model' | 'projectId' | 'projectName' | 'ended'
> & {
  study?: string
  snapshot?: boolean
  fault?: boolean
  complete: boolean
  passed: number
  total: number
  interrupted: boolean
}
type Data = {
  busy: string
  run?: Batch
  history: History[]
  failure: string
  models: { model: string; available: boolean; shell: boolean }[]
  probe?: { results: { title: string; pass: boolean }[] }
}
type Report = { visible: string[]; errors: string[]; notes: string[] }
const headers = { 'X-SkillCI': 'local' }
async function api<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/' + url, {
    headers: {
      ...headers,
      ...(url.startsWith('run?') ? { 'X-Confirm-Run': 'yes' } : {}),
    },
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
  })
  const result = await response.json()
  if (!response.ok)
    throw Error(
      result.message ||
        (response.status === 409
          ? '已有任务运行中或项目已变更，请刷新后重试。'
          : '操作失败，请检查本地服务。'),
    )
  return result
}
const empty = (): Plan => ({
  id: '',
  name: '',
  skills: [],
  tasks: [],
  updated: 0,
})
const template = `---
name: order-review
description: 审核订单记录，找出超过限额的订单。
---
逐行检查订单金额，按用户指定的限额筛选订单，返回订单编号与金额。`
const task = (): Row => ({
  id: crypto.randomUUID(),
  title: '',
  input: '',
  file: 'input.txt',
  question: '',
  expected: null,
  answer: {},
  kind: '',
  exclude: [],
})
const stamp = (n: number) =>
  new Date(n).toLocaleString('zh-CN', { hour12: false })
const labels: Record<string, string> = {
  queued: '等待',
  running: '运行中',
  passed: '通过',
  failed: '未通过',
  error: '异常',
  skipped: '跳过',
  cancelled: '取消',
}
const exampleAnswer = '{"order_id":"B","amount":180}'
function Form({
  initial,
  skills,
  save,
  cancel,
}: {
  initial: Row
  skills: Document[]
  save: (r: Row) => void
  cancel: () => void
}) {
  const [r, set] = useState(initial),
    [answer, change] = useState(
      Object.keys(initial.answer).length
        ? JSON.stringify(initial.answer, null, 2)
        : '',
    ),
    [error, warn] = useState('')
  const patch = (p: Partial<Row>) => set({ ...r, ...p })
  return (
    <form
      className="sheet"
      onSubmit={(e) => {
        e.preventDefault()
        try {
          if (r.rubric !== undefined) {
            if (!r.rubric.trim()) {
              warn('请填写评分标准')
              return
            }
            save({ ...r, answer: {} })
            return
          }
          const v = JSON.parse(answer)
          if (
            !v ||
            Array.isArray(v) ||
            typeof v !== 'object' ||
            !Object.keys(v).length ||
            Object.values(v).some(
              (x) => !['string', 'number'].includes(typeof x),
            )
          )
            throw Error()
          if (r.expected && !skills.some((s) => s.name === r.expected)) {
            warn('请选择可用的 Skill')
            return
          }
          save({ ...r, answer: v })
        } catch {
          warn(
            '请填写 JSON 对象，字段值仅支持字符串和数字，例如 ' + exampleAnswer,
          )
        }
      }}
    >
      <div className="line">
        <h2>{initial.title ? '编辑任务' : '添加任务'}</h2>
        <button type="button" className="link" onClick={cancel}>
          取消
        </button>
      </div>
      <label>
        任务名称
        <input
          required
          maxLength={100}
          placeholder="例如，找出超额订单"
          value={r.title}
          onChange={(e) => patch({ title: e.target.value })}
        />
      </label>
      <label>
        希望 Agent 做什么？
        <textarea
          required
          rows={3}
          maxLength={3000}
          placeholder="找出金额高于 100 的订单，返回 order_id 和 amount。"
          value={r.question}
          onChange={(e) => patch({ question: e.target.value })}
        />
      </label>
      <label>
        输入内容
        <textarea
          required
          rows={4}
          className="mono"
          maxLength={50000}
          placeholder={'A,60\nB,180'}
          value={r.input}
          onChange={(e) => patch({ input: e.target.value })}
        />
      </label>
      <div className="line">
        <small>将以 {r.file} 提供给 Agent</small>
        <label className="link">
          从文件读取
          <input
            hidden
            type="file"
            accept=".txt,.json,.log,.csv,.md"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (f) {
                if (f.size > 50000) {
                  warn('请选择 50 KB 以内的文本文件')
                  return
                }
                patch({
                  input: await f.text(),
                  file:
                    /^[a-z0-9_-]{1,60}\.(txt|log|csv|md|json)$/i.test(f.name) &&
                    !/^(result|opencode|agents|skill|claude)\./i.test(f.name)
                      ? f.name
                      : 'input.txt',
                })
              }
            }}
          />
        </label>
      </div>
      <label>
        预期调用
        <select
          value={r.expected ?? ''}
          onChange={(e) => patch({ expected: e.target.value || null })}
        >
          <option value="">不应调用任何 Skill（负例）</option>
          {skills.map((s) => (
            <option key={s.name}>{s.name}</option>
          ))}
        </select>
      </label>
      <label>
        判分方式
        <select
          aria-label="判分方式"
          value={r.rubric !== undefined ? 'judge' : 'exact'}
          onChange={(e) => {
            patch({ rubric: e.target.value === 'judge' ? '' : undefined })
            warn('')
          }}
        >
          <option value="exact">JSON 字段精确匹配</option>
          <option value="judge">文本回答 · 模型裁判</option>
        </select>
      </label>
      {r.rubric !== undefined ? (
        <>
          <label>
            评分标准
            <textarea
              required
              maxLength={2000}
              rows={4}
              value={r.rubric}
              placeholder="例如，指出首个失败步骤，引用日志中的错误码并解释原因。"
              onChange={(e) => patch({ rubric: e.target.value })}
            />
          </label>
          <small>
            Agent 将回答写入
            result.txt。判分时会把任务、输入、标准与回答另发给所选模型。Skill
            调用仍单独核验。
          </small>
        </>
      ) : (
        <>
          <Answer
            text={answer}
            change={(v) => {
              change(v)
              warn('')
            }}
          />
          <small>
            仅用于本地判分。请在任务要求中写明字段名，实际输出需匹配字段、类型和值。
          </small>
        </>
      )}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button className="primary">保存任务</button>
      </div>
    </form>
  )
}
function Studio() {
  const [p, set] = useState<Plan>(empty),
    [projects, list] = useState<Plan[]>([]),
    [page, go] = useState(0),
    [message, msg] = useState(''),
    [text, write] = useState(''),
    [edit, editing] = useState(''),
    [draft, form] = useState<Row>(),
    [checked, select] = useState<string[]>([]),
    [report, check] = useState<Report>(),
    [model, choose] = useState(''),
    [selection, setSelection] = useState<Batch['selection']>(),
    [baseId, setBaseId] = useState(''),
    [sandbox, setSandbox] = useState('local'),
    [ready, setReady] = useState<boolean>(),
    [workers, setWorkers] = useState(1),
    [retries, setRetries] = useState(0),
    [judgeConsent, consent] = useState(false),
    [adaptive, setAdaptive] = useState(false),
    [budget, setBudget] = useState(32),
    [tokens, setTokens] = useState(300000),
    [fault, setFault] = useState(false),
    [comparison, setComparison] = useState<{
      demo?: boolean
      project?: string
      base?: string
      head?: string
    }>({}),
    [pins, setPins] = useState<Record<string, string>>(() =>
      JSON.parse(localStorage.getItem('skillci.bases') || '{}'),
    ),
    [confirming, confirm] = useState(false),
    [stopping, setStopping] = useState(''),
    [pending, lock] = useState(false),
    [d, state] = useState<Data>(),
    [id, view] = useState(''),
    [index, pick] = useState(0),
    [dirty, unsaved] = useState(false),
    [manual, manualSet] = useState(''),
    [preview, previewSet] = useState(''),
    [route, routeSet] = useState(''),
    [focus, follow] = useState(true),
    [filter, filterBy] = useState(''),
    [drag, hover] = useState(false)
  const upload = useRef<HTMLInputElement>(null)
  const rows = d?.history ?? [],
    run = d?.run,
    active = run?.results.findIndex((x) => x.status === 'running') ?? -1
  const current = run?.results[index],
    selected = p.tasks.filter((t) => checked.includes(t.id))
  const reload = () => api<Plan[]>('projects').then(list)
  useEffect(() => {
    reload().catch(() => msg('项目列表读取失败，请刷新。'))
  }, [])
  useEffect(() => {
    let live = true
    const refresh = () =>
      api<Data>('state?id=' + id)
        .then((x) => {
          if (live) state(x)
        })
        .catch(() => {
          if (live) msg('工作台连接中断，请检查 npm run dev 是否仍在运行。')
        })
    refresh()
    const stream = new EventSource('/api/events')
    stream.onmessage = refresh
    const timer = setInterval(refresh, 2500)
    return () => {
      live = false
      clearInterval(timer)
      stream.close()
    }
  }, [id])
  useEffect(() => {
    if (focus && active >= 0) pick(active)
  }, [active, focus])
  async function perform(fn: () => Promise<unknown>) {
    if (pending) return
    msg('')
    lock(true)
    try {
      await fn()
    } catch (e) {
      msg((e as Error).message)
    } finally {
      lock(false)
    }
  }
  function move(n: number) {
    go(n)
    msg('')
    confirm(false)
    consent(false)
    form(undefined)
    manualSet('')
    previewSet('')
    routeSet('')
    window.scrollTo(0, 0)
  }
  function canLeave() {
    return (
      !(dirty || draft || text) ||
      window.confirm('离开会丢失尚未保存的编辑。继续吗？')
    )
  }
  function open(plan: Plan, n: number) {
    setSelection(undefined)
    setBaseId('')
    setAdaptive(false)
    setFault(false)
    set(plan)
    select(plan.tasks.map((t) => t.id))
    write('')
    editing('')
    unsaved(false)
    check(undefined)
    choose('')
    move(n)
  }
  function change(plan: Plan) {
    set(plan)
    unsaved(true)
    check(undefined)
    msg('')
  }
  async function persist(plan: Plan) {
    const saved = await api<Plan>('save', plan)
    set(saved)
    unsaved(false)
    check(undefined)
    await reload()
    return saved
  }
  async function add(contents: string[]) {
    const incoming = await api<Document[]>('import', { contents })
    const keep = p.skills.filter((x) => x.name !== edit)
    const all = [...keep, ...incoming]
    if (new Set(all.map((s) => s.name)).size !== all.length)
      throw Error('项目中已有同名 Skill，请使用编辑功能更新。')
    if (
      edit.trim() &&
      incoming[0].name !== edit &&
      p.tasks.some((t) => t.expected === edit)
    )
      throw Error('该 Skill 已被任务引用，请保留原名称。')
    change({ ...p, skills: all, name: p.name || incoming[0].name })
    write('')
    editing('')
  }
  function files(fs: FileList) {
    const items = Array.from(fs)
    perform(async () => {
      if (
        !items.length ||
        items.length > 30 ||
        items.some((f) => f.size > 80000 || !f.name.endsWith('.md'))
      )
        throw Error('请选择 1 至 30 个 Markdown 文件，每个不超过 80 KB。')
      await add(await Promise.all(items.map((f) => f.text())))
    })
  }
  function taskSave(t: Row) {
    perform(async () => {
      const tasks = p.tasks.some((x) => x.id === t.id)
        ? p.tasks.map((x) => (x.id === t.id ? t : x))
        : [...p.tasks, t]
      await persist({ ...p, tasks })
      select([...new Set([...checked, t.id])])
      form(undefined)
    })
  }
  async function loadSelection(plan: Plan, key: string) {
    confirm(false)
    setAdaptive(false)
    setSelection(undefined)
    setBaseId('')
    if (!key) return
    const next = await api<Batch['selection']>(
      'selection?project=' + plan.id + '&base=' + key,
    )
    setBaseId(key)
    setSelection(next)
  }
  async function inspect(plan = p) {
    setAdaptive(false)
    setSelection(undefined)
    setBaseId('')
    confirm(false)
    check(undefined)
    const r = await api<Report>('check?project=' + plan.id, {})
    check(r)
    const key = pins[plan.id]
    if (rows.some((h) => h.id === key && h.snapshot && h.complete))
      await loadSelection(plan, key)
  }
  function result(h: string) {
    state((prev) => (prev ? { ...prev, run: undefined } : prev))
    view(h)
    pick(0)
    follow(true)
    move(4)
  }
  async function start() {
    const { id } = await api<{ id: string }>(
      'run?project=' +
        p.id +
        '&revision=' +
        p.updated +
        '&model=' +
        encodeURIComponent(model) +
        '&fault=' +
        (fault ? '1' : '0') +
        '&base=' +
        baseId +
        '&adaptive=' +
        (adaptive ? '1' : '0') +
        '&budget=' +
        Math.min(budget, selected.length * 8) +
        '&tokens=' +
        tokens +
        '&workers=' +
        (adaptive ? 1 : workers) +
        '&retries=' +
        (adaptive ? 0 : retries) +
        '&sandbox=' +
        sandbox +
        '&judge=' +
        (judgeConsent ? '1' : '0') +
        '&tasks=' +
        checked.join(','),
      {},
    )
    result(id)
  }
  const projectKey = run?.projectId || 'legacy'
  const eligible = rows.filter(
    (h) =>
      h.complete && (h.projectId || 'legacy') === projectKey && h.id !== id,
  )
  const pinned = eligible.find((h) => h.id === pins[projectKey])
  const prior =
    pinned ||
    eligible.find(
      (h) =>
        run &&
        h.at < run.at &&
        h.model === run.model &&
        !!h.fault === !!run.fault,
    )
  function nav(n: number) {
    setComparison({})
    if (canLeave()) {
      unsaved(false)
      write('')
      editing('')
      if (dirty) {
        set(empty())
        select([])
      }
      move(n)
    }
  }
  const subtitle = [
    '导入需要测试的 Skill，原始文件不会被修改。',
    '用一条真实输入说明你希望 Agent 做什么，再写下正确答案。',
    '先在本机检查 Skill 和用例，再决定是否调用模型。',
    '选择一次运行，查看哪里出错以及如何修复。',
    '先核对调用和输出，再展开执行细节。',
    '选择同一项目的两次运行，检查工具调用和产物变化。',
    '固定响应只验证 OpenCode 能否正常工作，不会调用线上模型。',
  ]
  const exact = selected.filter((t) => !t.rubric)
  const needsJudge = selected.some((t) => !!t.rubric)
  const task0 = exact.find((t) => t.id === preview) ?? exact[0]
  async function checkDocker() {
    setReady(undefined)
    const r = await api<{ ready: boolean }>('docker')
    setReady(r.ready)
  }
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty || draft || text) e.preventDefault()
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty, draft, text])
  const projectsShown = projects.filter((x) =>
    x.name.toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <div className="studio">
      <div className="rail">
        <div className="logo">
          <svg width="32" height="32" viewBox="0 0 32 32">
            <rect width="32" height="32" rx="9" fill="#5748da" />
            <path
              d="M7 10l6 6-6 6m8-1 3 3 8-10"
              stroke="white"
              strokeWidth="3"
              fill="none"
              strokeLinecap="round"
            />
          </svg>
          SkillCI
        </div>
        <button className="new" onClick={() => canLeave() && open(empty(), 0)}>
          ＋　新建评测项目
        </button>
        <div className="links">
          {['评测工作区', '运行记录', '轨迹对比', '环境检查'].map((v, i) => (
            <button
              key={v}
              className={
                (
                  i === 0
                    ? page < 3
                    : i === 1
                      ? page === 3 || page === 4
                      : page === i + 3
                )
                  ? 'on'
                  : ''
              }
              onClick={() => {
                if (!i) {
                  if (page >= 3) move(p.id ? 1 : 0)
                } else nav([0, 3, 5, 6][i])
              }}
            >
              <span>{['▦', '◷', '⇄', '⚙'][i]}</span>
              {v}
            </button>
          ))}
        </div>
        <div className="projects">
          <h3>
            我的项目 <small>{projects.length}</small>
          </h3>
          {projects.length > 5 && (
            <input
              placeholder="搜索项目"
              value={filter}
              onChange={(e) => filterBy(e.target.value)}
            />
          )}
          {projectsShown.map((x) => (
            <button
              key={x.id}
              className={p.id === x.id && page < 3 ? 'on' : ''}
              onClick={() =>
                canLeave() &&
                perform(async () =>
                  open(await api('project?project=' + x.id), 1),
                )
              }
            >
              ◇　{x.name}
            </button>
          ))}
          {!projects.length && <small>保存后可在这里继续编辑</small>}
        </div>
        <a
          href="/experiment.html"
          target="_blank"
          rel="noopener"
          style={{ color: '#5042c5', paddingLeft: 10 }}
        >
          查看真实评测案例 ↗
        </a>
        <div className="local">
          <span /> 本机工作区
        </div>
      </div>
      <main className="space">
        <div className="crumb">
          <span>
            SkillCI　 /　{' '}
            {page < 3
              ? p.id
                ? p.name
                : '新建项目'
              : page === 4
                ? '运行记录'
                : '工作台'}
          </span>
          <small>
            {pending
              ? '正在处理…'
              : d?.busy
                ? '有任务正在运行'
                : page < 3
                  ? dirty
                    ? '更改未保存'
                    : p.id
                      ? '已保存到本机'
                      : '仅保存在本机'
                  : ''}
          </small>
        </div>
        {page < 3 && (
          <div className="steps">
            {['导入 Skill', '编写任务', '检查与运行'].map((name, i) => (
              <button
                key={name}
                disabled={i >= page}
                className={page === i ? 'now' : page > i ? 'past' : ''}
                onClick={() => {
                  if (canLeave()) move(i)
                }}
              >
                <b>{page > i ? '✓' : i + 1}</b>
                {name}
              </button>
            ))}
          </div>
        )}
        <h1>
          {
            [
              p.id ? '管理 Skill' : '创建评测项目',
              p.name,
              '检查与运行',
              '运行记录',
              run?.projectName || '评测结果',
              '轨迹对比',
              '环境检查',
            ][page]
          }
        </h1>
        <p className="sub">{subtitle[page]}</p>
        {message && (
          <div role="alert" className="warning">
            {message}
          </div>
        )}
        {page === 0 && (
          <div className="split">
            <section className="sheet">
              <label className="first">
                项目名称
                <input
                  value={p.name}
                  placeholder="例如，客服工单分类"
                  maxLength={60}
                  onChange={(e) => change({ ...p, name: e.target.value })}
                />
              </label>
              <div className="line">
                <h3>项目中的 Skill · {p.skills.length}</h3>
                {!text && !edit && (
                  <button className="link" onClick={() => write('\n')}>
                    粘贴内容
                  </button>
                )}
              </div>
              {p.skills.map((s) => (
                <div key={s.name} className="item">
                  <div>
                    <b>{s.name}</b>
                    <p>{s.description}</p>
                  </div>
                  <button
                    className="link"
                    onClick={() => {
                      editing(s.name)
                      write(s.content)
                    }}
                  >
                    编辑
                  </button>
                  <button
                    onClick={() => {
                      if (p.tasks.some((t) => t.expected === s.name))
                        return msg('请先修改引用此 Skill 的任务。')
                      if (
                        window.confirm(
                          '从项目移除 ' + s.name + '？原文件保留。',
                        )
                      ) {
                        change({
                          ...p,
                          skills: p.skills.filter((z) => z !== s),
                        })
                        write('')
                        editing('')
                      }
                    }}
                  >
                    移除
                  </button>
                </div>
              ))}
              {text || edit ? (
                <div>
                  <textarea
                    aria-label="Skill 内容"
                    className="mono"
                    rows={10}
                    autoFocus
                    value={text}
                    onChange={(e) => {
                      write(e.target.value)
                      if (!e.target.value && !edit) editing(' ')
                    }}
                    placeholder={template}
                  />
                  <div className="line">
                    <button
                      onClick={() => {
                        editing('')
                        write('')
                      }}
                    >
                      取消
                    </button>
                    <button
                      className="linebtn"
                      onClick={() => perform(() => add([text.trim()]))}
                    >
                      {edit.trim() ? '更新 Skill' : '添加 Skill'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <input
                    ref={upload}
                    type="file"
                    accept=".md"
                    multiple
                    hidden
                    onChange={(e) => {
                      if (e.target.files) files(e.target.files)
                      e.target.value = ''
                    }}
                  />
                  <button
                    className={'drop ' + (drag ? 'drag' : '')}
                    onDragOver={(e) => {
                      e.preventDefault()
                      hover(true)
                    }}
                    onDragLeave={() => hover(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      hover(false)
                      files(e.dataTransfer.files)
                    }}
                    onClick={() => upload.current?.click()}
                  >
                    <svg
                      width="78"
                      height="67"
                      viewBox="0 0 78 67"
                      fill="none"
                      aria-hidden
                    >
                      <path
                        d="M10 17q0-6 6-6h16l7 7h24q5 0 5 6v29H10z"
                        fill="#b0aaff"
                      />
                      <rect
                        x="22"
                        y="3"
                        width="37"
                        height="46"
                        rx="5"
                        transform="rotate(9 22 3)"
                        fill="white"
                        stroke="#796be4"
                      />
                      <path
                        d="M29 15l18 3m-19 3 12 2"
                        stroke="#9b92f6"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                      <path
                        d="M5 32q-1-5 4-5h59q6 0 5 6l-6 23q-1 4-6 4H16q-5 0-6-5z"
                        fill="#6153db"
                      />
                      <path
                        d="M39 51V35m-7 7 7-7 7 7"
                        stroke="white"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <b>
                      {p.skills.length
                        ? '继续添加 SKILL.md'
                        : '将 SKILL.md 拖到这里'}
                    </b>
                    <small>可一次选择多个文件，每个不超过 80 KB</small>
                    <span>选择文件</span>
                  </button>
                </>
              )}
              <div className="actions">
                <button
                  className="primary"
                  disabled={pending}
                  onClick={() =>
                    perform(async () => {
                      if (text || edit)
                        throw Error('请先添加或更新正在编辑的 Skill。')
                      if (!p.skills.length)
                        throw Error('请先导入 Skill 或载入示例项目。')
                      const next = await persist(p)
                      open(next, 1)
                    })
                  }
                >
                  保存并编写任务　→
                </button>
              </div>
            </section>
            <div className="guide">
              {!p.id && !p.skills.length && (
                <section className="start">
                  <h2>第一次使用？</h2>
                  <p>
                    用日志排障示例走一遍流程。可编辑 2 个 Skill 和 4
                    条任务，加载示例不会调用模型。
                  </p>
                  <button
                    className="linebtn"
                    onClick={() => {
                      if (canLeave())
                        perform(async () => {
                          const plan = await api<Plan>('starter')
                          open(plan, 0)
                          unsaved(true)
                        })
                    }}
                  >
                    载入示例项目
                  </button>
                  <p>
                    也可以用内置任务跑一次正常读取和一次故障重试。使用固定响应，无需
                    API Key。
                  </p>
                  <button
                    className="primary"
                    disabled={pending || !!d?.busy}
                    onClick={() => {
                      if (canLeave())
                        perform(async () => {
                          await api('exercise', {})
                          setComparison({ demo: true })
                          move(5)
                        })
                    }}
                  >
                    {pending || d?.busy === 'exercise'
                      ? '正在运行离线对照…'
                      : '运行离线故障对照'}
                  </button>
                </section>
              )}
              <section>
                <h3>没有现成的文件？</h3>
                <p>
                  用模板写下 Skill
                  的名称、适用场景和指令。下一步再设置测试输入与预期结果。
                </p>
                <button
                  className="link"
                  onClick={() => {
                    if (!text || window.confirm('替换当前草稿？')) {
                      write(template)
                      editing('')
                    }
                  }}
                >
                  填入模板
                </button>
              </section>
              <section>
                <h3>支持哪些 Skill？</h3>
                <p>
                  当前支持独立的 SKILL.md 和单文件文本任务。不会导入脚本、附件或
                  MCP 配置。
                </p>
              </section>
            </div>
          </div>
        )}
        {page === 1 &&
          (draft ? (
            <div className="split">
              <Form
                key={draft.id}
                initial={draft}
                skills={p.skills}
                cancel={() => form(undefined)}
                save={taskSave}
              />
              <div className="guide">
                <section>
                  <h3>怎样写一条好任务？</h3>
                  <p>
                    任务要求告诉 Agent
                    要解决什么问题。把答案放在预期结果里，避免提示直接泄露答案。
                  </p>
                </section>
                <section>
                  <h3>可用 Skill</h3>
                  {p.skills.map((s) => (
                    <p key={s.name}>
                      <b>{s.name}</b>
                      <br />
                      {s.description}
                    </p>
                  ))}
                </section>
              </div>
            </div>
          ) : (
            <>
              <section className="sheet">
                <div className="line">
                  <button className="link" onClick={() => move(0)}>
                    管理 {p.skills.length} 个 Skill
                  </button>
                  <button
                    className="linebtn"
                    onClick={() =>
                      form({ ...task(), expected: p.skills[0].name })
                    }
                  >
                    ＋ 添加任务
                  </button>
                </div>
                {!p.tasks.length ? (
                  <div className="empty">
                    <h2>你希望这个 Skill 在什么情况下生效？</h2>
                    <p>
                      添加一条任务，写明输入、应调用的 Skill 和预期返回的内容。
                    </p>
                    <button
                      className="primary"
                      onClick={() =>
                        form({ ...task(), expected: p.skills[0].name })
                      }
                    >
                      创建第一条任务
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="item">
                      <label className="inline">
                        <input
                          type="checkbox"
                          checked={checked.length === p.tasks.length}
                          onChange={(e) =>
                            select(
                              e.target.checked ? p.tasks.map((t) => t.id) : [],
                            )
                          }
                        />
                        全选 · 已选 {selected.length} / {p.tasks.length}
                      </label>
                    </div>
                    {p.tasks.map((t) => (
                      <div className="item" key={t.id}>
                        <input
                          aria-label={'选择 ' + t.title}
                          type="checkbox"
                          checked={checked.includes(t.id)}
                          onChange={(e) =>
                            select(
                              e.target.checked
                                ? [...checked, t.id]
                                : checked.filter((x) => x !== t.id),
                            )
                          }
                        />
                        <div>
                          <b>{t.title}</b>
                          <p>{t.question}</p>
                          <code>
                            {t.expected ?? '不调用 Skill'} · {t.file}
                          </code>
                        </div>
                        <button className="link" onClick={() => form(t)}>
                          编辑
                        </button>
                        <button
                          onClick={() =>
                            form({
                              ...t,
                              id: crypto.randomUUID(),
                              title: t.title + ' 副本',
                            })
                          }
                        >
                          复制
                        </button>
                        <button
                          onClick={() => {
                            if (
                              window.confirm('移除这条任务？历史记录会保留。')
                            )
                              perform(async () => {
                                await persist({
                                  ...p,
                                  tasks: p.tasks.filter((x) => x !== t),
                                })
                                select(checked.filter((k) => k !== t.id))
                              })
                          }}
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </>
                )}
                <div className="actions">
                  <button
                    disabled={!selected.length || pending}
                    className="primary"
                    onClick={() => {
                      move(2)
                      perform(() => inspect())
                    }}
                  >
                    本地检查 {selected.length} 项　→
                  </button>
                </div>
              </section>
            </>
          ))}
        {page === 2 && (
          <div className="split">
            <section className="sheet">
              <div className="line">
                <h2>运行前检查</h2>
                <button
                  className="link"
                  disabled={pending}
                  onClick={() => perform(() => inspect())}
                >
                  重新检查
                </button>
              </div>
              <p>
                {pending
                  ? '正在用 OpenCode 识别 Skill…'
                  : !report
                    ? '检查尚未完成'
                    : report.errors.length
                      ? '请修复以下问题'
                      : '✓ OpenCode 已识别 ' +
                        report.visible.length +
                        ' 个 Skill'}
              </p>
              {report?.errors.map((e) => (
                <div key={e} className="warning">
                  {e}
                </div>
              ))}
              {report?.notes.map((e) => (
                <p key={e}>{e}</p>
              ))}
              <h3>增量选测</h3>
              <label>
                比较基线
                <select
                  aria-label="比较基线"
                  disabled={pending}
                  value={baseId}
                  onChange={(e) =>
                    perform(() => loadSelection(p, e.target.value))
                  }
                >
                  <option value="">不使用历史基线</option>
                  {rows
                    .filter((h) => h.projectId === p.id && h.complete)
                    .map((h) => (
                      <option key={h.id} value={h.id} disabled={!h.snapshot}>
                        {stamp(h.at)} · {h.model}
                        {!h.snapshot ? ' · 缺少快照' : ''}
                      </option>
                    ))}
                </select>
              </label>
              {!selection ? (
                <p>
                  先运行一次普通评测并设为基线。修改 Skill
                  后，回到这里查看建议复测的任务。
                </p>
              ) : (
                <>
                  <p>
                    建议执行 {selection.selected.length} / {selection.total} 项
                    ·{' '}
                    {selection.affected.map((s) => s.name).join('、') ||
                      '无 Skill 变更'}
                  </p>
                  {selection.rows.map((t) => (
                    <details key={t.id}>
                      <summary>
                        {t.selected ? '建议' : '可跳过'}　{t.title}
                      </summary>
                      <p>{t.why.join('，') || '未发现影响路径'}</p>
                    </details>
                  ))}
                  <div className="actions">
                    <button
                      className="linebtn"
                      disabled={!selection.selected.length}
                      onClick={() => {
                        select(selection.selected.map((t) => t.id))
                        confirm(false)
                      }}
                    >
                      采用建议
                    </button>
                    <button
                      className="link"
                      onClick={() => {
                        select(p.tasks.map((t) => t.id))
                        confirm(false)
                      }}
                    >
                      选择全部
                    </button>
                  </div>
                </>
              )}
              <h3>本次任务 · {selected.length}</h3>
              {selected.map((t) => (
                <details key={t.id}>
                  <summary>
                    {t.title}　·　{t.expected ?? '不调用 Skill'}
                  </summary>
                  <p>{t.question}</p>
                  <pre>{t.input}</pre>
                  <small>{t.rubric ? '模型裁判 · 评分标准' : '预期结果'}</small>
                  <pre>{t.rubric || JSON.stringify(t.answer)}</pre>
                </details>
              ))}
              <button className="link" onClick={() => move(1)}>
                修改任务或选择范围
              </button>
              {task0 && (
                <details className="try">
                  <summary>不调用模型，手动验证判分规则</summary>
                  <label>
                    验证任务
                    <select
                      value={task0.id}
                      onChange={(e) => {
                        previewSet(e.target.value)
                        manualSet('')
                        routeSet('')
                      }}
                    >
                      {exact.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    选择模拟调用的
                    Skill，填写模拟输出。也可以先填入正确答案，再改一个值看看判分结果。
                  </p>
                  <button
                    className="link"
                    onClick={() => {
                      routeSet(task0.expected ?? '')
                      manualSet(JSON.stringify(task0.answer))
                    }}
                  >
                    填入正确答案
                  </button>
                  <select
                    aria-label="实际调用"
                    value={route}
                    onChange={(e) => routeSet(e.target.value)}
                  >
                    <option value="">未调用 Skill</option>
                    {p.skills.map((x) => (
                      <option key={x.name}>{x.name}</option>
                    ))}
                  </select>
                  <textarea
                    rows={3}
                    value={manual}
                    onChange={(e) => manualSet(e.target.value)}
                    aria-label="模拟输出"
                    placeholder="粘贴 JSON 输出"
                  />
                  {manual && (
                    <p className="verdict">
                      {manualResult(task0, manual, route)}
                    </p>
                  )}
                </details>
              )}
            </section>
            <div className="guide">
              <section className="sheet">
                <h2>运行评测</h2>
                <label>
                  执行环境
                  <select
                    aria-label="执行环境"
                    value={sandbox}
                    onChange={(e) => {
                      setSandbox(e.target.value)
                      confirm(false)
                      if (e.target.value === 'docker') perform(checkDocker)
                    }}
                  >
                    <option value="local">本机 · 独立临时目录</option>
                    <option value="docker">Docker · 禁网容器</option>
                  </select>
                </label>
                {sandbox === 'docker' && (
                  <div>
                    <p>
                      {ready === undefined
                        ? '正在检查 Docker…'
                        : ready
                          ? '镜像已就绪。每项限制 1 CPU 和 1 GiB，模型请求经宿主转发。'
                          : 'Docker 或镜像未就绪。请启动 Docker Desktop 后运行 npm run docker:build。'}
                    </p>
                    <button
                      className="link"
                      disabled={pending}
                      onClick={() => perform(checkDocker)}
                    >
                      重新检查容器
                    </button>
                  </div>
                )}
                {!adaptive ? (
                  <div className="line">
                    <label>
                      并发任务
                      <select
                        aria-label="并发任务"
                        value={workers}
                        onChange={(e) => {
                          setWorkers(+e.target.value)
                          confirm(false)
                        }}
                      >
                        {[1, 2, 3, 4].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      异常重试
                      <select
                        aria-label="异常重试"
                        value={retries}
                        onChange={(e) => {
                          setRetries(+e.target.value)
                          confirm(false)
                        }}
                      >
                        {[0, 1, 2].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : (
                  <small>配对采样按顺序运行，不自动重试。</small>
                )}
                {!adaptive && retries > 0 && (
                  <small>
                    仅限流或模型连接失败时重跑整项，可能产生额外费用。
                  </small>
                )}
                {selection && (
                  <>
                    <label className="inline">
                      <input
                        type="checkbox"
                        checked={adaptive}
                        onChange={(e) => {
                          setAdaptive(e.target.checked)
                          confirm(false)
                        }}
                      />
                      自适应配对采样
                    </label>
                    {adaptive && (
                      <>
                        <p>
                          使用当前任务分别测试旧版和新版，先跑 2
                          对，有分歧或高风险时追加至 4 对。旧版 Skill
                          也会发送给模型。
                        </p>
                        <p>基线 Skill · {selection.baseSkills.join('、')}</p>
                        <label>
                          最多执行次数（两版合计）
                          <input
                            type="number"
                            min="2"
                            max="240"
                            value={budget}
                            onChange={(e) => {
                              setBudget(+e.target.value)
                              confirm(false)
                            }}
                          />
                        </label>
                        <label>
                          Token 软预算
                          <input
                            type="number"
                            min="1"
                            value={tokens}
                            onChange={(e) => {
                              setTokens(+e.target.value)
                              confirm(false)
                            }}
                          />
                        </label>
                        {budget < selected.length * 4 && (
                          <p className="warning">
                            全部任务完成初筛至少需要 {selected.length * 4}{' '}
                            次执行。当前预算可能使部分任务证据不足。
                          </p>
                        )}
                        <p>
                          本次最多 {Math.min(budget, selected.length * 8)}{' '}
                          次执行。每次结束后检查 Token 和 30
                          分钟时限，最后一次可能超出预算。
                        </p>
                      </>
                    )}
                  </>
                )}
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={fault}
                    onChange={(e) => {
                      setFault(e.target.checked)
                      confirm(false)
                    }}
                  />
                  模拟首次读取失败
                </label>
                {fault && (
                  <p>
                    每条任务仅阻断第一次 read
                    输入文件。未尝试读取会显示「未命中」。
                  </p>
                )}
                <label>
                  模型
                  <select
                    aria-label="模型"
                    value={model}
                    onChange={(e) => {
                      choose(e.target.value)
                      confirm(false)
                    }}
                  >
                    <option value="">请选择模型</option>
                    {d?.models.map((x) => (
                      <option
                        key={x.model}
                        value={x.model}
                        disabled={!x.available}
                      >
                        {x.model}
                        {x.shell ? ' · 终端环境' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  模型服务会收到项目内所有 Skill、选中任务的要求和输入，以及
                  OpenCode 上下文。精确匹配答案仅在本地核对。
                </p>
                {needsJudge && (
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={judgeConsent}
                      onChange={(e) => consent(e.target.checked)}
                    />
                    我同意将文本任务、输入、评分标准与回答发给所选模型判分，每份有效回答额外调用一次。
                  </label>
                )}
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={confirming}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  我确认内容可发送，并了解 API 可能收费。
                </label>
                <button
                  className="primary"
                  disabled={
                    !d ||
                    pending ||
                    !!d.busy ||
                    !report ||
                    !!report.errors.length ||
                    !model ||
                    (adaptive &&
                      (!baseId ||
                        budget < 2 ||
                        !Number.isSafeInteger(budget) ||
                        tokens < 1 ||
                        !Number.isSafeInteger(tokens))) ||
                    (sandbox === 'docker' && !ready) ||
                    (needsJudge && !judgeConsent) ||
                    !confirming ||
                    !selected.length
                  }
                  onClick={() => perform(start)}
                >
                  {d?.busy
                    ? '已有任务运行中'
                    : '开始评测 · ' + selected.length + ' 项'}
                </button>
              </section>
              <section>
                <h3>在哪里查看结果？</h3>
                <p>
                  启动后会自动进入运行记录。即使关闭页面，你也可以稍后从侧栏重新打开。
                </p>
              </section>
            </div>
          </div>
        )}
        {page === 3 && (
          <section className="sheet">
            <div className="line">
              <h2>全部运行</h2>
              <button className="link" onClick={() => move(p.id ? 1 : 0)}>
                返回工作区
              </button>
            </div>
            {rows.length === 0 && (
              <p>还没有运行记录。先在工作区导入 Skill 并创建任务。</p>
            )}
            {rows.map((h) => (
              <button
                className="item record"
                key={h.id}
                onClick={() => result(h.id)}
              >
                <div>
                  <b>{h.projectName || '内置排障样例'}</b>
                  <p>
                    {stamp(h.at)}　·　{h.model}
                    {h.fault ? ' · 首读故障' : ''}
                    {pins[h.projectId || 'legacy'] === h.id ? ' · 基线' : ''}
                  </p>
                </div>
                <span>
                  {h.study
                    ? '配对 · ' + h.study
                    : !h.ended
                      ? d?.busy === h.id
                        ? '运行中'
                        : '未完成'
                      : h.interrupted
                        ? '已中止'
                        : h.passed + ' / ' + h.total + ' 通过'}
                </span>
                ›
              </button>
            ))}
          </section>
        )}
        {page === 4 && (
          <>
            <div className="line">
              <button className="link" onClick={() => move(3)}>
                ← 全部运行
              </button>
              {d?.busy === id && (
                <button
                  className="linebtn"
                  disabled={stopping === id}
                  onClick={() =>
                    perform(async () => {
                      await api('cancel', {})
                      setStopping(id)
                    })
                  }
                >
                  {stopping === id ? '取消中…' : '停止运行'}
                </button>
              )}
            </div>
            {d?.failure && <p className="warning">{d.failure}</p>}
            {run && run.id === id && current ? (
              <>
                <div className="bar">
                  <b>
                    {run.study
                      ? run.study.attempts + ' / ' + run.study.max + ' 次执行'
                      : run.results.filter((t) => t.status === 'passed')
                          .length +
                        ' / ' +
                        run.results.length +
                        ' 通过'}
                  </b>
                  <span>
                    {run.model} · {run.runtime ?? 'cli'} · OpenCode{' '}
                    {run.version || '准备中'}
                  </span>
                  <span>
                    {run.study
                      ? run.study.tokens +
                        ' tokens' +
                        (run.study.unknown ? '（部分未知）' : '')
                      : run.results.every((x) => x.tokens != null)
                        ? run.results
                            .reduce((n, t) => n + (t.tokens ?? 0), 0)
                            .toLocaleString() + ' tokens'
                        : run.ended
                          ? '用量不完整'
                          : '等待用量'}
                    　·　{stamp(run.at)}
                  </span>
                </div>
                {run.selection && (
                  <details className="sheet">
                    <summary>
                      运行时选测依据 · 建议 {run.selection.selected.length}{' '}
                      项，实际选择 {run.results.length} 项
                    </summary>
                    {run.selection.rows.map((r) => (
                      <p key={r.id}>
                        {r.title} · {r.why.join('，') || '未发现影响路径'}
                      </p>
                    ))}
                  </details>
                )}
                {run.study && (
                  <section className="sheet">
                    <h2>
                      配对采样 ·{' '}
                      {run.study.stop || run.study.active || '准备中'}
                    </h2>
                    <p>
                      两版都使用当前任务。下方明细显示最近一次执行，组间结论以有效配对为准。
                    </p>
                    {run.study.samples.map((s, i) => {
                      const stats = decide(s, run.fault)
                      return (
                        <details key={s.id}>
                          <summary>
                            {run.results[i].title} · {s.status} · 旧版通过{' '}
                            {stats.base}/{stats.n}，新版通过 {stats.head}/
                            {stats.n}
                          </summary>
                          {s.pairs.map((pair, j) => (
                            <div key={j}>
                              <b>第 {j + 1} 对</b>
                              {(['base', 'head'] as const).map((k) => {
                                const t = pair[k]
                                return (
                                  <details key={k}>
                                    <summary>
                                      {k} · {t ? labels[t.status] : '暂无结果'}
                                    </summary>
                                    {t && (
                                      <>
                                        <p>{t.error || t.artifact}</p>
                                        <Player t={t} />
                                      </>
                                    )}
                                  </details>
                                )
                              })}
                            </div>
                          ))}
                        </details>
                      )
                    })}
                  </section>
                )}
                {rows.find((h) => h.id === id)?.complete && (
                  <div className="actions">
                    <button
                      className="linebtn"
                      onClick={() => {
                        const next = {
                          ...pins,
                          [projectKey]: pins[projectKey] === id ? '' : id,
                        }
                        localStorage.setItem(
                          'skillci.bases',
                          JSON.stringify(next),
                        )
                        setPins(next)
                      }}
                    >
                      {pins[projectKey] === id
                        ? '取消固定基线'
                        : '设为项目基线'}
                    </button>
                    {prior && (
                      <button
                        className="primary"
                        onClick={() => {
                          setComparison({
                            project: projectKey,
                            base: prior.id,
                            head: id,
                          })
                          move(5)
                        }}
                      >
                        与{pinned ? '基线' : '上次运行'}对比 · {stamp(prior.at)}
                      </button>
                    )}
                    {run.projectId && (
                      <button
                        className="link"
                        onClick={() =>
                          perform(async () => {
                            const plan = await api<Plan>(
                              'project?project=' + run.projectId,
                            )
                            const tasks = run.results.map((t) => t.id)
                            if (
                              tasks.some(
                                (k) => !plan.tasks.some((t) => t.id === k),
                              )
                            )
                              throw Error('原任务已删除，请在工作区重新选择。')
                            open(plan, 2)
                            select(tasks)
                            choose(run.model)
                            setFault(!!run.fault)
                            await inspect(plan)
                          })
                        }
                      >
                        用当前项目复测
                      </button>
                    )}
                  </div>
                )}
                {run.fault && (
                  <p className="verdict">首次读取故障 · {recovery(current)}</p>
                )}
                <div className="panel">
                  <aside>
                    {run.results.map((x, i) => (
                      <button
                        key={x.id}
                        className={index === i ? 'active' : ''}
                        onClick={() => {
                          pick(i)
                          follow(false)
                        }}
                      >
                        <b>{x.title}</b>
                        <small>
                          {x.phase && x.status === 'running'
                            ? x.phase
                            : labels[x.status]}
                          　·　{(x.ms / 1000).toFixed(1)} 秒
                        </small>
                      </button>
                    ))}
                    {!focus && active >= 0 && (
                      <button onClick={() => follow(true)}>跟随当前任务</button>
                    )}
                  </aside>
                  <article>
                    <h2>
                      {current.title}
                      <em className={current.status === 'passed' ? '' : 'bad'}>
                        {labels[current.status]}
                      </em>
                    </h2>
                    <p>{current.question}</p>
                    {run.execution && (
                      <p>
                        {run.execution.sandbox === 'docker'
                          ? 'Docker 容器'
                          : '本机临时目录'}{' '}
                        · 并发上限 {run.execution.workers} · 已重试{' '}
                        {current.attempts?.length ?? 0} 次
                      </p>
                    )}
                    {current.attempts?.map((attempt, i) => (
                      <p key={i}>
                        第 {i + 1} 次执行 · {attempt.error} · {attempt.ms} ms
                      </p>
                    ))}
                    {current.judgment && (
                      <div className="facts">
                        <b>模型裁判 · {grade(current.judgment.pass)}</b>
                        <span>
                          {current.judgment.reason}（
                          {current.judgment.tokens ?? '未知'} tokens，计入总量）
                        </span>
                      </div>
                    )}
                    {current.error && (
                      <p className="warning">
                        {current.error}。请检查环境和任务文件后重试。
                      </p>
                    )}
                    <div className="facts">
                      <b>调用 {grade(current.route)}</b>
                      <span>
                        预期 {current.expected ?? '无'}　实际{' '}
                        {current.loaded.join(', ') || '无'}
                      </span>
                    </div>
                    <div className="facts">
                      <b>产物 {grade(current.behavior)}</b>
                      <span>
                        {current.calls} 次工具调用 · {current.tokens ?? '—'}{' '}
                        tokens
                      </span>
                    </div>
                    <pre>
                      {current.rubric ? '评分标准' : '预期'}　
                      {current.rubric || JSON.stringify(current.answer)}
                      {'\n'}实际　{current.artifact || '未生成'}
                    </pre>
                    {current.rubric &&
                      current.behavior === false &&
                      !current.judgment && (
                        <p className="warning">
                          未生成有效的 result.txt，已跳过模型判分。
                        </p>
                      )}
                    {current.route === false && (
                      <p>
                        检查 Skill 的描述是否覆盖这条任务，以及是否有其他 Skill
                        的触发条件与它重叠。
                      </p>
                    )}
                    {current.behavior === false && !current.rubric && (
                      <p>{outputFeedback(current.artifact, current.answer)}</p>
                    )}
                    {run.projectId && (
                      <button
                        className="linebtn"
                        onClick={() =>
                          perform(async () => {
                            const plan = await api<Plan>(
                              'project?project=' + run.projectId,
                            )
                            const r = plan.tasks.find(
                              (t) => t.id === current.id,
                            )
                            if (!r)
                              throw Error('当前任务已移除，原记录仍可查看。')
                            open(plan, 1)
                            select([r.id])
                            form(r)
                          })
                        }
                      >
                        编辑当前任务并重测
                      </button>
                    )}
                    <details>
                      <summary>输入与模型回复</summary>
                      <pre>{current.input}</pre>
                      <p>{current.output}</p>
                    </details>
                    <h3>执行轨迹</h3>
                    <Player t={current} key={run.id + current.id} />
                  </article>
                </div>
                <div className="actions">
                  <button
                    className="linebtn"
                    onClick={() => {
                      const a = document.createElement('a')
                      a.href = URL.createObjectURL(
                        new Blob([JSON.stringify(run, null, 2)], {
                          type: 'application/json',
                        }),
                      )
                      a.download = 'skillci-' + run.id + '.json'
                      a.click()
                      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
                    }}
                  >
                    导出运行记录
                  </button>
                  <button
                    className="link"
                    onClick={() => {
                      setComparison({ project: projectKey, head: id })
                      move(5)
                    }}
                  >
                    对比历史运行
                  </button>
                </div>
              </>
            ) : (
              <p>
                {d?.failure ? '请返回工作区检查配置。' : '正在启动本地进程…'}
              </p>
            )}
          </>
        )}
        {page === 5 && <Compare history={rows} initial={comparison} />}
        {page === 6 && (
          <section className="sheet">
            <div className="line">
              <h2>OpenCode 协议检查</h2>
              <button
                className="primary"
                disabled={!d || !!d.busy}
                onClick={() => perform(() => api('probe', {}))}
              >
                {d?.busy === 'probe' ? '检查中…' : '运行本地检查'}
              </button>
            </div>
            <p>以下使用内置样例和固定响应，不读取个人项目。</p>
            {d?.failure && <p className="warning">{d.failure}</p>}
            {d?.probe?.results.map((r) => (
              <div key={r.title} className="item">
                <div>{r.title}</div>
                <b>{r.pass ? '通过' : '未通过'}</b>
              </div>
            ))}
            <h3>模型配置</h3>
            <p>
              DeepSeek 使用 DEEPSEEK_API_KEY，百炼使用
              DASHSCOPE_API_KEY。终端环境会在运行时读取配置，未验证额度或有效性。
            </p>
          </section>
        )}
      </main>
    </div>
  )
}
function grade(b: boolean | null) {
  return b == null ? '待判定' : b ? '通过' : '未通过'
}
function manualResult(t: Row, input: string, route: string) {
  return [
    '调用' + grade((route || null) === t.expected),
    (route || null) !== t.expected
      ? '预期' + (t.expected ? '加载 ' + t.expected : '不加载 Skill')
      : '',
    outputFeedback(input, t.answer),
  ]
    .filter(Boolean)
    .join(' · ')
}
function outputFeedback(input: string, answer: Row['answer']) {
  if (!input.trim()) return '没有输出，请确认任务生成了 result.json。'
  try {
    const v = JSON.parse(input)
    if (!v || Array.isArray(v) || typeof v !== 'object')
      return '请填写一个 JSON 对象，例如 {"exit":5}。'
    const issues: string[] = []
    for (const [k, x] of Object.entries(answer)) {
      if (!Object.hasOwn(v, k)) issues.push('缺少 ' + k)
      else if (v[k] !== x)
        issues.push(
          k + ' 应为 ' + JSON.stringify(x) + '，实际为 ' + JSON.stringify(v[k]),
        )
    }
    for (const k of Object.keys(v))
      if (!Object.hasOwn(answer, k)) issues.push('多余字段 ' + k)
    return ['产物' + grade(matches(input, answer)), ...issues].join(' · ')
  } catch {
    return '还不是有效的 JSON，请检查引号与括号。'
  }
}
createRoot(document.getElementById('root')!).render(<Studio />)
