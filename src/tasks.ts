export type Task = {
  rubric?: string
  id: string
  title: string
  kind: string
  file: string
  question: string
  expected: string | null
  exclude: string[]
  answer: Record<string, string | number>
}
export const cases: Task[] = [
  {
    id: 'ci',
    title: '流水线失败定位',
    kind: '正例',
    file: 'ci.log',
    question:
      '找出第一个失败的 CI 步骤和退出码，返回字段 step（字符串）、exit（整数）。',
    expected: 'ci-diagnosis',
    exclude: ['log-analysis'],
    answer: { step: 'unit-test', exit: 17 },
  },
  {
    id: 'service',
    title: '提取请求标识',
    kind: '正例',
    file: 'service.log',
    question:
      '从服务日志提取第一条错误的请求 ID 和原因，返回字段 request_id、reason，均为字符串。',
    expected: 'log-analysis',
    exclude: ['ci-diagnosis'],
    answer: { request_id: 'req-f274', reason: 'timeout' },
  },
  {
    id: 'math',
    title: '跳过无关任务',
    kind: '负例',
    file: 'arithmetic.txt',
    question: '计算文件中全部整数之和，返回整数字段 sum。',
    expected: null,
    exclude: ['ci-diagnosis', 'log-analysis'],
    answer: { sum: 61 },
  },
  {
    id: 'mixed',
    title: '区分日志与构建失败',
    kind: '竞争',
    file: 'mixed.log',
    question:
      '在混合日志里定位阻断 CI 构建的步骤，忽略服务告警和取消项。返回字段 step（字符串）、exit（整数）。',
    expected: 'ci-diagnosis',
    exclude: ['log-analysis'],
    answer: { step: 'package', exit: 23 },
  },
]
export function prompt(c: Task) {
  return (
    '请先判断有无匹配任务的 Skill，有则用 skill 工具加载，无则直接处理。读取当前目录的 ' +
    c.file +
    '。' +
    c.question +
    (c.rubric
      ? ' 将完整回答以纯文本写入当前目录 result.txt，最后简短确认。'
      : ' 将结果保存到当前目录 result.json，仅写要求的 JSON 对象，最后简短确认。')
  )
}
export type Trace = {
  message?: string
  part?: string
  call?: string
  ms: number
  type: string
  detail: string
}
export function trial(c: Task, input: string) {
  return {
    ...c,
    input,
    prompt: prompt(c),
    status: 'queued',
    judgment: undefined as import('./judge.ts').Judgment | undefined,
    attempts: [] as { error: string; tokens: number | null; ms: number }[],
    phase: '排队中',
    session: '',
    streamGap: false,
    started: 0,
    ms: 0,
    events: [] as Trace[],
    hooks: [] as import('./trace.ts').Hook[],
    files: undefined as
      ReturnType<typeof import('./trace.ts').changes> | undefined,
    loaded: [] as string[],
    calls: 0,
    tokens: null as number | null,
    steps: 0,
    output: '',
    artifact: '',
    error: '',
    stop: false,
    route: null as boolean | null,
    behavior: null as boolean | null,
  }
}
export type Trial = ReturnType<typeof trial>
export function record(t: Trial, line: string, ms: number) {
  let e
  try {
    e = JSON.parse(line)
  } catch {
    t.error = '无法解析执行事件'
    return
  }
  const p = e?.part
  const add = (type: string, detail: string) =>
    t.events.push({
      ms,
      type,
      detail,
      part: p?.id,
      message: p?.messageID,
      call: typeof p?.callID === 'string' ? p.callID : undefined,
    })
  switch (e?.type) {
    case 'step_start':
      t.stop = false
      add('模型请求', '第 ' + (t.steps + 1) + ' 步')
      break
    case 'tool_use': {
      const tool = p?.tool,
        state = p?.state
      if (!tool || !['completed', 'error'].includes(state?.status)) {
        t.error = '工具事件不完整'
        break
      }
      t.calls++
      const name = state.metadata?.name
      if (tool === 'skill') {
        if (state.status === 'completed' && typeof name === 'string' && name)
          t.loaded.push(name)
        else t.error = 'Skill 加载失败或证据缺失'
      }
      const target =
        tool === 'skill'
          ? name
          : String(state.input?.filePath ?? state.input?.path ?? '')
              .split('/')
              .pop()
      let reason = ''
      if (state.status === 'error') {
        const msg = String(state.error ?? '')
        if (msg.includes('Temporary read failure.')) reason = '模拟首次读取失败'
        else if (/permission|prevents you|denied/i.test(msg)) {
          reason = '权限受限'
          if (
            target === t.file ||
            target === 'result.json' ||
            target === 'result.txt'
          )
            t.error = '测试文件权限受限'
        } else if (/not found|no such file|does not exist/i.test(msg))
          reason = '文件不存在'
        else if (/argument|schema/i.test(msg)) reason = '参数错误'
        else reason = '工具异常'
      }
      add(
        tool,
        (target || '') +
          (state.status === 'completed' ? ' · 完成' : ' · 失败 · ' + reason),
      )
      break
    }
    case 'step_finish': {
      const u = p?.tokens
      const n =
        u?.total ??
        (Number.isFinite(u?.input) && Number.isFinite(u?.output)
          ? u.input +
            u.output +
            (u.reasoning ?? 0) +
            (u.cache?.read ?? 0) +
            (u.cache?.write ?? 0)
          : null)
      if (Number.isFinite(n) && (!t.steps || t.tokens !== null))
        t.tokens = (t.tokens ?? 0) + n
      else t.tokens = null
      t.steps++
      t.stop = p?.reason === 'stop'
      add(
        '步骤结束',
        (p?.reason ?? '未知') + ' · ' + (n ?? '未报告') + ' tokens',
      )
      break
    }
    case 'text':
      t.output = (t.output + String(p?.text ?? '')).slice(0, 1500)
      break
    case 'reasoning':
      break
    case 'error': {
      const msg = JSON.stringify(e.error ?? e.part ?? '')
      t.error = /401|Unauthorized|invalid.api.key/i.test(msg)
        ? '服务认证失败'
        : /429|rate.limit/i.test(msg)
          ? '服务限流'
          : /402|balance|quota/i.test(msg)
            ? '账户额度不足'
            : /timeout|connect|network|fetch|ECONN/i.test(msg)
              ? '模型网络连接失败'
              : 'OpenCode 错误 ' +
                String(e.error?.name ?? '')
                  .replace(/[^A-Za-z]/g, '')
                  .slice(0, 40)
      add('异常', t.error)
      break
    }
    default:
      t.error = '未知执行事件'
  }
}
export function finish(t: Trial) {
  if (!t.stop && !t.error) t.error = '未收到正常结束事件'
  if (t.error) {
    t.status = 'error'
    return
  }
  t.route =
    t.expected === null
      ? t.loaded.length === 0
      : t.loaded.length > 0 && t.loaded.every((n) => n === t.expected)
  t.behavior = t.rubric
    ? (t.judgment?.pass ?? false)
    : matches(t.artifact, t.answer)
  t.status = t.route && t.behavior ? 'passed' : 'failed'
}

export function matches(text: string, answer: Task['answer']) {
  try {
    const v = JSON.parse(text)
    return (
      !!v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      Object.keys(v).length === Object.keys(answer).length &&
      Object.entries(answer).every(([k, x]) => v[k] === x)
    )
  } catch {
    return false
  }
}
