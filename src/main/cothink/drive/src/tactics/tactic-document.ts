/**
 * ----------------------------------------------------------------------------
 *
 * Skip and document: a step that cannot move becomes a written blocker with what is stuck, what was tried, and what is needed. Never a silent skip.
 *
 */

import type { DriveSession, DriveStep, DriveTactic } from '../types';

/** Display name. */
export const documentName: string = 'Document the Blocker';

/** What this tactic is for. */
export const documentPurpose: string = 'Parks a step that cannot move as a written, reviewable blocker instead of a silent skip, so the goal keeps its honest record.';

/** The situation that calls for it. */
export const documentSituation: string = 'The blocker lives outside the loop: an approval only the user can give, a third party that must answer, a license that must be bought, an account that must exist. Trying again proves nothing new.';

/** The action it takes, in prose. */
export const documentAction: string = 'Writes the blocker card for the step, marks the step skipped with that card as its receipt, and moves the session to the next work the plan can actually do.';

/** How this tactic fails when tuned badly. */
export const documentFailureMode: string = 'Documenting too early turns the tactic into a polite quit; the eligibility check requires recorded dead ends first, so a documented blocker is always a last stop, never a first one.';

/** Operator note. */
export const documentNote: string = 'A skip without a written card is a lie the plan tells itself. The card is the whole point: what is stuck, what was tried, what is needed.';

/** Why this tactic serves the critical stall level. */
export const documentLevelRationale: string = 'At critical, the loop owes the user a question or a record. When the blocker is external, no question would change the wait, so the honest move is the record.';

/** What the tactic refuses to do, as one prose line per refusal. */
export const documentRefusals: readonly string[] = [
  'Never marks a step skipped without a complete blocker card attached as the receipt.',
  'Never documents a step whose blocker the loop could still route around.',
  'Never deletes the step; the record stays in the plan for the resume review.',
  'Never documents over a live safety halt; a halt belongs to the safety gate, not to this tactic.',
];

// ---------------------------------------------------------------------------
// Registry spec.
// ---------------------------------------------------------------------------

/** Registry spec for this tactic. */
export const documentTactic: DriveTactic = {
  id: 'document',
  name: 'Document the Blocker',
  situation: documentSituation,
  action: documentAction,
  limits: documentRefusals,
  level: 'critical',
  note: documentNote,
  next: (step, session) => documentNext(step, session),
};

// ---------------------------------------------------------------------------
// Blocker card sections.
// ---------------------------------------------------------------------------

/** One section of the blocker card, with the session state it reads from. */
export interface BlockerSectionEntry {
  readonly id: string;
  readonly label: string;
  /** Where the section content comes from, as one line. */
  readonly source: string;
  /** What the section must contain to count as written. */
  readonly requires: string;
  readonly note: string;
}

/** The blocker card sections, in the order the card reads. */
export const BLOCKER_SECTIONS: readonly BlockerSectionEntry[] = [
  {
    id: 'stuck',
    label: 'What is stuck',
    source: 'The active step title and why, verbatim.',
    requires: 'Names the step and the exact state it froze in.',
    note: 'The card starts with the freeze, not with the excuse.',
  },
  {
    id: 'tried',
    label: 'What was tried',
    source: 'The step tacticsTried list, in order, plus the stall lastTactic.',
    requires: 'Lists every recorded tactic by id with a one-phrase outcome.',
    note: 'Empty tried lists do not document; they quit. The eligibility check enforces this.',
  },
  {
    id: 'needed',
    label: 'What is needed',
    source: 'The external blocker named in the step prose, or the unverified critical criteria.',
    requires: 'One concrete thing, with an owner: who or what unblocks it.',
    note: 'Needed means needed; not "would be nice".',
  },
  {
    id: 'where',
    label: 'Where it lives',
    source: 'The session id, step id, and the tick the card was written at.',
    requires: 'Enough pointer to find the card again from the resume review.',
    note: 'A blocker card that cannot be found again is a wish, not a record.',
  },
];

