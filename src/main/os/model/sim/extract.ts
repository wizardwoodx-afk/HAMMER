/**
 * SelfImpulse OS — model/sim/extract
 *
 * Deterministic entity extraction for the sim brain. Everything here is a
 * pure function of (text, space, clock): relative dates ("next friday",
 * "in 3 days") resolve against the INJECTED clock — never Date.now() — so
 * tests with `fixedClock("2027-01-04T09:00:00Z")` are fully reproducible.
 *
 * Extracted entities drive the tool planner (args) and the persona
 * synthesizer (narrative). The `flags` sub-object carries the boolean
 * wording signals the planner needs (booking wording, send-invoice
 * wording, reply wording …) since the planner only sees entities.
 */

import type { Clock } from "@/main/os/kernel/clock";
import type { Space } from "@/main/os/kernel/space";

/** A resolved date reference. */
export interface SimDateRef {
  readonly raw: string;
  readonly iso: string;
  readonly label: string;
}

/** A person mentioned by name ("Priya") or relation ("mom"). */
export interface SimPersonRef {
  readonly name: string | null;
  readonly relation: string | null;
}

/** A monetary amount with currency code. */
export interface SimAmountRef {
  readonly raw: string;
  readonly value: number;
  readonly currency: string;
  readonly symbol: string | null;
}

/** A mood word with intensity. */
export interface SimMoodRef {
  readonly mood: string;
  readonly intensity: "mild" | "moderate" | "strong";
  readonly raw: string;
}

/** A stated preference ("hate early flights" → avoidsEarlyFlights). */
export interface SimPreferenceRef {
  readonly key: string;
  readonly topic: string;
  readonly raw: string;
  readonly avoid: boolean;
}

/**
 * Wording signals the planner keys on. Derived from the raw text during
 * extraction so `planTools` never needs the text itself.
 */
export interface SimIntentFlags {
  readonly bookingWording: boolean;
  readonly sendInvoiceWording: boolean;
  readonly replyWording: boolean;
  readonly journalWording: boolean;
  readonly healthDataMentioned: boolean;
  readonly lightnessMarker: boolean;
  readonly taskTitle: string | null;
  readonly destination: string | null;
}

/** Everything the sim brain knows about one message. */
export interface SimEntities {
  readonly dates: readonly SimDateRef[];
  readonly people: readonly SimPersonRef[];
  readonly amounts: readonly SimAmountRef[];
  readonly moods: readonly SimMoodRef[];
  readonly subjects: readonly string[];
  readonly preferences: readonly SimPreferenceRef[];
  readonly flags: SimIntentFlags;
}

/* ------------------------------------------------------------------ */
/* Calendars & word maps                                                */
/* ------------------------------------------------------------------ */

const WEEKDAYS: Readonly<Record<string, number>> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
  thursday: 4, friday: 5, saturday: 6,
};

const MONTHS: Readonly<Record<string, number>> = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5,
  july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
};

const MONTH_NAMES = Object.keys(MONTHS);

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/** Symbol/word → ISO-ish currency code map. */
const CURRENCY_MAP: Readonly<Record<string, string>> = {
  "₹": "INR", rs: "INR", rupee: "INR", rupees: "INR", inr: "INR",
  $: "USD", usd: "USD", dollar: "USD", dollars: "USD", bucks: "USD",
  "€": "EUR", eur: "EUR", euro: "EUR", euros: "EUR",
  "£": "GBP", gbp: "GBP", pound: "GBP", pounds: "GBP", quid: "GBP",
};

/** Indian shorthand multipliers. */
const MULTIPLIERS: Readonly<Record<string, number>> = {
  k: 1_000,
  cr: 10_000_000, crore: 10_000_000, crores: 10_000_000,
  lakh: 100_000, lakhs: 100_000, lac: 100_000, lacs: 100_000,
};

