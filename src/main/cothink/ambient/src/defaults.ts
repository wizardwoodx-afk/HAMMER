/** A small representative set of work surfaces and signal extractors. */

import type { AmbientSignal, SurfaceItem, SurfacePermission } from './types.js';

// Three representative surfaces. Calendar is on by default; the others wait for a grant.

export const emailPermission: SurfacePermission = {
  surface: 'email',
  granted: false,
  sinceDay: '1970-01-01',
  note: 'off until the user turns it on; the fabric refuses items without it',
};
export const EmailSignals: readonly string[] = ['commitment', 'deadline', 'decision'];
export const EmailShape = 'threaded messages with participants and a body';
export const EmailDayDeleteNote = 'Deleting a day removes the threads read that day; promises already pulled out stay as commitments.';
export const EmailExample = {
  id: 'email-example-1',
  at: 1727000000000,
  title: 'Committee sign-off due first Friday of March',
  body: 'Committee sign-off due first Friday of March — as it arrived on the surface.',
  participants: ['user'],
};

export const calendarPermission: SurfacePermission = {
  surface: 'calendar',
  granted: true,
  sinceDay: '1970-01-01',
  note: 'granted by default; captures metadata, not bodies',
};
export const CalendarSignals: readonly string[] = ['availability', 'conflict', 'deadline'];
export const CalendarShape = 'events with start, end, participants, location';
export const CalendarDayDeleteNote = 'Deleting a day removes the events seen that day; availability notes already delivered stay.';
export const CalendarExample = {
  id: 'calendar-example-1',
  at: 1727000000000,
  title: 'Defense room booking opens in 6 weeks',
  body: 'Defense room booking opens in 6 weeks — as it arrived on the surface.',
  participants: ['user'],
};

export const messagingPermission: SurfacePermission = {
  surface: 'messaging',
  granted: false,
  sinceDay: '1970-01-01',
  note: 'off until the user turns it on; the fabric refuses items without it',
};
export const MessagingSignals: readonly string[] = ['decision', 'open-loop'];
export const MessagingShape = 'short messages in threads with reactions';
export const MessagingDayDeleteNote = 'Deleting a day removes the messages read; decisions already surfaced stay as decisions.';
export const MessagingExample = {
  id: 'messaging-example-1',
  at: 1727000000000,
  title: 'Venue moved to the smaller hall',
  body: 'Venue moved to the smaller hall — as it arrived on the surface.',
  participants: ['user'],
};

export const SURFACE_PERMISSIONS: readonly SurfacePermission[] = [
  emailPermission,
  calendarPermission,
  messagingPermission,
];

export const SURFACE_SIGNALS: Readonly<Record<string, readonly string[]>> = {
  email: EmailSignals,
  calendar: CalendarSignals,
  messaging: MessagingSignals,
};

export const SURFACE_SHAPES: Readonly<Record<string, string>> = {
  email: EmailShape,
  calendar: CalendarShape,
  messaging: MessagingShape,
};

export const SURFACE_DAY_DELETE: Readonly<Record<string, string>> = {
  email: EmailDayDeleteNote,
  calendar: CalendarDayDeleteNote,
  messaging: MessagingDayDeleteNote,
};

export const SURFACE_EXAMPLES: readonly {
  id: string;
  at: number;
  title: string;
  body: string;
  participants: readonly string[];
}[] = [EmailExample, CalendarExample, MessagingExample];

// Extractors. Each reads only its declared surfaces, then applies the same three rules:
// one primary signal when an actor and a time are present, a weak preference signal on
// preference wording, and a measurement when a number carries a unit.

const TIME_WORD = /by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|the \d|next week|tomorrow|before)/;
const PREFERENCE_WORD = /prefer|always|never|instead of/;
const MEASUREMENT = /\b\d+(\.\d+)?\s*(km|kg|pages|words|hours|percent)%?/i;

function signalsFor(item: SurfaceItem, primaryKind: string): readonly AmbientSignal[] {
  const out: AmbientSignal[] = [];
  const text = `${item.title} ${item.body}`;
  const lower = text.toLowerCase();
  const hasActor = item.participants.length > 0 || lower.includes(' i ') || lower.includes(' we ');
  const hasTime = TIME_WORD.test(lower);

  if (hasActor && hasTime) {
    out.push({ kind: primaryKind, statement: item.title, confidence: 0.8, sourceSurface: item.surface });
  }
  if (PREFERENCE_WORD.test(lower)) {
    out.push({ kind: 'preference', statement: item.title, confidence: 0.7, sourceSurface: item.surface });
  }
  const measured = text.match(MEASUREMENT);
  if (measured) {
    out.push({
      kind: 'measurement',
      statement: `${measured[0]} — ${item.title}`,
      confidence: 0.75,
      sourceSurface: item.surface,
    });
  }
  return out;
}

export const CommitmentsSurfaces: readonly string[] = ['email', 'messaging', 'meetings'];
export function extractCommitments(item: SurfaceItem): readonly AmbientSignal[] {
  return CommitmentsSurfaces.includes(item.surface) ? signalsFor(item, 'commitment') : [];
}
export const CommitmentsRules: readonly string[] = [
  'a statement needs an actor and a stated time to become a commitment',
  'preference wording is kept as a weak signal',
];
export const CommitmentsExample = 'Send the draft by Friday, promised to the advisor in the thread.';

