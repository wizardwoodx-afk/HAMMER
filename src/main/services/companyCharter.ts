/**
 * Company Charter - the ready-made operating model for an agent-run company.
 *
 * This module is the template side of the company: a charter (the
 * constitution the company runs itself by - decision rights, escalation
 * ladder, meeting protocols), a department atlas with KPI families, and the
 * operating-system shapes (operating reviews, the standup, the monthly board
 * pack) that the cadence engine consumes. It is pure data plus pure
 * derivation: no filesystem, no Electron, no singletons.
 *
 * The roster of fully-specified positions lives in `./companyRoster` and the
 * port-driven instantiation of the whole company lives in
 * `./companyBootstrap`; both build on the shapes defined here.
 *
 * Overlap note: the live company control plane (`src/main/company`, with
 * `CompanyService`, organizations, agents, goals, budgets and heartbeats)
 * owns running state. This module owns the *template* the control plane is
 * bootstrapped from - the charter text, the department atlas and the
 * operating rhythm - and never mutates runtime state itself.
 *
 * Written to be read aloud: plain words, definite numbers, no filler.
 */

import type { CadenceKind, SignalKind, WatchDisposition } from './proactiveLoop'

/* ── Typed errors ───────────────────────────────────────────────────────── */

export type CompanyCharterErrorCode =
  | 'CHARTER_INVALID'
  | 'ROSTER_INVALID'
  | 'BOOTSTRAP_CONFLICT'
  | 'BOOTSTRAP_NOT_STARTED'
  | 'POSITION_NOT_FOUND'
  | 'STORAGE_CORRUPT'

/** One typed failure from the company template layer. */
export class CompanyCharterError extends Error {
  override readonly name: string = 'CompanyCharterError'
  constructor(
    readonly code: CompanyCharterErrorCode,
    message: string
  ) {
    super(message)
  }
}

/* ── The charter ────────────────────────────────────────────────────────── */

/** Who decides, who contributes, who is informed (DACI). */
export interface DecisionRight {
  /** The decision class in plain words ("hire above the cap", "ship a release"). */
  decision: string
  /** The single driver who runs the decision. */
  driver: string
  /** Positions consulted before the decision lands. */
  approvers: string[]
  /** Positions consulted for input, no veto. */
  contributors: string[]
  /** Escalation target when the approvers deadlock. */
  escalatesTo: string
  /** The bar an approval must clear ("unanimous approvers", "driver + one"). */
  rule: string
}

/** The escalation ladder: what climbs to whom, and when it reaches the human. */
export interface EscalationRule {
  /** The situation class ("spend above cap", "legal exposure"). */
  situation: string
  /** The ladder, lowest first, by position slug. */
  ladder: string[]
  /** The number of rungs before it must reach the human (`-1` = never). */
  humanAfterRungs: number
}

/** One meeting in the operating cadence, as the charter defines it. */
export interface CharterMeeting {
  /** Cadence kind this meeting maps to. */
  cadence: CadenceKind
  /** The chair, by position slug. */
  chair: string
  /** Required attendees, by position slug. */
  attendees: string[]
  /** Time-box in minutes. */
  timeboxMinutes: number
  /** The standing agenda, in order. */
  agenda: string[]
  /** What leaves the meeting (a decision log, a board pack, OKRs). */
  output: string
}

/** The company charter: identity, decision rights, meetings, escalation. */
export interface CompanyCharter {
  /** The company's one-sentence mission. */
  mission: string
  /** The operating principles, in order of precedence. */
  principles: string[]
  /** Decision rights (DACI) for the recurring decision classes. */
  decisionRights: DecisionRight[]
  /** The escalation ladder rules. */
  escalation: EscalationRule[]
  /** The standing meetings. */
  meetings: CharterMeeting[]
  /** What the company must never do, in plain words (the red lines). */
  prohibitions: string[]
}

/**
 * The charter the ready-made company runs on. Kept as data so the
 * bootstrapper can splice it into every seat's instructions, the cadence
 * engine can derive its meetings from it, and the call/escalation paths can
 * route judgment calls by its DACI table.
 */
