/**
 * ----------------------------------------------------------------------------
 *
 * Asks exactly one question, stores it as the pending question, and resumes the loop the moment the answer lands.
 *
 */

import type { DriveSession, DriveStatusValue } from '../types';
import { TRANSITIONS, canTransition, transition } from './status-machine';

/** Display name for this machine. */
export const awaitUserName: string = 'Drive Await User';

/** What this machine is for, in one sentence. */
export const awaitUserPurpose: string = 'Moves a session into awaiting-user with one stored question and back to running with the question cleared, so a blocked loop waits instead of guessing.';

/** The operating rule hosts rely on. */
export const awaitUserNote: string = 'The question is stored verbatim in pendingQuestion; the resume clears it and returns to running, because a question that lingers after its answer makes the loop ask twice.';

/** The one-question rule, enforced by counting. */
export const oneQuestionNote: string = 'One question means one question mark: a message with none is not a question, and a message with several is a list, which the house never asks; both are folded with an issue note.';

/** Why the question shapes are catalogued. */
export const questionShapeNote: string = "The loop's questions follow a small set of shapes — a decision, a missing value, a preference, a ruling, a confirmation — because a recognizable shape is faster to answer than a clever one.";

/** The hygiene rules a good loop question follows. */
export const askHygieneNote: string = 'A good loop question is one sentence where one works, states the default when there is one, and names the blast radius when the answer triggers an action; the shapes carry these rules as data.';

/** What the fold cases are, stated once. */
export const askFoldNote: string = 'Three things fold an ask: the wrong status, no question mark, and more than one; every other question, however awkward, is stored verbatim and asked.';

/** Why the question is stored verbatim, trimmed but unedited. */
export const questionVerbatimNote: string = 'The stored question is trimmed whitespace and nothing else: paraphrase belongs to nobody, and the user answers the question they were asked, not a cleaned-up version of it.';

/** Why the resume stamps the tick that carried the answer. */
export const resumeTickNote: string = 'The resume stamps lastActedAt with the tick the answer arrived on, so the journal shows the wait ended when it actually ended, not when the next tick felt like acting.';

/** How blocked differs from awaiting-user. */
export const blockedVsAskNote: string = "Blocked names what is in the way; awaiting-user carries the actual question. A blocker that needs the user's decision ends as one question in this machine.";

/** Why a blank answer does not resume. */
export const answerNote: string = 'Resuming needs an answer; an empty reply is not consent, so the session stays in awaiting-user with the question intact rather than guessing at a yes.';

/** What happens to the answer. */
export const resumeEchoNote: string = 'The session records only that the question cleared; the answer itself is narration material, and resumeReceipt composes it into the resume line so the receipt quotes the user faithfully.';

/** The factory-versus-machine split every drive session module follows. */
export const awaitUserFoldNote: string = 'Machines fold invalid moves to no-ops with an issue note, because a machine runs every tick and must stay total; nothing here throws.';

/** Module spec, in the house shape. */
export interface DriveSessionModuleSpec {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly note: string;
}

/** Spec object for this module. */
export const awaitUserSpec: DriveSessionModuleSpec = {
  id: 'drive.session.await-user',
  name: awaitUserName,
  purpose: awaitUserPurpose,
  note: awaitUserNote,
};

/** One status the loop may ask from, with the reason it is askable. */
export interface AskableStatus {
  readonly status: DriveStatusValue;
  readonly reason: string;
}

/**
 * The statuses a question may be asked from, as data. Legality still comes
 * from the status machine's table; this catalog documents the intent.
 */
export const ASKABLE_STATUSES: readonly AskableStatus[] = [
  { status: 'planning', reason: 'The plan hit a decision the user owns before any step ran.' },
  { status: 'running', reason: 'Work hit a fork mid-step; one question beats a wrong guess.' },
  { status: 'blocked', reason: 'The blocker turned into a question, which is the canon path out.' },
  { status: 'verifying', reason: 'A check needs a ruling — a preference, a missing value, a judgment call.' },
];

/** Count the question marks in a message. One is a question; more is a list. */
export function countQuestions(question: string): number {
  return question.split('?').length - 1;
}

/** One question shape the loop asks, with a worked example carrying one ?. */
export interface QuestionShape {
  readonly shape: string;
  readonly use: string;
  readonly example: string;
}

