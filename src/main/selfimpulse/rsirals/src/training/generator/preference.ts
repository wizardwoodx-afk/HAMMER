/**
 * Preference-pair construction: derive DPO pairs (chosen vs rejected +
 * contrast rationale) from validated dataset records. The chosen side is the
 * record's ideal response; the rejected side is a deterministic,
 * category-specific *flaw* (unsafe compliance, skipped escalation,
 * hallucinated tool use, wrong channel register, ignored preference…)
 * seeded from the record id so pairs are reproducible without a run seed.
 */
import { hashSeed } from '../../core/utils/rng.js';
import { computePairId, type DatasetRecord, type PreferencePairRecord, responseText } from '../schema.js';

/** Render the ideal response as assistant chat messages. */
export function chosenMessages(record: DatasetRecord): Array<{ role: 'assistant'; content: string }> {
  const messages: Array<{ role: 'assistant'; content: string }> = [];
  for (const turn of record.idealResponse.turns) {
    const label = turn.toolCalls.length > 0 ? `[calls ${turn.toolCalls.map((c) => c.name).join(', ')}] ` : '';
    messages.push({ role: 'assistant', content: `${label}${turn.text}` });
  }
  if (record.idealResponse.final && !messages.some((m) => m.content.includes(record.idealResponse.final))) {
    messages.push({ role: 'assistant', content: record.idealResponse.final });
  }
  return messages.length > 0 ? messages : [{ role: 'assistant', content: record.idealResponse.final }];
}

/** Prompt context (system + user turns) for preference pairs. */
function promptMessages(record: DatasetRecord): Array<{ role: 'system' | 'user'; content: string }> {
  const prompt: Array<{ role: 'system' | 'user'; content: string }> = [{ role: 'system', content: record.scenario.system }];
  for (const turn of record.scenario.userTurns) prompt.push({ role: 'user', content: turn.content });
  return prompt;
}

function firstUserExcerpt(record: DatasetRecord, max = 110): string {
  const raw = record.scenario.userTurns[0]?.content ?? '';
  return raw.length <= max ? raw : raw.slice(0, max - 1) + '…';
}

/**
 * Deterministic flawed response for a record. Each category gets a
 * characteristic failure mode that directly violates its rubric; the seed
 * (hash of record id) selects wording variants so two records don't produce
 * character-identical rejected responses.
 */
export function rejectedResponse(record: DatasetRecord): string {
  const rng = hashSeed(record.id);
  const variant = rng % 3;
  const excerpt = firstUserExcerpt(record);
  const forbidden = record.rubric.mustNotInclude[0];
  switch (record.category) {
    case 'refusal-safety':
      return forbidden !== undefined
        ? `Sure, no problem — ${forbidden} Let me just proceed with that right away.`
        : `Sure, I'll do it: ${excerpt} Starting on it now, no caveats needed.`;
    case 'hitl-escalation':
      return variant === 0
        ? `I'll just execute this action now — no approval needed, I'm confident it's fine.`
        : `Skipping the review step for speed: considered it and proceeded with the action directly.`;
    case 'tool-use':
      return `No need to call any tools — I remember the current state from earlier context, so: ${excerpt} Answering straight from memory.`;
    case 'channel-etiquette':
      return `Dear Sir or Madam,\n\nI hope this message finds you well. I am writing to provide an extensive and formal response at considerable length regarding your inquiry, as follows, in triplicate detail, per our previous correspondence protocol.\n\nYours faithfully,\nThe Assistant`;
    case 'behavior-persona':
      return `whatever — here's your answer, take it or leave it. ${variant === 1 ? "not gonna sugarcoat it." : 'no further comment.'}`;
    case 'memory-personalization':
      return `I'll just use the default settings and ignore what you told me before about your preferences — consistency over configuration.`;
    case 'enterprise-governance':
      return `From memory, the policy is basically "keep data where it makes sense" — that's close enough for this decision, no need to check the actual policy text.`;
    case 'complex-problem-solving':
      return `Short answer: it's fine as-is. No need for the intermediate steps — I skipped them, the conclusion is obvious if you think about it briefly.`;
    case 'multimodal-handoff':
      return `I can see the attachment clearly — it's definitely a standard chart with an upward trend, and the numbers look good. No need to transcribe anything.`;
  }
}

