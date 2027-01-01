/**
 * Personal Intelligence capability routing.
 *
 * Personal mode exists to help one person Understand, Think, Learn, Grow,
 * Manage, Thrive, Build and Connect. This module is the deterministic router
 * that reads one request and names the capability family it belongs to, so
 * prompt assembly can steer the turn toward the right posture.
 *
 * It is consulted ONLY for the personal engine: `engineId` is part of the
 * input, and any other engine gets the out-of-scope route (zero confidence,
 * no matches) no matter what the text is about. That is the containment
 * guarantee - a work request never receives personal routing just because it
 * mentions money, family or feelings.
 *
 * No model call, no randomness, no clock: the same text always routes the
 * same way.
 */

/** The eight capabilities Personal mode exists to help one person with. */
export const PERSONAL_FAMILIES = [
  'Understand',
  'Think',
  'Learn',
  'Grow',
  'Manage',
  'Thrive',
  'Build',
  'Connect'
] as const

export type PersonalFamily = (typeof PERSONAL_FAMILIES)[number]

export interface PersonalCapabilityInput {
  /** The request text to route. */
  text: string
  /**
   * The engine the turn runs under. Personal routing is only defined for the
   * personal engine; every other engine is out of scope by construction.
   */
  engineId: 'personal'
}

export interface PersonalCapabilityRoute {
  family: PersonalFamily
  /**
   * 0..1. Exactly 0 means out of scope (not the personal engine); a low value
   * means the text matched no capability keyword and the default was used.
   */
  confidence: number
  /** The keyword hits that drove the route, lowercased, in rule order. */
  matched: string[]
}

/**
 * A request that matched nothing is safest treated as something to understand
 * first - restate it, then answer - so the default is Understand.
 */
export const DEFAULT_PERSONAL_FAMILY: PersonalFamily = 'Understand'

/** Confidence for a personal request that matched no capability keyword. */
export const DEFAULT_PERSONAL_CONFIDENCE = 0.2

/** One line of guidance per family, appended to the prompt as the focus hint. */
export const PERSONAL_FAMILY_GUIDANCE: Readonly<Record<PersonalFamily, string>> = {
  Understand: 'Make it clear: restate the request plainly, then explain what matters.',
  Think: 'Reason it through together: lay out the options and trade-offs, then a recommendation.',
  Learn: 'Teach for retention: a short path from where they are to the skill, with practice to try.',
  Grow: 'Turn it into progress: one next step, a cadence, and how they will see the change.',
  Manage: 'Get the logistics out of their head: a concrete plan, the dates, and the next action.',
  Thrive: 'Attend to the person first: acknowledge the strain, then one low-effort next step.',
  Build: 'Make something real: scope it, then produce the artifact or the plan to build it.',
  Connect: 'Help them show up for their people: what to say, when, and a follow-up.'
}

interface FamilyRule {
  family: PersonalFamily
  patterns: readonly RegExp[]
}

/*
 * Order is the tie-break: when two families match the same number of
 * patterns, the earlier rule wins. Person-first families sit above
 * topic-shaped ones, so "I am anxious about my exam" routes to Thrive, not
 * Learn. Patterns are case-insensitive and never global - a /g regex keeps
 * state in lastIndex between .exec calls and would make routing depend on how
 * many times it had run before.
 */