/** Derived count for registries and dashboards. */
export const BLOCKER_SECTION_COUNT: number = BLOCKER_SECTIONS.length;

/** Prose signals that a blocker is external and documentation is honest, versus internal and work remains. */
export interface ExternalBlockerSignal {
  readonly id: string;
  readonly keywords: readonly string[];
  readonly note: string;
}

/** The external-blocker signal table. */
export const EXTERNAL_BLOCKER_SIGNALS: readonly ExternalBlockerSignal[] = [
  { id: 'user-approval', keywords: ['approval', 'approve', 'consent', 'sign-off', 'authorize'], note: 'Only the user can give it; the loop cannot route around a person.' },
  { id: 'third-party', keywords: ['vendor', 'partner', 'support', 'registrar', 'provider'], note: 'Someone outside this machine must answer; the loop cannot wait productively.' },
  { id: 'credential-gate', keywords: ['account', 'login', 'password', 'license', 'key', 'subscription'], note: 'The missing credential belongs to the user; the loop never collects credentials itself.' },
  { id: 'payment-gate', keywords: ['payment', 'billing', 'purchase', 'invoice', 'fee'], note: 'Money decisions are user decisions; the loop stops at the wallet.' },
  { id: 'external-wait', keywords: ['waiting', 'pending', 'processing', 'review'], note: 'A process elsewhere is moving at its own speed; the loop cannot hurry it.' },
  { id: 'policy-gate', keywords: ['policy', 'terms', 'compliance', 'legal'], note: 'Policy lines are user lines; the loop does not interpret them.' },
];

/** Derived count for registries and dashboards. */
export const EXTERNAL_SIGNAL_COUNT: number = EXTERNAL_BLOCKER_SIGNALS.length;

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** Words that carry no signal when matching step prose against the catalog. */
const DOCUMENT_NOISE_WORDS: readonly string[] = [
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'step', 'then', 'a', 'an', 'of', 'to', 'on', 'by', 'it',
];

/** Lowercase token stream of one prose field. */
function tokensOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !DOCUMENT_NOISE_WORDS.includes(token));
}

/** Match one signal against the step prose; returns the matched keywords. */
export function documentSignalMatches(signal: ExternalBlockerSignal, step: DriveStep): readonly string[] {
  const haystack = [...tokensOf(step.title), ...tokensOf(step.why)];
  return signal.keywords.filter((keyword) => keyword.includes(' ') ? haystack.join(' ').includes(keyword) : haystack.includes(keyword));
}

/** The external signals that fired for this step, strongest first by count of matches. */
export function documentExternalSignals(step: DriveStep): readonly { signal: ExternalBlockerSignal; matched: readonly string[] }[] {
  return EXTERNAL_BLOCKER_SIGNALS
    .map((signal) => ({ signal, matched: documentSignalMatches(signal, step) }))
    .filter((entry) => entry.matched.length > 0)
    .sort((a, b) => b.matched.length - a.matched.length);
}

/**
 * The documented-blocker eligibility check, in order:
 * the step must be active or failed; the tactics record must show real dead ends (at least three, or every escalating tactic); and an external signal must fire.
 */
export function documentEligible(step: DriveStep, session: DriveSession): boolean {
  if (step.status !== 'active' && step.status !== 'failed') return false;
  const triedEnough = step.tacticsTried.length >= 3
    || (step.tacticsTried.includes('split') && step.tacticsTried.includes('reroute') && step.tacticsTried.includes('simplify'));
  if (!triedEnough) return false;
  return documentExternalSignals(step).length > 0;
}

/** The single external blocker line for the card, from the strongest signal. */
export function documentBlockerLine(step: DriveStep, session: DriveSession): string {
  const signals = documentExternalSignals(step);
  if (signals.length === 0) {
    return `Blocked on "${step.title}"; the step prose names no external owner, so this card needs the user to name one.`;
  }
  const top = signals[0];
  return `Blocked on "${step.title}": ${top.signal.id.replace(/-/g, ' ')} (matched: ${top.matched.join(', ')}). This sits outside the loop.`;
}

