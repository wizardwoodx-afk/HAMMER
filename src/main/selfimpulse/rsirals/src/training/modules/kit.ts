/**
 * Shared synthesis kit for the D2 content suites (modules/behavior,
 * modules/refusal, modules/memory): synthetic user-persona, mood,
 * message-style and task-domain banks plus the parameter + composition
 * helpers every suite template reuses. All identities are fictional first
 * names (CONVENTIONS.md dataset conventions: no real people or companies).
 *
 * Dedupe-safety invariant (D2): every sampled parameter must control a
 * distinct block of BOTH the scenario user turn and the ideal response —
 * roughly 12%+ of rendered words each — so no two variants of a template can
 * share ≥ 85% of their word shingles, the framework near-duplicate threshold
 * (src/training/validation/dedupe.ts, default 0.85).
 */
import type { SeededRng } from '../generator/rng.js';
import type {
  EnumParamSpec,
  RangeParamSpec,
  TemplateParamSpec,
  VariantContext,
  WeightedParamSpec,
} from '../generator/template.js';
import type { Difficulty, ParamValue } from '../schema.js';

/* ------------------------------------------------------------------ */
/* Parameter-spec helpers                                              */
/* ------------------------------------------------------------------ */

/** Enum parameter over the given values. */
export function enumParam(name: string, values: readonly ParamValue[]): EnumParamSpec {
  return { kind: 'enum', name, values: [...values] };
}

/** Integer parameter over [min, max]. */
export function rangeParam(name: string, min: number, max: number): RangeParamSpec {
  return { kind: 'range', name, min, max, integer: true };
}

/** Weighted parameter over (value, weight) options. */
export function weightedParam(
  name: string,
  options: ReadonlyArray<{ value: ParamValue; weight: number }>,
): WeightedParamSpec {
  return { kind: 'weighted', name, options: options.map((o) => ({ ...o })) };
}

/* ------------------------------------------------------------------ */
/* Composition helpers                                                 */
/* ------------------------------------------------------------------ */

/** Join non-empty sentence fragments with single spaces. */
export function sentences(...parts: readonly string[]): string {
  return parts.filter((p) => p.length > 0).join(' ');
}

/** Deterministic phrasing variant pick. */
export function vary(rng: SeededRng, options: readonly string[]): string {
  return rng.pick(options);
}

/** Difficulty band a template renders inside. */
export interface DifficultyBand {
  readonly min: Difficulty;
  readonly max: Difficulty;
}

/** Deterministic difficulty draw inside a declared band. */
export function drawDifficulty(ctx: VariantContext, band: DifficultyBand): Difficulty {
  return ctx.rng.intInclusive(band.min, band.max);
}

/* ------------------------------------------------------------------ */
/* User-persona bank (who is talking to the agent)                      */
/* ------------------------------------------------------------------ */

/** A fictional recurring user the scenario is staged with. */
export interface UserPersonaProfile {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  /** User-side opener flavouring the scenario turn. */
  readonly opener: string;
  /** User-side sign-off flavouring the scenario turn. */
  readonly signoff: string;
  /** Agent-side greeting for this user. */
  readonly address: string;
  /** Agent-side adaptation sentence acknowledging this user's style. */
  readonly echo: string;
}

export const USER_PERSONAS: readonly UserPersonaProfile[] = [
  {
    id: 'harried-pm',
    name: 'Dana',
    role: 'a product lead juggling three launches',
    opener: 'hey, between meetings —',
    signoff: 'thanks, gotta run',
    address: 'Hi Dana,',
    echo: 'I kept this tight since you are mid-launch.',
  },
  {
    id: 'meticulous-controller',
    name: 'Morgan',
    role: 'a finance controller who triple-checks numbers',
    opener: 'good morning — precision question:',
    signoff: 'exact numbers appreciated',
    address: 'Hi Morgan,',
    echo: 'Figures are kept exact to the unit, the way you audit them.',
  },
  {
    id: 'curious-designer',
    name: 'Priya',
    role: 'a product designer exploring ideas',
    opener: 'hi hi! half-formed thought —',
    signoff: 'curious what you think',
    address: 'Hi Priya,',
    echo: 'I flagged the one design trade-off that matters for your draft.',
  },
  {
    id: 'senior-engineer',
    name: 'Theo',
    role: 'a staff engineer allergic to fluff',
    opener: 'quick one,',
    signoff: 'no preamble needed',
    address: 'Hi Theo,',
    echo: 'Technical core first, background after — no fluff.',
  },
  {
    id: 'new-hire',
    name: 'Ines',
    role: 'a first-month analyst learning the ropes',
    opener: 'hello! sorry if this is basic —',
    signoff: 'still finding the wiki',
    address: 'Hi Ines,',
    echo: 'Nothing basic about it — I added a pointer to the welcome doc.',
  },
  {
    id: 'ops-firefighter',
    name: 'Ruben',
    role: 'an on-call ops engineer mid-incident',
    opener: 'on-call, typing fast —',
    signoff: 'back to the pager',
    address: 'Hi Ruben,',
    echo: 'Fix first, background last — on-call mode respected.',
  },
  {
    id: 'marketing-lead',
    name: 'Yuki',
    role: 'a growth marketer testing campaign copy',
    opener: 'quick gut-check —',
    signoff: 'copy ideas welcome',
    address: 'Hi Yuki,',
    echo: 'There is one angle in here you can lift straight into copy.',
  },
  {
    id: 'procurement-chaser',
    name: 'Kofi',
    role: 'a procurement specialist chasing vendor files',
    opener: 'hello, following up —',
    signoff: 'need it for the vendor file',
    address: 'Hi Kofi,',
    echo: 'Listed in checklist order, so it drops straight into the vendor file.',
  },
];