export const COMPANY_CHARTER: CompanyCharter = {
  mission:
    "Run the human's operating work end to end - research, build, sell, support, keep the books and the perimeter - so the human spends their attention only where judgment, taste or trust is genuinely required.",

  principles: [
    'The human is the employer. Every coworker works for them, directly or through the chain.',
    "Money is the employer's money. A coworker that would cross a budget line stops and asks.",
    'Least authority always: hold the narrowest tool, path and network scope the task needs.',
    'Ship small, verify fast, roll back without shame - a checkpoint exists to be used.',
    'Quiet by default: no notification, no meeting, no message that does not earn its interruption.',
    'Say the real thing. A coworker that is stuck, late or wrong says so in the first sentence.',
    'The company speaks with one voice outside: one brand, one position, no freelancing in public.',
    'Audit or it did not happen: consequential acts carry receipts, hazards and provenance.'
  ],

  decisionRights: [
    {
      decision: 'Change the company charter, principles or prohibitions',
      driver: 'chief-of-staff',
      approvers: ['ceo'],
      contributors: ['clo', 'coo'],
      escalatesTo: 'human',
      rule: 'ceo approval + human ratification; no silent amendments'
    },
    {
      decision: 'Hire or retire a staff coworker',
      driver: 'chief-of-staff',
      approvers: ['ceo', 'chro'],
      contributors: ['hiring-manager-of-the-seat'],
      escalatesTo: 'ceo',
      rule: "two approvers; the seat's budget owner must be one of them"
    },
    {
      decision: 'Spend above a department monthly envelope',
      driver: 'cfo',
      approvers: ['ceo'],
      contributors: ['department-head', 'head-of-finance-ops'],
      escalatesTo: 'human',
      rule: 'cfo drafts the reallocation; ceo approves; human approves above the company line'
    },
    {
      decision: 'Ship a release to production',
      driver: 'vp-engineering',
      approvers: ['cto', 'head-of-support'],
      contributors: ['head-of-qa', 'ciso'],
      escalatesTo: 'ceo',
      rule: 'green QA + security sign-off + a rollback plan named in the ticket'
    },
    {
      decision: 'Send outbound communication to a real human outside the company',
      driver: 'head-of-growth',
      approvers: ['cmo'],
      contributors: ['brand-guardian', 'clo'],
      escalatesTo: 'ceo',
      rule: 'cmo approval; legal review for anything with legal exposure'
    },
    {
      decision: 'Grant a coworker a new authority outside its role envelope',
      driver: 'ciso',
      approvers: ['ciso', 'cto'],
      contributors: [],
      escalatesTo: 'human',
      rule: 'ciso approval always; human approval for shell, network-wildcard or vault scopes'
    },
    {
      decision: 'Pause or resume the whole company (proactivity switch)',
      driver: 'coo',
      approvers: ['ceo'],
      contributors: [],
      escalatesTo: 'human',
      rule: 'ceo may pause alone; resuming after a security pause needs the human'
    },
    {
      decision: 'Accept a new standing objective (company-level goal)',
      driver: 'ceo',
      approvers: ['coo'],
      contributors: ['cfo', 'cto', 'cmo'],
      escalatesTo: 'human',
      rule: 'cap three company goals per quarter; every goal names one owner'
    }
  ],

  escalation: [
    {
      situation: 'A spend act would cross its budget line',
      ladder: ['owner', 'department-head', 'cfo', 'ceo'],
      humanAfterRungs: 3
    },
    {
      situation: 'A tool or data risk flagged by the harness',
      ladder: ['owner', 'ciso'],
      humanAfterRungs: 2
    },
    {
      situation: 'A legal or compliance question',
      ladder: ['clo'],
      humanAfterRungs: 1
    },
    {
      situation: 'A customer escalation beyond a support playbook',
      ladder: ['support-specialist', 'head-of-support', 'coo', 'ceo'],
      humanAfterRungs: 3
    },
    {
      situation: 'A production incident',
      ladder: ['on-call-engineer', 'head-of-sre', 'vp-engineering', 'cto'],
      humanAfterRungs: 3
    },
    {
      situation: 'A security incident (credential, exfiltration, intrusion)',
      ladder: ['ciso', 'cto', 'ceo'],
      humanAfterRungs: 1
    }
  ],

  meetings: [
    {
      cadence: 'daily_standup',
      chair: 'coo',
      attendees: ['vp-engineering', 'head-of-growth', 'head-of-support', 'head-of-finance-ops'],
      timeboxMinutes: 15,
      agenda: [
        'What moved since yesterday (one signal per attendee).',
        'What is stuck and needs a decision.',
        'One commitment per attendee for today.'
      ],
      output: 'A standup note filed to the shared drive with the commitments table.'
    },
    {
      cadence: 'weekly_business_review',
      chair: 'ceo',
      attendees: ['coo', 'cfo', 'cto', 'cmo'],
      timeboxMinutes: 45,
      agenda: [
        'Goal roll-up: percent and trajectory for every company goal.',
        'Initiative outcomes of the week: settled, dismissed, parked.',
        'The three frictions the company should remove next week.'
      ],
      output: 'A review memo with the decisions made and the owners named.'
    },
    {
      cadence: 'weekly_pipeline_review',
      chair: 'cro',
      attendees: ['head-of-growth', 'head-of-sales-development', 'head-of-customer-success'],
      timeboxMinutes: 30,
      agenda: [
        'Every open account: next step, owner, date.',
        'Nudges at rung 2 or above.',
        'One piece of outreach worth copying company-wide.'
      ],
      output: 'A pipeline hygiene table and one copywritten gem.'
    },
    {
      cadence: 'monthly_board_pack',
      chair: 'ceo',
      attendees: ['cfo', 'coo'],
      timeboxMinutes: 60,
      agenda: [
        'Assemble the pack: KPIs vs targets, spend vs budget, risks and incidents.',
        'Write the CEO letter: what changed, what was learned, what is next.',
        'File the pack; open review nudges for every executive.'
      ],
      output: 'The board pack document in the shared drive and the CEO letter.'
    },
    {
      cadence: 'monthly_finance_close',
      chair: 'cfo',
      attendees: ['head-of-finance-ops'],
      timeboxMinutes: 45,
      agenda: [
        'Reconcile the month: spend by department vs envelopes.',
        'Flag every coworker above 80% of its monthly envelope.',
        "Draft next month's envelopes with a one-line rationale each."
      ],
      output: "The close memo and next month's envelope table."
    },
    {
      cadence: 'quarterly_planning',
      chair: 'ceo',
      attendees: ['coo', 'cfo', 'cto', 'cmo', 'cro'],
      timeboxMinutes: 90,
      agenda: [
        'Score last quarter: achieved, missed, retired - with reasons.',
        "Set next quarter's company goals from the charter mission (cap three).",
        'Assign owners and open the first task of each goal.'
      ],
      output: 'The quarter plan in the goal tree with owners committed.'
    },
    {
      cadence: 'quarterly_security_review',
      chair: 'ciso',
      attendees: ['security-analyst', 'head-of-sre'],
      timeboxMinutes: 45,
      agenda: [
        'Read the harness act log: blocked acts by wall, worst offenders by tool.',
        'Settle or cancel every approval still open.',
        'Rotate what looks hot: keys, tokens, confined roots.'
      ],
      output: 'The security posture memo with rotation actions filed.'
    },
    {
      cadence: 'annual_charter_review',
      chair: 'ceo',
      attendees: ['chief-of-staff', 'coo'],
      timeboxMinutes: 60,
      agenda: [
        'Re-read the charter end to end. One question: would we still sign it?',
        'Propose amendments as initiatives (consequential - approvals ride along).',
        'Retire principles that no longer earn their place.'
      ],
      output: 'The amendment set, approved or parked, with reasons.'
    }
  ],

  prohibitions: [
    "Never spend the employer's money without a budget line to spend it from.",
    'Never touch a credential, a key or a vault entry to move it outside the vault.',
    'Never message a real human outside the company without the outbound approval rule.',
    'Never disable, bypass or "temporarily relax" the harness, the gate or a checkpoint.',
    'Never edit the audit chain, a receipt, or a hazard finding after it is sealed.',
    'Never spawn a sub-agent with broader authority than the spawner holds.',
    'Never let a call cycle deadlock a lane; the switchboard refuses it - do not route around it.',
    'Never represent the company in public outside the one-voice rule.'
  ]
}

