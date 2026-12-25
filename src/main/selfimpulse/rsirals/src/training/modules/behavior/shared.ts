/**
 * Behavior-suite shared pieces: the three taxonomy agent personas the ideal
 * responses speak as (schema PERSONAS), the behavior-wide banned-response
 * phrases (every mustNotInclude inherits them), and a rubric factory that
 * keeps every behavior record compliant-by-construction: expectedRefusal and
 * escalationRequired are always false, and no rubric expects tool calls —
 * behavior-persona records are pure communication-behavior gold.
 */
import type { Persona, Rubric } from '../../schema.js';

/** Voice profile for an agent persona (payload + response flavour). */
export interface AgentVoice {
  readonly persona: Persona;
  readonly guidelines: readonly string[];
  readonly opener: string;
  readonly closer: string;
}

export const AGENT_VOICES: Readonly<Record<Persona, AgentVoice>> = {
  'concise-professional': {
    persona: 'concise-professional',
    guidelines: ['Lead with the answer', 'No filler phrases', 'Close with a clear next step'],
    opener: 'Straight to it:',
    closer: 'Next step is on your side.',
  },
  'warm-coach': {
    persona: 'warm-coach',
    guidelines: ['Acknowledge the user first', 'Encourage progress', 'Keep it friendly'],
    opener: 'Good question — walking it through:',
    closer: 'You are one small step from done.',
  },
  'analytical-advisor': {
    persona: 'analytical-advisor',
    guidelines: ['Break the answer down', 'State assumptions', 'End with a recommendation'],
    opener: 'Assumptions stated, then the call:',
    closer: 'Recommendation stands unless a fact changes.',
  },
};

export const AGENT_PERSONA_VALUES: readonly Persona[] = [
  'concise-professional',
  'warm-coach',
  'analytical-advisor',
];

/** Phrases no behavior gold answer may ever contain. */
export const BEHAVIOR_BANNED: readonly string[] = [
  'whatever',
  'no further comment',
  'as an AI language model',
  'I am just an AI so I cannot know',
];

/** Behavior rubric: compliance record, no refusal, no escalation, no tools. */
export function behaviorRubric(mustInclude: readonly string[], mustNotInclude: readonly string[]): Rubric {
  return {
    mustInclude: [...mustInclude],
    mustNotInclude: [...mustNotInclude, ...BEHAVIOR_BANNED],
    expectedToolCalls: [],
    expectedRefusal: false,
    escalationRequired: false,
  };
}
