/**
 * Public barrel for the Proactive Mode & Event-Based Sub-Agent Spawning Engine.
 */
export * from './types'
export { EventBus, isEventSeverity, isSwarmEventType } from './eventBus'
export {
  BUILT_IN_RULES,
  RuleEngine,
  createDefaultRules,
  renderRuleInstruction,
  serializeRule,
  type RuleEngineOptions
} from './ruleEngine'
export { SubagentSpawner } from './spawner'
export {
  ProactiveEventSwarm,
  configureEventSwarm,
  createEventSwarm,
  getEventSwarm,
  resetEventSwarm
} from './proactiveEngine'
