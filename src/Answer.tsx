import React, { useState } from 'react'
type Field = { name: string; format: string; value: string }
function unpack(text: string) {
  const o = JSON.parse(text || '{}')
  if (
    !o ||
    typeof o !== 'object' ||
    Array.isArray(o) ||
    Object.values(o).some((x) => !['string', 'number'].includes(typeof x))
  )
    throw Error()
  const fields = Object.entries(o).map(([name, v]) => ({
    name,
    format: typeof v,
    value: String(v),
  }))
  return fields.length ? fields : [{ name: '', format: 'string', value: '' }]
}
export function Answer({
  text,
  change,
}: {
  text: string
  change: (s: string) => void
}) {
  const [raw, toggle] = useState(false),
    [fields, set] = useState(() => unpack(text)),
    [issue, error] = useState('')
  function update(rows: Field[]) {
    set(rows)
    const names = rows.map((x) => x.name.trim())
    const message =
      new Set(names).size !== names.length
        ? '字段名重复'
        : rows.some(
              (x) =>
                x.format === 'number' &&
                (!x.value.trim() || !Number.isFinite(Number(x.value))),
            )
          ? '请填写有效数字'
          : names.includes('')
            ? '请补全字段名'
            : ''
    error(message)
    change(
      message
        ? ''
        : JSON.stringify(
            Object.fromEntries(
              rows.map((f, i) => [
                names[i],
                f.format === 'number' ? Number(f.value) : f.value,
              ]),
            ),
            null,
            2,
          ),
    )
  }
  return (
    <div className="answers">
      <div className="line">
        <b>预期结果</b>
        <button
          className="link"
          type="button"
          onClick={() => {
            if (raw) {
              try {
                set(unpack(text))
              } catch {
                error('请先检查 JSON 格式')
                return
              }
            } else if (issue) return
            error('')
            toggle(!raw)
          }}
        >
          {raw ? '按字段填写' : '粘贴 JSON'}
        </button>
      </div>
      {raw ? (
        <textarea
          className="mono"
          required
          rows={4}
          aria-label="预期结果 JSON"
          value={text}
          onChange={(e) => change(e.target.value)}
        />
      ) : (
        <>
          {fields.map((x, i) => {
            function put(p: Partial<Field>) {
              update(fields.map((v, j) => (i === j ? { ...v, ...p } : v)))
            }
            return (
              <div className="fields" key={i}>
                <input
                  aria-label={'字段名 ' + (i + 1)}
                  required
                  placeholder="字段名，如 amount"
                  value={x.name}
                  onChange={(e) => put({ name: e.target.value })}
                />
                <select
                  aria-label={'类型 ' + (i + 1)}
                  value={x.format}
                  onChange={(e) => put({ format: e.target.value })}
                >
                  <option value="string">文字</option>
                  <option value="number">数字</option>
                </select>
                <input
                  aria-label={'预期值 ' + (i + 1)}
                  placeholder="预期值"
                  value={x.value}
                  onChange={(e) => put({ value: e.target.value })}
                />
                <button
                  type="button"
                  aria-label={'移除字段 ' + (i + 1)}
                  disabled={fields.length === 1}
                  onClick={() => update(fields.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </div>
            )
          })}
          <button
            type="button"
            className="link"
            disabled={fields.length >= 30}
            onClick={() =>
              update([...fields, { name: '', format: 'string', value: '' }])
            }
          >
            ＋ 添加字段
          </button>
        </>
      )}
      {issue && <p role="alert">{issue}</p>}
    </div>
  )
}
