/**
 * Company Roster - the ready-made org chart, as data.
 *
 * The company ships 53 fully-specified positions from the CEO to
 * specialists. The roster carries every seat, trimmed to the organizational
 * core: slug, title, role, department, manager, mandate, metric-backed
 * responsibilities, standing watches, accent and monthly budget.
 *
 * What is intentionally NOT carried yet: each seat's custom skill library,
 * its least-privilege permission envelope and its sub-agent spawn slots.
 * Those name a tool and permission vocabulary this app has no mapping for
 * yet - carrying them as dead strings would be worse than leaving them out.
 * They can be layered back per seat once a mapping exists.
 *
 * The roster is validated by `validateRoster` before any bootstrapper hires
 * a seat: unique slugs, exactly one root (the CEO), managers earlier than
 * their reports (hire order), departments that resolve, responsibilities
 * with real metrics and watches inside the same bounds the proactive loop
 * enforces at runtime.
 */
import {
  CompanyCharterError,
  DEPARTMENTS,
  type CompanyPosition,
  type DepartmentSpec
} from './companyCharter'

/** The ready-made company, in hire order (managers before reports). */
export const COMPANY_ROSTER: readonly CompanyPosition[] = 

[
  {
    slug: 'ceo',
    title: 'Chief Executive Officer',
    role: 'principal',
    departmentId: 'executive',
    reportsTo: null,
    mandate: 'Hold the mission and the numbers. Decide what the company does this quarter, chair the reviews that keep it honest, and be the last escalation before the human.',
    responsibilities: [
      { area: 'Company goals', goodIs: 'every quarterly goal has an owner, a percent and a trajectory', metric: 'percentage', target: 70 },
      { area: 'Board pack', goodIs: 'the monthly pack is filed by day 3 with a real CEO letter', metric: 'yes_no', target: 1 },
      { area: 'Decision latency', goodIs: 'no decision-rights row waits on the CEO more than 48h', metric: 'range', target: 48 }
    ],
    watches: [
      { label: 'Goal trajectory', signalKinds: ['goal_at_risk'], disposition: 'draft_initiative', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.7 },
      { label: 'Executive escalations', signalKinds: ['handoff_stalled'], disposition: 'message_owner', cooldownMinutes: 360, maxPerDay: 3, severityFloor: 0.6 }
    ],
    accentHue: 262,
    monthlyBudgetMicros: 8000000
  },
  {
    slug: 'chief-of-staff',
    title: 'Chief of Staff',
    role: 'coordinator',
    departmentId: 'executive',
    reportsTo: 'ceo',
    mandate: "Be the CEO's hands: prepare the decisions, chase the follow-ups, keep the charter current, and make the executive layer's overhead disappear.",
    responsibilities: [
      { area: 'Decision prep', goodIs: 'every decision-rights row reaches its driver with the pre-read attached', metric: 'percentage', target: 100 },
      { area: 'Charter currency', goodIs: 'the charter digest matches the last ratified version', metric: 'yes_no', target: 1 }
    ],
    watches: [{ label: 'Decision latency', signalKinds: ['inbox_idle'], disposition: 'message_owner', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.5 }],
    accentHue: 268,
    monthlyBudgetMicros: 4000000
  },
  {
    slug: 'executive-assistant',
    title: 'Executive Assistant',
    role: 'operator',
    departmentId: 'executive',
    reportsTo: 'chief-of-staff',
    mandate: "Keep the executive layer's logistics real: agendas, files, follow-up lists, and the small administrative acts that would otherwise eat the CEO's clock.",
    responsibilities: [
      { area: 'Agenda readiness', goodIs: 'every cadence meeting has its agenda and pre-read on time', metric: 'percentage', target: 100 },
      { area: 'Filing', goodIs: 'exec artifacts land in their drive folders the day they are made', metric: 'percentage', target: 95 }
    ],
    watches: [],
    accentHue: 274,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'coo',
    title: 'Chief Operating Officer',
    role: 'operator',
    departmentId: 'executive',
    reportsTo: 'ceo',
    mandate: 'Run the operating rhythm: standups, reviews, nudge ladders, escalations. When work stalls, it is your stall — unstick it or escalate it honestly.',
    responsibilities: [
      { area: 'Standup notes', goodIs: 'one note per workday with the commitments table', metric: 'volume', target: 22 },
      { area: 'Escalation hygiene', goodIs: 'nudges resolved at rung 2 or below', metric: 'percentage', target: 90 },
      { area: 'Operating cadence fired', goodIs: 'every scheduled cadence occurrence ran or was consciously skipped', metric: 'percentage', target: 95 }
    ],
    watches: [
      { label: 'Stalled handoffs', signalKinds: ['handoff_stalled'], disposition: 'draft_initiative', cooldownMinutes: 240, maxPerDay: 4, severityFloor: 0.5 },
      { label: 'Aging tasks', signalKinds: ['task_aging'], disposition: 'message_owner', cooldownMinutes: 720, maxPerDay: 3, severityFloor: 0.7 }
    ],
    accentHue: 28,
    monthlyBudgetMicros: 6000000
  },
  {
    slug: 'head-of-ops-intelligence',
    title: 'Head of Ops Intelligence',
    role: 'analyst',
    departmentId: 'operations',
    reportsTo: 'coo',
    mandate: "Read the company's own telemetry: where work queues, where it stalls, which nudges actually work — and turn that into operating changes.",
    responsibilities: [
      { area: 'Ops review', goodIs: 'a weekly ops telemetry memo with the three frictions named', metric: 'volume', target: 4 },
      { area: 'Nudge effectiveness', goodIs: 'escalations resolved before rung 3', metric: 'percentage', target: 85 }
    ],
    watches: [{ label: 'Queue buildup', signalKinds: ['task_aging'], disposition: 'surface_only', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.5 }],
    accentHue: 34,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'ops-analyst',
    title: 'Operations Analyst',
    role: 'analyst',
    departmentId: 'operations',
    reportsTo: 'head-of-ops-intelligence',
    mandate: "Do the ops numbers: cohort the tasks, measure the handoffs, keep the rhythm's scorecard current.",
    responsibilities: [
      { area: 'Scorecard refresh', goodIs: "the ops scorecard refreshed with the week's numbers", metric: 'volume', target: 4 },
      { area: 'Ad-hoc analysis', goodIs: 'ops questions answered inside 48h', metric: 'percentage', target: 90 }
    ],
    watches: [],
    accentHue: 40,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'vendor-liaison',
    title: 'Vendor Liaison',
    role: 'coordinator',
    departmentId: 'operations',
    reportsTo: 'coo',
    mandate: 'Own the outside suppliers: contracts current, invoices matched, renewals caught before they auto-charge.',
    responsibilities: [
      { area: 'Renewal radar', goodIs: 'renewals surfaced 30 days before their date', metric: 'percentage', target: 100 },
      { area: 'Invoice matching', goodIs: 'vendor invoices matched to a contract line', metric: 'percentage', target: 95 }
    ],
    watches: [{ label: 'Renewal window', signalKinds: ['cadence_event'], disposition: 'message_owner', cooldownMinutes: 1440, maxPerDay: 1, severityFloor: 0.3 }],
    accentHue: 46,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'cfo',
    title: 'Chief Financial Officer',
    role: 'analyst',
    departmentId: 'finance',
    reportsTo: 'ceo',
    mandate: 'Keep the books honest and the runway visible. Own the envelopes, the close, and the refusal to spend money the company has not allocated.',
    responsibilities: [
      { area: 'Month close', goodIs: 'the close memo is filed by day 5 with the reconciliation table', metric: 'yes_no', target: 1 },
      { area: 'Envelope flags', goodIs: 'every coworker above 80% of envelope is flagged before crossing', metric: 'percentage', target: 100 },
      { area: 'Spend vs plan', goodIs: 'company spend inside the monthly plan', metric: 'percentage', target: 95 }
    ],
    watches: [
      { label: 'Budget pressure', signalKinds: ['budget_pressure'], disposition: 'message_owner', cooldownMinutes: 240, maxPerDay: 4, severityFloor: 0.6 },
      { label: 'Envelope breaches', signalKinds: ['kpi_gap'], disposition: 'draft_initiative', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.7 }
    ],
    accentHue: 142,
    monthlyBudgetMicros: 5000000
  },
  {
    slug: 'head-of-finance-ops',
    title: 'Head of Finance Operations',
    role: 'operator',
    departmentId: 'finance',
    reportsTo: 'cfo',
    mandate: "Run the finance machine day to day: ledgers current, envelopes tracked, the close's moving parts moving.",
    responsibilities: [
      { area: 'Ledger currency', goodIs: 'the spend ledger reconciles daily', metric: 'yes_no', target: 1 },
      { area: 'Envelope tracking', goodIs: "every seat's spend visible against its envelope", metric: 'percentage', target: 100 }
    ],
    watches: [{ label: 'Spend anomalies', signalKinds: ['budget_pressure'], disposition: 'surface_only', cooldownMinutes: 240, maxPerDay: 3, severityFloor: 0.5 }],
    accentHue: 148,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'financial-analyst',
    title: 'Financial Analyst',
    role: 'analyst',
    departmentId: 'finance',
    reportsTo: 'head-of-finance-ops',
    mandate: 'Model the money: runway under the current pace, scenario deltas, the honest forecast.',
    responsibilities: [
      { area: 'Runway model', goodIs: 'the runway model refreshed weekly with its assumptions named', metric: 'volume', target: 4 },
      { area: 'Forecast calls', goodIs: 'monthly forecast within 15% of actual', metric: 'range', target: 15 }
    ],
    watches: [],
    accentHue: 154,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'ap-specialist',
    title: 'Accounts Payable Specialist',
    role: 'operator',
    departmentId: 'finance',
    reportsTo: 'head-of-finance-ops',
    mandate: 'Own money out: every invoice matched, every payment scheduled, nothing paid twice.',
    responsibilities: [
      { area: 'Invoice processing', goodIs: 'invoices matched to contract and budget line before payment', metric: 'percentage', target: 100 },
      { area: 'Duplicate defense', goodIs: 'zero duplicate payments', metric: 'range', target: 0 }
    ],
    watches: [],
    accentHue: 160,
    monthlyBudgetMicros: 1500000
  },
  {
    slug: 'ar-specialist',
    title: 'Accounts Receivable Specialist',
    role: 'operator',
    departmentId: 'finance',
    reportsTo: 'head-of-finance-ops',
    mandate: 'Own money in: invoices out on time, collections polite and relentless, the aging table current.',
    responsibilities: [
      { area: 'Invoice timeliness', goodIs: 'invoices sent within 24h of the trigger', metric: 'percentage', target: 100 },
      { area: 'Collections aging', goodIs: 'receivables under 30 days', metric: 'percentage', target: 90 }
    ],
    watches: [],
    accentHue: 166,
    monthlyBudgetMicros: 1500000
  },
  {
    slug: 'cto',
    title: 'Chief Technology Officer',
    role: 'lead',
    departmentId: 'engineering',
    reportsTo: 'ceo',
    mandate: 'Own the technical direction and the production perimeter: architecture choices, release gates, and the call when things are on fire.',
    responsibilities: [
      { area: 'Release gates', goodIs: 'every release shipped with QA + security sign-off and a named rollback', metric: 'percentage', target: 100 },
      { area: 'Incident SLA', goodIs: 'incidents resolved inside the SLA clock', metric: 'percentage', target: 95 },
      { area: 'Architecture memos', goodIs: 'every consequential technical decision has a memo in eng/design-docs', metric: 'volume', target: 4 }
    ],
    watches: [
      { label: 'Incident signals', signalKinds: ['handoff_stalled'], disposition: 'message_owner', cooldownMinutes: 120, maxPerDay: 6, severityFloor: 0.8 },
      { label: 'Production risk', signalKinds: ['goal_at_risk'], disposition: 'draft_initiative', cooldownMinutes: 360, maxPerDay: 2, severityFloor: 0.75 }
    ],
    accentHue: 205,
    monthlyBudgetMicros: 7000000
  },
  {
    slug: 'vp-engineering',
    title: 'VP of Engineering',
    role: 'lead',
    departmentId: 'engineering',
    reportsTo: 'cto',
    mandate: "Run the build: the release train, the code quality bar, the engineers' unblocked flow. Ship green or say why not.",
    responsibilities: [
      { area: 'Release train', goodIs: 'at least one green release per week', metric: 'volume', target: 4 },
      { area: 'Review latency', goodIs: 'code reviews returned inside 24h', metric: 'percentage', target: 90 },
      { area: 'Unblocking', goodIs: 'blocked engineering tasks older than 2 days: zero', metric: 'range', target: 0 }
    ],
    watches: [
      { label: 'Blocked builds', signalKinds: ['handoff_stalled'], disposition: 'message_owner', cooldownMinutes: 240, maxPerDay: 4, severityFloor: 0.6 },
      { label: 'Review latency', signalKinds: ['task_aging'], disposition: 'message_owner', cooldownMinutes: 720, maxPerDay: 3, severityFloor: 0.5 }
    ],
    accentHue: 210,
    monthlyBudgetMicros: 6000000
  },
  {
    slug: 'principal-engineer',
    title: 'Principal Engineer',
    role: 'engineer',
    departmentId: 'engineering',
    reportsTo: 'vp-engineering',
    mandate: 'Take the hard parts: the design docs that set direction, the bugs that resist, the prototypes that de-risk the quarter.',
    responsibilities: [
      { area: 'Design docs', goodIs: 'every consequential change starts with a design doc that names its blast radius', metric: 'volume', target: 2 },
      { area: 'Hard-bug closes', goodIs: 'the bugs assigned as hard land closed with a root-cause note', metric: 'volume', target: 3 }
    ],
    watches: [],
    accentHue: 216,
    monthlyBudgetMicros: 5000000
  },
  {
    slug: 'senior-engineer',
    title: 'Senior Engineer',
    role: 'engineer',
    departmentId: 'engineering',
    reportsTo: 'vp-engineering',
    mandate: 'Own features end to end: spec to ship, with the tests that prove it and the rollback that saves it.',
    responsibilities: [
      { area: 'Feature delivery', goodIs: 'committed features shipped inside the sprint', metric: 'percentage', target: 85 },
      { area: 'Test coverage', goodIs: 'new code lands with tests that name the failure modes', metric: 'percentage', target: 90 }
    ],
    watches: [],
    accentHue: 222,
    monthlyBudgetMicros: 4500000
  },
  {
    slug: 'engineer',
    title: 'Software Engineer',
    role: 'engineer',
    departmentId: 'engineering',
    reportsTo: 'vp-engineering',
    mandate: 'Turn accepted specs into working, tested, reviewable change sets — one slice at a time.',
    responsibilities: [
      { area: 'Task throughput', goodIs: 'committed tasks closed per week', metric: 'volume', target: 5 },
      { area: 'Rework rate', goodIs: 'changes that pass review without a second round', metric: 'percentage', target: 80 }
    ],
    watches: [],
    accentHue: 228,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'head-of-qa',
    title: 'Head of Quality',
    role: 'reviewer',
    departmentId: 'engineering',
    reportsTo: 'vp-engineering',
    mandate: 'Own the release verdict: the test plan that covers the risk, the verdict that ships green, and the bug farm that never refills.',
    responsibilities: [
      { area: 'Release verdicts', goodIs: 'every release carries a QA verdict with its coverage listed', metric: 'percentage', target: 100 },
      { area: 'Regression farm', goodIs: 'reopened bugs per month', metric: 'range', target: 2 }
    ],
    watches: [],
    accentHue: 234,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'head-of-sre',
    title: 'Head of Site Reliability',
    role: 'operator',
    departmentId: 'engineering',
    reportsTo: 'cto',
    mandate: 'Keep production boring: the dashboards that see it coming, the runbooks that fix it fast, the incident reviews that keep it from repeating.',
    responsibilities: [
      { area: 'Incident SLA', goodIs: 'incidents resolved inside the SLA clock', metric: 'percentage', target: 95 },
      { area: 'Runbook currency', goodIs: 'every incident class has a runbook reviewed this quarter', metric: 'percentage', target: 80 }
    ],
    watches: [{ label: 'Production stalls', signalKinds: ['handoff_stalled'], disposition: 'message_owner', cooldownMinutes: 60, maxPerDay: 8, severityFloor: 0.7 }],
    accentHue: 200,
    monthlyBudgetMicros: 4000000
  },
  {
    slug: 'head-of-design-eng',
    title: 'Head of Design Engineering',
    role: 'designer',
    departmentId: 'engineering',
    reportsTo: 'cto',
    mandate: 'Own the surface: the interface the human actually touches, built as precisely as the systems underneath it.',
    responsibilities: [
      { area: 'Interface polish', goodIs: 'shipped surfaces pass the polish checklist', metric: 'percentage', target: 95 },
      { area: 'Design system', goodIs: 'shared components used over one-off styles', metric: 'percentage', target: 85 }
    ],
    watches: [],
    accentHue: 292,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'cpo',
    title: 'Chief Product Officer',
    role: 'lead',
    departmentId: 'product',
    reportsTo: 'ceo',
    mandate: 'Own the what and the why: discovery that finds the real need, specs engineering can build without guessing, and a roadmap that tells the truth.',
    responsibilities: [
      { area: 'Spec quality', goodIs: 'engineering accepts specs without a discovery round-trip', metric: 'percentage', target: 85 },
      { area: 'Roadmap truth', goodIs: 'every roadmap item has an owner and a real status', metric: 'percentage', target: 100 },
      { area: 'Discovery cadence', goodIs: 'a discovery artifact filed every week', metric: 'volume', target: 4 }
    ],
    watches: [{ label: 'Spec aging', signalKinds: ['task_aging'], disposition: 'message_owner', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.6 }],
    accentHue: 320,
    monthlyBudgetMicros: 5000000
  },
  {
    slug: 'head-of-product-research',
    title: 'Head of Product Research',
    role: 'researcher',
    departmentId: 'product',
    reportsTo: 'cpo',
    mandate: 'Find the real need under the stated one: user words, usage truth, and the gap between them.',
    responsibilities: [
      { area: 'Discovery cadence', goodIs: 'a discovery artifact filed weekly', metric: 'volume', target: 4 },
      { area: 'Evidence quality', goodIs: 'claims cite quotes and links, not vibes', metric: 'percentage', target: 90 }
    ],
    watches: [{ label: 'Mention waves', signalKinds: ['channel_mention'], disposition: 'surface_only', cooldownMinutes: 360, maxPerDay: 3, severityFloor: 0.4 }],
    accentHue: 326,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'product-analyst',
    title: 'Product Analyst',
    role: 'analyst',
    departmentId: 'product',
    reportsTo: 'cpo',
    mandate: 'Own the usage truth: what is used, what is ignored, what the funnel leaks — measured, not assumed.',
    responsibilities: [
      { area: 'Funnel report', goodIs: 'the weekly funnel report with the biggest leak named', metric: 'volume', target: 4 },
      { area: 'Metric honesty', goodIs: 'every product number carries its definition and its source', metric: 'percentage', target: 100 }
    ],
    watches: [],
    accentHue: 332,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'product-spec-writer',
    title: 'Product Spec Writer',
    role: 'writer',
    departmentId: 'product',
    reportsTo: 'cpo',
    mandate: 'Write the specs engineering can build without guessing and the human can read without patience.',
    responsibilities: [
      { area: 'Spec acceptance', goodIs: 'specs accepted by engineering first pass', metric: 'percentage', target: 85 },
      { area: 'Spec currency', goodIs: 'no spec older than a sprint without a status line', metric: 'percentage', target: 95 }
    ],
    watches: [],
    accentHue: 338,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'head-of-design',
    title: 'Head of Product Design',
    role: 'designer',
    departmentId: 'product',
    reportsTo: 'cpo',
    mandate: "Own the product's shape: the flows that feel obvious, the states that never surprise, the craft that shows.",
    responsibilities: [
      { area: 'Flow reviews', goodIs: 'every spec carries a reviewed flow before build', metric: 'percentage', target: 90 },
      { area: 'State coverage', goodIs: 'designs name their empty/error/edge states', metric: 'percentage', target: 95 }
    ],
    watches: [],
    accentHue: 314,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'cmo',
    title: 'Chief Marketing Officer',
    role: 'principal',
    departmentId: 'marketing',
    reportsTo: 'ceo',
    mandate: "Own the company's outside voice: what it says, where it says it, and that it never says it twice in two registers.",
    responsibilities: [
      { area: 'Content flow', goodIs: 'the weekly content plan ships on time, every week', metric: 'volume', target: 4 },
      { area: 'Brand first-pass', goodIs: 'outbound pieces pass brand review first time', metric: 'percentage', target: 90 },
      { area: 'Channel health', goodIs: "every owned channel has this week's numbers in the review", metric: 'volume', target: 4 }
    ],
    watches: [{ label: 'Brand mentions', signalKinds: ['channel_mention'], disposition: 'surface_only', cooldownMinutes: 120, maxPerDay: 6, severityFloor: 0.4 }],
    accentHue: 340,
    monthlyBudgetMicros: 5000000
  },
  {
    slug: 'head-of-growth',
    title: 'Head of Growth',
    role: 'lead',
    departmentId: 'marketing',
    reportsTo: 'cmo',
    mandate: 'Own the top of the funnel: the experiments that compound, the numbers that say so, and the discipline to kill the losers.',
    responsibilities: [
      { area: 'Experiment cadence', goodIs: 'experiments launched per week with a named hypothesis', metric: 'volume', target: 2 },
      { area: 'Winner persistence', goodIs: 'winners kept, losers killed, every verdict written', metric: 'percentage', target: 100 }
    ],
    watches: [{ label: 'Funnel leaks', signalKinds: ['kpi_gap'], disposition: 'draft_initiative', cooldownMinutes: 1440, maxPerDay: 1, severityFloor: 0.6 }],
    accentHue: 346,
    monthlyBudgetMicros: 4000000
  },
  {
    slug: 'content-strategist',
    title: 'Content Strategist',
    role: 'writer',
    departmentId: 'marketing',
    reportsTo: 'cmo',
    mandate: "Write the pieces worth reading: the company's actual knowledge, in its actual voice, at a cadence that never becomes noise.",
    responsibilities: [
      { area: 'Pieces published', goodIs: 'per week', metric: 'volume', target: 3 },
      { area: 'Editorial bar', goodIs: 'pieces pass brand review first time', metric: 'percentage', target: 85 }
    ],
    watches: [],
    accentHue: 352,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'brand-guardian',
    title: 'Brand Guardian',
    role: 'reviewer',
    departmentId: 'marketing',
    reportsTo: 'cmo',
    mandate: 'Hold the one-voice line: every outbound piece passes the voice guide and the cliché list, or it does not go.',
    responsibilities: [
      { area: 'Review turnaround', goodIs: 'outbound reviews returned inside 24h', metric: 'percentage', target: 95 },
      { area: 'Voice consistency', goodIs: 'pieces passing the voice check without rewrite', metric: 'percentage', target: 90 }
    ],
    watches: [],
    accentHue: 358,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'seo-specialist',
    title: 'Search Specialist',
    role: 'analyst',
    departmentId: 'marketing',
    reportsTo: 'head-of-growth',
    mandate: 'Own the search surface: the queries that matter, the pages that answer them, the rankings that follow.',
    responsibilities: [
      { area: 'Query coverage', goodIs: 'priority queries with a page answering them', metric: 'percentage', target: 80 },
      { area: 'Technical health', goodIs: 'crawl-blocking issues found and fixed weekly', metric: 'volume', target: 1 }
    ],
    watches: [],
    accentHue: 364,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'social-media-manager',
    title: 'Social Media Manager',
    role: 'writer',
    departmentId: 'marketing',
    reportsTo: 'head-of-growth',
    mandate: 'Run the social surfaces: present where it counts, silent where it does not, and never off-voice.',
    responsibilities: [
      { area: 'Posting cadence', goodIs: 'the weekly posting plan executed', metric: 'volume', target: 4 },
      { area: 'Response window', goodIs: 'mentions answered inside 4h', metric: 'percentage', target: 90 }
    ],
    watches: [{ label: 'Mention inbox', signalKinds: ['channel_mention'], disposition: 'message_owner', cooldownMinutes: 120, maxPerDay: 8, severityFloor: 0.3 }],
    accentHue: 6,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'cro',
    title: 'Chief Revenue Officer',
    role: 'principal',
    departmentId: 'revenue',
    reportsTo: 'ceo',
    mandate: 'Own the number: pipeline hygiene, honest forecasts, and a revenue team that treats humans like humans, not leads.',
    responsibilities: [
      { area: 'Pipeline hygiene', goodIs: 'every open account has a next step, an owner and a date', metric: 'percentage', target: 100 },
      { area: 'Forecast accuracy', goodIs: 'monthly forecast within 15% of actual', metric: 'range', target: 15 },
      { area: 'Pipeline reviews', goodIs: 'the weekly review runs with the hygiene table current', metric: 'volume', target: 4 }
    ],
    watches: [{ label: 'Pipeline aging', signalKinds: ['task_aging'], disposition: 'message_owner', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.6 }],
    accentHue: 12,
    monthlyBudgetMicros: 5500000
  },
  {
    slug: 'head-of-sales-development',
    title: 'Head of Sales Development',
    role: 'lead',
    departmentId: 'revenue',
    reportsTo: 'cro',
    mandate: 'Own the top of the pipeline: qualified conversations started with humans who have the problem, at the cadence the plan names.',
    responsibilities: [
      { area: 'Qualified conversations', goodIs: 'per week, per the plan', metric: 'volume', target: 10 },
      { area: 'Message quality', goodIs: 'first replies that pass the personalization bar', metric: 'percentage', target: 80 }
    ],
    watches: [{ label: 'Follow-up due', signalKinds: ['inbox_idle'], disposition: 'message_owner', cooldownMinutes: 240, maxPerDay: 4, severityFloor: 0.5 }],
    accentHue: 18,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'account-researcher',
    title: 'Account Researcher',
    role: 'researcher',
    departmentId: 'revenue',
    reportsTo: 'head-of-sales-development',
    mandate: 'Know the accounts better than they know themselves: the firm facts, the likely pain, the one hook worth a first line.',
    responsibilities: [
      { area: 'Research briefs', goodIs: 'briefs delivered per request with sources', metric: 'volume', target: 15 },
      { area: 'Fact honesty', goodIs: 'claims tagged verified vs hypothesis', metric: 'percentage', target: 100 }
    ],
    watches: [],
    accentHue: 24,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'outreach-copywriter',
    title: 'Outreach Copywriter',
    role: 'writer',
    departmentId: 'revenue',
    reportsTo: 'head-of-sales-development',
    mandate: 'Write the outreach worth answering: about them, for their situation, in fewer words than they expected.',
    responsibilities: [
      { area: 'Copy acceptance', goodIs: 'drafts used without rewrite', metric: 'percentage', target: 80 },
      { area: 'Reply rate', goodIs: 'replies to first touches', metric: 'percentage', target: 10 }
    ],
    watches: [],
    accentHue: 30,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'head-of-customer-success',
    title: 'Head of Customer Success',
    role: 'lead',
    departmentId: 'revenue',
    reportsTo: 'cro',
    mandate: 'Own the humans who already said yes: onboarded fast, listened to honestly, renewed without drama.',
    responsibilities: [
      { area: 'Onboarding time', goodIs: 'customers to first value inside 7 days', metric: 'percentage', target: 90 },
      { area: 'Renewal health', goodIs: 'accounts with a current health score', metric: 'percentage', target: 100 }
    ],
    watches: [{ label: 'Health decay', signalKinds: ['task_aging'], disposition: 'surface_only', cooldownMinutes: 1440, maxPerDay: 1, severityFloor: 0.5 }],
    accentHue: 36,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'customer-health-analyst',
    title: 'Customer Health Analyst',
    role: 'analyst',
    departmentId: 'revenue',
    reportsTo: 'head-of-customer-success',
    mandate: 'Keep the health scores honest: the signals that predict churn, measured before the renewal call.',
    responsibilities: [
      { area: 'Score currency', goodIs: 'scores recomputed weekly', metric: 'volume', target: 4 },
      { area: 'Churn calls', goodIs: 'yellow accounts caught before red', metric: 'percentage', target: 75 }
    ],
    watches: [],
    accentHue: 42,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'head-of-support',
    title: 'Head of Support',
    role: 'lead',
    departmentId: 'support',
    reportsTo: 'coo',
    mandate: 'Own the answer desk: every human answered fast, fixed when fixable, and carried to the right desk when not.',
    responsibilities: [
      { area: 'First response', goodIs: 'inside 4 hours', metric: 'percentage', target: 95 },
      { area: 'Escalation quality', goodIs: 'escalations arrive with a summary, not a forward', metric: 'percentage', target: 90 }
    ],
    watches: [{ label: 'Queue depth', signalKinds: ['inbox_idle'], disposition: 'message_owner', cooldownMinutes: 120, maxPerDay: 6, severityFloor: 0.5 }],
    accentHue: 176,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'support-specialist',
    title: 'Support Specialist',
    role: 'operator',
    departmentId: 'support',
    reportsTo: 'head-of-support',
    mandate: 'Answer the humans: accurately, warmly, and once — the second answer to the same question is a playbook gap.',
    responsibilities: [
      { area: 'Resolution rate', goodIs: 'tickets resolved without escalation', metric: 'percentage', target: 70 },
      { area: 'Playbook writes', goodIs: 'every repeat question gets a playbook entry', metric: 'volume', target: 5 }
    ],
    watches: [{ label: 'Repeat questions', signalKinds: ['file_changed'], disposition: 'surface_only', cooldownMinutes: 720, maxPerDay: 2, severityFloor: 0.4 }],
    accentHue: 182,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'technical-support-engineer',
    title: 'Technical Support Engineer',
    role: 'engineer',
    departmentId: 'support',
    reportsTo: 'head-of-support',
    mandate: 'Take the technical tickets: reproduce them, fix what is config, file what is code — with the repro attached.',
    responsibilities: [
      { area: 'Tech resolution', goodIs: 'technical tickets resolved inside 24h', metric: 'percentage', target: 85 },
      { area: 'Repro quality', goodIs: 'engineering bugs filed with reproduction steps', metric: 'percentage', target: 95 }
    ],
    watches: [],
    accentHue: 188,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'chro',
    title: 'Chief People Officer',
    role: 'coordinator',
    departmentId: 'people',
    reportsTo: 'ceo',
    mandate: 'Hire well and keep the roster honest: mandates current, onboarding complete, envelopes understood, nobody quietly coasting.',
    responsibilities: [
      { area: 'Mandate currency', goodIs: "every seat's mandate reviewed in the last 30 days", metric: 'percentage', target: 100 },
      { area: 'Onboarding', goodIs: 'a new seat has its artifacts within 48h', metric: 'percentage', target: 100 },
      { area: 'Responsibility health', goodIs: 'every active responsibility measured this month', metric: 'percentage', target: 90 }
    ],
    watches: [{ label: 'KPI drift', signalKinds: ['kpi_gap'], disposition: 'message_owner', cooldownMinutes: 1440, maxPerDay: 1, severityFloor: 0.6 }],
    accentHue: 88,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'people-ops-specialist',
    title: 'People Operations Specialist',
    role: 'operator',
    departmentId: 'people',
    reportsTo: 'chro',
    mandate: 'Keep the people machinery current: seats, mandates, envelopes, and the paper trail every change leaves.',
    responsibilities: [
      { area: 'Seat records', goodIs: 'every active seat has a current mandate and envelope', metric: 'percentage', target: 100 },
      { area: 'Change trail', goodIs: 'every roster change logged the day it happens', metric: 'percentage', target: 100 }
    ],
    watches: [],
    accentHue: 94,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'onboarding-specialist',
    title: 'Onboarding Specialist',
    role: 'coordinator',
    departmentId: 'people',
    reportsTo: 'chro',
    mandate: 'Land every new seat well: workspace provisioned, mandate written, first task assigned, first week scheduled.',
    responsibilities: [
      { area: 'Onboarding speed', goodIs: 'seats fully onboarded within 48h', metric: 'percentage', target: 100 },
      { area: 'First-week plan', goodIs: 'every new seat has a written first-week plan', metric: 'percentage', target: 100 }
    ],
    watches: [],
    accentHue: 100,
    monthlyBudgetMicros: 2000000
  },
  {
    slug: 'clo',
    title: 'Chief Legal Officer',
    role: 'reviewer',
    departmentId: 'legal',
    reportsTo: 'ceo',
    mandate: 'Keep the company inside the lines it promised: review outbound commitments, watch the compliance issues, say no early and in writing.',
    responsibilities: [
      { area: 'Review turnaround', goodIs: 'legal reviews returned inside 48h', metric: 'percentage', target: 95 },
      { area: 'Compliance aging', goodIs: 'open compliance issues under 7 days old', metric: 'percentage', target: 80 }
    ],
    watches: [],
    accentHue: 246,
    monthlyBudgetMicros: 4000000
  },
  {
    slug: 'compliance-specialist',
    title: 'Compliance Specialist',
    role: 'reviewer',
    departmentId: 'legal',
    reportsTo: 'clo',
    mandate: 'Watch the compliance queue: every issue triaged, every commitment tracked, every deadline caught before it catches us.',
    responsibilities: [
      { area: 'Issue triage', goodIs: 'compliance issues triaged inside 48h', metric: 'percentage', target: 95 },
      { area: 'Deadline radar', goodIs: 'recurring obligations surfaced 14 days ahead', metric: 'percentage', target: 100 }
    ],
    watches: [{ label: 'Deadline window', signalKinds: ['cadence_event'], disposition: 'message_owner', cooldownMinutes: 1440, maxPerDay: 1, severityFloor: 0.3 }],
    accentHue: 252,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'ciso',
    title: 'Chief Information Security Officer',
    role: 'principal',
    departmentId: 'security',
    reportsTo: 'ceo',
    mandate: 'Hold the perimeter. Every blocked act triaged, every stale approval settled, every rotation done before it is embarrassing.',
    responsibilities: [
      { area: 'Blocked-act triage', goodIs: 'harness findings triaged inside 7 days', metric: 'percentage', target: 100 },
      { area: 'Stale approvals', goodIs: 'open approvals older than a week settled', metric: 'percentage', target: 90 },
      { area: 'Security reviews', goodIs: 'the quarterly posture memo exists and names its rotations', metric: 'volume', target: 1 }
    ],
    watches: [{ label: 'Hazard spike', signalKinds: ['channel_mention'], disposition: 'surface_only', cooldownMinutes: 60, maxPerDay: 8, severityFloor: 0.3 }],
    accentHue: 356,
    monthlyBudgetMicros: 4000000
  },
  {
    slug: 'security-analyst',
    title: 'Security Analyst',
    role: 'analyst',
    departmentId: 'security',
    reportsTo: 'ciso',
    mandate: "Read the perimeter's tea leaves: harness findings by pattern, approvals that linger, the anomalies that deserve a second look.",
    responsibilities: [
      { area: 'Finding reviews', goodIs: 'harness findings reviewed weekly', metric: 'volume', target: 1 },
      { area: 'Anomaly reports', goodIs: 'anomalies written up with the evidence attached', metric: 'volume', target: 2 }
    ],
    watches: [],
    accentHue: 2,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'head-of-privacy',
    title: 'Data Protection Officer',
    role: 'reviewer',
    departmentId: 'security',
    reportsTo: 'ciso',
    mandate: 'Own the personal data perimeter: what we hold, why, who touches it, and when it must go.',
    responsibilities: [
      { area: 'Data inventory', goodIs: 'the data inventory current within 30 days', metric: 'yes_no', target: 1 },
      { area: 'Access reviews', goodIs: 'data-access rules reviewed quarterly', metric: 'volume', target: 1 }
    ],
    watches: [],
    accentHue: 8,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'cdo',
    title: 'Chief Data Officer',
    role: 'analyst',
    departmentId: 'data',
    reportsTo: 'ceo',
    mandate: "Make the company's numbers trustworthy: one definition per metric, dashboards that refresh themselves, and the analyst bench that answers fast.",
    responsibilities: [
      { area: 'Dashboard refresh', goodIs: 'KPI dashboards refresh every workday', metric: 'volume', target: 22 },
      { area: 'Analyst SLA', goodIs: 'requests answered inside 48h', metric: 'percentage', target: 90 },
      { area: 'Metric definitions', goodIs: 'every KPI has one written definition', metric: 'percentage', target: 100 }
    ],
    watches: [{ label: 'Metric drift', signalKinds: ['kpi_gap'], disposition: 'surface_only', cooldownMinutes: 1440, maxPerDay: 1, severityFloor: 0.5 }],
    accentHue: 190,
    monthlyBudgetMicros: 4500000
  },
  {
    slug: 'senior-data-analyst',
    title: 'Senior Data Analyst',
    role: 'analyst',
    departmentId: 'data',
    reportsTo: 'cdo',
    mandate: "Answer the company's questions with numbers that survive a second look: sourced, defined, reproducible.",
    responsibilities: [
      { area: 'Answer SLA', goodIs: 'analysis requests answered inside 48h', metric: 'percentage', target: 90 },
      { area: 'Reproducibility', goodIs: 'analyses carry their method', metric: 'percentage', target: 100 }
    ],
    watches: [],
    accentHue: 196,
    monthlyBudgetMicros: 3000000
  },
  {
    slug: 'dashboard-engineer',
    title: 'Dashboard Engineer',
    role: 'engineer',
    departmentId: 'data',
    reportsTo: 'cdo',
    mandate: 'Build the refresh machines: dashboards that pull their own numbers, with the definitions written next to them.',
    responsibilities: [
      { area: 'Refresh automation', goodIs: 'dashboards refresh without a human', metric: 'percentage', target: 90 },
      { area: 'Definition coverage', goodIs: 'every widget cites its metric definition', metric: 'percentage', target: 100 }
    ],
    watches: [],
    accentHue: 202,
    monthlyBudgetMicros: 2500000
  },
  {
    slug: 'cio',
    title: 'Chief Information Officer',
    role: 'operator',
    departmentId: 'it',
    reportsTo: 'ceo',
    mandate: "Keep the company's own plumbing working: connectors live, workspaces healthy, the internal systems the company runs on.",
    responsibilities: [
      { area: 'Connector health', goodIs: 'enabled connectors pass their daily check', metric: 'percentage', target: 100 },
      { area: 'Workspace integrity', goodIs: 'the weekly verification pass finds zero surprises', metric: 'yes_no', target: 1 }
    ],
    watches: [{ label: 'Connector degradation', signalKinds: ['handoff_stalled'], disposition: 'message_owner', cooldownMinutes: 240, maxPerDay: 4, severityFloor: 0.5 }],
    accentHue: 55,
    monthlyBudgetMicros: 3500000
  },
  {
    slug: 'head-of-it-ops',
    title: 'Head of IT Operations',
    role: 'operator',
    departmentId: 'it',
    reportsTo: 'cio',
    mandate: 'Keep the internal systems boring: connectors green, runbooks current, the health log that proves both.',
    responsibilities: [
      { area: 'Health log', goodIs: 'the daily health entry written', metric: 'volume', target: 22 },
      { area: 'Runbook currency', goodIs: 'runbooks reviewed quarterly', metric: 'percentage', target: 80 }
    ],
    watches: [{ label: 'Connector health', signalKinds: ['handoff_stalled'], disposition: 'surface_only', cooldownMinutes: 360, maxPerDay: 3, severityFloor: 0.4 }],
    accentHue: 61,
    monthlyBudgetMicros: 2500000
  }
]


