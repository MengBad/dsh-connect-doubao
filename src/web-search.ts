/**
 * Doubao-backed web search provider + pure takeover/restore decisions.
 *
 * Registration and lifecycle belong to the host entry point; this module
 * only creates the provider object and the pure setting-field decisions that
 * pin `web.searchProvider` to our id and restore it exactly on teardown.
 */

import type { DoubaoCredential } from './types'
import type { DoubaoUpstreamClient } from './upstream'

export const DOUBAO_SEARCH_PROVIDER_ID = 'dsh-connect-doubao-search'
export const DOUBAO_SEARCH_PROVIDER_TITLE = 'Doubao Search'
const SEARCH_PROVIDER_PATH = 'searchProvider'
const SEARCH_SKILL = 'web_search'
const DEEP_SEARCH_SKILL = 'deep_search'
const DEFAULT_MAX_CONTENT_CHARS = 30_000

export interface DoubaoSearchRequest {
  query: string
  maxResults?: number
  llmProvider?: string
}

export interface DoubaoSearchSource {
  url: string
  title?: string
  snippet?: string
  publishedAt?: string
}

export interface DoubaoSearchResult {
  sources: DoubaoSearchSource[]
  answer?: string
  truncated?: boolean
}

export interface DoubaoSearchProviderDeps {
  upstream: DoubaoUpstreamClient
  credential: () => DoubaoCredential | Promise<DoubaoCredential>
  /** Deep/synthesized search instead of fast snippets. */
  agentic?: () => boolean
  maxContentChars?: () => number
}

export class DoubaoWebSearchError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'DoubaoWebSearchError'
  }
}

function parseSources(text: string, maxResults?: number): DoubaoSearchResult {
  // Search results come back as a JSON array in a text block when available;
  // otherwise keep the synthesized answer and report no structured sources.
  const sources: DoubaoSearchSource[] = []
  const seen = new Set<string>()
  let answer: string | undefined
  const trimmed = text.trim()
  try {
    const parsed = JSON.parse(trimmed)
    const rows = Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown>)?.results
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        const item = row as Record<string, unknown>
        const url = typeof item.url === 'string' ? item.url : ''
        if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
        seen.add(url)
        sources.push({
          url,
          ...(typeof item.title === 'string' && item.title ? { title: item.title } : {}),
          ...(typeof item.snippet === 'string' && item.snippet ? { snippet: item.snippet } : {}),
          ...(typeof item.date === 'string' && item.date ? { publishedAt: item.date } : {}),
        })
        if (maxResults !== undefined && sources.length >= maxResults) break
      }
      return { sources, truncated: sources.length < rows.length }
    }
  } catch {
    // Not JSON — treat the whole text as a synthesized answer below.
  }
  const maxChars = DEFAULT_MAX_CONTENT_CHARS
  answer = trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed
  return { sources, ...(answer ? { answer } : {}) }
}

export function createDoubaoSearchProvider(deps: DoubaoSearchProviderDeps) {
  return {
    id: DOUBAO_SEARCH_PROVIDER_ID,
    title: DOUBAO_SEARCH_PROVIDER_TITLE,
    description:
      'Search the web through the signed-in Doubao account. Fast snippets by default; enable agentic mode for a synthesized, cited answer.',
    available(): boolean {
      return true
    },
    async search(request: DoubaoSearchRequest, signal?: AbortSignal): Promise<DoubaoSearchResult> {
      const query = request.query.trim()
      if (!query) throw new DoubaoWebSearchError('query must not be empty', 'DOUBAO_SEARCH_BAD_QUERY')
      const agentic = deps.agentic?.() === true
      const credential = await deps.credential()
      let answerText = ''
      for await (const event of deps.upstream.chatStream(
        credential,
        {
          messages: [{ role: 'user', content: `Search the web: ${query}` }],
          mentionSkills: [agentic ? DEEP_SEARCH_SKILL : SEARCH_SKILL],
        },
        signal,
      )) {
        if (event.type === 'text') answerText += event.text
        else if (event.type === 'error') {
          throw new DoubaoWebSearchError(
            `Doubao search failed: ${event.message}`,
            'DOUBAO_SEARCH_UPSTREAM_ERROR',
          )
        }
      }
      const result = parseSources(answerText, request.maxResults)
      const maxChars = deps.maxContentChars?.() ?? DEFAULT_MAX_CONTENT_CHARS
      if (result.answer && result.answer.length > maxChars) {
        result.answer = result.answer.slice(0, maxChars)
        result.truncated = true
      }
      return result
    },
  }
}

// --- Pure takeover / restore decisions (mirrors the WorkBuddy provider) -----

export interface RestorePlan {
  kind: 'set' | 'unset'
  value?: string
}

export type TakeoverDecision =
  | { kind: 'skip' }
  | { kind: 'takeover'; restore: RestorePlan }

export interface SettingsEntryLike {
  user?: Record<string, unknown>
  base?: Record<string, unknown>
}

/**
 * Compute the exact value to restore after we stop owning the field. Our own
 * id in the snapshot is treated as ABSENT so a restart+disable unsets instead
 * of re-pinning a now-unregistered provider.
 */
export function providerRestorePlan(
  snapshot: SettingsEntryLike | undefined,
  ownId: string = DOUBAO_SEARCH_PROVIDER_ID,
): RestorePlan {
  const from = (section?: Record<string, unknown>): string | undefined => {
    const value = section?.[SEARCH_PROVIDER_PATH]
    if (typeof value !== 'string' || value === '') return undefined
    if (value === ownId) return undefined
    return value
  }
  const saved = from(snapshot?.user) ?? from(snapshot?.base)
  return saved === undefined ? { kind: 'unset' } : { kind: 'set', value: saved }
}

/** Decide whether a takeover write is needed at all. */
export function providerTakeoverDecision(
  entry: SettingsEntryLike | undefined,
  ownId: string = DOUBAO_SEARCH_PROVIDER_ID,
): TakeoverDecision {
  if (!entry) return { kind: 'skip' }
  if (entry.user?.[SEARCH_PROVIDER_PATH] === ownId) return { kind: 'skip' }
  return { kind: 'takeover', restore: providerRestorePlan(entry, ownId) }
}

/** Decide whether a persisted restore marker may be applied right now. */
export function providerRestoreDecision(
  marker: RestorePlan | undefined,
  currentValue: string | undefined,
  ownId: string = DOUBAO_SEARCH_PROVIDER_ID,
): { kind: 'skip' } | { kind: 'apply'; plan: RestorePlan } {
  if (!marker || currentValue !== ownId) return { kind: 'skip' }
  return { kind: 'apply', plan: marker }
}
