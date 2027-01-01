/**
 * The agent core — public surface.
 *
 * The phase machine every turn runs through. It is first-party SelfImpulse
 * code, transport-agnostic: everything external (the model, the tools,
 * memory, skills, the event bus) is injected through `ImpulsePorts`, so the
 * same core runs in the Electron main process today and could run in a worker
 * tomorrow.
 *
 * The core is split by responsibility:
 *   loop.ts        the phase machine
 *   budget.ts      consume/refund iteration budget
 *   stopGates.ts   four gates that can hold an answer
 *   nudges.ts      the skill and memory nudges
 *   learning.ts    the skill contract and lifecycle transitions
 *   memory.ts      search, summarise, inject
 *   skills.ts      the skill bundle manager
 */
export { ImpulseAgent, isTransientProviderMessage } from "./loop";
export type { HandsOffTurnPolicy } from "./loop";
export { IterationBudget, normalizeBudgetWarningRatio } from "./budget";
export { evaluateStopGates, finalizeHeldAnswer } from "./stopGates";
export {
  SKILL_NUDGE,
  MEMORY_NUDGE,
  skillNudgeMessage,
  memoryNudgeMessage,
  shouldNudgeSkill,
  shouldNudgeMemory,
} from "./nudges";
export {
  SKILL_RULES,
  SKILL_BODY_SECTIONS,
  SKILL_AUTHOR,
  SKILL_VERSION,
  SKILL_NAME_MAX,
  SKILL_DESCRIPTION_MAX,
  CURATOR_DEFAULTS,
  validateSkill,
  buildSkillReviewPrompt,
  buildMemoryReviewPrompt,
  planSkillTransitions,
  transcriptExcerpt,
} from "./learning";
export { SkillManager } from "./skills";
export { MemoryManager } from "./memory";
export {
  DEFAULT_MOONWRIGHT_CONFIG,
  type ImpulseConfig,
  type ImpulsePorts,
  type LoopState,
  type ModelMessage,
  type ModelResponse,
  type PhaseAction,
  type PhaseResult,
  type SkillBundle,
  type MemoryRecord,
  type ToolSpec,
  type ToolCall,
  type ToolResult,
  type TurnResult,
} from "./types";
