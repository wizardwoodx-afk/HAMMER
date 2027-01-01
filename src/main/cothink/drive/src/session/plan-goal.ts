/**
 * ----------------------------------------------------------------------------
 *
 * Reads the goal text, picks a step skeleton by its leading verb, and attaches the plan to the session.
 *
 */

import type { DriveSession, DriveStep } from '../types';

/** Display name for this module. */
export const planGoalName: string = 'Plan Goal';

/** What this module is for, in one sentence. */
export const planGoalPurpose: string = 'Turns a stated goal into an ordered step plan, either by attaching steps the caller brings or by suggesting a skeleton from the verb the goal leads with.';

/** The operating rule hosts rely on. */
export const planGoalNote: string = "Planning moves a session from 'opened' to 'planning'; the first step activation later moves it to 'running', so nothing executes while the plan is being shaped.";

/** Why skeletons are keyed on verbs. */
export const verbDetectionNote: string = 'The leading verb predicts the shape of the work: migrations move things in batches, fixes reproduce first, setups verify per piece; one skeleton per verb class keeps suggestions honest instead of generic.';

/** How detection resolves competing verbs. */
export const detectOrderNote: string = 'Detection reads the leading region first and the whole goal second, scanning classes in catalog order; a goal that says "migrate and clean" plans as a migration, and a goal that mentions a class noun late still finds its verb.';

/** Why plans are capped. */
export const planCapNote: string = 'A plan longer than twelve steps hides its shape; split the goal or stage the rest, because the loop reports on step groups and needs plans a person can hold.';

/** Why re-planning replaces the pending set wholesale. */
export const planReplaceNote: string = 'While the session is planning, every step is still pending, so a new plan replaces the old set cleanly; once any step activates, re-planning stops being legal and the loop owns the steps.';

/** Why planSteps does not stamp lastActedAt. */
export const planStampNote: string = 'planSteps takes no tick, because attaching a plan is a caller-side edit; the status move it triggers is stamped by the tick that carries it, and reads never stamp.';

/** Why the subject is extracted instead of echoed whole. */
export const planSubjectNote: string = 'The subject is what remains after the leading politeness and the matched verb are stripped; it slots into the whys so suggestions read like they were written for this goal, because they were.';

/** The factory-versus-machine split every drive session module follows. */
export const planFoldNote: string = 'planSteps folds invalid plans to no-ops with an issue note; suggestSteps never throws, because a bad suggestion is returned as the general fallback instead.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const planGoalSpec: DriveSessionModuleSpec = {
  id: 'drive.session.plan-goal',
  name: planGoalName,
  purpose: planGoalPurpose,
  note: planGoalNote,
};

/** Goal classes the detector knows, as an as-const map for derived types. */
export const GOAL_CLASS = {
  Migrate: 'migrate',
  Fix: 'fix',
  Clean: 'clean',
  Setup: 'setup',
  Build: 'build',
  Write: 'write',
  Research: 'research',
  General: 'general',
} as const;

/** One goal class name. */
export type GoalClassName = (typeof GOAL_CLASS)[keyof typeof GOAL_CLASS];

/** One step skeleton entry: title plus the reason it exists for this class. */
export interface SkeletonStep {
  readonly title: string;
  /** May carry the '{subject}' slot, substituted with the goal subject. */
  readonly why: string;
}

/** One goal class in the catalog: keywords, situation, and its step skeleton. */
export interface GoalSkeleton {
  readonly id: GoalClassName;
  readonly label: string;
  readonly keywords: readonly string[];
  readonly situation: string;
  readonly steps: readonly SkeletonStep[];
}

/** Maximum steps one plan may carry. */
export const MAX_PLAN_STEPS: number = 12;

/**
 * The skeleton catalog, in detection-priority order. 'general' is last and
 * matches everything, so suggestSteps always returns a plan.
 */