/** The question shapes, each with an example that passes the one-mark rule. */
export const QUESTION_SHAPES: readonly QuestionShape[] = [
  { shape: 'decision', use: 'Two live options, one line each; doing nothing counts as an option.', example: 'Keep the old folder, or delete it after the move?' },
  { shape: 'missing-value', use: 'A concrete value the loop cannot invent and should not guess.', example: 'Which path should the exports land in?' },
  { shape: 'preference', use: 'A taste call the goal does not settle and the machine should not pick.', example: 'Should the summary be one paragraph or a bullet list?' },
  { shape: 'ruling', use: 'A judgment call on a check that can be argued either way.', example: 'Is the old draft still canon, or superseded by the rewrite?' },
  { shape: 'confirmation', use: 'A yes or no on an action with the blast radius named first.', example: 'Delete the 12 duplicate files for good?' },
];

/** One hygiene rule for composing loop questions. */
export interface AskHygieneRule {
  readonly id: string;
  readonly rule: string;
}

/** The hygiene rules, as data a composer can check against. */
export const ASK_HYGIENE: readonly AskHygieneRule[] = [
  { id: 'one-sentence', rule: 'One sentence where one works; two sentences only when the second carries the blast radius.' },
  { id: 'no-compound', rule: 'No and-or compounds: two decisions are two asks, and the one-question rule already refuses them.' },
  { id: 'state-default', rule: 'When a sensible default exists, state it, so silence-plus-tick can be an answer the host chose deliberately.' },
  { id: 'name-blast-radius', rule: 'For confirmations, name what the yes will touch before the ?; the user answers once, not twice.' },
];

/** One fold case: the input that folds, and what happens instead. */
export interface AskFoldCase {
  readonly case: string;
  readonly fold: string;
}

/** The fold cases, as data, matching askIssue branch for branch. */
export const ASK_FOLD_CASES: readonly AskFoldCase[] = [
  { case: "session status has no awaiting-user row", fold: 'Unchanged session; the issue lists the statuses asking is legal from.' },
  { case: 'question carries no ?', fold: "Unchanged session; the issue says a statement would park the loop forever." },
  { case: 'question carries two or more ?', fold: 'Unchanged session; the issue says one question at a time and counts what arrived.' },
];

/** The statuses asking is legal from, derived from the transition table. */
export function askableFrom(): readonly DriveStatusValue[] {
  return TRANSITIONS.filter((rule) => rule.to === 'awaiting-user').map((rule) => rule.from);
}

/** The documented reason one status is askable, or a plain fallback. */
export function askableReason(status: DriveStatusValue): string {
  const entry = ASKABLE_STATUSES.find((candidate) => candidate.status === status);
  return entry === undefined ? "'" + status + "' is not askable; the loop works or waits instead of asking." : entry.reason;
}

/** The receipt line the loop renders when it asks: one action, one receipt. */
export function askReceipt(session: DriveSession, question: string, at: number): string {
  const marks = countQuestions(question);
  if (marks !== 1) {
    return 'Not asked: the message must carry exactly one ?; this one carries ' + String(marks) + '.';
  }
  if (!canTransition(session.status, 'awaiting-user')) {
    return 'Not asked: the session is \'' + session.status + '\'; asking is legal from ' + askableFrom().map((status) => "'" + status + "'").join(', ') + '.';
  }
  return 'Asking and waiting from tick ' + String(at) + ': ' + question.trim();
}

/** The stored question, capped for tight surfaces; empty when none is stored. */
export function pendingQuestionEcho(session: DriveSession): string {
  if (session.pendingQuestion.length === 0) {
    return '';
  }
  return capWords(session.pendingQuestion, 160);
}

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
 * The issue that blocks asking, or null when the question may be asked.
 * askUser folds the same note; hosts that want it as data call this.
 */
export function askIssue(session: DriveSession, question: string): string | null {
  if (!canTransition(session.status, 'awaiting-user')) {
    return "Asking is legal from " + ASKABLE_STATUSES.map((entry) => "'" + entry.status + "'").join(', ') + "; this session is '" + session.status + "'.";
  }
  if (question.trim().length === 0) {
    return 'An empty message is not a question; state what the loop needs, in one sentence.';
  }
  const marks = countQuestions(question);
  if (marks === 0) {
    return 'The question needs exactly one ?; a message without one is a statement, and the loop would wait forever.';
  }
  if (marks > 1) {
    return 'One question at a time; this message carries ' + String(marks) + ' ?. Split it or pick the one that unblocks the work.';
  }
  return null;
}

/** Result of an attempted ask, for hosts that want the note as data. */
export interface AskAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try to ask and always report the outcome. */
export function attemptAsk(session: DriveSession, question: string, at: number): AskAttempt {
  const issue = askIssue(session, question);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: askUser(session, question, at), applied: true, issue: '' };
}

/**
 * Ask one question: the session moves to awaiting-user and stores the
 * question verbatim, trimmed. Invalid moves return the session unchanged.
 */
