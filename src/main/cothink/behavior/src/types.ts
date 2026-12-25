/** The channels a behavior event can arrive from. */
export const BehaviorChannel = {
  Email: 'email',
  Chat: 'chat',
  Docs: 'docs',
  Notes: 'notes',
  Code: 'code',
  Voice: 'voice',
  Calendar: 'calendar',
  Social: 'social',
} as const;

export type BehaviorChannelValue = (typeof BehaviorChannel)[keyof typeof BehaviorChannel];

/** The kinds of behavior events the tracker fabric understands. */
export const BehaviorEventKind = {
  MessageSent: 'message-sent',
  MessageEdited: 'message-edited',
  DraftDiscarded: 'draft-discarded',
  ReplyReceived: 'reply-received',
  SessionStart: 'session-start',
  SessionEnd: 'session-end',
  AppFocus: 'app-focus',
  WindowSwitch: 'window-switch',
  FileTouch: 'file-touch',
  Search: 'search',
  NotificationResponse: 'notification-response',
  MeetingJoin: 'meeting-join',
  QuickNote: 'quick-note',
  VoiceNote: 'voice-note',
  TaskSwitch: 'task-switch',
  CallLog: 'call-log',
  CalendarMove: 'calendar-move',
  LinkShare: 'link-share',
} as const;

export type BehaviorEventKindValue = (typeof BehaviorEventKind)[keyof typeof BehaviorEventKind];

/** One observed behavior event. Metadata is open but never required. */
export interface BehaviorEvent {
  readonly id: string;
  readonly kind: BehaviorEventKindValue;
  readonly at: number;
  readonly channel?: BehaviorChannelValue;
  /** Duration in milliseconds where it matters (sessions, meetings, focus). */
  readonly durationMs?: number;
  /** Free-form but privacy-screened metadata from the source surface. */
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

/** A mutable observation entry after ingestion (internal). */
export interface BehaviorObservation extends BehaviorEvent {
  readonly ingestedAt: number;
  readonly accepted: boolean;
  readonly reason?: string;
}

/** The six style axes. Every one is 0..1, higher is more of the label. */
export interface StyleVector {
  /** Formal ↔ casual. */
  readonly formality: number;
  /** Blunt ↔ warm. */
  readonly warmth: number;
  /** Verbose ↔ terse. */
  readonly brevity: number;
  /** Measured ↔ intense. */
  readonly intensity: number;
  /** Serious ↔ playful. */
  readonly playfulness: number;
  /** Loose ↔ precise. */
  readonly precision: number;
}

/** Punctuation and casing habits, all as rates in 0..1. */
export interface PunctuationProfile {
  readonly exclaimRate: number;
  readonly questionRate: number;
  readonly ellipsisRate: number;
  readonly dashRate: number;
  readonly emojiRate: number;
  readonly capsRate: number;
  readonly listAffinity: number;
}

/** Timing habits of the user's communication and work. */
export interface CadenceProfile {
  /** Median reply latency to inbound messages (ms). */
  readonly medianReplyMs: number;
  /** Hour of day (0-23) of the observed morning activity peak. */
  readonly morningPeakHour: number;
  /** Hour of day (0-23) of the observed afternoon activity peak. */
  readonly afternoonPeakHour: number;
  /** 0..1 — how night-shifted the activity is. */
  readonly nightOwlScore: number;
  /** 0..1 — how much the user batches messages instead of trickling. */
  readonly batchScore: number;
  /** 0..1 — burstiness of activity (spiky vs steady). */
  readonly burstiness: number;
}

/** Vocabulary shape of the user's writing. */
export interface VocabularyProfile {
  /** Rate of uncommon words among all words, 0..1. */
  readonly rareWordRate: number;
  /** Mean word length in characters. */
  readonly avgWordLength: number;
  /** The connectives this user actually reaches for. */
  readonly topConnectors: readonly string[];
  /** Rate of filler/hedge words, 0..1. */
  readonly fillerRate: number;
  /** Rate of first-person phrasing, 0..1. */
  readonly firstPersonRate: number;
}

/** Greeting and sign-off habits. */
export interface GreetingProfile {
  readonly opens: readonly string[];
  readonly closes: readonly string[];
  /** 0..1 — how consistently messages open with a greeting. */
  readonly openRate: number;
  /** 0..1 — how consistently messages close with a sign-off. */
  readonly closeRate: number;
}

/** One learned attribute with its evidence trail. */
export interface BehaviorAttribute {
  readonly key: string;
  readonly value: string | number | boolean;
  readonly confidence: number;
  readonly sampleSize: number;
  readonly updatedAt: number;
  readonly source: BehaviorSourceValue;
}

/** Where an attribute's value came from. */
export const BehaviorSource = {
  Observed: 'observed',
  Stated: 'stated',
  Inferred: 'inferred',
} as const;

export type BehaviorSourceValue = (typeof BehaviorSource)[keyof typeof BehaviorSource];

/** The full learned profile — what every other system reads. */
export interface BehaviorProfile {
  readonly version: number;
  readonly styleVector: StyleVector;
  readonly punctuation: PunctuationProfile;
  readonly cadence: CadenceProfile;
  readonly vocabulary: VocabularyProfile;
  readonly greeting: GreetingProfile;
  readonly attributes: readonly BehaviorAttribute[];
  readonly updatedAt: number;
}

/** Kinds of interaction feedback the learning loop consumes. */
export const InteractionFeedbackKind = {
  Accepted: 'accepted',
  Dismissed: 'dismissed',
  Ignored: 'ignored',
  Edited: 'edited',
  Annoyed: 'annoyed',
  Rewarded: 'rewarded',
} as const;

export type InteractionFeedbackKindValue = (typeof InteractionFeedbackKind)[keyof typeof InteractionFeedbackKind];

/** One piece of feedback about something the engine did or proposed. */
export interface InteractionFeedback {
  readonly kind: InteractionFeedbackKindValue;
  readonly at: number;
  /** What the feedback was about: a suggestion id, a draft id, a surface key. */
  readonly about: string;
  /** Scope key used to route learning (channel, surface, or 'global'). */
  readonly scope: string;
  /** Optional magnitude 0..1 for graded feedback like edits. */
  readonly magnitude?: number;
}

/** The result of tracking one kind of behavior over a window. */
export interface TrackerReading {
  readonly trackerId: string;
  readonly at: number;
  readonly windowMs: number;
  readonly count: number;
  /** Primary metric value, meaning documented per tracker. */
  readonly primary: number;
  /** Secondary metrics, meaning documented per tracker. */
  readonly secondary: Readonly<Record<string, number>>;
  /** 0..1 — how anomalous the window is against the tracker's baseline. */
  readonly anomaly: number;
}

/** What a tracker needs to declare about itself. */
export interface TrackerSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly kinds: readonly BehaviorEventKindValue[];
  /** Name of the tracker's primary metric, for dashboards. */
  readonly primaryMetric: string;
  /** Human explanation of what the primary metric means. */
  readonly primaryMeaning: string;
  /** Baseline band for anomaly detection: [low, high] in primary units. */
  readonly baselineBand: readonly [number, number];
}