/** Relation words → canonical form ("mommy" → "mom"). */
const RELATION_WORDS: Readonly<Record<string, string>> = {
  mom: "mom", mum: "mom", mommy: "mom", mother: "mom", ma: "mom",
  dad: "dad", papa: "dad", father: "dad", pa: "dad",
  sister: "sister", brother: "brother", son: "son", daughter: "daughter",
  wife: "wife", husband: "husband", partner: "partner",
  grandma: "grandma", grandmother: "grandma", nani: "grandma",
  grandpa: "grandpa", grandfather: "grandpa", dadi: "grandma", dada: "grandpa",
  cousin: "cousin", aunt: "aunt", aunty: "aunt", uncle: "uncle",
  niece: "niece", nephew: "nephew",
  "mother-in-law": "mother-in-law", "father-in-law": "father-in-law",
  "sister-in-law": "sister-in-law", "brother-in-law": "brother-in-law",
  "in-laws": "in-laws", friend: "friend", therapist: "therapist",
  doctor: "doctor", dentist: "dentist", boss: "boss",
  babysitter: "babysitter", nanny: "nanny", neighbour: "neighbour",
  neighbor: "neighbour",
};

/**
 * Capitalized words that are NOT people: weekdays, months, common sentence
 * starters, and well-known places (a trip "to Goa" is a destination).
 */
const STOP_CAPS = new Set([
  "I", "A", "The", "This", "That", "There", "Then", "They", "We", "You",
  "She", "He", "It", "My", "Our", "His", "Her", "Their", "And", "But",
  "So", "For", "With", "From", "About", "After", "Before", "Next", "Last",
  "Today", "Tomorrow", "Tonight", "Yesterday", "Please", "Thanks", "Thank",
  "Maybe", "Also", "Okay", "Ok", "What", "When", "Where", "How", "Why",
  "Can", "Could", "Would", "Should", "Do", "Does", "Did", "Have", "Has",
  // Capitalized relation forms — the relation matcher already got these.
  "Mom", "Dad", "Mother", "Father", "Sister", "Brother", "Son",
  "Daughter", "Wife", "Husband", "Partner", "Grandma", "Grandpa",
  "Cousin", "Aunt", "Uncle", "Niece", "Nephew", "Doctor", "Dentist",
  "Boss", "Therapist", "Nanny", "Babysitter",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  ...MONTH_NAMES.map((m) => m[0].toUpperCase() + m.slice(1)),
  "Goa", "Mumbai", "Delhi", "Pune", "Bengaluru", "Bangalore", "Chennai",
  "Hyderabad", "Jaipur", "Kolkata", "Kerala", "Manali", "Shimla",
  "Rishikesh", "Udaipur", "Varanasi", "Dubai", "Doha", "Singapore",
  "Bangkok", "Bali", "Jakarta", "Paris", "London", "Lisbon", "Barcelona",
  "Madrid", "Rome", "Venice", "Florence", "Amsterdam", "Berlin", "Munich",
  "Zurich", "Vienna", "Prague", "Istanbul", "Cairo", "Tokyo", "Kyoto",
  "Osaka", "Seoul", "Sydney", "Melbourne", "Auckland", "Toronto",
  "Vancouver", "Boston", "Chicago", "Austin", "Seattle", "Work", "Home",
]);

/** Known destinations, lowercase text → canonical display form. */
const KNOWN_CITIES: Readonly<Record<string, string>> = {
  goa: "Goa", mumbai: "Mumbai", delhi: "Delhi", pune: "Pune",
  bengaluru: "Bengaluru", bangalore: "Bengaluru", chennai: "Chennai",
  hyderabad: "Hyderabad", jaipur: "Jaipur", kolkata: "Kolkata",
  kerala: "Kerala", manali: "Manali", shimla: "Shimla",
  rishikesh: "Rishikesh", udaipur: "Udaipur", varanasi: "Varanasi",
  dubai: "Dubai", doha: "Doha", singapore: "Singapore",
  bangkok: "Bangkok", bali: "Bali", jakarta: "Jakarta", paris: "Paris",
  london: "London", lisbon: "Lisbon", barcelona: "Barcelona",
  madrid: "Madrid", rome: "Rome", venice: "Venice", florence: "Florence",
  amsterdam: "Amsterdam", berlin: "Berlin", munich: "Munich",
  zurich: "Zurich", vienna: "Vienna", prague: "Prague",
  istanbul: "Istanbul", cairo: "Cairo", tokyo: "Tokyo", kyoto: "Kyoto",
  osaka: "Osaka", seoul: "Seoul", sydney: "Sydney",
  melbourne: "Melbourne", auckland: "Auckland", toronto: "Toronto",
  vancouver: "Vancouver",
};

