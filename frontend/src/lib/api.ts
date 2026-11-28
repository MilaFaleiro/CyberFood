/**
 * Camada de comunicação com a API REST do CyberFood.
 *
 * - Base URL: VITE_API_URL (ex.: http://localhost:3333/api/v1)
 * - Access token (JWT, curta duração) fica só em memória.
 * - Refresh token fica no localStorage para manter a sessão entre recargas;
 *   ao expirar o access token, a renovação é automática (uma única vez em paralelo).
 * - Nenhuma credencial de n8n ou de gateway de pagamento passa pelo frontend.
 */
const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || 'http://localhost:3333/api/v1'
const REFRESH_KEY = 'cf_refresh_token'

let accessToken: string | null = null
let refreshing: Promise<boolean> | null = null
let onSessionExpired: (() => void) | null = null

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message)
  }
}

export type Session = { user: any; accessToken: string; refreshToken: string }

export const session = {
  set(s: Session) {
    accessToken = s.accessToken
    try { localStorage.setItem(REFRESH_KEY, s.refreshToken) } catch { /* modo privado */ }
  },
  clear() {
    accessToken = null
    try { localStorage.removeItem(REFRESH_KEY) } catch { /* */ }
  },
  refreshToken(): string | null {
    try { return localStorage.getItem(REFRESH_KEY) } catch { return null }
  },
  hasSession: () => !!accessToken,
  onExpired(fn: () => void) { onSessionExpired = fn },
}

async function refreshAccessToken(): Promise<boolean> {
  const token = session.refreshToken()
  if (!token) return false
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const res = await fetch(`${API_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: token }),
        })
        if (!res.ok) { session.clear(); return false }
        const json = await res.json()
        session.set(json.data)
        return true
      } catch {
        return false
      } finally {
        setTimeout(() => { refreshing = null }, 0)
      }
    })()
  }
  return refreshing
}

type Options = { method?: string; body?: unknown; auth?: boolean; signal?: AbortSignal }

export async function apiRequest<T = any>(path: string, opts: Options = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (accessToken && opts.auth !== false) headers.Authorization = `Bearer ${accessToken}`

  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Não foi possível conectar ao servidor. Verifique sua internet.')
  }

  if (res.status === 401 && retry && opts.auth !== false && session.refreshToken() && !path.startsWith('/auth/')) {
    if (await refreshAccessToken()) return apiRequest<T>(path, opts, false)
    onSessionExpired?.()
  }

  const text = await res.text()
  const json = text ? JSON.parse(text) : null
  if (!res.ok) {
    const err = json?.error ?? {}
    throw new ApiError(res.status, err.code ?? 'ERROR', err.message ?? 'Erro inesperado.', err.details)
  }
  return json?.data as T
}

export const api = {
  get: <T = any>(path: string, signal?: AbortSignal) => apiRequest<T>(path, { signal }),
  post: <T = any>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'POST', body: body ?? {} }),
  put: <T = any>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'PUT', body: body ?? {} }),
  patch: <T = any>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'PATCH', body: body ?? {} }),
  del: <T = any>(path: string, body?: unknown) => apiRequest<T>(path, { method: 'DELETE', body }),
  restoreSession: refreshAccessToken,
}

export const errorMessage = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Erro inesperado.')