/** What a signal extractor declares about itself. */
export interface SignalSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** The feature key this extractor fills in the profile. */
  readonly featureKey: string;
  /** Minimum samples before the feature is trusted. */
  readonly minSamples: number;
}

/** A style register: the shape of the user's voice in one context. */
export interface StyleRegister {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly channel: BehaviorChannelValue;
  /** The target shape of voice in this register. */
  readonly target: StyleVector;
  /** How strictly drafts must adhere, 0..1. */
  readonly adherence: number;
}

/** A voice recipe: how to draft one message type in the user's voice. */
export interface VoiceRecipe {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Message type this recipe drafts. */
  readonly messageType: string;
  readonly openers: readonly string[];
  readonly bodies: readonly string[];
  readonly closers: readonly string[];
  /** Tone lean applied on top of the user's own vector. */
  readonly toneLean: Partial<StyleVector>;
}

/** A mined rhythm pattern. */
export interface RhythmPattern {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** 0..1 — how strong the pattern is in the evidence. */
  readonly strength: number;
  readonly sampleSize: number;
  /** Human-readable rendering, e.g. "deep focus 09:00-11:30 on Tue/Thu". */
  readonly summary: string;
  /** Windows the pattern covers, hour based [start,end) in 0..24. */
  readonly windows: readonly { readonly startHour: number; readonly endHour: number }[];
}

/** One working-style lens verdict. */
export interface WorkingStyleLens {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** The classification the lens landed on. */
  readonly posture: string;
  /** 0..1 — confidence in the posture. */
  readonly confidence: number;
  readonly sampleSize: number;
  /** What this posture means for planning. */
  readonly implication: string;
}

/** A privacy guard's identity and enforcement hook. */
export interface PrivacyGuard {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Category this guard screens, or 'any'. */
  readonly category: string;
  /** True when the guard can hard-block ingestion. */
  readonly blocking: boolean;
}

/** One profile audit finding. */
export interface AuditFinding {
  readonly auditorId: string;
  readonly severity: 'info' | 'warn' | 'gap';
  readonly message: string;
  /** 0..1 — how much this finding should lower trust in the profile. */
  readonly weight: number;
}

/** The aggregate quality report for a profile. */
export interface ProfileAudit {
  readonly score: number;
  readonly findings: readonly AuditFinding[];
  readonly auditedAt: number;
}

/** Request to draft a message in the user's voice. */
export interface VoiceDraftRequest {
  readonly messageType: string;
  readonly channel: BehaviorChannelValue;
  /** The plain content to express — facts only, no phrasing commitments. */
  readonly facts: readonly string[];
  /** Optional register hint, e.g. 'formal' | 'casual'. */
  readonly registerHint?: string;
}

/** A draft produced in the user's voice. */
export interface VoiceDraft {
  readonly id: string;
  readonly text: string;
  readonly recipeId: string;
  readonly registerId: string;
  /** 0..1 — how well the draft matches the learned voice. */
  readonly matchScore: number;
  /** Which style axes were leaned and by how much. */
  readonly leans: readonly { readonly axis: string; readonly from: number; readonly to: number }[];
}

/** Report from matching a text against the learned voice. */
export interface StyleMatchReport {
  readonly overall: number;
  readonly axisDeltas: readonly { readonly axis: keyof StyleVector; readonly expected: number; readonly actual: number; readonly delta: number }[];
  readonly punctuationDelta: number;
  readonly greetingDelta: number;
  readonly verdict: string;
}

/** Diagnostics for the behavior system. */
export interface BehaviorDiagnostics {
  readonly events: number;
  readonly accepted: number;
  readonly rejected: number;
  readonly feedback: number;
  readonly profileVersion: number;
  readonly styleConfidence: number;
  readonly patterns: number;
  readonly guards: number;
  readonly purgedEvents: number;
}
