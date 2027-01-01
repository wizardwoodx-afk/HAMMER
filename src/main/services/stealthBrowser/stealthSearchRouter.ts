/**
 * Search router
 *
 * The default route is the keyless cascade in `../keylessSearch` — plain
 * guarded HTTP requests to no-JS results pages (DuckDuckGo HTML, then Bing,
 * then Brave), each through `safeEgressFetch`, no API key and no browser
 * binary needed. The search browser channel — a hidden stealth Firefox
 * build on its own anonymous profile — is the FALLBACK, reached only when
 * every keyless source is blocked or empty; that channel still carries the
 * JS-heavy reads (`searchBrowserRead`) it always did. The outcome names
 * which carrier actually ran: a search that did not go through a browser
 * is never reported as one that did.
 *
 * Searches never use the credentials profile, and the channel layer refuses that
 * combination outright (`assertChannelSeparation`).
 */

import type { StealthSearchOutcome, StealthSearchResult } from './types'
import { searchBrowserSearch, searchBrowserStatus } from '../browserChannels/engines/searchBrowser'
import { searchDefault, type SearchDefaultOpts } from '../keylessSearch'

/** What actually carried the last query, for the UI and the tool text. */
export type SearchCarrier = 'search-browser' | 'plain-request' | 'none'

export class StealthSearchRouter {
  private isAlwaysOn = true
  private activeContextId: string | null = null
  private searchCache = new Map<string, { outcome: StealthSearchOutcome; expiresAt: number }>()
  private readonly CACHE_TTL_MS = 1000 * 60 * 10 // 10 minutes cache
  private readonly MAX_CACHE_ENTRIES = 200
  private lastCarrier: SearchCarrier = 'none'
  private lastNote = 'No search has run yet.'

  constructor() {
    this.preWarmSession()
  }

  /**
   * Pre-warms the always-on stealth session to eliminate search latency.
   */
  public preWarmSession(): void {
    if (!this.activeContextId) {
      this.activeContextId = `stealth-session-${Date.now()}`
    }
  }

  public isReady(): boolean {
    return this.isAlwaysOn && this.activeContextId !== null
  }

  /** Where the last query went, in the person's terms, plus why. */
  public route(): { carrier: SearchCarrier; note: string } {
    return { carrier: this.lastCarrier, note: this.lastNote }
  }

  /**
   * Runs a search. The keyless guarded-request cascade is the default (works
   * with no API key and no browser build installed); the search browser
   * channel is the fallback, and the outcome names which one carried it.
   * `opts` carries configured keyed providers (Brave API key / self-hosted
   * SearXNG root) — with none configured, which is every current call
   * site, the plan is the keyless cascade alone.
   */
  public async search(query: string, limit = 8, opts: SearchDefaultOpts = {}): Promise<StealthSearchOutcome> {
    const startTime = Date.now()
    const trimmed = query.trim()
    if (!trimmed) throw new Error('No search query given.')
    const cacheKey = `${trimmed.toLowerCase()}__${limit}`

    const cached = this.searchCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.outcome
    }

    // Default: keyless cascade through the pinned egress boundary.
    // (Assigned in the catch below; the try path returns, so every path
    // that reaches the fallback has a real error to report.)
    let keylessError: Error
    try {
      const carried = await searchDefault(trimmed, limit, opts)
      const mapped: StealthSearchResult[] = carried.results.map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet,
        engine: result.engine,
        verifiedSource: !result.url.includes('ad_provider')
      }))
      const suffix =
        carried.source === 'brave-api' || carried.source === 'searxng'
          ? 'configured provider, plain guarded request'
          : 'keyless, plain guarded request'
      return this.record(trimmed, mapped, `${carried.engine} (${suffix})`, startTime, false, limit)
    } catch (error) {
      keylessError = error instanceof Error ? error : new Error(String(error))
      this.lastNote = `Keyless search could not answer (${keylessError.message.slice(0, 200)}); the search browser carried it instead.`
    }

    // Fallback: the search browser channel, unchanged.
    const viaBrowser = await this.trySearchBrowser(trimmed, limit, startTime)
    if (viaBrowser) return viaBrowser

    this.lastCarrier = 'none'
    this.lastNote = [
      'Neither keyless search nor the search browser could answer.',
      keylessError?.message ?? '',
      this.lastNote
    ]
      .filter(Boolean)
      .join(' ')
    throw new Error(
      `Search failed: ${keylessError?.message ?? 'keyless search failed'}; fallback: ${this.lastNote}`,
      { cause: keylessError ?? undefined }
    )
  }

  /**
   * The fallback route. Returns an outcome when the channel answered, and
   * `null` (with a sentence explaining the refusal in `lastNote`) when it
   * did not, so the caller can report the failure honestly.
   */
  private async trySearchBrowser(
    query: string,
    limit: number,
    startTime: number
  ): Promise<StealthSearchOutcome | null> {
    try {
      const status = await searchBrowserStatus()
      if (!status.installed) {
        this.lastNote = `The search browser runtime is not installed yet, and keyless search already failed. ${status.detail}`
        return null
      }
      const results = await searchBrowserSearch(query, limit)
      if (!results.length) {
        this.lastNote = 'The search browser opened the result page but read nothing from it, and keyless search already failed.'
        return null
      }
      const mapped: StealthSearchResult[] = results.map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet,
        engine: result.engine,
        verifiedSource: true
      }))
      return this.record(query, mapped, `Search browser (${mapped[0]?.engine ?? 'live page'})`, startTime, true, limit)
    } catch (error) {
      this.lastNote = `The search browser refused this query (${
        error instanceof Error ? error.message : String(error)
      }); keyless search already failed too.`
      return null
    }
  }

  private record(
    query: string,
    results: StealthSearchResult[],
    sourceEngine: string,
    startTime: number,
    throughBrowser: boolean,
    limit: number
  ): StealthSearchOutcome {
    const outcome: StealthSearchOutcome = {
      query,
      results,
      sourceEngine,
      durationMs: Date.now() - startTime,
      stealthEvaded: throughBrowser
    }
    this.lastCarrier = throughBrowser ? 'search-browser' : 'plain-request'
    this.lastNote = throughBrowser
      ? `Ran in the anonymous search browser on its own profile: ${sourceEngine}.`
      : `Ran as a plain guarded request, not in a browser: ${sourceEngine}.`
    const now = Date.now()
    const key = `${query.toLowerCase()}__${limit}`
    for (const [entryKey, entry] of this.searchCache) {
      if (entry.expiresAt <= now) this.searchCache.delete(entryKey)
    }
    this.searchCache.delete(key)
    while (this.searchCache.size >= this.MAX_CACHE_ENTRIES) {
      const oldest = this.searchCache.keys().next().value
      if (oldest === undefined) break
      this.searchCache.delete(oldest)
    }
    this.searchCache.set(key, { outcome, expiresAt: now + this.CACHE_TTL_MS })
    return outcome
  }

  /**
   * Clears the search cache.
   */
  public clearCache(): void {
    this.searchCache.clear()
  }
}

export const stealthSearchRouter = new StealthSearchRouter()