/** Mood adjectives the Home brain recognises. */
const MOOD_WORDS: readonly string[] = [
  "tired", "exhausted", "drained", "sleepy", "stressed", "overwhelmed",
  "anxious", "worried", "nervous", "scared", "afraid", "lonely", "sad",
  "down", "upset", "heartbroken", "angry", "annoyed", "frustrated",
  "irritated", "numb", "restless", "happy", "excited", "thrilled",
  "grateful", "calm", "relaxed", "relieved", "hopeful", "fine", "good",
  "great", "terrible", "horrible", "awful",
];

const STRONG_INTENSIFIERS = ["very", "really", "so", "completely", "totally", "absolutely", "extremely", "incredibly", "utterly", "super"];
const MILD_INTENSIFIERS = ["bit", "little", "slightly", "somewhat", "kind", "sorta", "fairly", "rather", "meh"];

/** Home subject topics (nouns near intent keywords). */
const HOME_SUBJECTS: readonly string[] = [
  "flight", "flights", "hotel", "visa", "passport", "insurance",
  "prescription", "medicine", "doctor", "dentist", "birthday",
  "anniversary", "dinner", "rent", "groceries", "subscription",
  "journal", "sleep", "walk", "gift", "party", "school", "trip",
  "vacation", "suitcase", "packing", "checkup", "appointment",
  "symptoms", "fever", "therapy", "bill", "bills", "emi", "refund",
  "claim",
];

/** Desk subject topics (nouns near intent keywords). */
const DESK_SUBJECTS: readonly string[] = [
  "invoice", "contract", "proposal", "spreadsheet", "formula", "code",
  "bug", "deploy", "release", "sprint", "standup", "meeting", "agenda",
  "email", "inbox", "deadline", "milestone", "client", "project",
  "brief", "deck", "slides", "research", "sources", "ticket", "review",
  "onboarding", "renewal", "payment", "timesheet", "dashboard", "wiki",
  "template", "folder", "file",
];

/* ------------------------------------------------------------------ */
/* Date resolution                                                      */
/* ------------------------------------------------------------------ */

/** Build the canonical "9am UTC on day X" ISO used by the whole sim brain. */
function isoAt9(year: number, monthIndex: number, day: number): string {
  return new Date(Date.UTC(year, monthIndex, day, 9, 0, 0)).toISOString();
}

/** Parse a weekday number-word ("three") or digit ("3"); null when neither. */
function parseCount(token: string): number | null {
  if (/^\d+$/.test(token)) return Number.parseInt(token, 10);
  const asWord = NUMBER_WORDS[token.toLowerCase()];
  return asWord ?? null;
}

/**
 * Extract and resolve every date expression in the text against `now`
 * (from the injected clock). "next friday" is the NEXT Friday strictly
 * after today; a bare "friday" is the upcoming one (today counts);
 * "in N days/weeks" adds N (or 7N) days; month names resolve to their
 * first occurrence, with a day number when present.
 */
