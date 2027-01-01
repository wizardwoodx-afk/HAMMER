/**
 * LLM-provider catalog, sourced from models.dev.
 *
 * `catalog.generated.json` is a slimmed snapshot of https://models.dev/api.json:
 * every provider with its base URL (`api`), env key names, SDK hint and docs
 * link, plus each model's name, context/output limits, modalities and
 * capability flags. Regenerate it by fetching api.json and keeping only those
 * fields (the snapshot's `_meta` records source, fetch time and counts).
 *
 * Nothing here is typed by hand: ids, URLs and numbers all come from the
 * snapshot, so a provider cannot be listed without existing upstream.
 */

import snapshot from './catalog.generated.json'

export interface CatalogModel {
  name: string
  reasoning?: boolean
  tool_call?: boolean
  attachment?: boolean
  context?: number
  output?: number
  modalities?: { input: string[]; output: string[] }
  released?: string
}

export interface CatalogProvider {
  name: string
  /** base URL of the provider's API, when models.dev lists one */
  api?: string
  /** environment variable names that carry the key */
  env?: string[]
  doc?: string
  /** upstream SDK hint, e.g. "@ai-sdk/openai-compatible" */
  npm?: string
  models: Record<string, CatalogModel>
}

export interface CatalogMeta {
  source: string
  fetched_at: string
  provider_count: number
  model_count: number
}

const data = snapshot as unknown as { _meta: CatalogMeta; providers: Record<string, CatalogProvider> }

export const CATALOG_META: CatalogMeta = data._meta
export const CATALOG: Record<string, CatalogProvider> = data.providers

export const CATALOG_SOURCE_URL = CATALOG_META.source

/** Every provider id, in the snapshot's order. */
export const PROVIDER_IDS: readonly string[] = Object.keys(CATALOG)

/** Display names keyed by provider id, for every provider in the catalog. */
export const PROVIDER_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(CATALOG).map(([id, provider]) => [id, provider.name]),
)

export function catalogProvider(id: string): CatalogProvider | undefined {
  return CATALOG[id]
}

export function catalogModel(providerId: string, modelId: string): CatalogModel | undefined {
  return CATALOG[providerId]?.models[modelId]
}

/** The provider's API base URL, when models.dev lists one. */
export function providerBaseUrl(id: string): string | undefined {
  return CATALOG[id]?.api
}

export function providerModelIds(id: string): string[] {
  return Object.keys(CATALOG[id]?.models ?? {})
}

export function providerModelCount(id: string): number {
  return providerModelIds(id).length
}

/**
 * The API shape our provider record should use for a catalog provider, from
 * its upstream SDK hint: Anthropic's SDK speaks the anthropic shape, OpenAI's
 * speaks openai, everything else (including openai-compatible) is compatible.
 */
export function providerKind(id: string): 'anthropic' | 'openai' | 'compatible' {
  const npm = CATALOG[id]?.npm ?? ''
  if (npm === '@ai-sdk/anthropic') return 'anthropic'
  if (npm === '@ai-sdk/openai') return 'openai'
  return 'compatible'
}

/**
 * Case-insensitive search over provider id, name and model ids/names.
 * Returns provider ids ranked by where the query matched.
 */
export function searchProviders(query: string, limit = 50): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return PROVIDER_IDS.slice(0, limit)
  const scored: { id: string; score: number }[] = []
  for (const [id, provider] of Object.entries(CATALOG)) {
    let score = 0
    if (id.toLowerCase() === q) score = 100
    else if (provider.name.toLowerCase() === q) score = 90
    else if (provider.name.toLowerCase().startsWith(q)) score = 70
    else if (id.toLowerCase().startsWith(q)) score = 60
    else if (provider.name.toLowerCase().includes(q)) score = 40
    else if (id.toLowerCase().includes(q)) score = 30
    else if (Object.keys(provider.models).some((m) => m.toLowerCase().includes(q))) score = 10
    if (score > 0) scored.push({ id, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((row) => row.id)
}

export type LlmProviderAuthRequirement =
  | { kind: 'all'; env: string[] }
  | { kind: 'any'; env: string[] }

/**
 * The "is this provider connected" predicate: does the project's secret-name
 * set satisfy the provider's env requirement? A provider with no env vars
 * (local servers) is keyless and always satisfied.
 */
export function isProviderAuthSatisfied(
  env: string[] | undefined,
  has: (envVar: string) => boolean,
): boolean {
  if (!env || env.length === 0) return true
  return env.some(has)
}
