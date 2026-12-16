/**
 * Mutable catalog holder + upstream-sync helpers.
 *
 * Keeps the small amount of state the adapter needs (current roster, origin,
 * usability) while all transformations stay pure in `catalog.ts`.
 */

import type { DoubaoModelInfo } from './types'
import {
  FALLBACK_DOUBAO_MODELS,
  unionWithBaseline,
  catalogFingerprint,
  fallbackModelsFor,
  withLiveMultipliers,
} from './catalog'

export type CatalogOrigin = 'fallback' | 'saved' | 'derived' | 'upstream'

/** Cache lifetimes for the upstream catalog read. */
export const CATALOG_SUCCESS_TTL_MS = 60_000
export const CATALOG_FAILURE_TTL_MS = 10 * 60 * 1000

interface CachedFetch {
  expiresAtMs: number
  value: DoubaoModelInfo[] | undefined
}

/**
 * Single-flight, TTL-cached upstream fetch. Concurrent callers share one
 * in-flight promise; a success is cached for 60s, a failure for 10m so a
 * failing upstream is never hammered by repeated refreshes.
 */
export class CatalogSingleFlight {
  private cache: CachedFetch | undefined
  private inFlight: Promise<DoubaoModelInfo[] | undefined> | undefined

  constructor(private readonly fetchImpl: () => Promise<DoubaoModelInfo[]>) {}

  /** Number of upstream calls actually issued (exposed for tests). */
  calls = 0

  get(nowMs: number = Date.now()): DoubaoModelInfo[] | undefined {
    if (this.cache === undefined) return undefined
    if (this.cache.expiresAtMs <= nowMs) {
      this.cache = undefined
      return undefined
    }
    return this.cache.value
  }

  /** Whether an unexpired cache entry exists (including a cached failure). */
  private hasFreshCache(nowMs: number): boolean {
    if (this.cache === undefined) return false
    if (this.cache.expiresAtMs <= nowMs) {
      this.cache = undefined
      return false
    }
    return true
  }

  async run(nowMs: number = Date.now()): Promise<DoubaoModelInfo[] | undefined> {
    if (this.hasFreshCache(nowMs)) return this.cache?.value
    if (this.inFlight !== undefined) return this.inFlight
    this.inFlight = (async () => {
      let value: DoubaoModelInfo[] | undefined
      let ttl: number
      try {
        this.calls += 1
        value = await this.fetchImpl()
        ttl = CATALOG_SUCCESS_TTL_MS
      } catch {
        value = undefined
        ttl = CATALOG_FAILURE_TTL_MS
      }
      this.cache = { expiresAtMs: nowMs + ttl, value }
      return value
    })().finally(() => { this.inFlight = undefined })
    return this.inFlight
  }

  invalidate(): void {
    this.cache = undefined
    // An in-flight read is intentionally left alone: its callers still get a
    // result and the next run() after it settles starts a fresh fetch.
  }
}

export class DoubaoCatalog {
  private models: DoubaoModelInfo[]
  private currentOrigin: CatalogOrigin
  private degradation: string | undefined
  private usableFlag = false

  constructor(initial?: DoubaoModelInfo[], origin: CatalogOrigin = 'fallback') {
    this.models = initial ? initial.map((model) => ({ ...model })) : fallbackModelsFor()
    this.currentOrigin = initial ? origin : 'fallback'
  }

  /** The roster currently served. */
  current(): DoubaoModelInfo[] {
    return this.models
  }

  get origin(): CatalogOrigin {
    return this.currentOrigin
  }

  get degraded(): string | undefined {
    return this.degradation
  }

  /** Whether any live account has made this catalog usable. */
  setUsable(hasAccount: boolean): void {
    this.usableFlag = Boolean(hasAccount)
  }

  get usable(): boolean {
    return this.usableFlag
  }

  /** Whether a fresh upstream (not fallback/saved) roster has been loaded. */
  hasLiveRoster(): boolean {
    return this.currentOrigin === 'upstream' || this.currentOrigin === 'derived'
  }

  /** Replace the roster. `degraded` records why an upstream read fell back. */
  set(models: DoubaoModelInfo[], origin: CatalogOrigin, degraded?: string): void {
    this.models = models.map((model) => ({ ...model }))
    this.currentOrigin = origin
    this.degradation = degraded
  }

  /** Refresh only the price fields of existing rows (no add/remove). */
  applyLiveMultipliers(live: DoubaoModelInfo[]): boolean {
    const next = withLiveMultipliers(this.models, live)
    if (next === this.models) return false
    this.models = next
    return true
  }

  /** Whether the saved roster is byte-identical to the static fallback. */
  isFallbackSnapshot(saved: DoubaoModelInfo[] = this.models): boolean {
    if (saved.length !== FALLBACK_DOUBAO_MODELS.length) return false
    return catalogFingerprint(saved) === catalogFingerprint(FALLBACK_DOUBAO_MODELS)
  }

  /**
   * Additive live-roster update: live wins, baseline models are never dropped.
   * Used by the SSR `/chat` menu path where a sparse menu must not shrink the
   * served catalog.
   */
  unionBaseline(live: DoubaoModelInfo[], origin: CatalogOrigin = 'upstream'): void {
    this.set(unionWithBaseline(live, this.models), origin)
  }
}
