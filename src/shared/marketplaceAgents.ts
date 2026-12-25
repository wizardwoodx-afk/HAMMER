/**
 * Ready-made agents marketplace contract.
 *
 * The catalog of pre-built agents (from the SelfImpulse role packs) surfaced
 * under Settings > Marketplace. The main process owns the catalog and the
 * install action; the renderer only reads this typed view.
 */
import type { EngineId } from './engines'

export const MARKETPLACE_AGENT_CHANNELS = {
  list: 'marketplace:agents:list',
  install: 'marketplace:agents:install',
} as const

export interface MarketplaceAgentView {
  id: string
  name: string
  title: string
  department: string
  description: string
  tags: string[]
  playbooks: number
  kpis: number
  installed: boolean
}

export interface MarketplaceAgentInstallResult {
  agentId: string
  /** True when the catalog entry was already installed and the existing agent was returned. */
  alreadyInstalled?: boolean
  /** The Engine the ready-made agent was hired on (fixed at creation). */
  engineId?: EngineId
}

/**
 * The marketplace's half of the preload bridge: one fixed method per channel,
 * never a caller that takes a channel name.
 */
export interface MarketplaceAgentsBridge {
  list(): Promise<MarketplaceAgentView[]>
  install(id: string): Promise<MarketplaceAgentInstallResult>
}