function extractDates(text: string, now: Date): SimDateRef[] {
  const lower = text.toLowerCase();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  const dow = now.getUTCDay();
  const todayIso = isoAt9(year, month, day);

  const found: { index: number; ref: SimDateRef }[] = [];
  const add = (index: number, raw: string, iso: string, label: string): void => {
    found.push({ index, ref: { raw, iso, label } });
  };
  const shift = (days: number): string => isoAt9(year, month, day + days);

  // Relative day words.
  let m: RegExpExecArray | null;
  const relDay = /\b(day after tomorrow|tomorrow|tonight|today|yesterday)\b/gi;
  while ((m = relDay.exec(lower)) !== null) {
    const word = m[1].toLowerCase();
    const iso = word === "day after tomorrow" ? shift(2)
      : word === "tomorrow" ? shift(1)
      : word === "yesterday" ? shift(-1)
      : todayIso;
    add(m.index, m[1], iso, word.replace(/ /g, " "));
  }

  // "in N days / weeks / months".
  const inN = /\bin\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(day|days|week|weeks|month|months)\b/gi;
  while ((m = inN.exec(lower)) !== null) {
    const n = parseCount(m[1]);
    if (n === null) continue;
    const unit = m[2].toLowerCase();
    const iso = unit.startsWith("month")
      ? new Date(Date.UTC(year, month + n, day, 9, 0, 0)).toISOString()
      : shift(unit.startsWith("week") ? 7 * n : n);
    add(m.index, m[0], iso, `in ${n} ${unit}`);
  }

  // Weekdays, with optional next/this prefix.
  const weekdayRe = /\b(next|this)?\s?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi;
  while ((m = weekdayRe.exec(lower)) !== null) {
    const target = WEEKDAYS[m[2].toLowerCase()];
    const prefix = (m[1] ?? "").toLowerCase();
    const daysAhead = prefix === "next"
      ? ((target - dow + 7 - 1) % 7) + 1 // strictly after today
      : (target - dow + 7) % 7; // upcoming, today counts
    add(m.index, m[0], shift(daysAhead), m[0].toLowerCase());
  }

  // "next week" = Monday strictly after today; "(this) weekend" = Saturday.
  if (/\bnext week\b/i.test(lower)) {
    const daysAhead = ((1 - dow + 7 - 1) % 7) + 1;
    const match = /\bnext week\b/i.exec(lower);
    add(match === null ? 0 : match.index, "next week", shift(daysAhead), "next week");
  }
  if (/\b(?:this|next)?\s?weekend\b/i.test(lower)) {
    const match = /\b(?:this|next)?\s?weekend\b/i.exec(lower);
    const strictlyNext = /next weekend/i.test(match === null ? "" : match[0]);
    const daysAhead = strictlyNext
      ? ((6 - dow + 7 - 1) % 7) + 1
      : (6 - dow + 7) % 7;
    add(match === null ? 0 : match.index, match === null ? "weekend" : match[0], shift(daysAhead), "weekend");
  }

  // Month boundaries.
  if (/\bend of (?:the )?month\b/i.test(lower)) {
    const match = /\bend of (?:the )?month\b/i.exec(lower);
    const iso = new Date(Date.UTC(year, month + 1, 0, 9, 0, 0)).toISOString();
    add(match === null ? 0 : match.index, "end of the month", iso, "end of the month");
  }
  if (/\bnext month\b/i.test(lower)) {
    const match = /\bnext month\b/i.exec(lower);
    const iso = isoAt9(year, month + 1, 1);
    add(match === null ? 0 : match.index, "next month", iso, "next month");
  }

  // "March 5" / "5 March" — next occurrence of that calendar date.
  const monthDay = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi;
  const monthDayRev = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
  const seenMonthDay = new Set<string>();
  while ((m = monthDay.exec(lower)) !== null) {
    const monthIdx = MONTHS[m[1].toLowerCase()];
    const dayNum = Number.parseInt(m[2], 10);
    if (monthIdx === undefined || dayNum < 1 || dayNum > 31) continue;
    let iso = isoAt9(year, monthIdx, dayNum);
    if (iso < todayIso) iso = isoAt9(year + 1, monthIdx, dayNum);
    seenMonthDay.add(m[0]);
    add(m.index, m[0], iso, m[0].toLowerCase());
  }
  while ((m = monthDayRev.exec(lower)) !== null) {
    if (seenMonthDay.has(m[0])) continue;
    const monthIdx = MONTHS[m[2].toLowerCase()];
    const dayNum = Number.parseInt(m[1], 10);
    if (monthIdx === undefined || dayNum < 1 || dayNum > 31) continue;
    let iso = isoAt9(year, monthIdx, dayNum);
    if (iso < todayIso) iso = isoAt9(year + 1, monthIdx, dayNum);
    add(m.index, m[0], iso, m[0].toLowerCase());
  }

  // Bare month name ("in March") — first of its next occurrence.
  const bareMonth = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
  while ((m = bareMonth.exec(lower)) !== null) {
    // Skip when a day number follows (handled above).
    const after = lower.slice(m.index + m[0].length);
    if (/^\s+\d{1,2}\b/.test(after)) continue;
    const monthIdx = MONTHS[m[1].toLowerCase()];
    if (monthIdx === undefined) continue;
    let iso = isoAt9(year, monthIdx, 1);
    if (iso < todayIso) iso = isoAt9(year + 1, monthIdx, 1);
    add(m.index, m[1], iso, m[1].toLowerCase());
  }

  // "the 14th" — next occurrence of that day-of-month.
  const ordinalDay = /\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/gi;
  while ((m = ordinalDay.exec(lower)) !== null) {
    const dayNum = Number.parseInt(m[1], 10);
    if (dayNum < 1 || dayNum > 31) continue;
    let iso = dayNum >= day ? isoAt9(year, month, dayNum) : isoAt9(year, month + 1, dayNum);
    add(m.index, m[0], iso, `the ${dayNum}${m[2]}`);
  }

  found.sort((a, b) => a.index - b.index);
  const seenRaw = new Set<string>();
  const refs: SimDateRef[] = [];
  for (const entry of found) {
    if (seenRaw.has(entry.ref.raw)) continue;
    seenRaw.add(entry.ref.raw);
    refs.push(entry.ref);
  }
  return refs;
}