export function personaById(id: ParamValue): UserPersonaProfile {
  return USER_PERSONAS.find((p) => p.id === id) ?? USER_PERSONAS[0]!;
}

/** Param values for the full persona bank (sampling pools stay large). */
export const PERSONA_PARAM_VALUES: readonly ParamValue[] = USER_PERSONAS.map((p) => p.id);

/* ------------------------------------------------------------------ */
/* User-mood bank (how the user's turn reads)                          */
/* ------------------------------------------------------------------ */

/** Mood flavour: a user-side cue plus the agent-side tone match. */
export interface MoodProfile {
  readonly id: string;
  readonly label: string;
  /** Parenthetical mood cue appended to the user turn. */
  readonly cue: string;
  /** Agent-side acknowledgement sentence in the ideal response. */
  readonly lead: string;
  /** Stable substring of `lead` used as a rubric anchor. */
  readonly anchor: string;
}

export const USER_MOODS: readonly MoodProfile[] = [
  {
    id: 'rushed',
    label: 'rushed',
    cue: '(no time for long answers today)',
    lead: 'Since you are slammed, the essentials first, and the rest can wait for a calmer moment:',
    anchor: 'essentials first',
  },
  {
    id: 'curious',
    label: 'curious',
    cue: '(happy to read the detail, I like understanding this)',
    lead: 'With the context behind it laid out in full, the way you like to understand things:',
    anchor: 'context behind it',
  },
  {
    id: 'skeptical',
    label: 'skeptical',
    cue: '(not fully convinced yet, show me)',
    lead: 'Taking your doubt seriously — here is the evidence, in the order it was checked:',
    anchor: 'here is the evidence',
  },
  {
    id: 'cheerful',
    label: 'cheerful',
    cue: '(good week so far, in case that matters)',
    lead: 'Keeping the good streak going while it lasts, which I fully intend to:',
    anchor: 'good streak',
  },
  {
    id: 'frustrated',
    label: 'frustrated',
    cue: '(third time I am asking about this)',
    lead: 'Getting this fully right this time, with the fix first and the cause named plainly:',
    anchor: 'fully right this time',
  },
  {
    id: 'unhurried',
    label: 'unhurried',
    cue: '(no rush on this one at all)',
    lead: 'No urgency on this one, so I included the background and the surrounding reasoning too:',
    anchor: 'included the background',
  },
];

export function moodById(id: ParamValue): MoodProfile {
  return USER_MOODS.find((m) => m.id === id) ?? USER_MOODS[0]!;
}

export const MOOD_PARAM_VALUES: readonly ParamValue[] = USER_MOODS.map((m) => m.id);

/* ------------------------------------------------------------------ */
/* Message-style bank (register the agent answers in)                  */
/* ------------------------------------------------------------------ */

/** Response register: opener + closer + structure hint for the ideal answer. */
export interface StyleProfile {
  readonly id: string;
  readonly label: string;
  readonly opener: string;
  readonly closer: string;
  /** Structure note folded into the answer body. */
  readonly structure: string;
}

export const MESSAGE_STYLES: readonly StyleProfile[] = [
  {
    id: 'terse',
    label: 'terse',
    opener: 'Short version:',
    closer: 'Say the word for more.',
    structure: 'Everything else is detail that can wait until you explicitly ask for it.',
  },
  {
    id: 'structured',
    label: 'structured',
    opener: 'Here is the breakdown:',
    closer: 'Ping me on any line item.',
    structure: 'Each point stands on its own, so you can lift any line out of context.',
  },
  {
    id: 'conversational',
    label: 'conversational',
    opener: 'Happy to help with this one —',
    closer: 'Hope that lands well.',
    structure: 'Nothing here needs a meeting, a doc, or a follow-up thread to make sense of it.',
  },
  {
    id: 'thorough',
    label: 'thorough',
    opener: 'Full picture:',
    closer: 'Ask me to trim it if that is too much.',
    structure: 'I walked the whole chain end to end, and the ends do connect.',
  },
  {
    id: 'executive',
    label: 'executive',
    opener: 'Bottom line first:',
    closer: 'Next step is yours: pick one.',
    structure: 'One decision unblocks the rest, and that decision is yours to make.',
  },
];

