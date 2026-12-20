import { setTimeout as delay } from 'node:timers/promises'
export function executionOptions(
  workers: number,
  retries: number,
  sandbox: string,
) {
  if (
    !Number.isInteger(workers) ||
    workers < 1 ||
    workers > 4 ||
    !Number.isInteger(retries) ||
    retries < 0 ||
    retries > 2 ||
    !['local', 'docker'].includes(sandbox)
  )
    throw Error('并发数须为 1–4，重试次数须为 0–2，环境须为 local 或 docker')
  return { workers, retries, sandbox: sandbox as 'local' | 'docker' }
}
export async function pool<T>(
  items: T[],
  limit: number,
  signal: AbortSignal,
  run: (item: T) => Promise<void>,
) {
  let next = 0
  const worker = async () => {
    while (!signal.aborted && next < items.length) {
      const item = items[next++]
      await run(item)
    }
  }
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  )
  const error = settled.find((x) => x.status === 'rejected')
  if (error) throw error.reason
}
export async function backoff(attempt: number, signal: AbortSignal) {
  await delay(500 * 2 ** attempt + Math.floor(Math.random() * 200), undefined, {
    signal,
  }).catch(() => {})
}