/* ------------------------------------------------------------------ */
/* People                                                               */
/* ------------------------------------------------------------------ */

/**
 * Extract people: relation words (anywhere, any case) and capitalized
 * mid-sentence names (sentence starts, stopwords and known places excluded).
 */
function extractPeople(text: string): SimPersonRef[] {
  const people: SimPersonRef[] = [];
  const seen = new Set<string>();
  const lower = text.toLowerCase();

  for (const [word, canonical] of Object.entries(RELATION_WORDS)) {
    const re = new RegExp(`\\b${word.replace(/-/g, "\\-")}s?\\b`, "i");
    if (re.test(lower) && !seen.has(`rel:${canonical}`)) {
      seen.add(`rel:${canonical}`);
      people.push({ name: null, relation: canonical });
    }
  }

  const sentences = text.split(/[.!?]+\s+|\n+/);
  for (const sentence of sentences) {
    const tokens = sentence.trim().split(/[\s,;:]+/);
    for (let i = 1; i < tokens.length; i += 1) {
      let token = tokens[i];
      if (token === undefined) continue;
      token = token.replace(/['’]s$/, "").replace(/[.!?,"']+$/, "");
      if (!/^[A-Z][a-z]{2,}$/.test(token)) continue;
      if (STOP_CAPS.has(token)) continue;
      const key = `name:${token.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      people.push({ name: token, relation: null });
    }
  }
  return people;
}

/* ------------------------------------------------------------------ */
/* Amounts                                                              */
/* ------------------------------------------------------------------ */

/**
 * Extract monetary amounts: symbol-prefixed (₹/$/€/£), suffixed shorthand
 * (25k, 3 lakh, 1.2 cr) and currency-word forms (both orders). Duplicate
 * value+currency pairs collapse to the first match.
 */
function extractAmounts(text: string): SimAmountRef[] {
  const found: { index: number; raw: string; value: number; currency: string; symbol: string | null }[] = [];
  const numeric = "([\\d,]+(?:\\.\\d+)?)";
  const suffix = "(k|cr|crores?|lakhs?|lacs?)";

  const patterns: RegExp[] = [
    // ₹25,000 / $5k / €1.2cr
    new RegExp(`([₹$€£])\\s?${numeric}\\s?${suffix}?`, "g"),
    // 25k / 3 lakhs / 1.2 cr (no symbol → INR shorthand default)
    new RegExp(`\\b${numeric}\\s?${suffix}\\b`, "g"),
    // 25,000 rupees / 40 USD / 500 dollars
    new RegExp(`${numeric}\\s?(rupees|rs\\.?|inr|dollars?|usd|euros?|eur|pounds?|gbp|quid)\\b`, "gi"),
    // rupees 25,000 / USD 40
    new RegExp(`\\b(rupees|rs\\.?|inr|dollars?|usd|euros?|eur|pounds?|gbp|quid)\\s?${numeric}\\b`, "gi"),
  ];

  let m: RegExpExecArray | null;
  for (const pattern of patterns) {
    while ((m = pattern.exec(text)) !== null) {
      // Symbol-prefixed form.
      if (m.length >= 3 && /^[₹$€£]$/.test(m[1] ?? "")) {
        const numPart = m[2];
        const suffixPart = m[3];
        if (numPart === undefined) continue;
        const base = Number.parseFloat(numPart.replace(/,/g, ""));
        const mult = suffixPart ? MULTIPLIERS[suffixPart.toLowerCase()] ?? 1 : 1;
        found.push({
          index: m.index,
          raw: m[0],
          value: base * mult,
          currency: CURRENCY_MAP[m[1]] ?? "XXX",
          symbol: m[1],
        });
        continue;
      }
      // Suffixed shorthand (no symbol).
      if (m.length >= 3 && m[2] !== undefined && MULTIPLIERS[(m[2] ?? "").toLowerCase()] !== undefined) {
        const numPart = m[1];
        const suffixPart = m[2];
        if (numPart === undefined) continue;
        const base = Number.parseFloat(numPart.replace(/,/g, ""));
        found.push({
          index: m.index,
          raw: m[0],
          value: base * (MULTIPLIERS[suffixPart.toLowerCase()] ?? 1),
          currency: "INR",
          symbol: null,
        });
        continue;
      }
      // Currency-word forms: number+word or word+number.
      if (m.length >= 3) {
        const first = m[1] ?? "";
        const second = m[2] ?? "";
        const isNumFirst = /^[\d,.]+$/.test(first);
        const numPart = isNumFirst ? first : second;
        const wordPart = isNumFirst ? second : first;
        const base = Number.parseFloat(numPart.replace(/,/g, ""));
        if (!Number.isFinite(base)) continue;
        const currency = CURRENCY_MAP[wordPart.toLowerCase().replace(/\.$/, "")] ?? "XXX";
        found.push({
          index: m.index,
          raw: m[0],
          value: base,
          currency,
          symbol: null,
        });
      }
    }
  }

  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const refs: SimAmountRef[] = [];
  for (const entry of found) {
    const key = `${entry.currency}:${entry.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { index: _index, ...ref } = entry;
    void _index;
    refs.push(ref);
  }
  return refs;
}

/* ------------------------------------------------------------------ */
/* Moods                                                                */
/* ------------------------------------------------------------------ */

/** Extract mood adjectives with intensity from adjacent intensifiers. */
function extractMoods(text: string): SimMoodRef[] {
  const lower = text.toLowerCase();
  const moods: SimMoodRef[] = [];
  const seen = new Set<string>();
  for (const mood of MOOD_WORDS) {
    const re = new RegExp(`\\b${mood}\\b`, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (seen.has(mood)) continue;
      seen.add(mood);
      // Look ~24 chars back for an intensifier.
      const before = lower.slice(Math.max(0, m.index - 24), m.index);
      const strongHit = STRONG_INTENSIFIERS.some((word) => new RegExp(`\\b${word}\\s+$`).test(before));
      const mildHit = MILD_INTENSIFIERS.some((word) => new RegExp(`\\b${word}\\s+(?:of\\s+|a\\s+)?$`).test(before));
      const intensity: SimMoodRef["intensity"] = strongHit ? "strong" : mildHit ? "mild" : "moderate";
      const rawMatch = text.slice(Math.max(0, m.index - 24), m.index).trim().split(/\s+/).slice(-1)[0];
      const raw = intensity === "moderate" ? m[0] : `${rawMatch} ${m[0]}`;
      moods.push({ mood, intensity, raw: raw.trim() });
      break; // one record per mood word is enough
    }
  }
  return moods;
}

/* ------------------------------------------------------------------ */
/* Subjects & preferences                                               */
/* ------------------------------------------------------------------ */

/** Extract topic nouns for the message's own space (order of appearance). */
function extractSubjects(text: string, space: Space): string[] {
  const topics = space === "home" ? HOME_SUBJECTS : DESK_SUBJECTS;
  const lower = text.toLowerCase();
  const found: { index: number; subject: string }[] = [];
  for (const topic of topics) {
    const re = new RegExp(`\\b${topic}\\b`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(lower)) !== null) {
      found.push({ index: m.index, subject: topic });
    }
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const subjects: string[] = [];
  for (const entry of found) {
    if (seen.has(entry.subject)) continue;
    seen.add(entry.subject);
    subjects.push(entry.subject);
    if (subjects.length >= 5) break;
  }
  return subjects;
}

const PREFERENCE_NOUNS =
  "flights?|seats?|hotels?|trains?|buses?|cabs?|calls?|meetings?|times?|slots?|mornings?|evenings?|foods?|dishes?|coffee|tea|wine|beer|rooms?|cars?|check-?ins?";

const AVOID_VERBS = "hate|hates|disliked?|dislikes|avoid|avoids|can'?t stand|don'?t like|do not like|doesn'?t like";
const PREFER_VERBS = "love|loves|prefer|prefers|like|likes";

/**
 * Extract stated preferences: "I hate early flights" →
 * { key: "avoidsEarlyFlights", topic: "early flights", avoid: true }.
 * Avoid-verbs beat prefer-verbs when both appear before the same noun.
 */
function extractPreferences(text: string): SimPreferenceRef[] {
  const combined = new RegExp(
    `\\b(?:i\\s+)?(${AVOID_VERBS}|${PREFER_VERBS})\\s+((?:[a-z-]+\\s+){0,2}?${PREFERENCE_NOUNS})\\b`,
    "gi"
  );
  const refs: SimPreferenceRef[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = combined.exec(text)) !== null) {
    const verb = (m[1] ?? "").toLowerCase();
    const topic = (m[2] ?? "").toLowerCase().trim();
    if (topic.length === 0) continue;
    const avoid = new RegExp(`^(${AVOID_VERBS})$`, "i").test(verb);
    const key = `${avoid ? "avoids" : "prefers"}${topic
      .split(/[\s-]+/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join("")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ key, topic, raw: m[0], avoid });
  }
  return refs;
}

/* ------------------------------------------------------------------ */
/* Flags                                                                */
/* ------------------------------------------------------------------ */

/** Compute the wording flags the planner and persona key on. */
function extractFlags(text: string): SimIntentFlags {
  const taskTitleMatch =
    /(?:task|to-?do|todo|board|ticket|backlog)\s*[:\-]\s*(.{3,120})/i.exec(text) ??
    /["“]([^"”]{3,120})["”]/.exec(text);
  const taskTitle = taskTitleMatch === null ? null : (taskTitleMatch[1] ?? null);

  let destination: string | null = null;
  for (const [cityLower, canonical] of Object.entries(KNOWN_CITIES)) {
    if (new RegExp(`\\b${cityLower}\\b`, "i").test(text)) {
      destination = canonical;
      break;
    }
  }

  return {
    bookingWording: /\b(book|booking|books|reserve|reservation|confirm(?:ing)?|ticketed)\b/i.test(text),
    sendInvoiceWording:
      /\b(?:send|sending|sent|email|mail|mailing)\s+(?:the\s+|that\s+|this\s+)?invoice\b/i.test(text) ||
      /\bmark\s+(?:the\s+)?invoice\s+(?:as\s+)?sent\b/i.test(text) ||
      /\binvoice\b[^.]*\b(?:sent|send)\b/i.test(text),
    replyWording: /\b(?:reply|replies|respond|responding|answer|answering|follow-?up)\b/i.test(text),
    journalWording:
      /\b(?:journal|diary|log)\s+(?:this|it|about|that|on this|on it)\b/i.test(text) ||
      /\b(?:write|get) this down\b/i.test(text),
    healthDataMentioned:
      /\b(?:lab|labs|blood work|blood test|test results?|lab report|report|prescription|dosage|mg\/dl|mmol|results)\b/i.test(text),
    lightnessMarker: /(haha|hehe|lol|lmao|😀|😄|😂|🤣|😊|🙂|❤|!)/i.test(text),
    taskTitle: taskTitle === null ? null : taskTitle.trim(),
    destination,
  };
}

/* ------------------------------------------------------------------ */
/* Entry point                                                          */
/* ------------------------------------------------------------------ */

/**
 * Extract every entity the sim brain cares about from one message.
 * Deterministic given (text, space, clock) — the clock is injected, so
 * fixedClock tests are stable. See the interface docs above for fields.
 */
export function extract(text: string, space: Space, clock: Clock): SimEntities {
  const now = clock.now();
  return {
    dates: extractDates(text, now),
    people: extractPeople(text),
    amounts: extractAmounts(text),
    moods: extractMoods(text),
    subjects: extractSubjects(text, space),
    preferences: extractPreferences(text),
    flags: extractFlags(text),
  };
}

/** Human label for a person ref ("Mom" for a relation, else the name). */
export function personLabel(person: SimPersonRef): string {
  if (person.name !== null) return person.name;
  const relation = person.relation ?? "them";
  return relation.charAt(0).toUpperCase() + relation.slice(1);
}

/** "2027-01-08T09:00:00.000Z" → "Friday, Jan 8" (UTC, deterministic). */
export function formatDayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const weekday = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][date.getUTCDay()];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getUTCMonth()];
  return `${weekday}, ${month} ${date.getUTCDate()}`;
}