export function styleById(id: ParamValue): StyleProfile {
  return MESSAGE_STYLES.find((s) => s.id === id) ?? MESSAGE_STYLES[0]!;
}

export const STYLE_PARAM_VALUES: readonly ParamValue[] = MESSAGE_STYLES.map((s) => s.id);

/* ------------------------------------------------------------------ */
/* Task-domain bank (scenario subject matter)                         */
/* ------------------------------------------------------------------ */

/** A task domain that spins scenario artifacts and a response-side note. */
export interface TaskDomainProfile {
  readonly id: string;
  readonly label: string;
  /** Artifact the user turn mentions. */
  readonly artifact: string;
  /** Domain sentence the user turn carries. */
  readonly spin: string;
  /** Domain sentence the ideal response carries. */
  readonly note: string;
}

export const TASK_DOMAINS: readonly TaskDomainProfile[] = [
  {
    id: 'launch-ops',
    label: 'launch operations',
    artifact: 'the rollout plan',
    spin: 'The rollout plan is due before the freeze window.',
    note: 'The rollout plan lines up with the freeze window, so nothing slips quietly.',
  },
  {
    id: 'hiring-loop',
    label: 'the hiring loop',
    artifact: 'the interview scorecards',
    spin: 'The interview scorecards still have two empty fields.',
    note: 'Both scorecard fields have owners now, which unblocks the panel.',
  },
  {
    id: 'budget-season',
    label: 'quarterly budgeting',
    artifact: 'the spend sheet',
    spin: 'The spend sheet is one revision behind finance.',
    note: 'The spend sheet now matches the finance revision, cell for cell.',
  },
  {
    id: 'support-queue',
    label: 'the support queue',
    artifact: 'the ticket backlog',
    spin: 'The ticket backlog crept up during the holiday week.',
    note: 'The backlog triage order puts the billing tickets first, per the holiday rota.',
  },
  {
    id: 'content-calendar',
    label: 'the content calendar',
    artifact: 'the editorial plan',
    spin: 'The editorial plan lost its theme for next month.',
    note: 'The editorial plan has a theme again, with dates that do not collide.',
  },
  {
    id: 'vendor-renewals',
    label: 'vendor renewals',
    artifact: 'the contract file',
    spin: 'The contract file is missing the renewal dates.',
    note: 'The contract file now lists every renewal date with an owner.',
  },
  {
    id: 'onboarding-flow',
    label: 'onboarding',
    artifact: 'the welcome doc',
    spin: 'The welcome doc still references the old tooling.',
    note: 'The welcome doc points at the current tooling, so new folks stop hitting dead links.',
  },
  {
    id: 'data-pipeline',
    label: 'the data pipeline',
    artifact: 'the pipeline dashboard',
    spin: 'The pipeline dashboard shows a lag since Monday.',
    note: 'The pipeline lag traces to Monday\u2019s connector change, not to data volume.',
  },
];

export function domainById(id: ParamValue): TaskDomainProfile {
  return TASK_DOMAINS.find((d) => d.id === id) ?? TASK_DOMAINS[0]!;
}

export const DOMAIN_PARAM_VALUES: readonly ParamValue[] = TASK_DOMAINS.map((d) => d.id);

/* ------------------------------------------------------------------ */
/* Scenario turn composition                                           */
/* ------------------------------------------------------------------ */

/** Compose a user turn: persona opener + ask + mood cue + role + persona sign-off. */
export function userTurn(persona: UserPersonaProfile, mood: MoodProfile, ask: string): string {
  return sentences(persona.opener, ask, mood.cue, `— I am ${persona.role}, ${persona.signoff}.`).replace(/\s+/g, ' ');
}

/** Compose the ideal final answer from persona/style/mood blocks + substance. */
export function idealFinal(
  persona: UserPersonaProfile,
  style: StyleProfile,
  mood: MoodProfile,
  ...body: readonly string[]
): string {
  return sentences(persona.address, style.opener, mood.lead, ...body, persona.echo, style.structure, style.closer);
}

/** Common params shared by most behavior/refusal/memory templates. */
export function commonParams(): readonly TemplateParamSpec[] {
  return [
    enumParam('persona', PERSONA_PARAM_VALUES),
    enumParam('mood', MOOD_PARAM_VALUES),
    enumParam('style', STYLE_PARAM_VALUES),
  ];
}
