/**
 * Work Intelligence: which business function a Work request serves and
 * which work profile the person speaks from.
 *
 * Both answers are derived from the request text with ordered, weighted rules:
 * no model call, no clock, no randomness. The same text always classifies the
 * same way, a tie keeps the earlier entry of the canonical order, unknown text
 * falls back to documented defaults, and the rendered hint is fail-open - a
 * routing line may never break a turn.
 */
import type { EngineId } from '@shared/engines'

/* ── The two axes ──────────────────────────────────────────────────────── */

/** The eight business functions of the Work product plan, in order. */
export const WORK_FUNCTIONS = [
  'Discover',
  'Decide',
  'Build',
  'Market',
  'Sell',
  'Operate',
  'Organize',
  'Scale'
] as const
export type WorkFunction = (typeof WORK_FUNCTIONS)[number]

/** The two ways a person shows up at work. */
export const WORK_PROFILES = ['business_operator', 'professional_coworker'] as const
export type WorkProfile = (typeof WORK_PROFILES)[number]

export const WORK_PROFILE_LABELS: Record<WorkProfile, string> = {
  business_operator: 'Business Operator',
  professional_coworker: 'Professional Coworker'
}

/* ── Documented defaults ──────────────────────────────────────────────────
 * A default is a decision, not an absence: it is what the hint says when the
 * text carries no evidence, and it is chosen to be the least harmful guess.
 */

/**
 * No function signal at all lands on Operate: running the business is the
 * neutral bucket, so the guidance stays about closing loops instead of
 * inventing a research, sales or hiring agenda. The confidence is low because
 * it is an 8-way guess made with no evidence.
 */
export const DEFAULT_WORK_FUNCTION: WorkFunction = 'Operate'
export const DEFAULT_FUNCTION_CONFIDENCE = 0.2

/**
 * No profile signal at all lands on Professional Coworker: it is the narrower
 * posture (execute a brief, confirm scope) and never assumes the person owns
 * the company. A wrong operator guess would hand out owner-level framing - a
 * budget call, a company-wide decision - that an employee must not receive by
 * accident. Confidence is low because it is a 2-way guess made without
 * evidence.
 */
export const DEFAULT_WORK_PROFILE: WorkProfile = 'professional_coworker'
export const DEFAULT_PROFILE_CONFIDENCE = 0.3

/* ── Ordered weighted rules ─────────────────────────────────────────────── */

interface WeightedRule<T extends string> {
  /** The outcome this rule is evidence for. */
  id: T
  /** Stable short label recorded in `matched` when the rule fires. */
  label: string
  /** Case-insensitive and stateless (no `g` flag), so testing is pure. */
  pattern: RegExp
  weight: number
}

/**
 * Business-function evidence, grouped in the canonical order above.
 *
 * Within a function higher-weight rules are the more specific phrasings, so
 * `matched` reads from the specific to the general. Across functions the
 * weights are comparable: a specific phrase (3) beats a generic verb (1-2),
 * and a request that stacks two specific cues wins over one stray verb.
 */
