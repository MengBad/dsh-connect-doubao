/**
 * Browser-side request path resolver.
 *
 * Plugin routes are registered on the host webserver as absolute paths such as
 * `/plugins/dsh-connect-doubao/usage`. A reverse proxy can mount DSH under a
 * sub-path (`/app/dsh/`); resolving the logical path relatively against
 * `document.baseURI` preserves that prefix without changing origin.
 */

function defaultBase(): string | undefined {
  return globalThis.document?.baseURI
}

/**
 * Resolve a plugin-relative request path against the page base URL and return
 * only `pathname + search`. Node/no-document environments return the logical
 * path unchanged.
 */
export function resolveRequestUrl(logical: string, base: string | undefined = defaultBase()): string {
  if (base === undefined) return logical
  try {
    const url = new URL(logical.replace(/^\/+/u, ''), base)
    return `${url.pathname}${url.search}`
  } catch {
    return logical
  }
}

function mergeHeaders(method: string, init?: RequestInit): HeadersInit | undefined {
  const supplied = init?.headers
  if (method.toUpperCase() === 'POST') {
    const writeHeaders: Record<string, string> = {
      'x-dsh-doubao-write': '1',
      'content-type': 'application/json',
    }
    if (supplied instanceof Headers) {
      for (const [key, value] of supplied.entries()) writeHeaders[key] = value
      return writeHeaders
    }
    if (Array.isArray(supplied)) {
      for (const [key, value] of supplied) writeHeaders[key] = value
      return writeHeaders
    }
    if (supplied && typeof supplied === 'object') return { ...writeHeaders, ...(supplied as Record<string, string>) }
    return writeHeaders
  }
  return supplied
}

/** Wrap resolveRequestUrl with same-origin credentials and POST write headers. */
export async function fetchDoubaoJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = typeof init.method === 'string' ? init.method : 'GET'
  const response = await fetch(resolveRequestUrl(path), {
    ...init,
    method,
    credentials: 'same-origin',
    headers: mergeHeaders(method, init),
  })
  if (!response.ok) throw new Error(`Doubao request failed: ${response.status}`)
  return await response.json() as T
}