export function askUser(session: DriveSession, question: string, at: number): DriveSession {
  if (askIssue(session, question) !== null) {
    return session;
  }
  return {
    ...session,
    status: 'awaiting-user',
    pendingQuestion: question.trim(),
    lastActedAt: at,
  };
}

/**
 * The issue that blocks resuming, or null when the answer may resume the
 * loop. resumeFromUser folds the same note.
 */
export function resumeIssue(session: DriveSession, answer: string): string | null {
  if (!canTransition(session.status, 'running')) {
    return "Resuming is legal from 'awaiting-user'; this session is '" + session.status + "'.";
  }
  if (answer.trim().length === 0) {
    return 'Resume needs an answer; if there is nothing to say, cancel the goal instead of resuming on silence.';
  }
  return null;
}

/** Result of an attempted resume, for hosts that want the note as data. */
export interface ResumeAttempt {
  readonly session: DriveSession;
  readonly applied: boolean;
  readonly issue: string;
}

/** Try to resume and always report the outcome. */
export function attemptResume(session: DriveSession, answer: string, at: number): ResumeAttempt {
  const issue = resumeIssue(session, answer);
  if (issue !== null) {
    return { session, applied: false, issue };
  }
  return { session: resumeFromUser(session, answer, at), applied: true, issue: '' };
}

/**
 * Resume from an answer: the pending question clears and the session
 * returns to running, stamped with the tick that carried the answer.
 * Invalid moves return the session unchanged.
 */
export function resumeFromUser(session: DriveSession, answer: string, at: number): DriveSession {
  if (resumeIssue(session, answer) !== null) {
    return session;
  }
  return transition(session, 'running', at);
}

/** The resume line: the answer echoed faithfully, then the next move. */
export function resumeReceipt(session: DriveSession, answer: string): string {
  const echo = capWords(answer.trim(), 120);
  const stem = echo.endsWith('…') ? echo : echo.replace(/\.+$/, '') + '.';
  const next = session.steps.find((step) => step.status === 'pending');
  const tail = next === undefined
    ? 'the plan as it stands'
    : next.title;
  return 'Picking this back up. You said: ' + stem + ' Next: ' + tail + '.';
}

/** The waiting line for surfaces that render the parked state. */
export function waitingLine(session: DriveSession): string {
  if (session.status !== 'awaiting-user' || session.pendingQuestion.length === 0) {
    return 'Nothing pending.';
  }
  return 'Waiting since tick ' + String(session.lastActedAt) + ': ' + session.pendingQuestion;
}

/**
 * The pending-question lint: an empty list means the stored question obeys
 * the contract — present while awaiting-user, absent otherwise, one mark.
 */
export function pendingQuestionIssues(session: DriveSession): readonly string[] {
  const issues: string[] = [];
  if (session.status === 'awaiting-user') {
    if (session.pendingQuestion.length === 0) {
      issues.push("status is 'awaiting-user' with no stored question; the wait has nothing to answer.");
    } else {
      const marks = countQuestions(session.pendingQuestion);
      if (marks !== 1) {
        issues.push('the stored question carries ' + String(marks) + ' ?; exactly one is the contract.');
      }
    }
    return issues;
  }
  if (session.pendingQuestion.length > 0) {
    issues.push("pendingQuestion is set while status is '" + session.status + "'; a stored question belongs to 'awaiting-user' only.");
  }
  return issues;
}

/**
 * The resumability lint: an empty list means this answer can resume this
 * session. The checks mirror resumeIssue and add the length guard.
 */
export function resumeAnswerChecks(session: DriveSession, answer: string): readonly string[] {
  const issues: string[] = [];
  if (!canTransition(session.status, 'running')) {
    issues.push("the session is '" + session.status + "'; only 'awaiting-user' resumes on an answer.");
  }
  if (answer.trim().length === 0) {
    issues.push('the answer is blank; silence is not consent, and the loop stays parked.');
  }
  if (answer.length > 500) {
    issues.push('the answer runs past 500 characters; that is a new brief, and it should open as its own goal.');
  }
  return issues;
}

/** Worked example as data: what the machine does for a given input. */
export interface AwaitWorkedExample {
  readonly name: string;
  readonly kind: 'holds' | 'rejected';
  readonly given: string;
  readonly call: string;
  readonly expect: string;
  readonly because: string;
}

