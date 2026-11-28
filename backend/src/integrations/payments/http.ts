import { logger } from '../../config/logger.js'
import { badGateway } from '../../utils/errors.js'

/** fetch com timeout, JSON e erro padronizado para chamadas aos gateways. */
export async function gatewayFetch<T = any>(
  provider: string,
  url: string,
  init: { method?: string; token: string; body?: unknown; headers?: Record<string, string> },
): Promise<T> {
  const form = init.body instanceof URLSearchParams ? init.body : null
  let res: Response
  try {
    res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${init.token}`,
        'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
        Accept: 'application/json',
        ...(init.headers ?? {}),
      },
      body: form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (e) {
    logger.warn({ provider, url, err: e }, 'Gateway indisponível')
    throw badGateway(`Não foi possível contatar o ${provider}. Tente novamente.`)
  }
  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { json = { raw: text.slice(0, 300) } }
  if (!res.ok) {
    logger.warn({ provider, url, status: res.status }, 'Gateway respondeu com erro')
    const message = json?.message || json?.error_messages?.[0]?.description || json?.error?.message || `HTTP ${res.status}`
    throw badGateway(`${provider}: ${message}`, { status: res.status })
  }
  return json as T
}