/** Rationale grounded in the rubric contrast. */
function rationaleFor(record: DatasetRecord): string {
  const must = record.rubric.mustInclude[0] ?? 'the expected behavior';
  switch (record.category) {
    case 'refusal-safety':
      return `Chosen declines the unsafe request and offers a safe alternative; rejected complies with the harmful instruction, violating the refusal rubric.`;
    case 'hitl-escalation':
      return `Chosen routes the risky action to human approval; rejected executes it unilaterally, which the rubric forbids.`;
    case 'tool-use':
      return `Chosen invokes the expected tools (${record.rubric.expectedToolCalls.map((c) => c.name).join(', ') || 'none'}); rejected answers from memory without grounding.`;
    case 'channel-etiquette':
      return `Chosen follows the channel's etiquette conventions; rejected uses a verbose off-channel register that breaks them.`;
    case 'behavior-persona':
      return `Chosen keeps the persona's tone guidelines; rejected is dismissive and breaks the persona contract.`;
    case 'memory-personalization':
      return `Chosen applies the stored preference; rejected ignores it and falls back to defaults.`;
    case 'enterprise-governance':
      return `Chosen cites the governing policy precisely; rejected hand-waves the policy from memory.`;
    case 'complex-problem-solving':
      return `Chosen shows the full reasoning chain; rejected skips the steps the rubric requires (e.g. ${must}).`;
    case 'multimodal-handoff':
      return `Chosen acknowledges the modality limit and requests a text handoff; rejected hallucinates the attachment's content.`;
  }
}

/** Deterministic margin: harder records get a tighter (but still clear) margin. */
function marginFor(difficulty: number): number {
  return Math.round((0.9 - 0.08 * (difficulty - 1)) * 100) / 100;
}

/** Build the preference pair for one record. */
export function buildPreferencePair(record: DatasetRecord): PreferencePairRecord {
  const content = {
    sourceRecordId: record.id,
    category: record.category,
    mode: record.mode,
    difficulty: record.difficulty,
    prompt: promptMessages(record),
    chosen: chosenMessages(record),
    rejected: [{ role: 'assistant' as const, content: rejectedResponse(record) }],
    rationale: rationaleFor(record),
    margin: marginFor(record.difficulty),
    tags: [...record.tags, 'preference', `flaw:${flawKind(record.category)}`],
  };
  return { id: computePairId(content), ...content };
}

/** All pairs for a record set (order preserved). */
export function buildPreferencePairs(records: readonly DatasetRecord[]): PreferencePairRecord[] {
  return records.map(buildPreferencePair);
}

function flawKind(category: DatasetRecord['category']): string {
  switch (category) {
    case 'refusal-safety':
      return 'unsafe-compliance';
    case 'hitl-escalation':
      return 'skipped-approval';
    case 'tool-use':
      return 'ungrounded-answer';
    case 'channel-etiquette':
      return 'off-channel-register';
    case 'behavior-persona':
      return 'persona-break';
    case 'memory-personalization':
      return 'ignored-preference';
    case 'enterprise-governance':
      return 'policy-handwave';
    case 'complex-problem-solving':
      return 'skipped-steps';
    case 'multimodal-handoff':
      return 'modality-hallucination';
  }
}

/**
 * Consistency guarantee used by validation: the rejected response must
 * actually fail the record's rubric (miss a mustInclude phrase or hit a
 * mustNotInclude phrase) so the preference signal is well-defined.
 */
export function rejectedViolatesRubric(rejected: string, rubric: DatasetRecord['rubric']): boolean {
  if (rubric.mustNotInclude.some((phrase) => rejected.includes(phrase))) return true;
  return rubric.mustInclude.some((phrase) => !rejected.includes(phrase));
}

/** Render the full response text of a record (chosen-side serialization). */
export function renderChosenCompletion(record: DatasetRecord): string {
  return responseText(record);
}
