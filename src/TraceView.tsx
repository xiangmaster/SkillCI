import React, { useState, useEffect, useRef } from 'react'
import { compareRuns, recovery } from './regression.ts'
import {
  diagnostics,
  contexts,
  align,
  replay,
  tools,
  verdict,
} from './trace.ts'
import type { Batch } from './baseline.ts'
import type { Trial, Trace } from './tasks.ts'
export function Player({ t }: { t: Trial }) {
  const [raw, detail] = useState(false),
    [pos, seek] = useState<number | null>(null),
    [play, set] = useState(false)
  const list = raw ? replay(t) : t.events
  const count = Math.min(pos ?? list.length, list.length)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!play) return
    if (count >= list.length) {
      set(false)
      return
    }
    const timer = setTimeout(() => seek(count + 1), 480)
    return () => clearTimeout(timer)
  }, [play, count, list.length])
  useEffect(() => {
    if (box.current && (play || pos !== null || t.status === 'running'))
      box.current.scrollTop = box.current.scrollHeight
  }, [count, play, pos, t.status])
  const hooks = t.hooks ?? []
  const notes = diagnostics(t)
  return (
    <>
      {notes.length > 0 && (
        <div className="warning">
          {notes.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      )}
      {t.session && (
        <details>
          <summary>
            SDK 会话 · {contexts(t).length} 次上下文观测
            {t.streamGap ? ' · 事件流中断，已查询消息' : ''}
          </summary>
          <small>{t.session}</small>
          {contexts(t).map((names, i) => (
            <p key={i}>
              第 {i + 1} 次候选 · {names?.join('、') || '无法确认'}
            </p>
          ))}
          <p>成功加载 · {t.loaded.join('、') || '未观察到'}</p>
        </details>
      )}
      <div className="controls">
        <button
          onClick={() => {
            if (!play && count === list.length) seek(0)
            set(!play)
          }}
          disabled={!list.length}
        >
          {play ? '暂停' : '▶ 回放'}
        </button>
        <input
          type="range"
          min={0}
          max={list.length}
          value={count}
          aria-label="回放步骤"
          onChange={(e) => {
            set(false)
            seek(+e.target.value)
          }}
        />
        <small>
          {count} / {list.length}
        </small>
        <button
          disabled={!hooks.length}
          onClick={() => {
            detail(!raw)
            seek(null)
            set(false)
          }}
        >
          {hooks.length
            ? raw
              ? '仅看摘要'
              : 'Hook 明细 · ' + hooks.length
            : '仅 CLI 摘要'}
        </button>
      </div>
      <div className="timeline replay" ref={box}>
        {list.slice(0, count).map((e, i) => (
          <div key={i}>
            <time>{(e.ms / 1000).toFixed(2)} s</time>
            <b>{e.type}</b>
            <span>
              {e.detail}
              {raw && e.call && (
                <small title={e.call}>　#{e.call.slice(-7)}</small>
              )}
            </span>
          </div>
        ))}
      </div>
      {raw && (
        <small>
          会话　{hooks.find((h) => h.session)?.session ?? '未报告'} ·
          按事件顺序回放
        </small>
      )}
      {t.files && (
        <p>
          工作区变化　
          {t.files.map((f) => f.action + ' ' + f.file).join('，') || '无'}
        </p>
      )}
    </>
  )
}
type Item = Pick<Batch, 'id' | 'at' | 'model' | 'version'> & {
  projectId?: string
  projectName?: string
  fault?: boolean
  complete: boolean
}
const fmt = (x: number | null) => (x == null ? '—' : x.toLocaleString())
function step(e?: Trace) {
  return e ? (
    <>
      <b>{e.type}</b>　{e.detail}
    </>
  ) : (
    '—'
  )
}
export function Compare({
  history,
  initial,
}: {
  history: Item[]
  initial: { base?: string; head?: string; project?: string; demo?: boolean }
}) {
  const groups = Array.from(
    new Map(
      history.map((h) => [
        h.projectId || 'legacy',
        h.projectName || '内置排障样例',
      ]),
    ).entries(),
  )
  const [group, setGroup] = useState(initial.project || '')
  const done = history.filter(
    (h) =>
      h.complete && (h.projectId || 'legacy') === (group || groups[0]?.[0]),
  )
  const [demo, toggle] = useState(!!initial.demo)
  const [a, left] = useState(initial.base || ''),
    [b, right] = useState(initial.head || ''),
    [index, pick] = useState(0)
  const head = done.find((t) => t.id === b)?.id || done[0]?.id,
    base = a || done.find((t) => t.id !== head)?.id || ''
  const [pair, load] = useState<Batch[]>([]),
    [error, fail] = useState(false)
  useEffect(() => {
    if (!demo && (!base || !head)) return
    let active = true
    fail(false)
    load([])
    if (demo) {
      fetch('/api/demo', { headers: { 'X-SkillCI': 'local' } })
        .then((r) => r.json())
        .then((p) => {
          if (active) {
            if (p.length === 2) load(p)
            else fail(true)
          }
        })
        .catch(() => {
          if (active) fail(true)
        })
      return () => {
        active = false
      }
    }
    Promise.all(
      [base, head].map(async (id) => {
        const d = await fetch('/api/state?id=' + id, {
          headers: { 'X-SkillCI': 'local' },
        })
        const r = (await d.json()).run
        if (r?.id !== id) throw Error()
        return r
      }),
    )
      .then((x) => {
        if (active) load(x)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [base, head, demo])

  function menu(label: string, id: string, choose: (s: string) => void) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={id}
          onChange={(e) => {
            choose(e.target.value)
            pick(0)
          }}
        >
          {done.map((h) => (
            <option key={h.id} value={h.id}>
              {new Date(h.at).toLocaleString('zh-CN')} · {h.model} · v
              {h.version}
              {h.fault ? ' · 首读故障' : ''}
            </option>
          ))}
        </select>
      </label>
    )
  }
  const [x, y] = pair,
    common =
      x?.results.filter((r) => y?.results.some((t) => t.id === r.id)) ?? [],
    u = common[index] ?? common[0],
    v = y?.results.find((t) => t.id === u?.id)
  const report = x && y ? compareRuns(x, y) : null
  const rows = u && v ? align(tools(u), tools(v)) : []
  const changed = rows.findIndex((r) => r.kind !== '一致')
  const metrics =
    u && v
      ? ([
          ['工具调用', u.calls, v.calls],
          ['Token', u.tokens, v.tokens],
          ['耗时 (ms)', u.ms, v.ms],
        ] as const)
      : []
  return (
    <>
      <div className="controls">
        {['本地演示', '历史运行'].map((v, i) => (
          <button
            key={v}
            aria-pressed={demo === (i === 0)}
            onClick={() => {
              toggle(i === 0)
              pick(0)
            }}
          >
            {v}
          </button>
        ))}
        <small>
          {demo
            ? '固定响应驱动 OpenCode，重试由脚本预设。'
            : '仅列出全部任务执行完毕的批次'}
        </small>
      </div>
      {!demo && groups.length > 0 && (
        <label>
          选择项目
          <select
            aria-label="选择项目"
            value={group || groups[0]?.[0]}
            onChange={(e) => {
              setGroup(e.target.value)
              left('')
              right('')
              pick(0)
            }}
          >
            {groups.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!demo && done.length >= 2 && (
        <div className="choose">
          {menu('基线 Base', base, left)}
          <button
            onClick={() => {
              left(head)
              right(base)
            }}
            aria-label="交换两次运行"
          >
            ⇄
          </button>
          {menu('候选 Head', head, right)}
        </div>
      )}
      {!demo && done.length < 2 ? (
        <p>需要两次完整运行，目前有 {done.length} 次。取消和异常批次已排除。</p>
      ) : !demo && base === head ? (
        <p>请选择两次不同的运行。</p>
      ) : error ? (
        <p>
          {demo
            ? '请在项目目录执行 npm run demo 生成本地对照，完成后刷新页面。'
            : '读取记录失败'}
        </p>
      ) : !u || !v ? (
        <p>
          {pair.length
            ? '两次运行没有相同任务，请选择其他批次。'
            : '正在加载记录…'}
        </p>
      ) : (
        <>
          {report && (
            <div className={report.exitCode === 1 ? 'warning' : 'verdict'}>
              <b>
                {report.exitCode === 2
                  ? demo && y.fault && recovery(v) === '故障后通过'
                    ? '首次读取被阻断，重试后产物通过。两组故障条件不同，不判定版本退化。'
                    : '仅供观察 · ' + report.reasons.join('，')
                  : '比较 ' +
                    common.length +
                    ' / ' +
                    report.tasks.length +
                    ' 项 · ' +
                    report.regressions +
                    ' 项路由或产物退化'}
              </b>
              {report.tasks
                .filter((t) =>
                  ['缺少复测', '新增任务', '选测跳过'].includes(t.result),
                )
                .map((t) => (
                  <p key={t.id}>
                    {t.title} · {t.result}
                  </p>
                ))}
            </div>
          )}
          <div className="bar">
            <b>
              {x.fingerprint === y.fingerprint
                ? '相同 Skill 快照'
                : 'Skill 快照已变化'}
            </b>
            <span>
              {x.version === y.version && x.model === y.model
                ? demo
                  ? '固定响应 · OpenCode ' + x.version
                  : '相同模型与 OpenCode 版本'
                : '运行环境不同，谨慎归因'}
            </span>
            <span>按任务 ID 匹配 · 单次观察</span>
          </div>
          <div className="panel">
            <aside>
              <h3>任务差异</h3>
              {common.map((r, i) => {
                const s = y.results.find((z) => z.id === r.id)
                return (
                  <button
                    key={r.id}
                    className={index === i ? 'active' : ''}
                    onClick={() => pick(i)}
                  >
                    <b>{r.title}</b>
                    <small>
                      {report?.exitCode === 2
                        ? '仅观察'
                        : s
                          ? verdict(r, s)
                          : '缺少对应任务'}
                    </small>
                  </button>
                )
              })}
            </aside>
            <article>
              <h2>
                {u.title}
                <em>
                  {demo && y.fault
                    ? recovery(v)
                    : report?.exitCode === 2
                      ? '条件不同，需复核'
                      : verdict(u, v)}
                </em>
              </h2>
              {(x.fault || y.fault) && (
                <p>
                  首次读取失败　基线 · {x.fault ? recovery(u) : '未启用'}　候选
                  · {y.fault ? recovery(v) : '未启用'}
                </p>
              )}
              <table>
                <thead>
                  <tr>
                    <th>指标</th>
                    <th>Base</th>
                    <th>Head</th>
                    <th>变化</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.map(([label, m, n]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      <td>{fmt(m)}</td>
                      <td>{fmt(n)}</td>
                      <td>
                        {m === null || n === null
                          ? '—'
                          : (n > m ? '+' : '') + fmt(n - m)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>工具序列对齐</h3>
              <p>
                {changed < 0
                  ? '工具名称、目标与状态一致。'
                  : '首处差异位于对齐后的第 ' +
                    (changed + 1) +
                    ' 行，需结合产物检查。'}
              </p>
              <div className="delta">
                <strong>Base</strong>
                <strong>Head</strong>
                <strong>差异</strong>
                {rows.map((r, i) => (
                  <React.Fragment key={i}>
                    {[step(r.left), step(r.right), r.kind].map((value, j) => (
                      <div key={j} className={r.kind === '一致' ? '' : 'diff'}>
                        {value}
                      </div>
                    ))}
                  </React.Fragment>
                ))}
              </div>
              <h3>文件与断言</h3>
              <div className="files">
                {[u, v].map((r, i) => (
                  <div key={i}>
                    <b>
                      {i ? 'Head' : 'Base'} · {r.behavior ? '通过' : '未通过'}
                    </b>
                    <pre>{r.artifact || '无产物'}</pre>
                    <p>
                      路由 · {r.loaded.join('、') || '未加载'} ·{' '}
                      {r.route ? '符合预期' : '未通过'}
                    </p>
                    <small>
                      {r.files
                        ? r.files
                            .map((f) => f.action + ' ' + f.file)
                            .join('，') || '无变化'
                        : '旧记录未采集文件快照'}
                    </small>
                  </div>
                ))}
              </div>
              <h3>候选轨迹</h3>
              <Player key={y.id + v.id} t={v} />
            </article>
          </div>
        </>
      )}
    </>
  )
}