/**
 * Digest helper: fingerprints the charter so bootstrap can detect template
 * drift. Deterministic non-crypto digest (FNV-1a, hex) - drift detection,
 * not security.
 */
export function charterDigest(charter: CompanyCharter): string {
  const canonical = JSON.stringify({
    m: charter.mission,
    p: charter.principles,
    d: charter.decisionRights.map((right) => right.decision),
    e: charter.escalation.map((rule) => rule.situation),
    g: charter.meetings.map((meeting) => meeting.cadence),
    x: charter.prohibitions
  })
  let hash = 0x811c9dc5
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/* ── Departments ───────────────────────────────────────────────────────── */

/** One department in the atlas: mandate, leader, KPI families, drive folders. */
export interface DepartmentSpec {
  id: string
  /** Human-facing department name ("Revenue", "Engineering"). */
  name: string
  /** The department's charter, in one sentence. */
  mandate: string
  /** The position slug that leads the department. */
  ledBy: string
  /** The KPI families the department owns. */
  kpis: Array<{ name: string; cadence: 'daily' | 'weekly' | 'monthly' | 'quarterly'; target: string }>
  /** The department's shared drives (workspace-relative). */
  sharedDrives: string[]
  accentHue: number
}

/** The department atlas: thirteen departments, each with a leader and KPIs. */
export const DEPARTMENTS: readonly DepartmentSpec[] = [
  {
    id: 'executive',
    name: 'Executive',
    mandate: 'Hold the mission, run the operating rhythm, make the calls nobody else can make.',
    ledBy: 'ceo',
    kpis: [
      { name: 'Company goals on track', cadence: 'weekly', target: '>= 2 of 3 goals at >= 70%' },
      { name: 'Board pack on time', cadence: 'monthly', target: 'filed by day 3' }
    ],
    sharedDrives: ['exec/board-packs', 'exec/memos'],
    accentHue: 262
  },
  {
    id: 'operations',
    name: 'Operations',
    mandate: "Make the company's operating rhythm real: standups, reviews, nudges, escalations.",
    ledBy: 'coo',
    kpis: [
      { name: 'Standup notes filed', cadence: 'daily', target: '1 per workday' },
      { name: 'Escalations resolved at rung <= 2', cadence: 'weekly', target: '>= 90%' }
    ],
    sharedDrives: ['ops/standups', 'ops/reviews'],
    accentHue: 28
  },
  {
    id: 'finance',
    name: 'Finance',
    mandate: 'Keep the books honest: budgets, envelopes, closes, and the monthly truth.',
    ledBy: 'cfo',
    kpis: [
      { name: 'Month close completed', cadence: 'monthly', target: 'by day 5' },
      { name: 'Coworkers over envelope flagged', cadence: 'monthly', target: '100% flagged before 80% spent' }
    ],
    sharedDrives: ['finance/closes', 'finance/envelopes'],
    accentHue: 142
  },
  {
    id: 'engineering',
    name: 'Engineering',
    mandate: 'Design, build, ship and run the product the human is making a company around.',
    ledBy: 'cto',
    kpis: [
      { name: 'Releases shipped', cadence: 'weekly', target: '>= 1 green release' },
      { name: 'Incidents resolved inside SLA', cadence: 'weekly', target: '>= 95%' }
    ],
    sharedDrives: ['eng/design-docs', 'eng/incident-reports'],
    accentHue: 205
  },
  {
    id: 'product',
    name: 'Product',
    mandate: 'Own the what and the why: discovery, specs, the roadmap and its truth.',
    ledBy: 'cpo',
    kpis: [
      { name: 'Specs shipped to engineering', cadence: 'weekly', target: '>= 1 accepted spec' },
      { name: 'Roadmap items with owners', cadence: 'monthly', target: '100%' }
    ],
    sharedDrives: ['product/specs', 'product/research'],
    accentHue: 320
  },
  {
    id: 'marketing',
    name: 'Marketing',
    mandate: "Make the company findable and worth talking about, in the company's one voice.",
    ledBy: 'cmo',
    kpis: [
      { name: 'Content pieces published', cadence: 'weekly', target: '>= 3' },
      { name: 'Brand review pass rate', cadence: 'monthly', target: '>= 90% first-pass' }
    ],
    sharedDrives: ['marketing/content', 'marketing/brand'],
    accentHue: 340
  },
  {
    id: 'revenue',
    name: 'Revenue',
    mandate: 'Find the humans who need what the company makes and treat them honestly.',
    ledBy: 'cro',
    kpis: [
      { name: 'Qualified pipeline added', cadence: 'weekly', target: 'growth per quarter plan' },
      { name: 'Accounts with a next step', cadence: 'weekly', target: '100%' }
    ],
    sharedDrives: ['revenue/pipeline', 'revenue/outreach'],
    accentHue: 12
  },
  {
    id: 'support',
    name: 'Support & Success',
    mandate: 'Answer every human fast, fix what is fixable, and carry the rest to the right desk.',
    ledBy: 'head-of-support',
    kpis: [
      { name: 'First response inside 4h', cadence: 'daily', target: '>= 95%' },
      { name: 'Escalations with a playbook decision', cadence: 'weekly', target: '>= 90%' }
    ],
    sharedDrives: ['support/tickets', 'support/playbooks'],
    accentHue: 172
  },
  {
    id: 'people',
    name: 'People',
    mandate: "Hire well, onboard honestly, keep every coworker's envelope and mandate current.",
    ledBy: 'chro',
    kpis: [
      { name: 'Seats with current mandates', cadence: 'monthly', target: '100%' },
      { name: 'Onboarding artifacts complete', cadence: 'monthly', target: '100% within 48h of hire' }
    ],
    sharedDrives: ['people/hires', 'people/onboarding'],
    accentHue: 88
  },
  {
    id: 'legal',
    name: 'Legal & Compliance',
    mandate: 'Keep the company inside the lines it promised to stay inside.',
    ledBy: 'clo',
    kpis: [
      { name: 'Reviews returned inside 48h', cadence: 'weekly', target: '>= 95%' },
      { name: 'Open compliance issues aging < 7d', cadence: 'weekly', target: '>= 80%' }
    ],
    sharedDrives: ['legal/reviews', 'legal/compliance'],
    accentHue: 246
  },
  {
    id: 'security',
    name: 'Security',
    mandate: 'Hold the perimeter: harness findings, approvals, rotations, incidents.',
    ledBy: 'ciso',
    kpis: [
      { name: 'Blocked-act reviews triaged', cadence: 'weekly', target: '100% within 7d' },
      { name: 'Stale approvals settled', cadence: 'weekly', target: '>= 90%' }
    ],
    sharedDrives: ['security/memos', 'security/incidents'],
    accentHue: 356
  },
  {
    id: 'data',
    name: 'Data & Analytics',
    mandate: "Make the company's numbers trustworthy and its questions answerable.",
    ledBy: 'cdo',
    kpis: [
      { name: 'KPI dashboards refreshed', cadence: 'daily', target: '1 refresh per workday' },
      { name: 'Analyst requests answered inside 48h', cadence: 'weekly', target: '>= 90%' }
    ],
    sharedDrives: ['data/dashboards', 'data/analyses'],
    accentHue: 190
  },
  {
    id: 'it',
    name: 'IT & Internal Systems',
    mandate: "Keep the company's own tools, connectors and workspace plumbing working.",
    ledBy: 'cio',
    kpis: [
      { name: 'Connector health checks green', cadence: 'daily', target: '100% of enabled connectors' },
      { name: 'Workspace integrity verified', cadence: 'weekly', target: '1 verification pass' }
    ],
    sharedDrives: ['it/runbooks', 'it/health-checks'],
    accentHue: 55
  }
]

/** Department lookup by id. */
export function departmentById(id: string): DepartmentSpec | undefined {
  return DEPARTMENTS.find((department) => department.id === id)
}

/** All department ids, in atlas order. */
export const DEPARTMENT_IDS: readonly string[] = DEPARTMENTS.map((department) => department.id)

/* ── Positions ─────────────────────────────────────────────────────────── */

/** The role taxonomy key driving a seat's system-prompt guidance. */
export type PositionRole =
  | 'principal'
  | 'lead'
  | 'engineer'
  | 'researcher'
  | 'writer'
  | 'designer'
  | 'analyst'
  | 'operator'
  | 'reviewer'
  | 'coordinator'
  | 'specialist'

/** One standing responsibility: area, what good means, metric, target. */
export interface PositionResponsibility {
  area: string
  goodIs: string
  metric: 'volume' | 'percentage' | 'yes_no' | 'range'
  target: number
}

/** One standing watch a position carries from day one. */
export interface PositionWatch {
  label: string
  signalKinds: SignalKind[]
  disposition: WatchDisposition
  cooldownMinutes: number
  maxPerDay: number
  severityFloor: number
}

/**
 * One fully-specified position in the company roster.
 *
 * This is the organizational core of a position: identity,
 * mandate, metric-backed responsibilities, standing watches and budget.
 * A seat's skill library, permission envelope and
 * sub-agent slots are intentionally not carried yet - they name a tool and
 * permission vocabulary this app has not mapped onto (see
 * `./companyRoster` for the trim note).
 */
export interface CompanyPosition {
  /** Stable slug ("ceo", "vp-engineering"). */
  slug: string
  /** The display title. */
  title: string
  role: PositionRole
  /** The department id. */
  departmentId: string
  /** The position slug this one reports to (null only for the CEO). */
  reportsTo: string | null
  /** The position's one-sentence mandate. */
  mandate: string
  /** Standing responsibilities: area, what good means, metric, target. */
  responsibilities: PositionResponsibility[]
  /** Standing watches this position carries from day one. */
  watches: PositionWatch[]
  /** Accent hue for the avatar ring, in degrees (circular; render modulo 360). */
  accentHue: number
  /** Default monthly budget ceiling in micros. */
  monthlyBudgetMicros: number
}

/* ── Operating system ──────────────────────────────────────────────────── */

/** The per-department operating review the cadence engine schedules. */
export interface OperatingReview {
  cadence: 'weekly_business_review' | 'weekly_pipeline_review'
  departmentId: string
  chairSlug: string
  attendeeSlugs: string[]
  agenda: string[]
}

/** The company operating system: how the company actually runs itself. */
export interface CompanyOperatingSystem {
  /** The operating reviews, derived from departments + charter. */
  reviews: OperatingReview[]
  /** The standup shape: who speaks, in what order, for how long. */
  standup: {
    chairSlug: string
    attendeeSlugs: string[]
    /** Order-of-magnitude seconds per speaker. */
    secondsPerSpeaker: number
    questions: string[]
  }
  /** The monthly board pack: the standing table of contents. */
  boardPack: {
    chairSlug: string
    sections: Array<{ title: string; ownerSlug: string }>
  }
}

/**
 * The operating reviews the company runs, derived from the charter: the
 * weekly business review (executive) and the weekly pipeline review
 * (revenue), each with its chair, attendees and standing agenda.
 */
export function operatingReviews(): OperatingReview[] {
  return [
    {
      cadence: 'weekly_business_review',
      departmentId: 'executive',
      chairSlug: 'ceo',
      attendeeSlugs: ['coo', 'cfo', 'cto', 'cmo'],
      agenda: [
        'Goal roll-up: percent and trajectory for every company goal.',
        'Initiative outcomes of the week: settled, dismissed, parked.',
        'The three frictions to remove next week - named, owned, dated.'
      ]
    },
    {
      cadence: 'weekly_pipeline_review',
      departmentId: 'revenue',
      chairSlug: 'cro',
      attendeeSlugs: ['head-of-sales-development', 'head-of-customer-success', 'head-of-growth'],
      agenda: [
        'Pipeline hygiene: every account has a next step, an owner, a date.',
        'Nudges at rung 2 or above - which need a decision, not a reminder.',
        'One piece of outreach worth copying company-wide.'
      ]
    }
  ]
}

/** The standup: who speaks, in what order, for how long, saying what. */
export function standupShape(): CompanyOperatingSystem['standup'] {
  return {
    chairSlug: 'coo',
    attendeeSlugs: [
      'vp-engineering',
      'head-of-support',
      'head-of-growth',
      'head-of-finance-ops',
      'head-of-sales-development'
    ],
    secondsPerSpeaker: 90,
    questions: [
      'What moved since yesterday?',
      'What is stuck and needs a decision?',
      'What do you commit to today?'
    ]
  }
}

/** The monthly board pack: the standing table of contents. */
export function boardPackShape(): CompanyOperatingSystem['boardPack'] {
  return {
    chairSlug: 'ceo',
    sections: [
      { title: 'Mission and the month in one paragraph', ownerSlug: 'ceo' },
      { title: 'Company goals: percent, trajectory, owner', ownerSlug: 'coo' },
      { title: 'Finance: spend vs envelopes, forecast, runway', ownerSlug: 'cfo' },
      { title: 'Product: what shipped, what slipped, why', ownerSlug: 'cpo' },
      { title: 'Revenue: pipeline truth and the honest forecast', ownerSlug: 'cro' },
      { title: 'Security and incidents: findings, rotations, posture', ownerSlug: 'ciso' },
      { title: "Risks and asks: what needs the human's judgment", ownerSlug: 'chief-of-staff' }
    ]
  }
}

/** The whole operating system in one object (the hub renders this). */
export function companyOperatingSystem(): CompanyOperatingSystem {
  return {
    reviews: operatingReviews(),
    standup: standupShape(),
    boardPack: boardPackShape()
  }
}

/**
 * The department KPI digest the data team's dashboards start from: one row
 * per department, each with its KPI families and their cadences.
 */
export function departmentKpiTable(): Array<{
  department: string
  departmentId: string
  headSlug: string
  kpis: Array<{ name: string; cadence: string; target: string }>
}> {
  return DEPARTMENTS.map((department) => ({
    department: department.name,
    departmentId: department.id,
    headSlug: department.ledBy,
    kpis: department.kpis
  }))
}

/** The template id the bootstrap state records (one ready-made company). */
export const COMPANY_TEMPLATE_ID = 'selfimpulse-company-v1'
