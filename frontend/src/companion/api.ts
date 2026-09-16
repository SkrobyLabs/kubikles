import type { APIError } from './types'

export class CompanionAPIError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly status: number

  constructor(status: number, error: Partial<APIError> = {}) {
    super(error.message || 'Companion is unavailable')
    this.name = 'CompanionAPIError'
    this.status = status
    this.code = error.code || 'transport_error'
    this.retryable = Boolean(error.retryable)
  }
}

export type RequestOptions = {
  query?: Record<string, string | undefined>
  body?: unknown
  signal?: AbortSignal
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

const apiPrefix = '/companion/api/v1/'

function endpoint(path: string, query?: RequestOptions['query']): string {
  // Do not let a caller turn a same-origin request into an external request.
  if (!path.startsWith(apiPrefix) || path.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new CompanionAPIError(0, { code: 'invalid_endpoint', message: 'Companion route is not available' })
  }
  const url = new URL(path, 'https://companion.invalid')
  if (url.origin !== 'https://companion.invalid' || !url.pathname.startsWith(apiPrefix)) {
    throw new CompanionAPIError(0, { code: 'invalid_endpoint', message: 'Companion route is not available' })
  }
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  return `${url.pathname}${url.search}`
}

/** A deliberately small, same-origin API client for the companion surface. */
export class CompanionAPI {
  private csrfToken?: string
  private generation = 0
  private readonly fetcher: FetchLike
  private onUnauthenticated?: (generation: number) => void

  constructor(fetcher: FetchLike = fetch, onUnauthenticated?: (generation: number) => void) {
    this.fetcher = fetcher
    this.onUnauthenticated = onUnauthenticated
  }

  setSession(csrfToken: string | undefined, generation: number) {
    this.csrfToken = csrfToken
    this.generation = generation
  }
  setUnauthenticatedHandler(handler: ((generation: number) => void) | undefined) { this.onUnauthenticated = handler }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const requestGeneration = this.generation
    const headers = new Headers({ Accept: 'application/json' })
    const write = method !== 'GET' && method !== 'HEAD'
    if (write) {
      headers.set('Content-Type', 'application/json')
      if (this.csrfToken) headers.set('X-Companion-CSRF', this.csrfToken)
    }
    const requestURL = endpoint(path, options.query)
    let response: Response
    try {
      // Keep the fetcher detached from this API instance. Native browser fetch
      // rejects an arbitrary receiver in mobile-emulation WebViews.
      const fetcher = this.fetcher
      response = await fetcher(requestURL, {
        method,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      throw new CompanionAPIError(0, { code: 'transport_error', message: 'Companion cannot be reached', retryable: true })
    }
    if (response.status === 204) return undefined as T
    let payload: { data?: T; error?: APIError } | undefined
    try {
      payload = await response.json() as { data?: T; error?: APIError }
    } catch {
      throw new CompanionAPIError(response.status, { code: 'invalid_response', message: 'Companion returned an invalid response', retryable: response.status >= 500 })
    }
    if (!response.ok || payload?.error) {
      const error = new CompanionAPIError(response.status, payload?.error)
      if (response.status === 401) this.onUnauthenticated?.(requestGeneration)
      throw error
    }
    if (!payload || !Object.prototype.hasOwnProperty.call(payload, 'data')) {
      throw new CompanionAPIError(response.status, { code: 'invalid_response', message: 'Companion returned an invalid response' })
    }
    return payload.data as T
  }
}
