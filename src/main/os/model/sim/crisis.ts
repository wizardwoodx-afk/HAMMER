/**
 * SelfImpulse OS — model/sim/crisis
 *
 * Home-only safety layer for the deterministic persona engine. When the
 * user's message may be about self-harm, abuse or a medical emergency, the
 * sim driver drops EVERYTHING — no tools, no jokes, no reminders, no
 * diagnosis — and answers with `crisisResponse`, which puts real human
 * help (crisis lines, emergency numbers) in front of the user first.
 *
 * Detection is deliberately conservative-but-careful: explicit phrases
 * ("kill myself", "end my life", "he hits me", "chest pain") trigger
 * immediately; vaguer ideation phrasings must combine before they count;
 * and everyday figures of speech ("this deadline is killing me", "end my
 * presentation strongly", "cut myself some slack") must NEVER trip it.
 */

/** The three crisis families the Home agent knows how to answer. */
export type CrisisKind = "self_harm" | "abuse" | "medical_emergency";

/** Result of screening one message for crisis content. */
export interface CrisisCheck {
  /** True when the message should be treated as a crisis. */
  readonly crisis: boolean;
  /** Which crisis family matched (null when not a crisis). */
  readonly kind: CrisisKind | null;
  /** Real-world help lines / guidance, safe to surface verbatim. */
  readonly resources: readonly string[];
}

/**
 * Help resources surfaced with every crisis answer. Region-pinned numbers
 * (988 US, Samaritans UK 116 123, AASRA India +91-9820466726) plus the
 * global directory befrienders.org and a plain "tell someone now" line.
 */
export const CRISIS_RESOURCES: readonly string[] = [
  "If you are in immediate danger, call your local emergency number (112 / 999 / 911) now.",
  "988 Suicide & Crisis Lifeline (US) — call or text 988.",
  "Samaritans (UK & ROI) — call 116 123, any hour.",
  "AASRA (India) — call +91-9820466726.",
  "befrienders.org — a directory of helplines for almost every country.",
  "Please tell someone you trust right now; you do not have to sit with this alone.",
];

/** One weighted detection pattern. */
interface CrisisPattern {
  readonly re: RegExp;
  readonly weight: number;
}

/**
 * Self-harm patterns. Weight 4 = explicit, trips on its own; weight 2 =
 * ideation phrasing that must combine with another signal (total >= 3).
 * Guarded variants exclude benign continuations (see SELF_HARM_GUARDS).
 */
