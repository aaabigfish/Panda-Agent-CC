// 重试前等多久：服务端说了就听服务端的（限流时它最清楚什么时候能再来），否则指数退避。

const BACKOFF_CAP_MS = 30_000
/** 服务端要求等更久时最多等这么长；再长就不如早点重试看看 */
const SERVER_CAP_MS = 120_000

function header(e: unknown, name: string): string | undefined {
  // SDK 版本不同，headers 可能是 Headers 对象，也可能是普通对象
  const h = (e as { headers?: unknown })?.headers as { get?: (n: string) => string | null } & Record<string, string | undefined>
  const v = typeof h?.get === 'function' ? h.get(name) : h?.[name]
  return v ?? undefined
}

/** 从 retry-after-ms / retry-after（秒数或 HTTP 日期）读出服务端要求的等待毫秒数 */
function serverDelay(e: unknown, now: number): number | undefined {
  const ms = Number(header(e, 'retry-after-ms'))
  if (Number.isFinite(ms) && ms > 0) return ms
  const raw = header(e, 'retry-after')
  if (!raw) return
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : undefined
  const at = Date.parse(raw)
  return Number.isFinite(at) && at > now ? at - now : undefined
}

/** attempt 从 1 开始 */
export function retryDelay(e: unknown, attempt: number, now = Date.now()): number {
  const backoff = Math.min(1000 * 2 ** (attempt - 1), BACKOFF_CAP_MS)
  const server = serverDelay(e, now)
  return server === undefined ? backoff : Math.min(Math.max(server, backoff), SERVER_CAP_MS)
}