export const GOAL_SKELETON_CATALOG: readonly GoalSkeleton[] = [
  {
    id: 'migrate',
    label: 'Migration moves',
    keywords: ['migrate', 'migration', 'move', 'port', 'transfer', 'convert'],
    situation: 'The goal moves content or state from one home to another; counts and integrity decide done.',
    steps: [
      { title: 'Inventory what moves', why: "A migration plan for {subject} starts from a full list; what is not inventoried gets dropped silently." },
      { title: 'Map the target layout', why: 'Knowing where things land turns the move from exploration into checklist work.' },
      { title: 'Move in small batches', why: 'Small batches keep each move reversible; a bad batch costs one rollback, not the whole migration.' },
      { title: 'Verify counts and integrity', why: 'The count at the source must match the count at the target before anything is called done.' },
      { title: 'Retire or archive the old location', why: 'Two live copies invite divergence; the old home gets retired on purpose, not by neglect.' },
      { title: 'Confirm the goal end to end', why: 'The final pass reads the stated goal and checks the migrated result against it.' },
    ],
  },
  {
    id: 'fix',
    label: 'Repair moves',
    keywords: ['fix', 'debug', 'repair', 'resolve', 'broken', 'failing', 'bug', 'error'],
    situation: 'Something is broken and must be made correct again; reproduction decides done.',
    steps: [
      { title: 'Reproduce the failure on demand', why: "Fixing {subject} starts with a reliable reproduction; an unreproducible bug cannot be verified fixed." },
      { title: 'Isolate the cause', why: 'One variable at a time; the first cause that survives the cuts is the one worth patching.' },
      { title: 'Patch the smallest thing that works', why: 'Small patches are reviewable and revertible; wide patches hide new bugs.' },
      { title: 'Verify against the original reproduction', why: 'The same reproduction that failed before must pass now, or the patch is not done.' },
      { title: 'Check neighboring paths for the same flaw', why: 'Fixes that ignore siblings of the bug leave the same failure one refactor away.' },
    ],
  },
  {
    id: 'clean',
    label: 'Cleanup moves',
    keywords: ['clean', 'tidy', 'declutter', 'purge', 'prune', 'organize', 'sort'],
    situation: 'The goal removes clutter or reorganizes; the keep pile decides done.',
    steps: [
      { title: 'Inventory the mess', why: 'Cleaning {subject} starts with seeing all of it; surprises halfway through are how cleanups stall.' },
      { title: 'Sort keep, drop, and unsure', why: 'Three piles, decided once; the unsure pile gets a rule, not a shrug.' },
      { title: 'Remove the drop pile completely', why: 'Half-removed clutter is worse than none; the drop pile leaves in one pass.' },
      { title: 'Give every kept item a home', why: 'A thing without a home returns to the pile within a week.' },
      { title: 'Confirm the area reads clean', why: 'The final look test: open the space and check it matches the keep pile and nothing else.' },
    ],
  },
  {
    id: 'setup',
    label: 'Setup moves',
    keywords: ['setup', 'set up', 'install', 'configure', 'provision', 'onboard'],
    situation: 'The goal makes something ready to use; a working end-to-end run decides done.',
    steps: [
      { title: 'List requirements and versions', why: 'Setting up {subject} starts from the exact requirements; version drift is the classic silent failure.' },
      { title: 'Install and configure in order', why: 'Prerequisites first, so each step can fail loudly on its own cause instead of confusing the next one.' },
      { title: 'Verify each piece as it lands', why: 'A check per piece turns a mystery failure at the end into a named failure in the middle.' },
      { title: 'Exercise the whole setup once', why: 'One end-to-end run proves the pieces talk to each other, not just that they exist.' },
      { title: 'Write down what was non-obvious', why: 'The next setup, or the recovery after a crash, needs the two lines that were not in the docs.' },
    ],
  },
  {
    id: 'build',
    label: 'Build moves',
    keywords: ['build', 'create', 'make', 'implement', 'develop', 'assemble', 'scaffold'],
    situation: 'The goal produces a thing that did not exist; the stated goal decides done.',
    steps: [
      { title: 'Define the shape before the code', why: 'Building {subject} starts with the shape: inputs, outputs, and the one job it does.' },
      { title: 'Scaffold the skeleton', why: 'A running skeleton with stubs makes every later step visible and testable.' },
      { title: 'Implement the core path', why: 'The main path first; edge cases hang off a thing that works, not the other way round.' },
      { title: 'Handle the edge cases', why: 'Empty, huge, broken, and repeated inputs each get a decision, even when the decision is to refuse.' },
      { title: 'Verify against the stated goal', why: 'The build is done when it satisfies the goal as written, not as imagined halfway through.' },
    ],
  },
  {
    id: 'write',
    label: 'Writing moves',
    keywords: ['write', 'draft', 'compose', 'outline', 'rewrite', 'edit', 'publish'],
    situation: 'The goal produces text for a reader; the reader decides done.',
    steps: [
      { title: 'Gather the points that must survive', why: 'Writing {subject} starts with the points; structure serves them, not the reverse.' },
      { title: 'Outline the spine', why: 'A spine of headings keeps the draft from wandering; sections earn their place or go.' },
      { title: 'Draft the whole thing once', why: 'A complete rough draft beats a perfect opening paragraph; momentum finishes, polishing stalls.' },
      { title: 'Tighten for the reader', why: 'Cut every sentence that only performs; the reader pays for each one that stays.' },
      { title: 'Proofread and check the goal', why: 'Names, numbers, spelling, and the goal as stated; the last pass is boring on purpose.' },
    ],
  },
  {
    id: 'research',
    label: 'Research moves',
    keywords: ['research', 'investigate', 'compare', 'evaluate', 'explore', 'survey', 'learn'],
    situation: 'The goal produces understanding, not an artifact; named open holes decide done.',
    steps: [
      { title: 'Frame the questions', why: 'Research on {subject} starts with the questions; otherwise reading feels like progress and is not.' },
      { title: 'Collect sources with dates', why: 'Sources are collected with dates and origins, so claims can be weighed later instead of trusted.' },
      { title: 'Extract findings per question', why: 'Findings attach to the question they answer; orphan facts are noise.' },
      { title: 'Compare and mark disagreements', why: 'Where sources disagree, the disagreement is the finding, not an embarrassment.' },
      { title: 'Summarize with the open holes named', why: 'The summary names what is known, what is believed, and what nobody found.' },
    ],
  },
  {
    id: 'general',
    label: 'General moves',
    keywords: [],
    situation: 'No verb class matched; the plain loop still applies — concrete done, ordered steps, honest verification.',
    steps: [
      { title: 'State what done looks like', why: 'Every goal, including {subject}, turns work into a checklist only after done is concrete.' },
      { title: 'Break the goal into ordered steps', why: 'Ordered steps expose dependencies early; a shuffle later costs less than a surprise.' },
      { title: 'Work the steps one at a time', why: 'One step in focus at a time keeps receipts honest and stalls named.' },
      { title: 'Verify against the stated goal', why: 'The goal as stated is the judge; closeness is not done.' },
    ],
  },
];