/** The structured blocker card. */
export interface BlockerCard {
  readonly stuck: string;
  readonly tried: readonly string[];
  readonly needed: string;
  readonly where: string;
}

/** Build the full blocker card for one step. Pure. */
export function documentBlockerCard(step: DriveStep, session: DriveSession): BlockerCard {
  const tried = step.tacticsTried.length > 0
    ? step.tacticsTried.map((id) => `${id}: tried, recorded dead end`)
    : ['nothing recorded; documentation refused until real dead ends exist'];
  return {
    stuck: documentBlockerLine(step, session),
    tried,
    needed: `${step.why.replace(/\.$/, '')} — the owner is outside the loop; the user reads this card and moves that owner.`,
    where: `session ${session.id}, step ${step.id}, recorded at tick ${session.lastActedAt}.`,
  };
}

/** The multi-line card text as it lands in the receipt. */
export function documentCardText(step: DriveStep, session: DriveSession): string {
  const card = documentBlockerCard(step, session);
  return [
    card.stuck,
    `Tried: ${card.tried.join('; ')}.`,
    `Needed: ${card.needed}`,
    `Where: ${card.where}`,
  ].join('\n');
}

/** The next-step description the tactic spec returns. */
export function documentNext(step: DriveStep, session: DriveSession): string {
  const card = documentBlockerCard(step, session);
  return `Park "${step.title}" as a documented blocker and move on: ${card.stuck} The goal keeps moving; the card keeps the record.`;
}

/** True when the step is in a state this tactic can serve. */
export function documentEligibleStatus(step: DriveStep): boolean {
  return step.status === 'active' || step.status === 'failed';
}

/** The receipt the step carries when parked; this is what makes the skip loud. */
export function documentReceipt(step: DriveStep, session: DriveSession): string {
  return `Skipped as documented blocker.\n${documentCardText(step, session)}`;
}

/** The one-line journal entry for the parking. */
export function documentLedgerLine(step: DriveStep, session: DriveSession): string {
  return `document(${step.tacticsTried.length} dead ends) on ${step.id}: skipped with a written blocker card, not silently`;
}

/** A compact summary of the external signals that fired, for dashboards and the resume review. */
export function documentExternalSummary(step: DriveStep): string {
  const signals = documentExternalSignals(step);
  if (signals.length === 0) return 'no external signals; the blocker is internal work';
  return signals.map((entry) => `${entry.signal.id}(${entry.matched.length})`).join(', ');
}

/** The owner line: who moves this blocker, in one sentence. */
export function documentOwnerLine(step: DriveStep): string {
  const signals = documentExternalSignals(step);
  const top = signals[0];
  if (top === undefined) return 'The owner is the loop itself; documentation does not apply.';
  return `The owner is outside the loop (${top.signal.id}); the user reads the card and moves that owner.`;
}

/** Pre-document checklist, in order. */
export function documentChecklist(step: DriveStep, session: DriveSession): readonly string[] {
  const card = documentBlockerCard(step, session);
  return [
    `Dead ends first: ${step.tacticsTried.length} tactics recorded; eligibility requires the record.`,
    `External owner named: ${card.needed}`,
    `Card complete: all ${BLOCKER_SECTION_COUNT} sections present (stuck, tried, needed, where).`,
    `Step stays in the plan: skipped, never deleted; the resume review reads it.`,
    `Loud, not silent: the receipt is the card, and the narrate says the step was parked.`,
  ];
}

/** Prose operating point for hosts and dashboards. */
export function documentDescribe(): string {
  return `${documentName}: critical level; skip-with-record for externally blocked steps; ${BLOCKER_SECTION_COUNT} card sections, ${EXTERNAL_SIGNAL_COUNT} external signals, and never a silent skip.`;
}