/** Positive and negative worked examples, each annotated. */
export const awaitWorkedExamples: readonly AwaitWorkedExample[] = [
  {
    name: 'one question from running parks the loop',
    kind: 'holds',
    given: "A session in 'running' with step 2 in focus.",
    call: "askUser(session, 'Keep the old folder or delete it after the move?', 13000)",
    expect: "Status 'awaiting-user', pendingQuestion holds the question verbatim, lastActedAt 13000.",
    because: 'The canon stop condition BLOCKED asks one clear question and waits; nothing else runs meanwhile.',
  },
  {
    name: 'a two-part message is refused as a list',
    kind: 'rejected',
    given: "A session in 'running'.",
    call: "askUser(session, 'Which folder wins? And should I delete the old one?', 14000)",
    expect: 'The input session returned unchanged; the issue counts the two question marks.',
    because: 'The house asks one sharp question, never a list; the host picks the one that unblocks the work.',
  },
  {
    name: 'a statement is refused as a question',
    kind: 'rejected',
    given: "A session in 'running'.",
    call: "askUser(session, 'I will delete the old folder now.', 15000)",
    expect: 'The input session returned unchanged; the issue says a message without a ? is a statement.',
    because: 'awaiting-user means the loop is waiting on the user; parking on a statement would wait forever.',
  },
  {
    name: 'asking from paused-budget is refused',
    kind: 'rejected',
    given: "A session in 'paused-budget'.",
    call: "askUser(session, 'Which folder wins?', 16000)",
    expect: 'The input session returned unchanged; the issue lists the askable statuses.',
    because: 'A budget pause already announced itself; a second wait state stacked on it would bury the reason.',
  },
  {
    name: 'an answer clears the question and resumes',
    kind: 'holds',
    given: "A session in 'awaiting-user' with a pending question.",
    call: "resumeFromUser(session, 'Delete the old folder.', 17000)",
    expect: "Status 'running', pendingQuestion '', lastActedAt 17000.",
    because: 'The question was answered; carrying it forward would make the loop ask twice.',
  },
  {
    name: 'an empty reply does not resume',
    kind: 'rejected',
    given: "A session in 'awaiting-user' with a pending question.",
    call: "resumeFromUser(session, '   ', 18000)",
    expect: 'The input session returned unchanged, still awaiting-user; the issue names the empty reply.',
    because: 'Silence is not consent; the loop stays parked rather than guessing at a yes.',
  },
  {
    name: 'the shapes each carry one question mark',
    kind: 'holds',
    given: 'The question-shape catalog as written.',
    call: 'QUESTION_SHAPES every example, one ? each',
    expect: 'Five shapes, five examples, each with exactly one ?; the catalog obeys the rule it teaches.',
    because: 'A catalog that breaks its own rule would train the host to ask lists.',
  },
  {
    name: 'the askable statuses come from the table, not a hand list',
    kind: 'holds',
    given: 'The legal-pairs table as written.',
    call: 'askableFrom()',
    expect: "['planning', 'running', 'blocked', 'verifying'], in table order.",
    because: 'Deriving the list means a table edit updates the ask rule with no second place to forget.',
  },
  {
    name: 'the waiting line quotes the tick and the question',
    kind: 'holds',
    given: "A session in 'awaiting-user' since tick 13000 with one stored question.",
    call: 'waitingLine(session)',
    expect: "'Waiting since tick 13000: <the question verbatim>'.",
    because: 'The user returning to the screen sees when the ask happened and what it was, in one line.',
  },
  {
    name: 'the lint catches a question stored outside the wait',
    kind: 'holds',
    given: "A session in 'running' with pendingQuestion still set from an earlier ask.",
    call: 'pendingQuestionIssues(session)',
    expect: "One issue: the stored question belongs to 'awaiting-user' only.",
    because: 'A question that lingers after its answer makes the next ask read like a repeat.',
  },
  {
    name: 'a very long answer is flagged as a new brief',
    kind: 'holds',
    given: "A session in 'awaiting-user' and an answer of 600 characters.",
    call: 'resumeAnswerChecks(session, answer)',
    expect: 'One issue past the 500-character guard, suggesting the answer opens as its own goal.',
    because: 'The loop wants a decision, not a document; the resume line would drown the receipt anyway.',
  },
  {
    name: 'the ask receipt renders the ask, or the reason it folded',
    kind: 'holds',
    given: "A session in 'running' and a one-mark question.",
    call: 'askReceipt(session, question, at)',
    expect: "'Asking and waiting from tick <at>: <question>', or the fold reason when the mark count or status is wrong.",
    because: 'One action, one receipt: the ask is announced with the same string that was stored.',
  },
  {
    name: 'the echo caps the stored question for tight surfaces',
    kind: 'holds',
    given: "A session in 'awaiting-user' with a question under 160 characters.",
    call: 'pendingQuestionEcho(session)',
    expect: 'The question verbatim; a longer one cuts at a word boundary with an ellipsis.',
    because: 'Capping is a rendering concern, so the stored contract stays untouched.',
  },
];

/** How many worked examples this module ships. */
export const AWAIT_EXAMPLE_COUNT: number = awaitWorkedExamples.length;
