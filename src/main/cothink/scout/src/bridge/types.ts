/**
 * ScoutBridge — the seam between the engine and the live web.
 *
 * The host (app server) implements this with a real search backend. The
 * engine plans, paces, dedupes, and verifies; the bridge only fetches.
 */
export interface ScoutBridge {
  /** Run one web search. Returns ranked results. */
  search(query: ScoutQuery): Promise<ScoutSearchResponse>;
  /** Optional: fetch a page's readable text for extraction. */
  fetch?(url: string): Promise<ScoutFetchResponse>;
  /** Health ping the host can answer cheaply. */
  ping?(): Promise<ScoutPingResponse>;
}

/** One planned query. */
export interface ScoutQuery {
  readonly id: string;
  readonly text: string;
  readonly facet: string;
  readonly recencyScope: 'any' | 'day' | 'week' | 'month' | 'year';
  readonly sourceClass: 'any' | 'primary' | 'official' | 'press' | 'community';
  readonly maxResults: number;
}

/** One returned result. */
export interface ScoutResult {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly publishedAt: number | null;
  readonly host: string;
}

export interface ScoutSearchResponse {
  readonly queryId: string;
  readonly results: readonly ScoutResult[];
  readonly at: number;
}

export interface ScoutFetchResponse {
  readonly url: string;
  readonly text: string;
  readonly at: number;
  readonly ok: boolean;
}

export interface ScoutPingResponse {
  readonly ok: boolean;
  readonly at: number;
}