/** Contrast line for the tactic ladder documentation. */
export function documentContrastWithAsk(): string {
  return 'Ask is for decisions the user owns; document is for waits the user does not have to decide. If the question would change what happens next, ask. If the answer is already known and the world is just slow, document.';
}

/** The loud-skip contrast, as one prose line for the family docs. */
export const documentQuietSkipContrast: string =
  'A silent skip loses the work and the reason. A documented skip loses neither: the step stays in the plan with its card, and the resume review reads the card before anything re-runs.';

/** Cases where documentation is the wrong tool, as prose; hosts show this next to the tactic. */
export const documentWhenNotToDocument: readonly string[] = [
  'The blocker is internal: the loop has a route, a shape, or a size it has not tried yet.',
  'The decision, not the wait, is missing; that is the ask tactic and one clear question.',
  'A safety halt is live; halts belong to the safety gate and stop everything, not one step.',
  'The step is pending with zero attempts; there is nothing to document yet.',
];

/** Card completeness audit: which required sections are missing or too thin to count as written. */
export function documentCardAudit(card: BlockerCard): readonly { section: string; complete: boolean; why: string }[] {
  return [
    { section: 'stuck', complete: card.stuck.length > 20, why: 'The stuck line must name the step and the frozen state.' },
    { section: 'tried', complete: card.tried.length > 0 && !card.tried[0].startsWith('nothing recorded'), why: 'Real dead ends must exist before documentation is honest.' },
    { section: 'needed', complete: card.needed.length > 10 && card.needed.includes('outside the loop'), why: 'The needed line must name a concrete thing and its owner.' },
    { section: 'where', complete: card.where.includes('session') && card.where.includes('step'), why: 'The pointer must lead back to the card from the resume review.' },
  ];
}

/** The resume path: how a parked step re-enters the plan once its owner unblocks it. */
export function documentResumeLine(step: DriveStep, session: DriveSession): string {
  const card = documentBlockerCard(step, session);
  return `When the owner of "${step.title}" unblocks it, the step re-enters as pending with attempts reset and the card kept as history: ${card.where}`;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

const EXAMPLE_NOW = 1_737_679_200_000;

function exampleStep(overrides: Partial<DriveStep> & Pick<DriveStep, 'id' | 'title' | 'why'>): DriveStep {
  return {
    status: 'active',
    tacticsTried: ['retry', 'split', 'reroute', 'simplify'],
    attempts: 4,
    receipt: '',
    ...overrides,
  };
}

function exampleSession(steps: readonly DriveStep[], stallAttempts: number, lastTactic: string): DriveSession {
  return {
    id: 'goal-ex-document',
    goal: 'Migrate the newsletter archive behind the new domain.',
    label: 'newsletter migration',
    status: 'running',
    scope: 'The local archive and its config files only.',
    criteria: [],
    steps,
    activeStepId: steps[0].id,
    stall: { level: 'critical', attempts: stallAttempts, lastTactic: lastTactic },
    checkpoints: [],
    openedAt: EXAMPLE_NOW - 20_000_000,
    lastActedAt: EXAMPLE_NOW - 900_000,
    closedAt: null,
    pendingQuestion: '',
    haltReason: '',
  };
}

/** Worked example, positive: a vendor that must answer before the DNS step can close. */
export const documentExampleVendor = {
  step: exampleStep({
    id: 'step-4',
    title: 'Update the registrar record for the new domain',
    why: 'The registrar support ticket must clear before the record updates.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-4',
      title: 'Update the registrar record for the new domain',
      why: 'The registrar support ticket must clear before the record updates.',
    }),
  ], 4, 'ask'),
  note: 'The "registrar" and "support" signals fire; four tactics are recorded as dead ends. The card documents the vendor wait and the loop moves to the next step instead of burning ticks on a queue it cannot see.',
};