const FAMILY_RULES: readonly FamilyRule[] = [
  {
    family: 'Thrive',
    patterns: [
      /\b(burn(?:ed|t)?[ -]?out|overwhelmed|exhausted|drained|stressed|stress|anxious|anxiety|panic|depressed|lonely|sad|grieving)\b/i,
      /\b(sleep|insomnia|tired|rest|nap|energy|fatigue)\b/i,
      /\b(workout|exercise|gym|yoga|diet|nutrition|health|doctor|dentist|therapy|therapist|sick|pain|headache)\b/i,
      /\b(self[ -]?care|meditat(?:e|ion)|breath(?:e|ing)|mood|happ(?:y|ier|iness)|wellbeing|well-being)\b/i
    ]
  },
  {
    family: 'Connect',
    patterns: [
      /\b(relationships?|partner|spouse|wife|husband|boyfriend|girlfriend|family|friends?|kids?|children|parents?|siblings?|brother|sister|mom|dad|mother|father)\b/i,
      /\b(reach out|catch up|apolog(?:y|ize)|birthday|anniversary|wedding|dating|date night|check in on)\b/i,
      /\b(network(?:ing)?|mentor|neighbou?r|community|conversation)\b/i
    ]
  },
  {
    family: 'Learn',
    patterns: [
      /\b(learn|learning|study|studying|teach me|course|lesson|tutorial|homework|exam|practice|skill|master|read about|book about)\b/i
    ]
  },
  {
    family: 'Think',
    patterns: [
      /\b(think|thinking|reason|reasoning|decision|decide|should i|pros and cons|trade[ -]?offs?|weigh|options|brainstorm|reflect|consider|dilemma|stuck)\b/i
    ]
  },
  {
    family: 'Grow',
    patterns: [
      /\b(habits?|goals?|improve|improvement|growth|progress|streak|routine|discipline|journal|milestone|better at|self[ -]?improve|grow)\b/i
    ]
  },
  {
    family: 'Manage',
    patterns: [
      /\b(plan|planning|schedule|calendar|trip|travel|vacation|book|booking|reserve|reservation|organize|admin|inbox|email|errand|appointment|renew|renewal|deadline|reminder|manage|managing|chores?|bills?|prepare|prep)\b/i
    ]
  },
  {
    family: 'Build',
    patterns: [
      /\b(build|building|make|create|write|draft|design|code|coding|project|resume|cv|portfolio|prototype|launch)\b/i,
      /\b(money|budget|budgeting|finance|finances|financial|invest|investing|savings|save|debt|spend|spending|income|tax|taxes|mortgage|rent|salary|raise|wealth|retirement|pension)\b/i
    ]
  },
  {
    family: 'Understand',
    patterns: [
      /\b(understand|explain|summari[sz]e|summary|meaning|means?|clarify|describe|compare|difference|analy[sz]e|analysis|interpret)\b/i
    ]
  }
]

/** The route used when nothing matched: the default family at low confidence. */
export function defaultPersonalCapabilityRoute(): PersonalCapabilityRoute {
  return { family: DEFAULT_PERSONAL_FAMILY, confidence: DEFAULT_PERSONAL_CONFIDENCE, matched: [] }
}

function matchedPatterns(text: string, patterns: readonly RegExp[]): string[] {
  const hits: string[] = []
  const seen = new Set<string>()
  for (const pattern of patterns) {
    /* The rule patterns stay non-global so no lastIndex ever leaks between
     * calls; a per-call /g clone lets String.match collect every hit. */
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
    for (const hit of text.match(new RegExp(pattern.source, flags)) ?? []) {
      const normalized = hit.toLowerCase()
      if (seen.has(normalized)) continue
      seen.add(normalized)
      hits.push(normalized)
    }
  }
  return hits
}

/**
 * Route one request to its Personal Intelligence family.
 *
 * The engine gate is checked before any text is read: outside the personal
 * engine there is no personal capability to route to, whatever the words say.
 * Inside it, ordered keyword rules score each family and the highest score
 * wins; equal scores go to the earlier rule. Never throws for well-typed
 * input, and never consults a model.
 */
export function classifyPersonalCapability(input: PersonalCapabilityInput): PersonalCapabilityRoute {
  if (input?.engineId !== 'personal') {
    return { family: DEFAULT_PERSONAL_FAMILY, confidence: 0, matched: [] }
  }
  const text = typeof input.text === 'string' ? input.text.replace(/\s+/g, ' ').trim() : ''
  if (!text) return defaultPersonalCapabilityRoute()

  let bestFamily: PersonalFamily | undefined
  let bestMatched: string[] = []
  for (const rule of FAMILY_RULES) {
    const matched = matchedPatterns(text, rule.patterns)
    if (matched.length > bestMatched.length) {
      bestFamily = rule.family
      bestMatched = matched
    }
  }
  if (!bestFamily) return defaultPersonalCapabilityRoute()

  return {
    family: bestFamily,
    confidence: Math.min(0.95, 0.55 + bestMatched.length * 0.15),
    matched: bestMatched
  }
}

/** The concise prompt line: family, confidence, and its one-line guidance. */
export function renderPersonalCapabilityHint(route: PersonalCapabilityRoute): string {
  return `Personal focus: ${route.family} (${Math.round(route.confidence * 100)}%) - ${PERSONAL_FAMILY_GUIDANCE[route.family]}`
}

/**
 * The fail-open entry point prompt assembly uses: a routing failure of any
 * kind (unreadable input, a future rule change) degrades to the default
 * family's hint instead of breaking the turn.
 */
export function personalCapabilityHint(input: PersonalCapabilityInput): string {
  try {
    return renderPersonalCapabilityHint(classifyPersonalCapability(input))
  } catch {
    return renderPersonalCapabilityHint(defaultPersonalCapabilityRoute())
  }
}