const FUNCTION_RULES: ReadonlyArray<WeightedRule<WorkFunction>> = [
  // Discover: understand the market, the customer, the data.
  { id: 'Discover', label: 'competitors', pattern: /\b(competitors?|competitive (landscape|analysis|research|intel)|market (research|analysis|landscape|sizing|study))\b/i, weight: 3 },
  { id: 'Discover', label: 'research', pattern: /\b(research|investigate|explore|survey|scan|audit|benchmark)\b/i, weight: 2 },
  { id: 'Discover', label: 'find', pattern: /\b(find|identify|discover|learn about|look into|map out|understand)\b/i, weight: 2 },
  { id: 'Discover', label: 'customer-insight', pattern: /\b(customer|user|market) (research|interviews?|segments?|needs|insights?)\b/i, weight: 2 },
  { id: 'Discover', label: 'analysis', pattern: /\b(analy[sz]e|analysis|insights?|trends?|sources?|data)\b/i, weight: 1 },

  // Decide: choose a direction, weigh options, set a position.
  { id: 'Decide', label: 'should-we', pattern: /\bshould (we|i|you|they)\b/i, weight: 3 },
  { id: 'Decide', label: 'decision', pattern: /\b(decide|decision|choose|choice|pick|recommend(ation)?|trade-?offs?|pros and cons|go\/no-?go)\b/i, weight: 2 },
  { id: 'Decide', label: 'evaluate', pattern: /\b(evaluate|assess|compare|prioriti[sz]e|weigh|judge|worth it)\b/i, weight: 2 },
  { id: 'Decide', label: 'pricing-decision', pattern: /\b(raise|lower|change|set|adjust) (our |the )?(prices?|pricing)\b/i, weight: 2 },
  { id: 'Decide', label: 'strategy', pattern: /\b(strategy|strategic|positioning|direction|options?)\b/i, weight: 1 },

  // Build: produce the plan, the document, the artifact, the system.
  { id: 'Build', label: 'draft', pattern: /\b(draft|write up|compose|outline|sketch|prototype|template)\b/i, weight: 3 },
  { id: 'Build', label: 'plan', pattern: /\b(plans?|planning|roadmap|playbook|sop|runbook|checklist|brief)\b/i, weight: 2 },
  { id: 'Build', label: 'create', pattern: /\b(create|build|make|produce|prepare|generate|design|implement|set up|assemble)\b/i, weight: 2 },
  { id: 'Build', label: 'artifact', pattern: /\b(deck|slides?|document|doc|memo|report|spec|proposal|landing page|wireframe)\b/i, weight: 1 },

  // Market: the audience, the message, the campaign.
  { id: 'Market', label: 'ads', pattern: /\b(ads?|adverts?|advertising|ad copy|creatives?|campaigns?)\b/i, weight: 3 },
  { id: 'Market', label: 'brand', pattern: /\b(brand(ing)?|messaging|positioning|taglines?|value prop(osition)?)\b/i, weight: 2 },
  { id: 'Market', label: 'content', pattern: /\b(content|blog|newsletter|social media|seo|copywriting|email sequence|landing page copy)\b/i, weight: 2 },
  { id: 'Market', label: 'marketing', pattern: /\b(marketing|go-?to-?market|gtm|launch (post|announcement|comms|email)|promotion|demand gen)\b/i, weight: 3 },
  { id: 'Market', label: 'audience', pattern: /\b(audience|personas?|channels?)\b/i, weight: 1 },

  // Sell: the pipeline, the buyer, the close.
  { id: 'Sell', label: 'leads', pattern: /\b(leads?|prospects?|pipeline|opportunit(y|ies)|deals?)\b/i, weight: 3 },
  { id: 'Sell', label: 'follow-up', pattern: /\b(follow(ing)? up|reach out|outreach|cold (call|email)|prospecting)\b/i, weight: 2 },
  { id: 'Sell', label: 'proposal', pattern: /\b(quotes?|proposals?|pitches?|objections?|negotiat(e|ion)|renewals?)\b/i, weight: 2 },
  { id: 'Sell', label: 'close', pattern: /\b(close (a |the )?deal|convert|upsell|cross-?sell|churn)\b/i, weight: 2 },
  { id: 'Sell', label: 'crm', pattern: /\b(crm|deal stage|call notes|contact record)\b/i, weight: 1 },

  // Operate: keep the business running day to day.
  { id: 'Operate', label: 'invoices', pattern: /\b(invoices?|billing|receipts?|payments?|payroll|expenses?|reimburse(ment)?)\b/i, weight: 3 },
  { id: 'Operate', label: 'reconcile', pattern: /\b(reconcile|reconciliation|bookkeep(ing)?|ledger|accounts? (payable|receivable)|month-?end close)\b/i, weight: 3 },
  { id: 'Operate', label: 'operations', pattern: /\b(operations|ops|process(es|ing)?|workflow|logistics|inventory|suppliers?|vendors?|fulfil+ment)\b/i, weight: 2 },
  { id: 'Operate', label: 'support', pattern: /\b(support (tickets?|queue|inbox)|customer service|help ?desk|troubleshoot|refunds?)\b/i, weight: 2 },
  { id: 'Operate', label: 'admin', pattern: /\b(compliance|polic(y|ies)|contracts?|schedule|calendar|meeting notes|minutes|data entry|back ?office)\b/i, weight: 1 },
  { id: 'Operate', label: 'financials', pattern: /\b(revenue|profit|loss|margin|burn rate|runway|cash ?flow|financials?|p&l)\b/i, weight: 1 },

  // Organize: the people and the structure around them.
  { id: 'Organize', label: 'hire', pattern: /\b(hir(e|ing)|recruit(ing|ment)?|job (post|description|spec)|interviews?|candidates?|headcount)\b/i, weight: 3 },
  { id: 'Organize', label: 'people-ops', pattern: /\b(onboard(ing)?|offboard(ing)?|performance review|1:1s?|feedback|promotion|compensation|salary bands?)\b/i, weight: 2 },
  { id: 'Organize', label: 'org-design', pattern: /\b(org(anization)? (chart|design|structure)|roles?|responsibilities|team structure|reporting lines?|process owner)\b/i, weight: 2 },
  { id: 'Organize', label: 'manage', pattern: /\b(manage|mentor|coach|delegate|standup|team meeting)\b/i, weight: 1 },

  // Scale: grow the shape of the company, not just its output.
  { id: 'Scale', label: 'expand', pattern: /\b(expand|expansion|scale|scaling|growth|grow|second (location|branch|store|office|market)|new (location|market|branch|office)|franchise|international)\b/i, weight: 3 },
  { id: 'Scale', label: 'open-location', pattern: /\bopen (a |the )?(second|new|another) (branch|store|office|location)\b/i, weight: 3 },
  { id: 'Scale', label: 'fundraise', pattern: /\b(fundrais(e|ing)|(raise|raising)\b[^.!?\n]{0,24}\b(round|funding|capital)|series [a-d]|investors?|valuation|cap table|term sheet)\b/i, weight: 2 },
  { id: 'Scale', label: 'systems', pattern: /\b(systems?|automat(e|ion)|standardize|replicate|delegate)\b/i, weight: 1 },
  { id: 'Scale', label: 'acquisition', pattern: /\b(acqui(re|sition)|merger?|partnerships?)\b/i, weight: 2 }
]