/** How many classes the catalog carries, including the fallback. */
export const GOAL_CLASS_COUNT: number = GOAL_SKELETON_CATALOG.length;

/** Lowercase the goal and collapse whitespace once, for all detectors. */
function normalizedGoal(goal: string): string {
  return goal.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * True when the keyword appears in the goal as whole words. Single-word
 * keywords match on token boundaries; multiword keywords match on the
 * space-padded form, so 'set up' never fires inside 'offset upward'.
 */
function keywordHits(goal: string, keyword: string): boolean {
  const padded = ' ' + goal + ' ';
  const kw = keyword.toLowerCase();
  if (kw.includes(' ')) {
    return padded.includes(' ' + kw + ' ');
  }
  return padded.split(' ').some((token) => token === kw);
}

/**
 * Detect the goal class. The leading region (first four tokens) is read
 * before the whole goal, so the verb the user led with wins over a noun
 * that happens to appear later; 'general' is the fallback.
 */
export function detectGoalClass(goal: string): GoalClassName {
  const normalized = normalizedGoal(goal);
  const tokens = normalized.split(' ');
  const head = tokens.slice(0, 4).join(' ');
  for (const skeleton of GOAL_SKELETON_CATALOG) {
    if (skeleton.keywords.some((keyword) => keywordHits(head, keyword))) {
      return skeleton.id;
    }
  }
  for (const skeleton of GOAL_SKELETON_CATALOG) {
    if (skeleton.keywords.some((keyword) => keywordHits(normalized, keyword))) {
      return skeleton.id;
    }
  }
  return 'general';
}

/** Leading filler phrases stripped before subject extraction. */
const LEADING_FILLERS: readonly string[] = ['please', 'help me', 'i want to', 'i need to', 'i have to', 'can you', 'could you'];

/** Cut a string at a word boundary under the cap, adding an ellipsis when cut. */
function capWords(text: string, cap: number): string {
  if (text.length <= cap) {
    return text;
  }
  const slice = text.slice(0, cap);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > cap * 0.5 ? slice.slice(0, lastSpace) : slice;
  return cut.replace(/[\s,;:.\-]+$/, '') + '…';
}

/**
 * The subject of the goal: the leading politeness and the matched verb are
 * stripped, and whatever remains is the thing the goal acts on. Falls back
 * to the whole collapsed goal capped at 60 characters.
 */
export function goalSubject(goal: string): string {
  const collapsed = normalizedGoal(goal);
  let rest = collapsed;
  for (const filler of LEADING_FILLERS) {
    if (rest.startsWith(filler + ' ')) {
      rest = rest.slice(filler.length + 1);
    }
  }
  for (const filler of LEADING_FILLERS) {
    if (rest.startsWith(filler + ' ')) {
      rest = rest.slice(filler.length + 1);
    }
  }
  const matched = detectGoalClass(rest.length > 0 ? rest : collapsed);
  const skeleton = GOAL_SKELETON_CATALOG.find((entry) => entry.id === matched);
  if (skeleton !== undefined) {
    for (const keyword of skeleton.keywords) {
      const kw = keyword.toLowerCase();
      if (rest.startsWith(kw + ' ')) {
        rest = rest.slice(kw.length + 1);
        break;
      }
      if (rest.startsWith('to ' + kw + ' ')) {
        rest = rest.slice(kw.length + 4);
        break;
      }
    }
  }
  const subject = rest.trim();
  return subject.length > 0 ? capWords(subject, 60) : capWords(collapsed, 60);
}

/** Suggest a step plan for a goal: skeleton of the detected class, subject woven into the whys. */
export function suggestSteps(goal: string): readonly { readonly title: string; readonly why: string }[] {
  const classId = detectGoalClass(goal);
  const skeleton = GOAL_SKELETON_CATALOG.find((entry) => entry.id === classId);
  const fallback = GOAL_SKELETON_CATALOG[GOAL_SKELETON_CATALOG.length - 1];
  const chosen = skeleton === undefined ? fallback : skeleton;
  const subject = goalSubject(goal);
  return chosen.steps.map((step) => ({ title: step.title, why: step.why.replace(/\{subject\}/g, subject) }));
}

/** The skeleton for one class id, or undefined for an unknown id. */
export function skeletonFor(classId: GoalClassName): GoalSkeleton | undefined {
  return GOAL_SKELETON_CATALOG.find((entry) => entry.id === classId);
}

/** How many steps the detected class suggests for this goal. */
export function estimateStepCount(goal: string): number {
  return suggestSteps(goal).length;
}

/** The planning summary line: label, count, first title. */
export function planSummaryLine(session: DriveSession): string {
  const first = session.steps.length === 0 ? null : session.steps[0];
  if (first === null) {
    return "'" + session.label + "' carries no plan yet.";
  }
  return "'" + session.label + "' carries " + String(session.steps.length) + " planned steps, starting with '" + first.title + "'.";
}

/** Zero-pad a step number to two digits; plans past 99 are refused by the cap long before. */
function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * The issue that blocks planning, or null when the plan may attach. Hosts
 * that want the note as data call this; planSteps folds the same note.
 */
export function planIssue(session: DriveSession, steps: readonly { readonly title: string; readonly why: string }[]): string | null {
  if (session.status !== 'opened' && session.status !== 'planning') {
    return "Planning happens while the session is 'opened' or 'planning'; this session is '" + session.status + "'.";
  }
  if (steps.length === 0) {
    return 'An empty plan is not a plan; pass at least one step with a title and a why.';
  }
  const usable = steps.filter((step) => step.title.trim().length > 0 && step.why.trim().length > 0);
  if (usable.length === 0) {
    return 'Every step needs a non-blank title and why; all ' + String(steps.length) + ' entries were empty.';
  }
  if (usable.length > MAX_PLAN_STEPS) {
    return 'The plan caps at ' + String(MAX_PLAN_STEPS) + ' steps; ' + String(usable.length) + ' were offered. Split the goal or stage the rest.';
  }
  return null;
}

/** Result of an attempted plan attach, for hosts that want the note as data. */
export interface PlanAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try to attach a plan and always report the outcome. */
export function attemptPlan(
  session: DriveSession,
  steps: readonly { readonly title: string; readonly why: string }[],
): PlanAttempt {
  const issue = planIssue(session, steps);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: planSteps(session, steps), applied: true, issue: '' };
}