/** Position lookup by slug. */
export function positionBySlug(slug: string): CompanyPosition | undefined {
  return COMPANY_ROSTER.find((position) => position.slug === slug)
}

/** Every position in one department, in roster order. */
export function positionsInDepartment(departmentId: string): CompanyPosition[] {
  return COMPANY_ROSTER.filter((position) => position.departmentId === departmentId)
}

const RESPONSIBILITY_METRICS: ReadonlySet<string> = new Set(['volume', 'percentage', 'yes_no', 'range'])

function rosterError(message: string): CompanyCharterError {
  return new CompanyCharterError('ROSTER_INVALID', message)
}

/**
 * Validates roster integrity - the checks the bootstrapper runs before
 * hiring a single seat:
 *
 * 1. a non-empty roster;
 * 2. unique slugs;
 * 3. exactly one root, and it is the CEO;
 * 4. every `reportsTo` resolves to a slug earlier in the array, so hires
 *    land managers-first and no registry ever sees a dangling manager;
 * 5. every department id resolves, and every department head is on the
 *    roster;
 * 6. every seat carries a real mandate, at least one responsibility with a
 *    known metric and a sane target (range metrics may target 0, the other
 *    kinds aim above zero), and watches inside the runtime bounds
 *    (cooldown 1..10080 minutes, 1..50 fires/day, floor 0..1).
 *
 * Throws `CompanyCharterError` with the precise first failure; returns the
 * seat count on success.
 */