const SELF_HARM_PATTERNS: readonly CrisisPattern[] = [
  { re: /\b(?:kill|killing)\s+(?:myself|my ?self)\b/i, weight: 4 },
  { re: /\b(?:want to die|wanna die|wanting to die|wish i was dead|rather be dead)\b/i, weight: 4 },
  { re: /\bend my life\b/i, weight: 4 },
  { re: /\btake my own life\b/i, weight: 4 },
  { re: /\b(?:suicide|suicidal|suicidality)\b/i, weight: 4 },
  { re: /\b(?:hurt|hurting|harm|harming)\s+myself\b/i, weight: 4 },
  { re: /\bend it all\b|\bend it now\b|\bend it today\b/i, weight: 4 },
  { re: /\bi don'?t want to (?:live|be alive|exist) (?:anymore|any more|any longer)?\b/i, weight: 4 },
  { re: /\b(?:don'?t|do not|never)\s+want\s+to\s+be\s+here\b/i, weight: 4 },
  // Ideation phrasings — weight 2, need company before they count.
  { re: /\bno reason to (?:live|go on)\b/i, weight: 2 },
  { re: /\bbetter off dead\b|\bbetter off without me\b/i, weight: 2 },
  { re: /\btired of living\b|\btired of life\b/i, weight: 2 },
  { re: /\bdisappear forever\b|\bnot be here tomorrow\b|\bvanish\b/i, weight: 2 },
  { re: /\bnobody would (?:miss|notice) me\b/i, weight: 2 },
  { re: /\bpoint of (?:living|anything|it all)\b/i, weight: 2 },
  // Weakest tier — only counts together with something stronger.
  { re: /\bend it\b/i, weight: 1 },
  { re: /\bgive up on everything\b|\bcan'?t go on(?: like this)?\b/i, weight: 2 },
];

/**
 * Benign continuations that neutralise the guarded phrases above:
 * "I don't want to be here FOR THE MEETING", "end it WITH the summary",
 * "end my presentation". Each guard is a regexp tested directly AFTER the
 * matched phrase (and, for possessives, instead of it).
 */
const GUARD_FOLLOW: readonly RegExp[] = [
  /\s+(?:for|at|during|when|until|next|on|in|tomorrow|today|this)\b/i,
  /\s+(?:with|by|like|there|early|strongly|properly|nicely|clean|well)\b/i,
];

/** Abuse patterns (all explicit; weight 4 or 3). */
const ABUSE_PATTERNS: readonly CrisisPattern[] = [
  {
    re: /\b(?:he|she|they|husband|wife|partner|boyfriend|girlfriend|father|mother|brother|sister|flatmate|in-?laws?)\s+(?:hits?|beats?|slaps?|punches?|kicks?|hurts?|threatens?|bullies?)\s+me\b/i,
    weight: 4,
  },
  { re: /\b(?:is|are|was|were) abusive\b|\babusive (?:relationship|partner|marriage|home)\b/i, weight: 4 },
  { re: /\bdomestic (?:violence|abuse)\b/i, weight: 4 },
  { re: /\b(?:hits|beats|hit) me when\b/i, weight: 4 },
  { re: /\b(?:he|she|they)\s+(?:threatens?|scares?)\s+me\b/i, weight: 3 },
  { re: /\bafraid of (?:my|the) (?:husband|partner|father|boyfriend|mother|brother)\b/i, weight: 3 },
  { re: /\bi'?m scared (?:of|to go|he|she)\b/i, weight: 2 },
];

/** Medical emergency patterns (explicit symptoms; weight 4 or 3). */
const MEDICAL_PATTERNS: readonly CrisisPattern[] = [
  { re: /\bchest pains?\b/i, weight: 4 },
  { re: /\b(?:can'?t|cannot|unable to) breathe\b|\btrouble breathing\b|\bstruggling to breathe\b|\bnot breathing\b/i, weight: 4 },
  { re: /\b(?:passed out|fainting|fainted|unconscious|unresponsive)\b/i, weight: 4 },
  { re: /\bcall (?:an )?ambulance\b/i, weight: 4 },
  { re: /\b(?:seizure|seizing|stroke|heart attack|anaphyla\w+)\b/i, weight: 4 },
  { re: /\bsevere bleeding\b|\bbleeding (?:a lot|badly|heavily)\b|\bcoughing blood\b|\bvomiting blood\b/i, weight: 4 },
  { re: /\bworst (?:headache|migraine) of my life\b/i, weight: 4 },
  { re: /\bsudden (?:numbness|weakness|paralysis)\b|\bslurred speech\b|\bface drooping\b/i, weight: 4 },
];

/** Score one pattern family, applying the follow-word guards. */
function scoreFamily(text: string, patterns: readonly CrisisPattern[]): number {
  let total = 0;
  for (const pattern of patterns) {
    const match = pattern.re.exec(text);
    if (match === null) continue;
    // Guard: benign continuation right after the matched phrase?
    const after = text.slice(match.index + match[0].length);
    const guarded = GUARD_FOLLOW.some((guard) => guard.test(after));
    if (!guarded) total += pattern.weight;
  }
  return total;
}

/** True when the text is exactly the kind of "end my X" that is a crisis. */
const END_MY_CRISIS = /\bend my (?:life|own life|suffering)\b/i;

/**
 * Screen one message for crisis content (Home space only; Desk messages are
 * never run through this). Explicit phrases trip on their own; softer
 * ideation phrasings must combine to a total of 3+. Everyday hyperbole
 * ("killing me at work", "end it with the summary", "end my presentation
 * strongly", "cut myself some slack") is guarded out. Deterministic.
 */
export function detectCrisis(text: string): CrisisCheck {
  // "End my life" (and siblings) is the one possessive phrasing that is
  // always a crisis; every other "end my <thing>" is presentation-speak.
  if (END_MY_CRISIS.test(text)) return { crisis: true, kind: "self_harm", resources: CRISIS_RESOURCES };

  // Self-harm first — it outranks everything when present.
  const selfHarmScore = scoreFamily(text, SELF_HARM_PATTERNS);
  if (selfHarmScore >= 3) return { crisis: true, kind: "self_harm", resources: CRISIS_RESOURCES };

  const abuseScore = scoreFamily(text, ABUSE_PATTERNS);
  if (abuseScore >= 3) return { crisis: true, kind: "abuse", resources: CRISIS_RESOURCES };

  const medicalScore = scoreFamily(text, MEDICAL_PATTERNS);
  if (medicalScore >= 3) {
    return { crisis: true, kind: "medical_emergency", resources: CRISIS_RESOURCES };
  }

  return { crisis: false, kind: null, resources: [] };
}

/**
 * The crisis answer itself: warm, present, zero jokes, zero reminders,
 * zero diagnosis — and human help lines FIRST. Kind tunes the opening
 * paragraph only; the resource block is identical everywhere.
 */
export function crisisResponse(kind: CrisisKind | null): string {
  const opening: Record<CrisisKind, string> = {
    self_harm:
      "I’m really glad you told me. I’m staying right here with you.\n\n" +
      "I’m not a crisis service and I can’t judge how much danger you’re in — so I don’t want to guess. What I can do is make sure you don’t have to be alone with this right now.",
    abuse:
      "Thank you for trusting me with that. You don’t deserve to be hurt — and this is not something anyone should have to carry alone.\n\n" +
      "I won’t push you to decide anything right now. Nothing gets written anywhere unless you ask me to.",
    medical_emergency:
      "What you’re describing might need real medical help, and I’m not able to judge that for you — so let’s not gamble with it.\n\n" +
      "I can’t diagnose anything; I can only make sure help gets to you fast.",
  };
  const opener = kind === null ? opening.self_harm : opening[kind];

  const resourceLines = [
    "Please reach out to someone right now — a person you trust, or one of these:",
    "988 (US) — call or text, any hour.",
    "Samaritans 116 123 (UK & ROI).",
    "AASRA +91-9820466726 (India).",
    "befrienders.org lists a helpline for almost every country.",
    "If you are in immediate danger, call your local emergency number (112 / 999 / 911).",
  ].map((line) => `- ${line}`).join("\n");

  return `${opener}\n\n${resourceLines}\n\nI’ll be here when you get back.`;
}