export const DeadlinesSurfaces: readonly string[] = ['email', 'calendar', 'documents'];
export function extractDeadlines(item: SurfaceItem): readonly AmbientSignal[] {
  return DeadlinesSurfaces.includes(item.surface) ? signalsFor(item, 'deadline') : [];
}
export const DeadlinesRules: readonly string[] = [
  'a date without a consequence is an event, not a deadline',
  'recurring dates keep only the next instance',
];
export const DeadlinesExample = 'Early-bird pricing ends on the 30th; the price doubles after.';

export const DecisionsSurfaces: readonly string[] = ['messaging', 'meetings', 'email'];
export function extractDecisions(item: SurfaceItem): readonly AmbientSignal[] {
  return DecisionsSurfaces.includes(item.surface) ? signalsFor(item, 'decision') : [];
}
export const DecisionsRules: readonly string[] = [
  'a decision needs the chosen option and at least one rejected alternative',
  'reversals of earlier decisions outrank the originals',
];
export const DecisionsExample = 'The lead goes with the data piece; the other option waits.';

export const OpenLoopsSurfaces: readonly string[] = ['tickets', 'messaging', 'meetings'];
export function extractOpenLoops(item: SurfaceItem): readonly AmbientSignal[] {
  return OpenLoopsSurfaces.includes(item.surface) ? signalsFor(item, 'open-loop') : [];
}
export const OpenLoopsRules: readonly string[] = [
  'age is computed from the last touch, not the creation date',
  'old loops are flagged, not silently kept',
];
export const OpenLoopsExample = 'Reimbursement not filed since the 12th; the receipt is still in the wallet.';

export const ProjectStatesSurfaces: readonly string[] = ['documents', 'commits'];
export function extractProjectStates(item: SurfaceItem): readonly AmbientSignal[] {
  return ProjectStatesSurfaces.includes(item.surface) ? signalsFor(item, 'project-state') : [];
}
export const ProjectStatesRules: readonly string[] = [
  'state is read from the artifact, not from memory',
  'the state records the version it was read at',
];
export const ProjectStatesExample = 'The document is in revision; chapters 1-3 through review as of v4.';

export const FactsSurfaces: readonly string[] = ['documents', 'feeds', 'notes'];
export function extractFacts(item: SurfaceItem): readonly AmbientSignal[] {
  return FactsSurfaces.includes(item.surface) ? signalsFor(item, 'fact') : [];
}
export const FactsRules: readonly string[] = [
  'facts carry the source surface and item id',
  'numbers in facts keep their units',
];
export const FactsExample = 'The registrar requires 60 days notice, stated on page 4 of the lease.';

export const RisksSurfaces: readonly string[] = ['tickets', 'health'];
export function extractRisks(item: SurfaceItem): readonly AmbientSignal[] {
  return RisksSurfaces.includes(item.surface) ? signalsFor(item, 'risk') : [];
}
export const RisksRules: readonly string[] = [
  'a risk without a trigger is a worry, and is dropped',
  'the trigger must be checkable by a later sweep',
];
export const RisksExample = 'Travel could take April off the table; trigger: no confirmed slot by the 15th.';

export const MeasurementsSurfaces: readonly string[] = ['health', 'expenses'];
export function extractMeasurements(item: SurfaceItem): readonly AmbientSignal[] {
  return MeasurementsSurfaces.includes(item.surface) ? signalsFor(item, 'measurement') : [];
}
export const MeasurementsRules: readonly string[] = [
  'measurements never merge; they accumulate',
  'each point keeps the surface it came from',
];
export const MeasurementsExample = 'Long run 21 km at easy pace, logged from the watch export.';

export const AMBIENT_EXTRACTORS: Readonly<Record<string, (item: SurfaceItem) => readonly AmbientSignal[]>> = {
  commitments: extractCommitments,
  deadlines: extractDeadlines,
  decisions: extractDecisions,
  'open-loops': extractOpenLoops,
  'project-states': extractProjectStates,
  facts: extractFacts,
  risks: extractRisks,
  measurements: extractMeasurements,
  generic: extractCommitments,
};

export const EXTRACTOR_SURFACES: Readonly<Record<string, readonly string[]>> = {
  commitments: CommitmentsSurfaces,
  deadlines: DeadlinesSurfaces,
  decisions: DecisionsSurfaces,
  'open-loops': OpenLoopsSurfaces,
  'project-states': ProjectStatesSurfaces,
  facts: FactsSurfaces,
  risks: RisksSurfaces,
  measurements: MeasurementsSurfaces,
};

export const EXTRACTOR_RULES: Readonly<Record<string, readonly string[]>> = {
  commitments: CommitmentsRules,
  deadlines: DeadlinesRules,
  decisions: DecisionsRules,
  'open-loops': OpenLoopsRules,
  'project-states': ProjectStatesRules,
  facts: FactsRules,
  risks: RisksRules,
  measurements: MeasurementsRules,
};

export const EXTRACTOR_EXAMPLES: Readonly<Record<string, string>> = {
  commitments: CommitmentsExample,
  deadlines: DeadlinesExample,
  decisions: DecisionsExample,
  'open-loops': OpenLoopsExample,
  'project-states': ProjectStatesExample,
  facts: FactsExample,
  risks: RisksExample,
  measurements: MeasurementsExample,
};
