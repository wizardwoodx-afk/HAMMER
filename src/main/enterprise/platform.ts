/**
 * SelfImpulse Enterprise Agents Platform — the main-process surface.
 *
 * The full platform (orchestrator + governed sub-agent spawning, security
 * core, MCP/A2A protocols, proactive mode, HITL, sandboxes, observability,
 * 42 enterprise connectors) lives in this directory. This barrel is the one
 * entry point the rest of main imports from; it re-exports the platform's
 * public API exactly as its own index declares it.
 */
export * from './index'