/**
 * Work-profile evidence from the text.
 *
 * The split is about who the person is in this request, not about the topic:
 * ownership and company-building language (the person can commit the company)
 * points at Business Operator; assigned-task and team language (the person
 * works inside someone else's company) points at Professional Coworker.
 */
const PROFILE_TEXT_RULES: ReadonlyArray<WeightedRule<WorkProfile>> = [
  // Business Operator: ownership and company-building.
  { id: 'business_operator', label: 'ownership', pattern: /\b(my|our)\s+(company|business|startup|firm|agency|shop|store|brand|revenue|payroll|p&l|profit|runway|budget|board|investors?|shareholders?|equity)\b/i, weight: 4 },
  { id: 'business_operator', label: 'founder-exec', pattern: /\b(founder|co-?founder|ceo|cto|coo|cfo|chief [a-z]+ officer|owner|entrepreneur|managing (director|partner))\b/i, weight: 4 },
  { id: 'business_operator', label: 'company-decision', pattern: /\bshould (we|i)\b/i, weight: 3 },
  { id: 'business_operator', label: 'we-posture', pattern: /\bwe('re| are| will| want| need| should)\b/i, weight: 2 },
  { id: 'business_operator', label: 'fundraising', pattern: /\b(fundrais(e|ing)|(raise|raising)\b[^.!?\n]{0,24}\b(round|funding|capital)|series [a-d]|valuation|cap table|term sheet|investors?)\b/i, weight: 4 },
  { id: 'business_operator', label: 'expansion', pattern: /\b(expand|expansion|second (location|branch|store|office)|new (market|branch|location)|franchise|incorporat|acquisition|acquire)\b/i, weight: 2 },
  { id: 'business_operator', label: 'strategy', pattern: /\b(strategy|strategic|vision|mission|business model|unit economics|margin|pricing)\b/i, weight: 1 },
  { id: 'business_operator', label: 'leadership', pattern: /\b(my|our)\s+(leadership|executive|board|direct reports?)\b/i, weight: 3 },

  // Professional Coworker: assigned work and team context.
  { id: 'professional_coworker', label: 'manager', pattern: /\b(my|our)\s+(manager|boss|team lead|supervisor)\b/i, weight: 4 },
  { id: 'professional_coworker', label: 'assigned-work', pattern: /\b(assigned|assignment|tickets?|backlog|sprint|stand-?up|deadline|deliverable|scope of work|stakeholders?)\b/i, weight: 3 },
  { id: 'professional_coworker', label: 'client-work', pattern: /\b(client|engagement)\b/i, weight: 3 },
  { id: 'professional_coworker', label: 'role-statement', pattern: /\b(as an?|i'?m an?|i am an?|in my role as)\s+(employee|specialist|analyst|engineer|developer|designer|accountant|bookkeeper|marketer|sales|recruiter|hr|coordinator|assistant|consultant|contractor|freelancer|manager|scientist|researcher)\b/i, weight: 5 },
  { id: 'professional_coworker', label: 'handoff', pattern: /\b(hand ?off|for my (team|manager|client)|review this|summarize this|prepare for (my|the) meeting)\b/i, weight: 2 }
]

/**
 * Work-profile evidence from an explicit role hint ("founder", "HR manager").
 * Scored against the hint only, never against the request text: a text that
 * mentions an accountant is not a claim that the person is one.
 *
 * A hint is deliberate self-description, so it weighs more than any single
 * text cue. Ambiguous titles (director, lead, manager) resolve to the employee
 * posture on purpose: ownership has to be stated to be assumed, and ownership
 * words in the text still override a generic title.
 */
const PROFILE_ROLE_RULES: ReadonlyArray<WeightedRule<WorkProfile>> = [
  { id: 'business_operator', label: 'role:owner', pattern: /\b(founder|co-?founder|ceo|cto|coo|cfo|chief|president|owner|proprietor|entrepreneur|managing (director|partner)|partner|executive|board member|self-?employed)\b/i, weight: 8 },
  { id: 'professional_coworker', label: 'role:employee', pattern: /\b(employee|specialist|analyst|engineer|developer|designer|accountant|bookkeeper|marketer|sales(rep|person)?|recruiter|hr|coordinator|assistant|consultant|contractor|freelancer|manager|director|lead|scientist|researcher|lawyer|paralegal|teacher|nurse|clerk|administrator)\b/i, weight: 8 }
]

/* ── Scoring ───────────────────────────────────────────────────────────── */

interface Tally {
  score: number
  matched: string[]
}

interface Scored<T extends string> {
  id: T
  score: number
  runnerUp: number
  matched: string[]
}

/** Sum every firing rule per outcome. Pure: `pattern.test` is stateless here. */
function tallyRules<T extends string>(
  text: string,
  rules: readonly WeightedRule<T>[],
  order: readonly T[]
): Map<T, Tally> {
  const totals = new Map<T, Tally>()
  for (const id of order) totals.set(id, { score: 0, matched: [] })
  for (const rule of rules) {
    if (!rule.pattern.test(text)) continue
    const total = totals.get(rule.id)
    if (!total) continue
    total.score += rule.weight
    total.matched.push(rule.label)
  }
  return totals
}

/**
 * Pick the winner from tallies. Ties keep the earlier entry of `order`, so the
 * result never depends on object or Map iteration order. `runnerUp` is the
 * best score among the other outcomes.
 */
function pickBest<T extends string>(totals: Map<T, Tally>, order: readonly T[]): Scored<T> {
  let id = order[0]
  let score = 0
  for (const candidate of order) {
    const candidateScore = totals.get(candidate)?.score ?? 0
    if (candidateScore > score) {
      id = candidate
      score = candidateScore
    }
  }

  let runnerUp = 0
  for (const candidate of order) {
    if (candidate === id) continue
    const candidateScore = totals.get(candidate)?.score ?? 0
    if (candidateScore > runnerUp) runnerUp = candidateScore
  }

  return { id, score, runnerUp, matched: totals.get(id)?.matched ?? [] }
}

function bestScored<T extends string>(
  text: string,
  rules: readonly WeightedRule<T>[],
  order: readonly T[]
): Scored<T> {
  return pickBest(tallyRules(text, rules, order), order)
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Confidence from evidence: a saturating strength term (more cues never
 * reaches certainty) times a margin factor (a close runner-up lowers it),
 * bounded to [0.05, 0.95] so a rule match never claims to be a certainty.
 */
function confidenceFor(winner: number, runnerUp: number): number {
  if (winner <= 0) return 0
  const strength = winner / (winner + 4)
  const margin = 0.5 + 0.5 * ((winner - runnerUp) / Math.max(1, winner))
  return round3(Math.min(0.95, Math.max(0.05, strength * margin + 0.1)))
}

/* ── Business function ─────────────────────────────────────────────────── */

export interface WorkFunctionInput {
  text: string
  engineId: 'work'
}

export interface WorkFunctionResult {
  fn: WorkFunction
  /** 0..1; saturates with evidence and falls when the runner-up is close. */
  confidence: number
  /** The winning function's rule labels, in rule order. */
  matched: string[]
}

export function classifyWorkFunction(input: WorkFunctionInput): WorkFunctionResult {
  if (input.engineId !== 'work') {
    // Defensive only: the signature already pins work. Zero confidence says
    // "not classified" rather than pretending a default is evidence.
    return { fn: DEFAULT_WORK_FUNCTION, confidence: 0, matched: [] }
  }
  const scored = bestScored(input.text, FUNCTION_RULES, WORK_FUNCTIONS)
  if (scored.score <= 0) {
    return { fn: DEFAULT_WORK_FUNCTION, confidence: DEFAULT_FUNCTION_CONFIDENCE, matched: [] }
  }
  return {
    fn: scored.id,
    confidence: confidenceFor(scored.score, scored.runnerUp),
    matched: scored.matched
  }
}

/* ── Work profile ──────────────────────────────────────────────────────── */

export interface WorkProfileInput {
  text: string
  /** What the person says they are ("founder", "HR manager"), when known. */
  userRoleHint?: string
}

export interface WorkProfileDecision {
  profile: WorkProfile
  /** 0..1; same evidence curve as the function classifier. */
  confidence: number
  /** Labels that fired for the winning profile, in rule order. */
  matched: string[]
}

/**
 * The full profile decision. The hint and the tests use this; product code
 * that only needs the answer calls {@link selectWorkProfile}.
 */
export function decideWorkProfile(input: WorkProfileInput): WorkProfileDecision {
  const text = input.text ?? ''
  const roleHint = (input.userRoleHint ?? '').trim()
  const totals = tallyRules(text, PROFILE_TEXT_RULES, WORK_PROFILES)
  if (roleHint) {
    const roleTotals = tallyRules(roleHint, PROFILE_ROLE_RULES, WORK_PROFILES)
    for (const [id, role] of roleTotals) {
      const total = totals.get(id)
      if (!total) continue
      total.score += role.score
      total.matched.push(...role.matched)
    }
  }
  const scored = pickBest(totals, WORK_PROFILES)
  if (scored.score <= 0) {
    return {
      profile: DEFAULT_WORK_PROFILE,
      confidence: DEFAULT_PROFILE_CONFIDENCE,
      matched: []
    }
  }
  return {
    profile: scored.id,
    confidence: confidenceFor(scored.score, scored.runnerUp),
    matched: scored.matched
  }
}

/** The profile alone: `business_operator` or `professional_coworker`. */
export function selectWorkProfile(input: WorkProfileInput): WorkProfile {
  return decideWorkProfile(input).profile
}

/* ── The prompt hint ───────────────────────────────────────────────────── */

/**
 * One line of guidance per business function: what a good turn in that
 * function does first. Kept short because this line rides in every work turn.
 */
const FUNCTION_GUIDANCE: Record<WorkFunction, string> = {
  Discover: 'Gather and verify evidence before proposing anything.',
  Decide: 'Lay out the options, the tradeoff, and one recommendation.',
  Build: 'Produce the real artifact, then check it before calling it done.',
  Market: 'Start from the audience and the offer, and keep claims honest.',
  Sell: 'Name the buyer, the next step, and the follow-up.',
  Operate: 'Reconcile the facts, close the loop, and flag what does not balance.',
  Organize: 'Make roles, ownership, and the next step for each person explicit.',
  Scale: 'Prove what works today before multiplying it.'
}

/** One line of guidance per work profile: the stance the person speaks from. */
const PROFILE_GUIDANCE: Record<WorkProfile, string> = {
  business_operator: 'You own the outcome: include budget, risk, and accountability.',
  professional_coworker:
    'You are executing a brief: confirm scope and the quality bar, then hand off cleanly.'
}

export interface WorkIntelligenceHintInput {
  text: string
  engineId: EngineId
  userRoleHint?: string
}

/**
 * The one-line Work Intelligence hint for a turn, or '' outside the work
 * engine. Home is never steered by work routing, and any failure
 * returns '' so the turn proceeds on the engine's own prompt (fail-open).
 */
export function workIntelligenceHint(input: WorkIntelligenceHintInput): string {
  if (input.engineId !== 'work') return ''
  try {
    const fn = classifyWorkFunction({ text: input.text, engineId: 'work' })
    const profile = decideWorkProfile({ text: input.text, userRoleHint: input.userRoleHint })
    return renderWorkHint(fn, profile)
  } catch {
    return ''
  }
}

/** Render the hint: function, profile, then one line of guidance. */
export function renderWorkHint(fn: WorkFunctionResult, profile: WorkProfileDecision): string {
  return `Work hint: ${fn.fn} / ${WORK_PROFILE_LABELS[profile.profile]}. ${FUNCTION_GUIDANCE[fn.fn]} ${PROFILE_GUIDANCE[profile.profile]}`
}