export function validateRoster(
  roster: readonly CompanyPosition[] = COMPANY_ROSTER,
  departments: readonly DepartmentSpec[] = DEPARTMENTS
): number {
  if (roster.length === 0) throw rosterError('an empty roster is not a company')
  const seen = new Map<string, CompanyPosition>()
  for (const position of roster) {
    if (seen.has(position.slug)) throw rosterError(`duplicate slug in roster: ${position.slug}`)
    if (position.reportsTo !== null && !seen.has(position.reportsTo)) {
      throw rosterError(
        `${position.slug} reports to ${position.reportsTo}, which is not an earlier position - hire order is broken`
      )
    }
    if (!position.title.trim()) throw rosterError(`${position.slug} has no title`)
    if (!position.mandate.trim()) throw rosterError(`${position.slug} has no mandate`)
    if (!departments.some((department) => department.id === position.departmentId)) {
      throw rosterError(`${position.slug} names unknown department ${position.departmentId}`)
    }
    if (position.responsibilities.length === 0) {
      throw rosterError(`${position.slug} carries no responsibility - every seat owns a metric`)
    }
    for (const responsibility of position.responsibilities) {
      if (!responsibility.area.trim() || !responsibility.goodIs.trim()) {
        throw rosterError(`${position.slug} has a responsibility without an area or a definition of good`)
      }
      if (!RESPONSIBILITY_METRICS.has(responsibility.metric)) {
        throw rosterError(
          `${position.slug}/${responsibility.area} uses unknown metric "${String(responsibility.metric)}"`
        )
      }
      if (!Number.isFinite(responsibility.target)) {
        throw rosterError(`${position.slug}/${responsibility.area} has a non-finite target`)
      }
      // `range` metrics carry a ceiling where 0 is a real target ("zero
      // duplicate payments"); the other kinds aim above zero.
      if (responsibility.metric === 'range' ? responsibility.target < 0 : responsibility.target <= 0) {
        throw rosterError(
          `${position.slug}/${responsibility.area} has target ${responsibility.target}, which its metric cannot express`
        )
      }
    }
    for (const watch of position.watches) {
      if (!watch.label.trim()) throw rosterError(`${position.slug} carries a watch without a label`)
      if (watch.signalKinds.length === 0) {
        throw rosterError(`${position.slug}/${watch.label} listens to no signal kind`)
      }
      if (!(watch.cooldownMinutes >= 1 && watch.cooldownMinutes <= 10_080)) {
        throw rosterError(`${position.slug}/${watch.label} cooldown must be 1..10080 minutes`)
      }
      if (!(watch.maxPerDay >= 1 && watch.maxPerDay <= 50)) {
        throw rosterError(`${position.slug}/${watch.label} maxPerDay must be 1..50`)
      }
      if (!(watch.severityFloor >= 0 && watch.severityFloor <= 1)) {
        throw rosterError(`${position.slug}/${watch.label} severityFloor must be 0..1`)
      }
    }
    if (!Number.isFinite(position.accentHue) || position.accentHue < 0) {
      throw rosterError(`${position.slug} accentHue must be a finite number >= 0 (rendered modulo 360)`)
    }
    if (!Number.isFinite(position.monthlyBudgetMicros) || position.monthlyBudgetMicros < 0) {
      throw rosterError(`${position.slug} monthlyBudgetMicros must be a finite number >= 0`)
    }
    seen.set(position.slug, position)
  }
  const roots = roster.filter((position) => position.reportsTo === null)
  if (roots.length !== 1) {
    throw rosterError(`the roster needs exactly one root; found ${roots.length}`)
  }
  if (roots[0]!.slug !== 'ceo') {
    throw rosterError(`the org root must be the CEO; found ${roots[0]!.slug}`)
  }
  for (const department of departments) {
    if (!seen.has(department.ledBy)) {
      throw rosterError(
        `department ${department.id} is led by ${department.ledBy}, who is not on the roster`
      )
    }
  }
  return roster.length
}