/** Worked example, positive: a payment gate the loop stops at, on the record. */
export const documentExamplePayment = {
  step: exampleStep({
    id: 'step-6',
    title: 'Renew the certificate for the archive host',
    why: 'The certificate renewal needs a payment the user has not made yet.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-6',
      title: 'Renew the certificate for the archive host',
      why: 'The certificate renewal needs a payment the user has not made yet.',
    }),
  ], 4, 'ask'),
  note: 'The "payment" signal fires; money decisions are user decisions. The card states the needed payment plainly; the migration continues with the steps that do not cross the wallet.',
};

/** Worked example, positive: a credential gate the loop never collects for itself. */
export const documentExampleCredential = {
  step: exampleStep({
    id: 'step-9',
    title: 'Link the archive to the hosted mirror account',
    why: 'The mirror account requires a login the session does not hold.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-9',
      title: 'Link the archive to the hosted mirror account',
      why: 'The mirror account requires a login the session does not hold.',
    }),
  ], 4, 'ask'),
  note: 'The "account" and "login" signals fire. The loop never collects credentials; the card hands the account question to the user and the archive continues without the mirror until the user answers.',
};

/** Example card audit for the credential case, as the host would run it before accepting the card. */
export const documentExampleAudit = {
  card: documentBlockerCard(
    exampleStep({
      id: 'step-9',
      title: 'Link the archive to the hosted mirror account',
      why: 'The mirror account requires a login the session does not hold.',
    }),
    exampleSession([
      exampleStep({
        id: 'step-9',
        title: 'Link the archive to the hosted mirror account',
        why: 'The mirror account requires a login the session does not hold.',
      }),
    ], 4, 'ask'),
  ),
  note: 'documentCardAudit returns four complete sections; any incomplete section refuses the parking and the step stays active.',
};

/** Worked example, negative: the blocker is internal, and work remains. */
export const documentExampleNegative = {
  step: exampleStep({
    id: 'step-8',
    title: 'Prove the DNS propagation completed',
    why: 'The propagation check compares the records across resolvers.',
  }),
  session: exampleSession([
    exampleStep({
      id: 'step-8',
      title: 'Prove the DNS propagation completed',
      why: 'The propagation check compares the records across resolvers.',
    }),
  ], 2, 'simplify'),
  note: 'No external signal fires; the check is internal work the loop can still shape. Documenting here would be a polite quit, and the eligibility check refuses it.',
};

/** Example card text for the vendor case, as the receipt carries it. */
export const documentExampleCardText: string = [
  'Blocked on "Update the registrar record for the new domain": third party (matched: registrar, support). This sits outside the loop.',
  'Tried: retry: tried, recorded dead end; split: tried, recorded dead end; reroute: tried, recorded dead end; simplify: tried, recorded dead end.',
  'Needed: The registrar support ticket must clear before the record updates — the owner is outside the loop; the user reads this card and moves that owner.',
  'Where: session goal-ex-document, step step-4, recorded at tick 1737679080000.',
].join('\n');

/** Interpretation examples as data: what each documentation outcome asks the loop to do next. */
export const documentOutcomeExamples: readonly { outcome: string; reads: string }[] = [
  { outcome: 'card written, step parked', reads: 'the session moves to the next doable step; the parked step stays in the plan for the resume review' },
  { outcome: 'the external owner unblocks later', reads: 'the user says so; the step leaves skipped and re-enters the plan as pending with its card as history' },
  { outcome: 'no external signal and dead ends recorded', reads: 'documentation refused; the ask tactic composes the question instead, because a decision is missing' },
];

/** The section labels in card order, for hosts rendering the card verbatim. */
export const documentSectionLabels: readonly string[] = BLOCKER_SECTIONS.map((section) => section.label);

/** What documentation never writes: no blame, no speculation, no invented deadlines. */
export const documentNeverWrites: readonly string[] = [
  'No blame lines; the card states the freeze, not whose fault it is.',
  'No invented timelines; the card names the owner, not a guessed date.',
  'No half cards; all sections or no parking.',
];

/** The one sentence the narrate carries when a step is parked, in the house voice. */
export const documentNarrateLine: string =
  'Parked as a documented blocker. The card is in the receipt; the goal keeps moving.';
