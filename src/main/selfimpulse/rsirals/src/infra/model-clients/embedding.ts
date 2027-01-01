/**
 * Embedding clients: HTTP embedding (OpenAI /v1/embeddings and Mistral
 * /v1/embeddings wire formats) plus deterministic hashing embeddings for
 * offline tests. Adapters bind the L1 `EmbeddingProvider` port (Result-
 * returning) onto these clients.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Result } from '../../core/errors/result.js';
import { ModelClientError, StoreError } from '../../core/errors/index.js';
import { assertOk, fetchWithTimeout } from './http.js';
import type { BaseProviderClient } from './base.js';
import type { CostLedger } from './pricing.js';

export interface EmbeddingRequestResult {
  vectors: number[][];
  inputTokens: number;
  model: string;
}

/** HTTP embedding client for OpenAI-compatible /v1/embeddings endpoints. */
export class HttpEmbeddingClient {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKeyEnvVar: string;
  private readonly timeoutMs: number;
  private readonly ledger?: CostLedger;
  private readonly fetchFn: typeof fetch;
  readonly providerName: string;

  constructor(opts: {
    baseUrl?: string;
    model?: string;
    apiKeyEnvVar?: string;
    timeoutMs?: number;
    ledger?: CostLedger;
    fetchFn?: typeof fetch;
    provider?: 'openai' | 'mistral';
  }) {
    this.providerName = opts.provider ?? 'openai';
    this.baseUrl = opts.baseUrl ?? (this.providerName === 'mistral' ? 'https://api.mistral.ai/v1' : 'https://api.openai.com/v1');
    this.model = opts.model ?? (this.providerName === 'mistral' ? 'mistral-embed' : 'text-embedding-3-small');
    this.apiKeyEnvVar = opts.apiKeyEnvVar ?? 'RSIRALS_API_KEY';
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.ledger = opts.ledger;
    this.fetchFn = opts.fetchFn ?? fetch;

  }

  async embed(texts: string[], signal?: AbortSignal): Promise<EmbeddingRequestResult> {
    const key = process.env[this.apiKeyEnvVar];
    if (!key) {
      throw new ModelClientError(`missing API key: set ${this.apiKeyEnvVar}`, { retryable: false });
    }
    const res = await fetchWithTimeout({
      url: `${this.baseUrl}/embeddings`,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: this.model, input: texts }),
      timeoutMs: this.timeoutMs,
      signal,
      fetchFn: this.fetchFn,
    });
    await assertOk(res, `${this.providerName}-embeddings`);
    const data = (await res.json()) as {
      data: Array<{ embedding: number[]; index: number }>;
      usage?: { prompt_tokens?: number };
    };
    const vectors = [...data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    const inputTokens = data.usage?.prompt_tokens ?? 0;
    this.ledger?.record({
      clientId: 'embeddings',
      provider: this.providerName,
      model: this.model,
      usage: { inputTokens, outputTokens: 0, cacheReadTokens: 0 },
      purpose: 'embeddings',
    });
    return { vectors, inputTokens, model: this.model };
  }
}

/**
 * Deterministic feature-hashing embeddings (offline/tests): projects token
 * n-grams into a fixed-dim space via SHA-256 buckets, then L2-normalizes.
 * Not semantic, but stable, dependency-free, and adequate for exercising
 * cosine-based retrieval paths end to end.
 */
export class HashingEmbedder {
  private readonly dim: number;
  private readonly cache = new Map<string, number[]>();
  private cachePath: string | null = null;

  constructor(opts?: { dim?: number; cacheFile?: string }) {
    this.dim = opts?.dim ?? 256;
    if (opts?.cacheFile) {
      this.cachePath = opts.cacheFile;
      void fs.readFile(opts.cacheFile, 'utf8').then((text) => {
        try {
          const parsed = JSON.parse(text) as Record<string, number[]>;
          for (const [k, v] of Object.entries(parsed)) this.cache.set(k, v);
        } catch {
          /* fresh cache */
        }
      }).catch(() => undefined);
    }
  }

  /** Embed one text. */
  embedOne(text: string): number[] {
    const cached = this.cache.get(text);
    if (cached) return cached;
    const vec = new Array<number>(this.dim).fill(0);
    const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
    const grams: string[] = [...tokens];
    for (let i = 0; i + 1 < tokens.length; i++) grams.push(`${tokens[i]}_${tokens[i + 1]}`);
    for (const g of grams) {
      const h = createHash('sha256').update(g).digest();
      const idx = ((h[0]! << 8) | h[1]!) % this.dim;
      const sign = h[2]! % 2 === 0 ? 1 : -1;
      vec[idx]! += sign;
    }
    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
    const normalized = vec.map((v) => v / norm);
    this.cache.set(text, normalized);
    return normalized;
  }

  /** Embed a batch (order-preserving). */
  embed(texts: string[]): number[][] {
    return texts.map((t) => this.embedOne(t));
  }

  /** Persist the cache to disk when a cacheFile was configured. */
  async flush(): Promise<void> {
    if (!this.cachePath) return;
    const obj: Record<string, number[]> = {};
    for (const [k, v] of this.cache) obj[k] = v;
    await fs.writeFile(this.cachePath, JSON.stringify(obj), 'utf8').catch((e: NodeJS.ErrnoException) => {
      throw new StoreError('failed writing embedding cache', { cause: e.message });
    });
  }
}

/**
 * Bind an embedding-capable backend to the L1 `EmbeddingProvider` port
 * (Result-returning, never throws for provider errors).
 */
export function asL1EmbeddingProvider(
  backend: HttpEmbeddingClient | HashingEmbedder,
): (texts: string[], signal?: AbortSignal) => Promise<Result<number[][], unknown>> {
  return async (texts, signal) => {
    try {
      if (backend instanceof HashingEmbedder) {
        return { ok: true, value: backend.embed(texts) };
      }
      const r = await backend.embed(texts, signal);
      return { ok: true, value: r.vectors };
    } catch (e) {
      return { ok: false, error: e };
    }
  };
}

/** Bind a BaseProviderClient onto the L1 ModelClient port (Result-based). */
export function asL1ModelClient(
  client: BaseProviderClient | { complete: BaseProviderClient['complete'] },
): (
  request: { system?: string; messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; temperature?: number; maxTokens?: number },
  signal?: AbortSignal,
) => Promise<Result<{ text: string; tokensIn?: number; tokensOut?: number }, unknown>> {
  return async (request, signal) => {
    try {
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = request.messages;
      const all: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = request.system
        ? [{ role: 'system', content: request.system }, ...messages]
        : messages;
      const res = await client.complete(all as never, {
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        signal,
      });
      return {
        ok: true,
        value: { text: res.text, tokensIn: res.usage.inputTokens, tokensOut: res.usage.outputTokens },
      };
    } catch (e) {
      return { ok: false, error: e };
    }
  };
}
