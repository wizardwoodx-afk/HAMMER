import { resolveAgentName } from '@shared/identity'
import { store } from './store'

/**
 * The name the owner gave their agent.
 *
 * Every surface that speaks about the agent — ledger lines, channel fallbacks,
 * principal lists, receipts — must read the chosen name rather than a fixed
 * codename, so the resolution lives in exactly one place.
 */
export function agentLabel(): string {
  try {
    return resolveAgentName(store.getPublicSettings().agentName)
  } catch {
    return resolveAgentName()
  }
}