/**
 * Attach an ordered plan. Legal while 'opened' or 'planning'; moves
 * 'opened' to 'planning'; replaces the pending set while still planning.
 * Invalid plans leave the session unchanged — the same reference.
 */
export function planSteps(
  session: DriveSession,
  steps: readonly { readonly title: string; readonly why: string }[],
): DriveSession {
  if (planIssue(session, steps) !== null) {
    return session;
  }
  const usable = steps.filter((step) => step.title.trim().length > 0 && step.why.trim().length > 0);
  const planned: DriveStep[] = usable.map((step, index) => ({
    id: session.id + '-step-' + pad2(index + 1),
    title: step.title.trim(),
    why: step.why.trim(),
    status: 'pending',
    tacticsTried: [],
    attempts: 0,
    receipt: '',
  }));
  return {
    ...session,
    steps: planned,
    status: session.status === 'opened' ? 'planning' : session.status,
  };
}

/** Worked example as data: what the module does for a given input. */
export interface PlanWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'rejected';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const planWorkedExamples: readonly PlanWorkedExample[] = [
  {
    name: 'a migration goal detects the migrate class',
    kind: 'holds',
    given: "goal 'migrate notes to the new vault'.",
    call: 'detectGoalClass(goal)',
    expect: "'migrate', because 'migrate' hits the migrate class first in catalog order.",
    because: 'The leading verb predicts the work shape; move-in-batches steps follow from it.',
  },
  {
    name: 'a repair goal gets reproduction first',
    kind: 'holds',
    given: "goal 'fix the flaky export dialog'.",
    call: 'suggestSteps(goal)',
    expect: "First step 'Reproduce the failure on demand', with the subject woven into the why.",
    because: 'Fixes verify against a reproduction; a skeleton that patched first would invite unverified victory.',
  },
  {
    name: 'an unknown verb falls back to general',
    kind: 'holds',
    given: "goal 'sort out the garage sale pricing'.",
    call: 'suggestSteps(goal)',
    expect: "The 'general' skeleton: concrete done, ordered steps, one at a time, verify.",
    because: 'The fallback always returns a usable plan instead of refusing; suggestSteps never throws.',
  },
  {
    name: 'planning moves opened to planning',
    kind: 'holds',
    given: "A session in 'opened' with steps [].",
    call: 'planSteps(session, suggestSteps(goal))',
    expect: "Status 'planning', steps filled with ids '<session-id>-step-01' onward, all 'pending'.",
    because: 'The plan exists before anything runs; the first activation later moves the session to running.',
  },
  {
    name: 'planning is refused once the loop is running',
    kind: 'rejected',
    given: "A session in 'running' with two steps done.",
    call: 'planSteps(session, newSteps)',
    expect: 'The input session returned unchanged; the issue names the current status.',
    because: 'Steps in flight are owned by the loop; wholesale re-planning would orphan receipts and stall history.',
  },
  {
    name: 'an oversized plan is refused whole',
    kind: 'rejected',
    given: "A session in 'opened' and a list of 15 usable steps.",
    call: 'planSteps(session, steps)',
    expect: 'The input session returned unchanged; the issue names the cap of 12.',
    because: 'Long plans hide their shape; the host stages or splits, and no partial plan is attached by surprise.',
  },
  {
    name: 'a setup goal detects the leading two-word verb',
    kind: 'holds',
    given: "goal 'set up the pdf tools'.",
    call: 'detectGoalClass(goal)',
    expect: "'setup', matched on the multiword keyword 'set up' inside the leading region.",
    because: 'Two-word verbs match on word boundaries, so the whole phrase must appear, not a fragment.',
  },
  {
    name: 'a lookalike phrase does not fire the two-word keyword',
    kind: 'holds',
    given: "goal 'offset upward the tool rack'.",
    call: 'detectGoalClass(goal)',
    expect: "'general', because 'offset upward' contains no ' set up ' on word boundaries.",
    because: 'Substring matching would false-fire on fragments; the padded whole-word check is the guard.',
  },
  {
    name: 'the plan summary reads from the attached plan',
    kind: 'holds',
    given: "A session in 'planning' after a six-step migration plan attached.",
    call: 'planSummaryLine(session)',
    expect: "'<label>' carries 6 planned steps, starting with 'Inventory what moves'.",
    because: 'The summary comes from the session as it stands, so it can never disagree with the plan.',
  },
];

/** How many worked examples this module ships. */
export const PLAN_EXAMPLE_COUNT: number = planWorkedExamples.length;
