/**
 * SelfImpulse â€” the business-type compiler (cross-industry fleet).
 *
 * The fleet registry ships 119 employment blueprints across 25
 * departments, but a *company* is not "all of them" â€” a dental practice
 * needs a treatment coordinator and an insurance biller, not a developer
 * advocate; a SaaS startup needs an onboarding specialist, not a broker
 * of record. This module is the compiler that turns a `BusinessKindSpec`
 * ("who is this business?") into a complete, deterministic
 * `CompanyPlan` ("which coworkers does it employ, with which tools,
 * goals, routines, budgets and risk notes?").
 *
 * ## The contract
 *
 * - `BusinessKindSpec` â€” the zod-validated input: industry (one of the
 *   ten cross-industry departments + `custom`), business name, size
 *   (`solo | small | mid | large`), focus areas, sales channels, region,
 *   compliance notes and free-form notes.
 * - `BUSINESS_ARCHETYPES` â€” 18 curated archetypes (saas-startup,
 *   dental-practice, restaurant-group, boutique-law-firm, ecommerce-brand,
 *   field-services, construction-contractor, fitness-studio,
 *   consulting-boutique, nonprofit-community, real-estate-brokerage,
 *   digital-agency, medical-spa, veterinary-clinic, accounting-firm,
 *   trucking-company, tutoring-network, content-publisher). Each carries a
 *   complete example spec, ranked department recommendations with
 *   rationale, business-parameterized custom role templates (real
 *   executable skills bound to real tool names), starter goals and
 *   compliance-relevant risk notes.
 * - `composeCompany(spec)` â€” the compiler. Pure and deterministic: the
 *   same spec always yields a deep-equal plan (stable ordering
 *   everywhere, ties broken by canonical order). Size scaling:
 *   solo = CEO + max 2 specialists; small = + 2-3 departments;
 *   mid = + 4-6 departments; large = all relevant departments plus the
 *   full executive suite. Focus areas bias department selection and pull
 *   specific roles in.
 * - `customCompanyPlan(spec)` â€” the `industry: 'custom'` path: departments
 *   inferred from focus areas, sales channels and keyword scoring over
 *   the notes, falling back to the universal core (operations + finance
 *   under the CEO), with a rationale string for every inclusion.
 * - `applyCompany(plan, fleetApi)` â€” instantiate a plan against a minimal
 *   injected `FleetApi` (`activate` / `deactivate` / `has`): every seat is
 *   activated with a least-privilege `GrantSpec` (data classes, actions,
 *   budget caps, delegation edges and the tool surface the plan
 *   promises).
 *
 * ## Guarantees
 *
 * - Determinism: no clocks, no randomness, no iteration over unordered
 *   maps in outputs; every output array has a canonical order.
 * - Zero-placeholder rule: every custom-role skill step references a
 *   real tool name â€” validated against the fleet `KNOWN_TOOL_IDS` set
 *   plus the 45-name enterprise tool surface at module load, and again
 *   for every composed plan.
 * - Integrity self-check: the archetype table is validated once at
 *   module load (unique ids, real departments, real tools, resolvable
 *   reporting lines, in-range department counts) â€” a broken table is a
 *   build bug, not a runtime condition.
 *
 * Public surface: `zBusinessKindSpec`, `parseBusinessKindSpec`,
 * `BUSINESS_ARCHETYPES`, `ARCHETYPE_BY_ID`, `composeCompany`,
 * `customCompanyPlan`, `selectArchetype`, `applyCompany`,
 * `validateCompanyPlan`, `FLEET_ROSTER`, `CROSSINDUSTRY_TOOL_REGISTRY`
 * and the full plan/grant type surface.
 */

import { z } from 'zod'
import { SelfImpulseError } from '@shared/contracts'
import { ENTERPRISE_TOOL_NAMES } from '../../tools/enterprise'
import type { DataClass, FleetProfile, FleetTier, Kpi, SkillSpec } from './types'
import { DATA_CLASSES, KNOWN_TOOL_IDS, zSkillSpec } from './types'
import { FLEET_CEO, FLEET_COO, FLEET_CFO, FLEET_CTO } from './dept-executive'
import { FLEET_CRO } from './dept-revenue'
import { FLEET_CMO } from './dept-marketing'
import { FLEET_CHRO } from './dept-people'
import { FLEET_CLO } from './dept-legal'
import { FLEET_CISO } from './dept-security'
import { FLEET_CPO } from './dept-product'
import { FLEET_CIO } from './dept-it'
import {
  FLEET_FINANCIAL_CONTROLLER, FLEET_AP_SPECIALIST, FLEET_AR_SPECIALIST, FLEET_PAYROLL_MANAGER,
  FLEET_TREASURY_ANALYST, FLEET_FP_A_ANALYST, FLEET_TAX_MANAGER
} from './dept-finance'
import {
  FLEET_RECRUITING_LEAD, FLEET_PEOPLE_OPS_LEAD, FLEET_BENEFITS_ADMIN, FLEET_LD_MANAGER,
  FLEET_EMPLOYEE_RELATIONS, FLEET_INTERNAL_COMMS_LEAD
} from './dept-people'
import {
  FLEET_VP_SALES, FLEET_SDR_REP, FLEET_ACCOUNT_EXECUTIVE, FLEET_ACCOUNT_MANAGER,
  FLEET_SALES_OPS, FLEET_ENABLEMENT_MANAGER, FLEET_PARTNERSHIPS_MANAGER
} from './dept-revenue'
import {
  FLEET_CONTENT_LEAD, FLEET_SEO_SPECIALIST, FLEET_SOCIAL_MANAGER, FLEET_EMAIL_MARKETER,
  FLEET_DEMAND_GEN_MANAGER, FLEET_PR_MANAGER
} from './dept-marketing'
import {
  FLEET_VP_ENGINEERING, FLEET_PRINCIPAL_ARCHITECT, FLEET_ENG_MANAGER, FLEET_BACKEND_ENGINEER,
  FLEET_FRONTEND_ENGINEER, FLEET_QA_LEAD, FLEET_QA_ENGINEER, FLEET_SRE_LEAD, FLEET_DEVOPS_ENGINEER
} from './dept-engineering'
import { FLEET_SECURITY_ENGINEER, FLEET_SOC_ANALYST } from './dept-security'
import { FLEET_PRODUCT_MANAGER, FLEET_PRODUCT_DESIGNER, FLEET_UX_RESEARCHER } from './dept-product'
import {
  FLEET_SUPPORT_LEAD, FLEET_SUPPORT_L1, FLEET_SUPPORT_L2, FLEET_CUSTOMER_SUCCESS_MANAGER
} from './dept-support'
import {
  FLEET_PROCUREMENT_LEAD, FLEET_LOGISTICS_COORDINATOR, FLEET_FACILITIES_MANAGER, FLEET_VENDOR_MANAGER
} from './dept-operations'
import {
  FLEET_CONTRACTS_COUNSEL, FLEET_PARALEGAL, FLEET_PRIVACY_OFFICER, FLEET_COMPLIANCE_MANAGER
} from './dept-legal'
import {
  FLEET_HEAD_OF_DATA, FLEET_DATA_ENGINEER, FLEET_DATA_ANALYST, FLEET_DATA_SCIENTIST, FLEET_BI_DEVELOPER
} from './dept-data'
import {
  FLEET_IT_HELPDESK_LEAD, FLEET_SYSADMIN, FLEET_IAM_ADMIN, FLEET_NETWORK_ENGINEER
} from './dept-it'
import {
  FLEET_CHIEF_OF_STAFF, FLEET_VP_STRATEGY, FLEET_MARKET_RESEARCHER, FLEET_COMPETITIVE_ANALYST
} from './dept-strategy'
import {
  FLEET_TECH_WRITER, FLEET_COMMUNITY_MANAGER, FLEET_DEVELOPER_ADVOCATE
} from './dept-comms'
import {
  FLEET_RETAIL_STORE_MANAGER, FLEET_RETAIL_MERCHANDISE_PLANNER, FLEET_RETAIL_ECOMMERCE_LEAD,
  FLEET_RETAIL_CUSTOMER_EXPERIENCE_LEAD
} from './dept-retail'
import {
  FLEET_SUPPLYCHAIN_DEMAND_PLANNER, FLEET_SUPPLYCHAIN_LOGISTICS_COORDINATOR,
  FLEET_SUPPLYCHAIN_PROCUREMENT_MANAGER, FLEET_SUPPLYCHAIN_WAREHOUSE_LEAD
} from './dept-supplychain'
import {
  FLEET_HEALTHCARE_PRACTICE_ADMINISTRATOR, FLEET_HEALTHCARE_PATIENT_COORDINATOR,
  FLEET_HEALTHCARE_CLINICAL_OPERATIONS_LEAD, FLEET_HEALTHCARE_MEDICAL_BILLING_SPECIALIST
} from './dept-healthcare'
import {
  FLEET_EDUCATION_PROGRAM_DIRECTOR, FLEET_EDUCATION_STUDENT_SUCCESS_COORDINATOR,
  FLEET_EDUCATION_CURRICULUM_LEAD, FLEET_EDUCATION_ADMISSIONS_LEAD
} from './dept-education'
import {
  FLEET_AGENCY_ACCOUNT_DIRECTOR, FLEET_AGENCY_CREATIVE_DIRECTOR, FLEET_AGENCY_MEDIA_PLANNER,
  FLEET_AGENCY_CLIENT_SERVICES_LEAD
} from './dept-agency'
import {
  FLEET_MANUFACTURING_PRODUCTION_MANAGER, FLEET_MANUFACTURING_QUALITY_LEAD,
  FLEET_MANUFACTURING_MAINTENANCE_PLANNER, FLEET_MANUFACTURING_SAFETY_OFFICER
} from './dept-manufacturing'
import {
  FLEET_NONPROFIT_EXECUTIVE_DIRECTOR, FLEET_NONPROFIT_DEVELOPMENT_LEAD,
  FLEET_NONPROFIT_PROGRAMS_MANAGER, FLEET_NONPROFIT_VOLUNTEER_COORDINATOR
} from './dept-nonprofit'
import {
  FLEET_HOSPITALITY_GENERAL_MANAGER, FLEET_HOSPITALITY_FRONT_OFFICE_LEAD,
  FLEET_HOSPITALITY_FOOD_BEVERAGE_MANAGER, FLEET_HOSPITALITY_EVENTS_LEAD
} from './dept-hospitality'
import {
  FLEET_REALESTATE_BROKER_OF_RECORD, FLEET_REALESTATE_LEASING_MANAGER,
  FLEET_REALESTATE_PROPERTY_MANAGER, FLEET_REALESTATE_TRANSACTIONS_COORDINATOR
} from './dept-realestate'
import {
  FLEET_MEDIA_EDITOR_IN_CHIEF, FLEET_MEDIA_CONTENT_STRATEGIST, FLEET_MEDIA_AUDIENCE_ANALYST,
  FLEET_MEDIA_PRODUCTION_SCHEDULER
} from './dept-media'

// ---------------------------------------------------------------------------
// The extended roster: every blueprint across all 25 departments
// ---------------------------------------------------------------------------

/**
 * The full roster the compiler may draw from â€” the 79-profile core fleet
 * (executive, finance, people, revenue, marketing, engineering, security,
 * product, support, operations, legal, data, it, strategy, comms) plus the
 * ten cross-industry departments (retail, supplychain, healthcare,
 * education, agency, manufacturing, nonprofit, hospitality, realestate,
 * media). 119 blueprints, in canonical order.
 */
export const FLEET_ROSTER: ReadonlyArray<FleetProfile> = [
  // executive
  FLEET_CEO,
  FLEET_CHIEF_OF_STAFF,
  FLEET_COO,
  FLEET_CFO,
  FLEET_CTO,
  FLEET_CRO,
  FLEET_CMO,
  FLEET_CHRO,
  FLEET_CLO,
  FLEET_CISO,
  FLEET_CPO,
  FLEET_CIO,
  FLEET_VP_STRATEGY,
  // finance
  FLEET_FINANCIAL_CONTROLLER,
  FLEET_AP_SPECIALIST,
  FLEET_AR_SPECIALIST,
  FLEET_PAYROLL_MANAGER,
  FLEET_TREASURY_ANALYST,
  FLEET_FP_A_ANALYST,
  FLEET_TAX_MANAGER,
  // people
  FLEET_RECRUITING_LEAD,
  FLEET_PEOPLE_OPS_LEAD,
  FLEET_BENEFITS_ADMIN,
  FLEET_LD_MANAGER,
  FLEET_EMPLOYEE_RELATIONS,
  FLEET_INTERNAL_COMMS_LEAD,
  // revenue
  FLEET_VP_SALES,
  FLEET_SDR_REP,
  FLEET_ACCOUNT_EXECUTIVE,
  FLEET_ACCOUNT_MANAGER,
  FLEET_SALES_OPS,
  FLEET_ENABLEMENT_MANAGER,
  FLEET_PARTNERSHIPS_MANAGER,
  // marketing
  FLEET_CONTENT_LEAD,
  FLEET_SEO_SPECIALIST,
  FLEET_SOCIAL_MANAGER,
  FLEET_EMAIL_MARKETER,
  FLEET_DEMAND_GEN_MANAGER,
  FLEET_PR_MANAGER,
  // engineering
  FLEET_VP_ENGINEERING,
  FLEET_PRINCIPAL_ARCHITECT,
  FLEET_ENG_MANAGER,
  FLEET_BACKEND_ENGINEER,
  FLEET_FRONTEND_ENGINEER,
  FLEET_QA_LEAD,
  FLEET_QA_ENGINEER,
  FLEET_SRE_LEAD,
  FLEET_DEVOPS_ENGINEER,
  // security
  FLEET_SECURITY_ENGINEER,
  FLEET_SOC_ANALYST,
  // product
  FLEET_PRODUCT_MANAGER,
  FLEET_PRODUCT_DESIGNER,
  FLEET_UX_RESEARCHER,
  // support
  FLEET_SUPPORT_LEAD,
  FLEET_SUPPORT_L1,
  FLEET_SUPPORT_L2,
  FLEET_CUSTOMER_SUCCESS_MANAGER,
  // operations
  FLEET_PROCUREMENT_LEAD,
  FLEET_LOGISTICS_COORDINATOR,
  FLEET_FACILITIES_MANAGER,
  FLEET_VENDOR_MANAGER,
  // legal
  FLEET_CONTRACTS_COUNSEL,
  FLEET_PARALEGAL,
  FLEET_PRIVACY_OFFICER,
  FLEET_COMPLIANCE_MANAGER,
  // data
  FLEET_HEAD_OF_DATA,
  FLEET_DATA_ENGINEER,
  FLEET_DATA_ANALYST,
  FLEET_DATA_SCIENTIST,
  FLEET_BI_DEVELOPER,
  // it
  FLEET_IT_HELPDESK_LEAD,
  FLEET_SYSADMIN,
  FLEET_IAM_ADMIN,
  FLEET_NETWORK_ENGINEER,
  // strategy
  FLEET_MARKET_RESEARCHER,
  FLEET_COMPETITIVE_ANALYST,
  // comms
  FLEET_TECH_WRITER,
  FLEET_COMMUNITY_MANAGER,
  FLEET_DEVELOPER_ADVOCATE,
  // retail
  FLEET_RETAIL_STORE_MANAGER,
  FLEET_RETAIL_MERCHANDISE_PLANNER,
  FLEET_RETAIL_ECOMMERCE_LEAD,
  FLEET_RETAIL_CUSTOMER_EXPERIENCE_LEAD,
  // supplychain
  FLEET_SUPPLYCHAIN_DEMAND_PLANNER,
  FLEET_SUPPLYCHAIN_LOGISTICS_COORDINATOR,
  FLEET_SUPPLYCHAIN_PROCUREMENT_MANAGER,
  FLEET_SUPPLYCHAIN_WAREHOUSE_LEAD,
  // healthcare
  FLEET_HEALTHCARE_PRACTICE_ADMINISTRATOR,
  FLEET_HEALTHCARE_PATIENT_COORDINATOR,
  FLEET_HEALTHCARE_CLINICAL_OPERATIONS_LEAD,
  FLEET_HEALTHCARE_MEDICAL_BILLING_SPECIALIST,
  // education
  FLEET_EDUCATION_PROGRAM_DIRECTOR,
  FLEET_EDUCATION_STUDENT_SUCCESS_COORDINATOR,
  FLEET_EDUCATION_CURRICULUM_LEAD,
  FLEET_EDUCATION_ADMISSIONS_LEAD,
  // agency
  FLEET_AGENCY_ACCOUNT_DIRECTOR,
  FLEET_AGENCY_CREATIVE_DIRECTOR,
  FLEET_AGENCY_MEDIA_PLANNER,
  FLEET_AGENCY_CLIENT_SERVICES_LEAD,
  // manufacturing
  FLEET_MANUFACTURING_PRODUCTION_MANAGER,
  FLEET_MANUFACTURING_QUALITY_LEAD,
  FLEET_MANUFACTURING_MAINTENANCE_PLANNER,
  FLEET_MANUFACTURING_SAFETY_OFFICER,
  // nonprofit
  FLEET_NONPROFIT_EXECUTIVE_DIRECTOR,
  FLEET_NONPROFIT_DEVELOPMENT_LEAD,
  FLEET_NONPROFIT_PROGRAMS_MANAGER,
  FLEET_NONPROFIT_VOLUNTEER_COORDINATOR,
  // hospitality
  FLEET_HOSPITALITY_GENERAL_MANAGER,
  FLEET_HOSPITALITY_FRONT_OFFICE_LEAD,
  FLEET_HOSPITALITY_FOOD_BEVERAGE_MANAGER,
  FLEET_HOSPITALITY_EVENTS_LEAD,
  // realestate
  FLEET_REALESTATE_BROKER_OF_RECORD,
  FLEET_REALESTATE_LEASING_MANAGER,
  FLEET_REALESTATE_PROPERTY_MANAGER,
  FLEET_REALESTATE_TRANSACTIONS_COORDINATOR,
  // media
  FLEET_MEDIA_EDITOR_IN_CHIEF,
  FLEET_MEDIA_CONTENT_STRATEGIST,
  FLEET_MEDIA_AUDIENCE_ANALYST,
  FLEET_MEDIA_PRODUCTION_SCHEDULER
]

/** Roster size constant. */
export const FLEET_ROSTER_SIZE: number = FLEET_ROSTER.length

/** Roster lookup by profile id (built once). */
const ROSTER_BY_ID: ReadonlyMap<string, FleetProfile> = new Map(FLEET_ROSTER.map((p) => [p.id, p]))

/**
 * Canonical department order â€” the deterministic tie-breaker everywhere
 * the compiler orders departments. 25 departments.
 */
export const DEPARTMENT_ORDER: readonly string[] = [
  'executive', 'finance', 'people', 'revenue', 'marketing', 'engineering', 'security',
  'product', 'support', 'operations', 'legal', 'data', 'it', 'strategy', 'comms',
  'retail', 'supplychain', 'healthcare', 'education', 'agency', 'manufacturing',
  'nonprofit', 'hospitality', 'realestate', 'media'
]

const DEPT_ORDER_INDEX: ReadonlyMap<string, number> = new Map(
  DEPARTMENT_ORDER.map((d, i) => [d, i])
)

/** Profiles grouped by department, in roster order. */
const DEPT_PROFILES: ReadonlyMap<string, readonly FleetProfile[]> = (() => {
  const map = new Map<string, FleetProfile[]>()
  for (const department of DEPARTMENT_ORDER) map.set(department, [])
  for (const profile of FLEET_ROSTER) {
    const list = map.get(profile.department)
    if (list) list.push(profile)
  }
  const frozen = new Map<string, readonly FleetProfile[]>()
  for (const [department, list] of map) frozen.set(department, list)
  return frozen
})()

/**
 * The lead of each department: the first roster member whose reporting
 * line leaves the department (or, for `executive`, the CEO).
 */
const DEPT_LEAD_IDS: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const [department, members] of DEPT_PROFILES) {
    for (const member of members) {
      const manager = member.reportsTo === null ? null : ROSTER_BY_ID.get(member.reportsTo)
      if (manager === null || manager === undefined || manager.department !== department) {
        map.set(department, member.id)
        break
      }
    }
  }
  return map
})()

/** The executive that heads each department (used for the large-size suite). */
const DEPT_EXEC_HEADS: Readonly<Record<string, string>> = {
  finance: 'cfo',
  people: 'chro',
  revenue: 'cro',
  marketing: 'cmo',
  engineering: 'cto',
  security: 'ciso',
  product: 'cpo',
  support: 'cro',
  operations: 'coo',
  legal: 'clo',
  data: 'cto',
  it: 'cio',
  strategy: 'ceo',
  comms: 'cto',
  retail: 'coo',
  supplychain: 'coo',
  healthcare: 'coo',
  education: 'coo',
  agency: 'cro',
  manufacturing: 'coo',
  nonprofit: 'coo',
  hospitality: 'coo',
  realestate: 'cro',
  media: 'cmo'
}

/** Canonical executive-suite order at `large` size. */
const EXEC_ORDER: readonly string[] = [
  'coo', 'cfo', 'cto', 'cro', 'cmo', 'chro', 'clo', 'ciso', 'cpo', 'cio', 'chief-of-staff'
]

/** Every real tool name the compiler may bind skills to (fleet + enterprise). */
export const CROSSINDUSTRY_TOOL_REGISTRY: ReadonlySet<string> = new Set<string>([
  ...KNOWN_TOOL_IDS,
  ...ENTERPRISE_TOOL_NAMES
])

// ---------------------------------------------------------------------------
// The business-kind spec â€” the compiler input
// ---------------------------------------------------------------------------

/** The ten cross-industry departments a business can be typed as, plus `custom`. */
export const INDUSTRIES = [
  'retail', 'supplychain', 'healthcare', 'education', 'agency', 'manufacturing',
  'nonprofit', 'hospitality', 'realestate', 'media', 'custom'
] as const

export type CompanyIndustry = (typeof INDUSTRIES)[number]

/** How the business reaches its customers. */
export const SALES_CHANNELS = [
  'online', 'in-person', 'field', 'partner', 'phone', 'marketplace', 'wholesale',
  'subscription', 'referral'
] as const

export type SalesChannel = (typeof SALES_CHANNELS)[number]

/** Company size tier â€” drives headcount, depth and budget scaling. */
export const COMPANY_SIZES = ['solo', 'small', 'mid', 'large'] as const

export type CompanySize = (typeof COMPANY_SIZES)[number]

/**
 * The zod contract for a business-kind spec. `archetypeId` is the optional
 * explicit archetype override; when omitted the compiler selects the
 * best-matching archetype for the industry deterministically (and
 * `industry: 'custom'` compiles through pure keyword inference).
 */
export const zBusinessKindSpec = z.object({
  industry: z.enum(INDUSTRIES),
  businessName: z.string().min(2).max(96),
  size: z.enum(COMPANY_SIZES),
  focusAreas: z.array(z.string().min(1).max(64)).max(16).default([]),
  salesChannels: z.array(z.enum(SALES_CHANNELS)).max(8).default([]),
  region: z.string().min(1).max(96),
  complianceNotes: z.string().min(1).max(2000).optional(),
  notes: z.string().min(1).max(4000).optional(),
  archetypeId: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/).optional()
})

export type BusinessKindSpec = z.infer<typeof zBusinessKindSpec>

/**
 * Parse and validate a business-kind spec. Malformed specs throw
 * `INVALID_INPUT` â€” the compiler refuses to guess around bad input.
 */
export function parseBusinessKindSpec(input: unknown): BusinessKindSpec {
  const parsed = zBusinessKindSpec.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `crossindustry: business spec invalid at ${issue?.path.join('.') || 'root'} â€” ${issue?.message ?? 'unknown'}`
    )
  }
  return parsed.data
}

// ---------------------------------------------------------------------------
// The company plan â€” the compiler output
// ---------------------------------------------------------------------------

/** A skill summary carried on a plan seat. */
export interface CompanySkillSummary {
  id: string
  name: string
  purpose: string
  cadence: string
  tools: string[]
}

/** One seat in the company â€” a fleet blueprint or an instantiated custom role. */
export interface CompanyRole {
  /** Seat id: the fleet profile id, or the custom role template id. */
  id: string
  source: 'fleet' | 'custom'
  /** The fleet profile id this seat instantiates (null for custom roles). */
  profileId: string | null
  /** Display name of the coworker occupying the seat. */
  name: string
  title: string
  department: string
  level: 'executive' | 'lead' | 'specialist'
  tier: FleetTier
  glyph: string
  accentHue: number
  mission: string
  /** Seat id this seat reports to within the plan (null = the CEO root). */
  reportsTo: string | null
  /** Seat ids that report to this seat, in plan order. */
  manages: string[]
  /** Why this seat exists in this company, at this size. */
  rationale: string
  /** The executable tool surface this seat is granted. */
  tools: string[]
  /** Summary of every skill this seat brings. */
  skills: CompanySkillSummary[]
  /** The instantiated custom role (null for fleet seats). */
  customRole: CustomRoleInstance | null
}

/** One node of the company reporting tree. */
export interface CompanyOrgNode {
  roleId: string
  reports: CompanyOrgNode[]
}

/** A starter goal with an owner and a horizon. */
export interface CompanyStarterGoal {
  id: string
  title: string
  owner: string
  successCriteria: string
  horizon: '30-day' | '60-day' | '90-day' | '120-day'
}

/** A standing routine (cron-like trigger) scheduled inside the company. */
export interface CompanyRoutine {
  name: string
  owner: string
  /** Cron-like trigger expression, e.g. "daily 06:00", "2nd business day 06:00". */
  trigger: string
  skillId: string
  staleData: string
  failureDestination: string
  partial: 'percentage' | 'node-list' | 'artifact-list'
}

/** The tool surface entry for one seat. */
export interface CompanyToolGrant {
  roleId: string
  department: string
  tools: string[]
}

/** The monthly budget envelope for one department (or the custom-roles pool). */
export interface CompanyBudgetEnvelope {
  department: string
  members: number
  monthlyMicros: number
  dailyActions: number
  weeklyDelegations: number
  rationale: string
}

/** A selected department with the rationale for its inclusion. */
export interface CompanyDepartmentSelection {
  department: string
  rationale: string
  primary: boolean
  /** Focus areas that pulled this department in (empty for ranked picks). */
  viaFocus: string[]
}

/** The complete, deterministic output of the compiler. */
export interface CompanyPlan {
  /** Stable id: `<business-slug>:<archetypeId|custom>:<size>`. */
  planId: string
  /** The archetype the plan was compiled from (null = pure inference). */
  archetypeId: string | null
  /** The validated spec the plan was compiled from. */
  spec: BusinessKindSpec
  /** The selected departments with inclusion rationale. */
  departments: CompanyDepartmentSelection[]
  /** Every seat, in canonical plan order (the CEO is always first). */
  roles: CompanyRole[]
  /** The reporting tree rooted at the CEO. */
  orgChart: CompanyOrgNode[]
  /** Role id â†’ tool names, in plan order. */
  toolSurface: CompanyToolGrant[]
  /** The business's first goals with owners. */
  starterGoals: CompanyStarterGoal[]
  /** Standing routines with cron-like triggers. */
  routines: CompanyRoutine[]
  /** Monthly budget envelopes by department, scaled by size. */
  budgetEnvelopes: CompanyBudgetEnvelope[]
  /** The company-wide budget (sum of envelopes). */
  totalBudget: { monthlyMicros: number; dailyActions: number; weeklyDelegations: number }
  /** Compliance-relevant risk notes: spec + archetype + industry defaults, merged. */
  riskNotes: string[]
  /** Number of seats. */
  headcount: number
}

// ---------------------------------------------------------------------------
// Archetypes and custom role templates
// ---------------------------------------------------------------------------

/** A custom role template, parameterized by the business. */
export interface CustomRoleTemplate {
  id: string
  /** The persona occupying the seat (fleet naming style). */
  name: string
  title: string
  level: 'lead' | 'specialist'
  /** The department this seat sits in (must rank in the archetype's top 3). */
  department: string
  /** Fleet profile id or custom role id this seat reports to. */
  reportsTo: string
  glyph: string
  accentHue: number
  tier: FleetTier
  mission: string
  /** 3-5 concrete ownership statements. */
  responsibilities: string[]
  /** 1-3 executable skills bound to real tool names. */
  skills: SkillSpec[]
  /** 2-3 KPIs with formulas. */
  kpis: Kpi[]
  /** The least-privilege data/action envelope for this seat. */
  grants: {
    dataClasses: { read: DataClass[]; write: DataClass[] }
    actions: string[]
  }
  budget: { monthlyMicros: number; dailyActions: number; weeklyDelegations: number }
  /** Optional standing routine for this seat. */
  routine?: {
    name: string
    trigger: string
    skillId: string
    staleData: string
    failureDestination: string
    partial: 'percentage' | 'node-list' | 'artifact-list'
  }
  /** Why this seat exists for this kind of business (parameterized). */
  rationale: string
}

/** A custom role instantiated for a concrete business (templates rendered). */
export interface CustomRoleInstance {
  id: string
  name: string
  title: string
  level: 'lead' | 'specialist'
  department: string
  glyph: string
  accentHue: number
  tier: FleetTier
  mission: string
  responsibilities: string[]
  skills: SkillSpec[]
  kpis: Kpi[]
  grants: {
    dataClasses: { read: DataClass[]; write: DataClass[] }
    actions: string[]
  }
  budget: { monthlyMicros: number; dailyActions: number; weeklyDelegations: number }
  routine?: {
    name: string
    trigger: string
    skillId: string
    staleData: string
    failureDestination: string
    partial: 'percentage' | 'node-list' | 'artifact-list'
  }
}

/** One curated business archetype. */
export interface BusinessArchetype {
  id: string
  label: string
  description: string
  /** The archetype's example spec (carries its own `archetypeId`). */
  spec: BusinessKindSpec
  /**
   * Ranked department recommendations, 5-8 entries. The first entry is the
   * primary department; the first three must cover every custom role's
   * department.
   */
  recommendedDepartments: Array<{ department: string; rationale: string }>
  /** 2-3 business-parameterized custom role templates. */
  customRoles: CustomRoleTemplate[]
  /** 3-4 starter goals (owners: ceo, a custom role, or a recommended lead). */
  starterGoals: Array<{
    id: string
    title: string
    owner: string
    successCriteria: string
    horizon: '30-day' | '60-day' | '90-day' | '120-day'
  }>
  /** Compliance-relevant risk notes for this kind of business. */
  riskNotes: string[]
  /** Signature keywords used for deterministic archetype matching. */
  keywords: string[]
}

// ---------------------------------------------------------------------------
// The instantiation surface: grants + the injected fleet api
// ---------------------------------------------------------------------------

/**
 * The grant handed to the fleet when a plan seat is activated. Mirrors
 * the plan: `tools` always equals the seat's `toolSurface` entry, budget
 * caps scale with company size, and delegation edges only point at
 * seats inside the company.
 */
export interface GrantSpec {
  dataClasses: { read: DataClass[]; write: DataClass[] }
  actions: string[]
  budgetCaps: { monthlyMicros: number; dailyActions: number; weeklyDelegations: number }
  delegationEdges: string[]
  tools: string[]
}

/**
 * The minimal fleet instantiation surface `applyCompany` needs. Kept
 * intentionally small so the compiler stays decoupled from the registry:
 * any host that can activate, deactivate and query membership works.
 */
export interface FleetApi {
  activate(profileId: string, grants: GrantSpec): void
  deactivate(profileId: string): void
  has(profileId: string): boolean
}

/** The result of `applyCompany`. */
export interface ApplyCompanyResult {
  activated: string[]
  headcount: number
}

// ---------------------------------------------------------------------------
// Size scaling tables
// ---------------------------------------------------------------------------

/**
 * Ranked/focus department slots by size: solo carries none (the two
 * business-specific seats staff their own departments), small fills 2-3,
 * mid 4-6, large takes every recommendation.
 */
const SIZE_DEPARTMENT_SLOTS: Readonly<Record<CompanySize, number>> = {
  solo: 0,
  small: 3,
  mid: 6,
  large: Number.MAX_SAFE_INTEGER
}

/**
 * Custom roles included by size (archetypes carry 2-3 templates): solo =
 * the CEO plus two business-specific specialists, small/mid/large grow
 * into the full archetype bench.
 */
const SIZE_CUSTOM_ROLE_SLOTS: Readonly<Record<CompanySize, number>> = {
  solo: 2,
  small: 2,
  mid: 3,
  large: 3
}

/** Monthly micro budget multiplier by size. */
const SIZE_BUDGET_FACTORS: Readonly<Record<CompanySize, number>> = {
  solo: 1,
  small: 4,
  mid: 12,
  large: 30
}

/** Daily-action / weekly-delegation multiplier by size. */
const SIZE_ACTION_FACTORS: Readonly<Record<CompanySize, number>> = {
  solo: 1,
  small: 2,
  mid: 4,
  large: 8
}

/** Human label for a size tier. */
const SIZE_LABELS: Readonly<Record<CompanySize, string>> = {
  solo: 'solo operator',
  small: 'small business',
  mid: 'mid-size company',
  large: 'large company'
}

/**
 * Seat depth per selected department by size. The primary department
 * runs one seat deeper than the rest. At `solo`, archetype companies are
 * the CEO plus the business-specific seats (no fleet department seats,
 * depth 0), while custom companies carry one lead per selected
 * department (depth 1).
 */
function departmentDepth(
  size: CompanySize,
  primary: boolean,
  path: 'archetype' | 'custom'
): number {
  switch (size) {
    case 'solo':
      return path === 'custom' ? 1 : 0
    case 'small':
      return primary ? 2 : 1
    case 'mid':
      return primary ? 3 : 2
    case 'large':
      return Number.MAX_SAFE_INTEGER
  }
}

// ---------------------------------------------------------------------------
// Focus-area table â€” how declared focus biases department selection
// ---------------------------------------------------------------------------

/** One focus-area rule: matched against `spec.focusAreas` entries. */
interface FocusAreaRule {
  /** Canonical area name. */
  area: string
  /** Aliases matched case-insensitively (exact, after trim). */
  aliases: string[]
  /** Departments the area pulls in, in priority order. */
  departments: string[]
  /** Specific fleet seats the area pulls in when their department is selected. */
  roles: string[]
  /** One-line note used in selection rationale. */
  note: string
}

const FOCUS_AREA_RULES: readonly FocusAreaRule[] = [
  {
    area: 'retention',
    aliases: ['retention', 'churn', 'repeat business', 'loyalty'],
    departments: ['people', 'support'],
    roles: ['customer-success-manager', 'account-manager'],
    note: 'keep the customers you already won'
  },
  {
    area: 'growth',
    aliases: ['growth', 'acquisition', 'new business', 'lead generation'],
    departments: ['revenue', 'marketing'],
    roles: ['demand-gen-manager', 'sdr-rep'],
    note: 'fill the top of the funnel'
  },
  {
    area: 'compliance',
    aliases: ['compliance', 'regulation', 'regulatory', 'licensing'],
    departments: ['legal', 'security'],
    roles: ['compliance-manager', 'privacy-officer'],
    note: 'stay ahead of the regulator'
  },
  {
    area: 'data',
    aliases: ['data', 'analytics', 'insights', 'reporting'],
    departments: ['data'],
    roles: ['data-analyst', 'bi-developer'],
    note: 'run the business on numbers'
  },
  {
    area: 'cash-flow',
    aliases: ['cash flow', 'cash-flow', 'collections', 'liquidity'],
    departments: ['finance'],
    roles: ['ar-specialist', 'treasury-analyst'],
    note: 'turn delivered work into cash'
  },
  {
    area: 'hiring',
    aliases: ['hiring', 'recruiting', 'talent', 'headcount'],
    departments: ['people'],
    roles: ['recruiting-lead'],
    note: 'win the hiring market'
  },
  {
    area: 'automation',
    aliases: ['automation', 'efficiency', 'process improvement'],
    departments: ['engineering', 'it'],
    roles: ['devops-engineer'],
    note: 'automate the repeatable work'
  },
  {
    area: 'brand',
    aliases: ['brand', 'awareness', 'positioning', 'reputation'],
    departments: ['marketing'],
    roles: ['pr-manager', 'social-manager'],
    note: 'own the market narrative'
  },
  {
    area: 'inventory',
    aliases: ['inventory', 'stock', 'fulfillment'],
    departments: ['supplychain', 'retail'],
    roles: ['supplychain-warehouse-lead'],
    note: 'keep stock honest and available'
  },
  {
    area: 'patients',
    aliases: ['patients', 'patient care', 'clinical'],
    departments: ['healthcare'],
    roles: ['healthcare-patient-coordinator'],
    note: 'run patient-facing operations'
  },
  {
    area: 'students',
    aliases: ['students', 'learners', 'enrollment', 'education outcomes'],
    departments: ['education'],
    roles: ['education-admissions-lead'],
    note: 'enroll and keep learners'
  },
  {
    area: 'donors',
    aliases: ['donors', 'fundraising', 'grants', 'donations'],
    departments: ['nonprofit'],
    roles: ['nonprofit-development-lead'],
    note: 'fund the mission'
  },
  {
    area: 'guests',
    aliases: ['guests', 'events', 'bookings', 'member experience'],
    departments: ['hospitality'],
    roles: ['hospitality-front-office-lead'],
    note: 'deliver the front-of-house experience'
  },
  {
    area: 'listings',
    aliases: ['listings', 'properties', 'portfolio', 'tenants'],
    departments: ['realestate'],
    roles: ['realestate-property-manager'],
    note: 'run the property portfolio'
  },
  {
    area: 'clients',
    aliases: ['clients', 'accounts', 'billable', 'utilization'],
    departments: ['agency'],
    roles: ['agency-client-services-lead'],
    note: 'run client accounts profitably'
  },
  {
    area: 'audience',
    aliases: ['audience', 'subscribers', 'viewers', 'listeners'],
    departments: ['marketing', 'data'],
    roles: ['email-marketer', 'media-audience-analyst'],
    note: 'grow and know the audience'
  },
  {
    area: 'production',
    aliases: ['production', 'quality', 'throughput'],
    departments: ['manufacturing'],
    roles: ['manufacturing-quality-lead'],
    note: 'hit the production plan'
  },
  {
    area: 'safety',
    aliases: ['safety', 'incidents', 'osha'],
    departments: ['manufacturing', 'security'],
    roles: ['manufacturing-safety-officer'],
    note: 'send everyone home safe'
  },
  {
    area: 'support',
    aliases: ['support', 'customer service', 'tickets'],
    departments: ['support'],
    roles: ['support-l1', 'support-l2'],
    note: 'answer fast, fix for real'
  },
  {
    area: 'product',
    aliases: ['product', 'roadmap', 'ux', 'user experience'],
    departments: ['product'],
    roles: ['product-manager', 'product-designer'],
    note: 'ship what users need'
  },
  {
    area: 'partnerships',
    aliases: ['partnerships', 'channel', 'resellers', 'referrals'],
    departments: ['revenue'],
    roles: ['partnerships-manager'],
    note: 'sell through partners'
  },
  {
    area: 'ecommerce',
    aliases: ['ecommerce', 'e-commerce', 'online sales', 'digital storefront'],
    departments: ['retail', 'marketing'],
    roles: ['retail-ecommerce-lead'],
    note: 'win the digital shelf'
  },
  {
    area: 'field',
    aliases: ['field service', 'dispatch', 'technicians', 'routes'],
    departments: ['operations', 'support'],
    roles: ['logistics-coordinator'],
    note: 'run the field calendar'
  },
  {
    area: 'content',
    aliases: ['content', 'editorial', 'programming', 'publishing'],
    departments: ['media'],
    roles: ['media-content-strategist'],
    note: 'publish on cadence'
  }
]

/** Matched focus-area rule plus the raw area text that matched it. */
interface FocusMatch {
  rule: FocusAreaRule
  via: string
}

/** Match the spec's focus areas against the rule table (deterministic order). */
function matchFocusAreas(focusAreas: readonly string[]): FocusMatch[] {
  const matches: FocusMatch[] = []
  for (const raw of focusAreas) {
    const normalized = raw.trim().toLowerCase()
    if (normalized === '') continue
    const rule = FOCUS_AREA_RULES.find(
      (r) => r.area === normalized || r.aliases.includes(normalized)
    )
    if (rule) matches.push({ rule, via: raw.trim() })
  }
  return matches
}

/** A department pulled in by focus areas, with the areas that pulled it. */
interface FocusDepartmentPull {
  department: string
  via: string[]
  roles: string[]
  notes: string[]
}

/**
 * Aggregate focus matches into department pulls, in first-seen order:
 * departments from earlier focus-area entries keep their priority.
 */
function focusDepartmentPulls(matches: readonly FocusMatch[]): FocusDepartmentPull[] {
  const pulls: FocusDepartmentPull[] = []
  const byDepartment = new Map<string, FocusDepartmentPull>()
  for (const match of matches) {
    for (const department of match.rule.departments) {
      let pull = byDepartment.get(department)
      if (!pull) {
        pull = { department, via: [], roles: [], notes: [] }
        byDepartment.set(department, pull)
        pulls.push(pull)
      }
      if (!pull.via.includes(match.via)) pull.via.push(match.via)
      if (!pull.notes.includes(match.rule.note)) pull.notes.push(match.rule.note)
    }
    for (const role of match.rule.roles) {
      // Attach roles to their owning department pull when one exists in
      // this match's departments; otherwise queue them for any pull.
      const ownerDepartment = match.rule.departments.find((d) => byDepartment.has(d))
      const target = ownerDepartment ? byDepartment.get(ownerDepartment) : undefined
      if (target && !target.roles.includes(role)) target.roles.push(role)
    }
  }
  return pulls
}

// ---------------------------------------------------------------------------
// Sales-channel and keyword tables (the custom-industry inference path)
// ---------------------------------------------------------------------------

/** Departments each sales channel implies. */
const SALES_CHANNEL_DEPARTMENTS: Readonly<Record<SalesChannel, readonly string[]>> = {
  online: ['retail', 'marketing', 'data'],
  'in-person': ['retail', 'hospitality'],
  field: ['operations', 'supplychain'],
  partner: ['revenue', 'agency'],
  phone: ['support', 'revenue'],
  marketplace: ['retail', 'supplychain'],
  wholesale: ['supplychain', 'finance'],
  subscription: ['data', 'revenue'],
  referral: ['revenue', 'marketing']
}

/** One keyword hint for the custom-industry inference path. */
interface KeywordHint {
  keywords: string[]
  departments: string[]
  /** Optional risk note surfaced when this keyword is present. */
  risk?: string
}

const KEYWORD_DEPARTMENT_HINTS: readonly KeywordHint[] = [
  { keywords: ['patient', 'patients'], departments: ['healthcare'], risk: 'Patient data surfaces in notes â€” treat PHI to HIPAA standards: minimum necessary use, access logs, and BAAs with every processor.' },
  { keywords: ['clinic', 'clinical'], departments: ['healthcare'] },
  { keywords: ['dental', 'dentistry'], departments: ['healthcare'] },
  { keywords: ['subscribers', 'subscriber', 'subscriptions', 'newsletter'], departments: ['marketing', 'data'] },
  { keywords: ['audience', 'viewers', 'listeners', 'readers'], departments: ['media', 'data'] },
  { keywords: ['content', 'editorial', 'publishing', 'podcast'], departments: ['media'] },
  { keywords: ['students', 'student', 'tutors', 'learners', 'courses'], departments: ['education'], risk: 'Learner data surfaced in notes â€” FERPA-style handling applies to education records.' },
  { keywords: ['donors', 'donations', 'fundraising', 'grants'], departments: ['nonprofit'], risk: 'Fundraising activity surfaced in notes â€” donor disclosure and charitable-solicitation registration rules apply.' },
  { keywords: ['volunteers', 'volunteer'], departments: ['nonprofit'] },
  { keywords: ['guests', 'guest', 'rooms', 'reservations', 'bookings'], departments: ['hospitality'] },
  { keywords: ['restaurant', 'menu', 'kitchen', 'catering', 'food'], departments: ['hospitality'], risk: 'Food operations surfaced in notes â€” health-department permits, temperature logs and allergen disclosure apply.' },
  { keywords: ['listings', 'leases', 'tenants', 'properties', 'brokerage'], departments: ['realestate'], risk: 'Property activity surfaced in notes â€” license law, trust/escrow accounting and fair-housing rules apply.' },
  { keywords: ['clients', 'agency', 'retainers', 'creative', 'campaigns'], departments: ['agency'] },
  { keywords: ['patients', 'wellness', 'medspa', 'aesthetic'], departments: ['healthcare', 'retail'] },
  { keywords: ['inventory', 'warehouse', 'stock', 'fulfillment', 'sku'], departments: ['supplychain', 'retail'] },
  { keywords: ['trucks', 'freight', 'shipping', 'carriers', 'logistics'], departments: ['supplychain', 'operations'], risk: 'Transportation activity surfaced in notes â€” DOT hours-of-service, vehicle maintenance records and IFTA fuel reporting apply.' },
  { keywords: ['store', 'stores', 'shoppers', 'retail', 'ecommerce'], departments: ['retail'], risk: 'Retail sales surfaced in notes â€” sales-tax nexus tracking and PCI-DSS handling for card data apply.' },
  { keywords: ['production', 'factory', 'jobsites', 'manufacturing', 'machining'], departments: ['manufacturing'], risk: 'Industrial operations surfaced in notes â€” OSHA recordables, machine guarding and lockout/tagout programs apply.' },
  { keywords: ['software', 'saas', 'platform', 'app', 'developers', 'engineering'], departments: ['engineering', 'product'], risk: 'Software delivery surfaced in notes â€” SOC 2 evidence collection and a data-processing agreement for customer data apply.' },
  { keywords: ['attorney', 'attorneys', 'counsel', 'law', 'legal', 'litigation'], departments: ['legal'], risk: 'Legal practice surfaced in notes â€” privilege discipline, conflict checks and IOLTA trust accounting apply.' },
  { keywords: ['accounting', 'bookkeeping', 'tax', 'audit', 'cpa'], departments: ['finance', 'legal'], risk: 'Accounting practice surfaced in notes â€” Circular 230 practice standards, client confidentiality and tax-return data safeguards apply.' },
  { keywords: ['payroll', 'invoicing', 'billing', 'receivables'], departments: ['finance'] },
  { keywords: ['construction', 'contractor', 'subcontractors', 'bids'], departments: ['manufacturing', 'operations'], risk: 'Jobsite operations surfaced in notes â€” contractor licensure, OSHA compliance and retainage/release-of-lien tracking apply.' },
  { keywords: ['fitness', 'gym', 'studio', 'memberships', 'classes'], departments: ['hospitality', 'people'], risk: 'Membership business surfaced in notes â€” waiver enforceability, certification expirations and recurring-billing disclosure apply.' },
  { keywords: ['consulting', 'advisory', 'engagements'], departments: ['strategy', 'agency'], risk: 'Advisory work surfaced in notes â€” engagement letters with scope and liability caps apply before work starts.' },
  { keywords: ['security', 'compliance', 'audit'], departments: ['security', 'legal'] },
  { keywords: ['field', 'technicians', 'service calls', 'dispatch'], departments: ['operations', 'support'] },
  { keywords: ['courses', 'curriculum', 'training'], departments: ['education'] }
]

/**
 * Industry risk defaults â€” merged into every plan's risk notes for
 * regulated industries, on top of archetype and spec-provided notes.
 */
const INDUSTRY_RISK_DEFAULTS: Readonly<Record<Exclude<CompanyIndustry, 'custom'>, readonly string[]>> = {
  retail: [
    'Retail industry default: track sales-tax nexus across every shipping state and keep card data inside PCI-DSS scope.',
    'Retail industry default: consumer-protection rules (returns, pricing, advertising) apply to every channel.'
  ],
  supplychain: [
    'Supply-chain industry default: DOT hours-of-service, vehicle maintenance records and HazMat paperwork stay current.',
    'Supply-chain industry default: customs and trade-compliance documentation is retained for the statutory window.'
  ],
  healthcare: [
    'Healthcare industry default: PHI is handled to HIPAA standards â€” minimum necessary use, access logging and BAAs with every processor.'
  ],
  education: [
    'Education industry default: learner records are handled to FERPA-style standards; parental consent rules apply for minors.'
  ],
  agency: [
    'Agency industry default: client work is governed by engagement letters with scope, IP transfer and liability caps.',
    'Agency industry default: media buys and ad claims follow advertising-disclosure rules (FTC-style).'
  ],
  manufacturing: [
    'Manufacturing industry default: OSHA recordables, machine guarding and lockout/tagout programs are maintained and audited.'
  ],
  nonprofit: [
    'Nonprofit industry default: charitable-solicitation registration and donor-disclosure rules apply in every operating state.',
    'Nonprofit industry default: restricted funds are tracked to purpose and reported on the annual filings.'
  ],
  hospitality: [
    'Hospitality industry default: health permits, temperature logs and allergen disclosure are current at every site.',
    'Hospitality industry default: tip reporting and wage-and-hour rules are enforced on every schedule.'
  ],
  realestate: [
    'Real-estate industry default: license law, fair housing and trust/escrow accounting apply to every transaction.',
    'Real-estate industry default: escrow funds are never commingled with operating cash.'
  ],
  media: [
    'Media industry default: copyright clearance for every third-party asset; defamation review before publication.',
    'Media industry default: sponsorship and affiliate content is disclosed per advertising rules.'
  ]
}

/**
 * Keyword-scoring result for the custom-industry inference path.
 * The score and matched keywords become the department's inclusion
 * rationale â€” every inclusion is explained.
 */
interface DepartmentScore {
  department: string
  score: number
  matched: string[]
  viaChannels: string[]
}

/** Normalize text for keyword matching: lowercase, alphanumeric tokens. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1)
}

/**
 * Score departments from the spec text: keyword hits in the business
 * name (weight 3 each, capped), the notes (weight 1 per hit, capped),
 * declared focus areas (via the focus table, weight 4) and sales
 * channels (weight 2). Deterministic: ties break on canonical
 * department order.
 */
function scoreDepartmentsFromSpec(spec: BusinessKindSpec): DepartmentScore[] {
  const nameTokens = new Set(tokenize(spec.businessName))
  const noteTokens = tokenize(spec.notes ?? '')
  const noteCounts = new Map<string, number>()
  for (const token of noteTokens) {
    noteCounts.set(token, (noteCounts.get(token) ?? 0) + 1)
  }

  const scores = new Map<string, DepartmentScore>()
  const bump = (department: string, amount: number, matched: string): void => {
    let entry = scores.get(department)
    if (!entry) {
      entry = { department, score: 0, matched: [], viaChannels: [] }
      scores.set(department, entry)
    }
    entry.score += amount
    if (matched && !entry.matched.includes(matched)) entry.matched.push(matched)
  }

  for (const hint of KEYWORD_DEPARTMENT_HINTS) {
    for (const keyword of hint.keywords) {
      if (nameTokens.has(keyword)) {
        for (const department of hint.departments) bump(department, 3, keyword)
      }
      const noteHits = Math.min(noteCounts.get(keyword) ?? 0, 3)
      if (noteHits > 0) {
        for (const department of hint.departments) bump(department, noteHits, keyword)
      }
    }
  }

  for (const match of matchFocusAreas(spec.focusAreas)) {
    for (const department of match.rule.departments) {
      bump(department, 4, match.via)
    }
  }

  for (const channel of spec.salesChannels) {
    for (const department of SALES_CHANNEL_DEPARTMENTS[channel]) {
      let entry = scores.get(department)
      if (!entry) {
        entry = { department, score: 0, matched: [], viaChannels: [] }
        scores.set(department, entry)
      }
      entry.score += 2
      if (!entry.viaChannels.includes(channel)) entry.viaChannels.push(channel)
    }
  }

  const ranked = [...scores.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return (DEPT_ORDER_INDEX.get(a.department) ?? 0) - (DEPT_ORDER_INDEX.get(b.department) ?? 0)
  })
  // Only departments with a positive score are keyword-relevant.
  return ranked.filter((entry) => entry.score > 0)
}

/** Keyword-driven risk notes for the custom path. */
function keywordRiskNotes(spec: BusinessKindSpec): string[] {
  const nameTokens = new Set(tokenize(spec.businessName))
  const noteTokens = new Set(tokenize(spec.notes ?? ''))
  const focusText = new Set(tokenize(spec.focusAreas.join(' ')))
  const notes: string[] = []
  for (const hint of KEYWORD_DEPARTMENT_HINTS) {
    if (!hint.risk) continue
    const hit = hint.keywords.some(
      (keyword) => nameTokens.has(keyword) || noteTokens.has(keyword) || focusText.has(keyword)
    )
    if (hit && !notes.includes(hint.risk)) notes.push(hint.risk)
  }
  return notes
}

// ---------------------------------------------------------------------------
// Template rendering â€” parameterize custom roles by the business
// ---------------------------------------------------------------------------

/** Values available to `{token}` substitution in templates. */
interface RenderContext {
  businessName: string
  region: string
  industry: string
  size: string
  archetypeId: string
  primaryDepartment: string
}

const TEMPLATE_TOKEN_RE = /\{(businessName|region|industry|size|archetypeId|primaryDepartment)\}/g

/** Render one template string. */
function renderString(text: string, ctx: RenderContext): string {
  return text.replace(TEMPLATE_TOKEN_RE, (match, token: string) => {
    const value = (ctx as unknown as Record<string, string>)[token]
    return value === undefined ? match : value
  })
}

/** Recursively render every string inside an arbitrary JSON-ish value. */
function renderValue<T>(value: T, ctx: RenderContext): T {
  if (typeof value === 'string') return renderString(value, ctx) as unknown as T
  if (Array.isArray(value)) return value.map((item) => renderValue(item, ctx)) as unknown as T
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = renderValue(inner, ctx)
    }
    return out as unknown as T
  }
  return value
}

/** Unique tool names in first-occurrence order from a skill's steps. */
function toolsOfSkills(skills: readonly SkillSpec[]): string[] {
  const tools: string[] = []
  for (const skill of skills) {
    for (const step of skill.steps) {
      if (!tools.includes(step.tool)) tools.push(step.tool)
    }
  }
  return tools
}

// ---------------------------------------------------------------------------
// Archetype selection â€” deterministic best-match for an industry
// ---------------------------------------------------------------------------

// `BUSINESS_ARCHETYPES` is declared further down this module (the data
// section); these functions only run after module evaluation, so the
// reference is safe.

/** Normalized text used for keyword-overlap scoring. */
function archetypeScoringText(spec: BusinessKindSpec): Set<string> {
  return new Set([
    ...tokenize(spec.businessName),
    ...tokenize(spec.notes ?? ''),
    ...tokenize(spec.focusAreas.join(' ')),
    ...tokenize(spec.salesChannels.join(' '))
  ])
}

/**
 * Select the archetype for a spec:
 *
 * - an explicit `archetypeId` wins (and must match the spec's industry);
 * - `industry: 'custom'` without an explicit id returns `null` (the
 *   caller compiles through pure keyword inference);
 * - otherwise the best-scoring archetype of the industry wins â€” focus
 *   overlap, channel overlap, keyword hits and size match â€” with ties
 *   broken by table order. Pure and deterministic.
 */
export function selectArchetype(spec: BusinessKindSpec): BusinessArchetype | null {
  if (spec.archetypeId !== undefined) {
    const explicit = BUSINESS_ARCHETYPES.find((a) => a.id === spec.archetypeId)
    if (!explicit) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `crossindustry: unknown archetype id "${spec.archetypeId}"`
      )
    }
    if (explicit.spec.industry !== spec.industry) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `crossindustry: archetype "${explicit.id}" is industry "${explicit.spec.industry}", not "${spec.industry}"`
      )
    }
    return explicit
  }
  if (spec.industry === 'custom') return null

  const pool = BUSINESS_ARCHETYPES.filter((a) => a.spec.industry === spec.industry)
  if (pool.length === 0) {
    throw new SelfImpulseError(
      'INTERNAL',
      `crossindustry: no archetypes for industry "${spec.industry}"`
    )
  }

  const text = archetypeScoringText(spec)
  const specFocus = new Set(spec.focusAreas.map((f) => f.trim().toLowerCase()))
  const specChannels = new Set(spec.salesChannels)

  let best: BusinessArchetype = pool[0]
  let bestScore = Number.NEGATIVE_INFINITY
  for (const candidate of pool) {
    let score = 0
    let focusHits = 0
    for (const area of candidate.spec.focusAreas) {
      if (specFocus.has(area.toLowerCase()) && focusHits < 4) {
        score += 2
        focusHits += 1
      }
    }
    let channelHits = 0
    for (const channel of candidate.spec.salesChannels) {
      if (specChannels.has(channel) && channelHits < 2) {
        score += 2
        channelHits += 1
      }
    }
    let keywordHits = 0
    for (const keyword of candidate.keywords) {
      if (text.has(keyword) && keywordHits < 6) {
        score += 1
        keywordHits += 1
      }
    }
    if (candidate.spec.size === spec.size) score += 1
    // Strictly greater: table order wins ties (first-listed archetype).
    if (score > bestScore) {
      best = candidate
      bestScore = score
    }
  }
  return best
}

// ---------------------------------------------------------------------------
// Department selection
// ---------------------------------------------------------------------------

/** One selected department before seats are built. */
interface DepartmentPick {
  department: string
  rationale: string
  primary: boolean
  viaFocus: string[]
}

/** Rationale for a focus-pulled department. */
function focusPullRationale(pull: FocusDepartmentPull): string {
  const notes = pull.notes.join('; ')
  return `Focus area ${pull.via.map((v) => `"${v}"`).join(' + ')} pulls this department in: ${notes}.`
}

/**
 * The departments the selected custom roles staff are *required* seats of
 * the plan (they carry the business-specific roles). Returned in
 * recommendation-rank order, so the ordering stays deterministic.
 */
function requiredCustomRoleDepartments(
  archetype: BusinessArchetype,
  selectedRoles: readonly CustomRoleTemplate[]
): Array<{ department: string; rationale: string }> {
  const required = new Set(selectedRoles.map((role) => role.department))
  const out: Array<{ department: string; rationale: string }> = []
  for (const ranked of archetype.recommendedDepartments) {
    if (required.has(ranked.department)) {
      out.push({
        department: ranked.department,
        rationale: `Carries the business-specific seats of a ${archetype.label} â€” ${ranked.rationale}`
      })
      required.delete(ranked.department)
    }
  }
  // The integrity check guarantees custom-role departments rank in the top
  // three recommendations; reaching here is a table bug â€” keep it
  // deterministic (canonical order) instead of guessing.
  const leftover = [...required].sort(
    (a, b) => (DEPT_ORDER_INDEX.get(a) ?? 0) - (DEPT_ORDER_INDEX.get(b) ?? 0)
  )
  for (const department of leftover) {
    out.push({
      department,
      rationale: `Carries the business-specific seats of a ${archetype.label}.`
    })
  }
  return out
}

/**
 * Select departments for the archetype path:
 *
 * - the departments the selected custom roles staff always ride along
 *   (they are required â€” the business-specific seats sit in them);
 * - focus-area pulls take the next slots, so focus changes *which*
 *   departments are chosen;
 * - ranked recommendations fill the remaining size slots (small 3, mid 6,
 *   large all).
 *
 * At `solo` the company is the CEO plus the business-specific seats â€”
 * the only selected departments are the ones those seats staff. The
 * highest-ranked recommendation present in the selection is primary.
 */
function pickArchetypeDepartments(
  archetype: BusinessArchetype,
  spec: BusinessKindSpec
): DepartmentPick[] {
  const slots = SIZE_DEPARTMENT_SLOTS[spec.size]
  const pulls = focusDepartmentPulls(matchFocusAreas(spec.focusAreas))
  const selectedRoles = archetype.customRoles.slice(0, SIZE_CUSTOM_ROLE_SLOTS[spec.size])
  const picks: DepartmentPick[] = []
  const seen = new Set<string>()

  const add = (department: string, rationale: string, viaFocus: string[]): void => {
    if (seen.has(department) || !DEPT_PROFILES.has(department)) return
    // The size slot cap applies to ranked/focus picks, never to the
    // departments the custom roles staff (they are required).
    if (spec.size !== 'solo' && picks.length >= slots) return
    seen.add(department)
    picks.push({ department, rationale, primary: false, viaFocus })
  }

  // 1. Required: the departments the business-specific seats staff.
  for (const required of requiredCustomRoleDepartments(archetype, selectedRoles)) {
    add(required.department, required.rationale, [])
  }

  if (spec.size !== 'solo') {
    // 2. Focus-area pulls take the next slots â€” focus changes selection.
    for (const pull of pulls) add(pull.department, focusPullRationale(pull), [...pull.via])
    // 3. Ranked recommendations fill the remaining slots.
    for (const ranked of archetype.recommendedDepartments) {
      add(ranked.department, ranked.rationale, [])
    }
  }

  // At solo the two business-specific seats can staff at most two
  // departments; the cap keeps the invariant even if the table grows.
  const capped = spec.size === 'solo' ? picks.slice(0, 2) : picks.slice(0, slots)

  // The primary department: the highest-ranked recommendation present.
  for (const ranked of archetype.recommendedDepartments) {
    const present = capped.find((p) => p.department === ranked.department)
    if (present) {
      present.primary = true
      break
    }
  }
  if (capped.length > 0 && !capped.some((p) => p.primary)) capped[0].primary = true
  return capped
}

/** Universal departments every custom plan carries. */
const UNIVERSAL_CORE_DEPARTMENTS: readonly string[] = ['operations', 'finance']

/** Departments a large custom company grows into, in canonical order. */
const UNIVERSAL_SCALE_LADDER: readonly string[] = ['support', 'people', 'marketing', 'revenue', 'it', 'strategy']

/** Universal risk notes merged into every custom (inferred) plan. */
const UNIVERSAL_RISK_NOTES: readonly string[] = [
  'Universal default: books closed monthly, reconciliations cleared and filings calendared â€” no exceptions.',
  'Universal default: employment basics (payroll, timekeeping, worker classification) follow the operating region rules.'
]

/** Default starter goals for custom (inferred) plans. */
const CUSTOM_PLAN_GOALS: ReadonlyArray<{
  id: string
  title: string
  owner: string
  successCriteria: string
  horizon: '30-day' | '60-day' | '90-day' | '120-day'
}> = [
  {
    id: 'books-current',
    title: 'Books current and reconciled',
    owner: 'financial-controller',
    successCriteria: 'The ledger is closed and reconciled within 5 business days of month end for two consecutive months.',
    horizon: '30-day'
  },
  {
    id: 'operating-rhythm',
    title: 'Weekly operating rhythm installed',
    owner: 'ceo',
    successCriteria: 'A weekly review packet ships every Monday for four consecutive weeks, with per-department deltas and a decisions list.',
    horizon: '30-day'
  },
  {
    id: 'first-customers',
    title: 'First customers on the board',
    owner: 'ceo',
    successCriteria: 'The first five customers are logged with owners, next steps and expected close dates.',
    horizon: '60-day'
  },
  {
    id: 'cash-runway',
    title: 'Cash runway known to the week',
    owner: 'ceo',
    successCriteria: 'A 13-week cash forecast exists, is refreshed weekly, and the burn and runway numbers are on the weekly packet.',
    horizon: '90-day'
  }
]

/**
 * Select departments for the custom (inferred) path. Keyword-scored
 * departments (from the business name, notes, focus areas and sales
 * channels) are ranked, the universal core (operations + finance)
 * always rides along, and mid/large plans pad with the scale ladder.
 * Every pick carries a rationale that explains its inclusion.
 */
function pickCustomDepartments(spec: BusinessKindSpec): DepartmentPick[] {
  const scored = scoreDepartmentsFromSpec(spec)
  const picks: DepartmentPick[] = []
  const seen = new Set<string>()

  const add = (department: string, rationale: string): void => {
    if (seen.has(department) || !DEPT_PROFILES.has(department)) return
    seen.add(department)
    picks.push({ department, rationale, primary: false, viaFocus: [] })
  }

  const scoredRationale = (entry: DepartmentScore): string => {
    const sources: string[] = []
    if (entry.matched.length > 0) {
      sources.push(`matched keyword(s) ${entry.matched.map((k) => `"${k}"`).join(', ')}`)
    }
    if (entry.viaChannels.length > 0) {
      sources.push(`sales channel(s) ${entry.viaChannels.join(', ')}`)
    }
    return `Inferred from the business description â€” ${sources.join(' and ')} (score ${entry.score}) point at this department.`
  }
  const coreRationale =
    'Universal core: every business books money (finance) and runs operations (operations).'

  if (spec.size === 'solo') {
    // Solo custom: the strongest signal department plus finance; without
    // a signal the universal core (operations + finance) carries the
    // company. Two departments, one lead each â€” the CEO plus two seats.
    if (scored.length > 0) add(scored[0].department, scoredRationale(scored[0]))
    if (picks.length === 0) add('operations', coreRationale)
    add('finance', coreRationale)
    if (picks.length < 2) add('operations', coreRationale)
  } else if (spec.size === 'small') {
    for (const entry of scored.slice(0, 1)) add(entry.department, scoredRationale(entry))
    for (const department of UNIVERSAL_CORE_DEPARTMENTS) add(department, coreRationale)
  } else if (spec.size === 'mid') {
    for (const entry of scored.slice(0, 4)) add(entry.department, scoredRationale(entry))
    for (const department of UNIVERSAL_CORE_DEPARTMENTS) add(department, coreRationale)
    for (const department of UNIVERSAL_SCALE_LADDER) {
      if (picks.length >= 4) break
      add(department, `Universal mid-size pattern: ${department} is standard once a company runs real volume.`)
    }
  } else {
    for (const entry of scored) add(entry.department, scoredRationale(entry))
    for (const department of UNIVERSAL_CORE_DEPARTMENTS) add(department, coreRationale)
    for (const department of UNIVERSAL_SCALE_LADDER) {
      add(department, `Universal scale-out at large size: ${department} is standard at scale.`)
    }
  }

  if (picks.length > 0) picks[0].primary = true
  return picks
}

// ---------------------------------------------------------------------------
// Seat building
// ---------------------------------------------------------------------------

/** A seat before reporting lines are resolved. */
interface SeatDraft {
  id: string
  source: 'fleet' | 'custom'
  profile: FleetProfile | null
  instance: CustomRoleInstance | null
  department: string
  rationale: string
}

/** Resolve the manager of a fleet seat inside the plan. */
function resolveFleetManager(profile: FleetProfile, memberIds: ReadonlySet<string>): string {
  if (profile.reportsTo !== null && memberIds.has(profile.reportsTo)) return profile.reportsTo
  const leadId = DEPT_LEAD_IDS.get(profile.department)
  if (leadId !== undefined && leadId !== profile.id && memberIds.has(leadId)) return leadId
  let cursor = profile.reportsTo
  const visited = new Set<string>([profile.id])
  while (cursor !== null && !visited.has(cursor)) {
    if (memberIds.has(cursor)) return cursor
    visited.add(cursor)
    const manager = ROSTER_BY_ID.get(cursor)
    cursor = manager ? manager.reportsTo : null
  }
  return 'ceo'
}

/** Resolve the manager of a custom seat inside the plan. */
function resolveCustomManager(
  template: CustomRoleTemplate,
  memberIds: ReadonlySet<string>
): string {
  if (memberIds.has(template.reportsTo)) return template.reportsTo
  const leadId = DEPT_LEAD_IDS.get(template.department)
  if (leadId !== undefined && memberIds.has(leadId)) return leadId
  const anchor = ROSTER_BY_ID.get(template.reportsTo)
  if (anchor) return resolveFleetManager(anchor, memberIds)
  return 'ceo'
}

/** Render a custom role template into a business-specific instance. */
function instantiateCustomRole(
  template: CustomRoleTemplate,
  ctx: RenderContext
): CustomRoleInstance {
  const instance: CustomRoleInstance = {
    id: template.id,
    name: template.name,
    title: renderString(template.title, ctx),
    level: template.level,
    department: template.department,
    glyph: template.glyph,
    accentHue: template.accentHue,
    tier: template.tier,
    mission: renderString(template.mission, ctx),
    responsibilities: template.responsibilities.map((r) => renderString(r, ctx)),
    skills: renderValue(template.skills, ctx),
    kpis: renderValue(template.kpis, ctx),
    grants: {
      dataClasses: {
        read: [...template.grants.dataClasses.read],
        write: [...template.grants.dataClasses.write]
      },
      actions: [...template.grants.actions]
    },
    budget: { ...template.budget }
  }
  if (template.routine) {
    instance.routine = renderValue(template.routine, ctx)
  }
  return instance
}

/** The seat level for a fleet profile inside a plan. */
function fleetSeatLevel(profile: FleetProfile): 'executive' | 'lead' | 'specialist' {
  if (profile.department === 'executive') return 'executive'
  if (EXEC_ORDER.includes(profile.id)) return 'executive'
  if (DEPT_LEAD_IDS.get(profile.department) === profile.id) return 'lead'
  return 'specialist'
}

/** Summarize a skill for the plan surface. */
function summarizeSkills(skills: readonly SkillSpec[]): CompanySkillSummary[] {
  return skills.map((skill) => ({
    id: skill.id,
    name: skill.name,
    purpose: skill.purpose,
    cadence: skill.cadence ?? 'on-demand',
    tools: toolsOfSkills([skill])
  }))
}

/** Build a `CompanyRole` from a resolved seat. */
function toCompanyRole(seat: SeatDraft, reportsTo: string | null): CompanyRole {
  if (seat.source === 'fleet' && seat.profile) {
    const profile = seat.profile
    return {
      id: profile.id,
      source: 'fleet',
      profileId: profile.id,
      name: profile.name,
      title: profile.title,
      department: profile.department,
      level: fleetSeatLevel(profile),
      tier: profile.tier,
      glyph: profile.glyph,
      accentHue: profile.accentHue,
      mission: profile.mission,
      reportsTo,
      manages: [],
      rationale: seat.rationale,
      tools: [...profile.permissions.tools],
      skills: summarizeSkills(profile.skills),
      customRole: null
    }
  }
  const instance = seat.instance as CustomRoleInstance
  const tools = toolsOfSkills(instance.skills)
  return {
    id: instance.id,
    source: 'custom',
    profileId: null,
    name: instance.name,
    title: instance.title,
    department: instance.department,
    level: instance.level,
    tier: instance.tier,
    glyph: instance.glyph,
    accentHue: instance.accentHue,
    mission: instance.mission,
    reportsTo,
    manages: [],
    rationale: seat.rationale,
    tools,
    skills: summarizeSkills(instance.skills),
    customRole: instance
  }
}

/** Build the reporting tree from resolved roles (children in plan order). */
function buildOrgTree(roles: readonly CompanyRole[]): CompanyOrgNode[] {
  const byParent = new Map<string | null, CompanyRole[]>()
  for (const role of roles) {
    const list = byParent.get(role.reportsTo) ?? []
    list.push(role)
    byParent.set(role.reportsTo, list)
  }
  const build = (parent: string | null): CompanyOrgNode[] =>
    (byParent.get(parent) ?? []).map((role) => ({ roleId: role.id, reports: build(role.id) }))
  return build(null)
}

/** Slugify a business name for the plan id. */
function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('-')
    .slice(0, 48)
  return slug === '' ? 'company' : slug
}

// ---------------------------------------------------------------------------
// Plan assembly
// ---------------------------------------------------------------------------

/** Everything the assembler needs to build one plan. */
interface PlanInputs {
  spec: BusinessKindSpec
  archetype: BusinessArchetype | null
  picks: DepartmentPick[]
  /** Focus pulls carrying highlight roles (only those already applied). */
  pulls: readonly FocusDepartmentPull[]
}

/**
 * Assemble a complete `CompanyPlan` from a spec, an optional archetype,
 * department picks and focus pulls. Pure and deterministic.
 */
function assemblePlan(inputs: PlanInputs): CompanyPlan {
  const { spec, archetype, picks } = inputs
  const size = spec.size
  const memberIds = new Set<string>()

  // ---- seat drafts, in canonical order ----------------------------------
  const seats: SeatDraft[] = []

  // 1. The CEO â€” the accountable root of every company.
  const ceo = ROSTER_BY_ID.get('ceo')
  if (!ceo) {
    throw new SelfImpulseError('INTERNAL', 'crossindustry: roster is missing the CEO profile')
  }
  seats.push({
    id: 'ceo',
    source: 'fleet',
    profile: ceo,
    instance: null,
    department: 'executive',
    rationale: `Every company starts with the accountable seat: the CEO of ${spec.businessName} owns strategy, budget allocation and cross-department blockers.`
  })
  memberIds.add('ceo')

  // 2. The executive suite (large only): COO + CFO always, plus the
  //    heads of every selected department, in canonical exec order.
  if (size === 'large') {
    const heads = new Set<string>(['coo', 'cfo'])
    for (const pick of picks) {
      const head = DEPT_EXEC_HEADS[pick.department]
      if (head && head !== 'ceo') heads.add(head)
    }
    for (const execId of EXEC_ORDER) {
      if (!heads.has(execId)) continue
      const profile = ROSTER_BY_ID.get(execId)
      if (!profile || memberIds.has(execId)) continue
      seats.push({
        id: execId,
        source: 'fleet',
        profile,
        instance: null,
        department: profile.department,
        rationale: `Full executive suite at large scale: the ${profile.title} heads the ${[...new Set(picks.filter((p) => DEPT_EXEC_HEADS[p.department] === execId).map((p) => p.department))].join(' and ') || 'company'} function(s).`
      })
      memberIds.add(execId)
    }
  }

  // 3. Custom roles â€” the business-specific seats, parameterized.
  const customSeats: SeatDraft[] = []
  if (archetype) {
    const ctxBase: RenderContext = {
      businessName: spec.businessName,
      region: spec.region,
      industry: spec.industry,
      size: spec.size,
      archetypeId: archetype.id,
      primaryDepartment: picks.find((p) => p.primary)?.department ?? archetype.recommendedDepartments[0].department
    }
    const templates = archetype.customRoles.slice(0, SIZE_CUSTOM_ROLE_SLOTS[size])
    for (const template of templates) {
      if (memberIds.has(template.id)) {
        throw new SelfImpulseError(
          'INTERNAL',
          `crossindustry: custom role id "${template.id}" collides with a seat already in the plan`
        )
      }
      const instance = instantiateCustomRole(template, ctxBase)
      customSeats.push({
        id: instance.id,
        source: 'custom',
        profile: null,
        instance,
        department: instance.department,
        rationale: renderString(template.rationale, ctxBase)
      })
      memberIds.add(instance.id)
    }
  }

  // 4. Department seats: members to depth, then focus highlight roles.
  const planPath: 'archetype' | 'custom' = archetype ? 'archetype' : 'custom'
  const primaryPick = picks.find((p) => p.primary) ?? picks[0]
  const highlightByDepartment = new Map<string, Array<{ roleId: string; via: string[] }>>()
  for (const pull of inputs.pulls) {
    for (const roleId of pull.roles) {
      const profile = ROSTER_BY_ID.get(roleId)
      if (!profile) continue
      const list = highlightByDepartment.get(profile.department) ?? []
      const existing = list.find((h) => h.roleId === roleId)
      if (existing) {
        for (const via of pull.via) if (!existing.via.includes(via)) existing.via.push(via)
      } else {
        list.push({ roleId, via: [...pull.via] })
      }
      highlightByDepartment.set(profile.department, list)
    }
  }

  const departmentSeats: SeatDraft[] = []
  for (const pick of picks) {
    const members = DEPT_PROFILES.get(pick.department) ?? []
    const depth = departmentDepth(size, pick.primary, planPath)
    // The department lead rides first at every depth, so a selected
    // department always has its accountable seat.
    const leadId = DEPT_LEAD_IDS.get(pick.department)
    const ordered = leadId === undefined
      ? [...members]
      : [...members.filter((m) => m.id === leadId), ...members.filter((m) => m.id !== leadId)]
    const chosen = ordered.slice(0, depth)
    for (const member of chosen) {
      if (memberIds.has(member.id)) continue
      departmentSeats.push({
        id: member.id,
        source: 'fleet',
        profile: member,
        instance: null,
        department: member.department,
        rationale:
          DEPT_LEAD_IDS.get(pick.department) === member.id
            ? `Department lead â€” ${pick.rationale}`
            : pick.primary
              ? `Primary-department specialist at ${size} scale â€” ${pick.rationale}`
              : `Specialist seat at ${size} scale â€” ${pick.rationale}`
      })
      memberIds.add(member.id)
    }
    // Focus highlight roles join once their department is selected â€” never
    // at solo, where the specialist budget is the business-specific seats.
    const highlights = size === 'solo' ? [] : highlightByDepartment.get(pick.department) ?? []
    for (const highlight of highlights) {
      if (memberIds.has(highlight.roleId)) continue
      const profile = ROSTER_BY_ID.get(highlight.roleId)
      if (!profile) continue
      departmentSeats.push({
        id: profile.id,
        source: 'fleet',
        profile,
        instance: null,
        department: profile.department,
        rationale: `Focus area ${highlight.via.map((v) => `"${v}"`).join(' + ')} pulls the ${profile.title} seat into the company.`
      })
      memberIds.add(profile.id)
    }
  }

  // 5. Custom seats ride between the executives and the departments.
  const orderedSeats = [...seats, ...customSeats, ...departmentSeats]

  // ---- reporting lines ---------------------------------------------------
  const resolvedReportsTo = new Map<string, string | null>()
  const planMemberIds = new Set(orderedSeats.map((s) => s.id))
  resolvedReportsTo.set('ceo', null)
  for (const seat of orderedSeats) {
    if (seat.id === 'ceo') continue
    if (seat.source === 'fleet' && seat.profile) {
      resolvedReportsTo.set(seat.id, resolveFleetManager(seat.profile, planMemberIds))
    } else if (seat.instance) {
      const template = archetype?.customRoles.find((t) => t.id === seat.instance?.id)
      const manager = template ? resolveCustomManager(template, planMemberIds) : 'ceo'
      resolvedReportsTo.set(seat.id, manager)
    }
  }

  // ---- roles -------------------------------------------------------------
  // Every seat has an explicit entry (the CEO's is `null` â€” the tree root).
  const roles: CompanyRole[] = orderedSeats.map((seat) =>
    toCompanyRole(seat, resolvedReportsTo.get(seat.id) ?? null)
  )
  for (const role of roles) {
    if (role.id === 'ceo') continue
    const manager = resolvedReportsTo.get(role.id) ?? 'ceo'
    const managerRole = roles.find((r) => r.id === manager)
    if (managerRole) managerRole.manages.push(role.id)
  }

  // ---- tool surface ------------------------------------------------------
  const toolSurface: CompanyToolGrant[] = roles.map((role) => ({
    roleId: role.id,
    department: role.department,
    tools: [...role.tools]
  }))

  // ---- starter goals -----------------------------------------------------
  const goalTemplates = archetype ? archetype.starterGoals : CUSTOM_PLAN_GOALS
  const starterGoals: CompanyStarterGoal[] = goalTemplates.map((goal) => {
    const ctx: RenderContext = {
      businessName: spec.businessName,
      region: spec.region,
      industry: spec.industry,
      size: spec.size,
      archetypeId: archetype ? archetype.id : 'custom',
      primaryDepartment: primaryPick ? primaryPick.department : 'operations'
    }
    return {
      id: goal.id,
      title: renderString(goal.title, ctx),
      owner: planMemberIds.has(goal.owner) ? goal.owner : 'ceo',
      successCriteria: renderString(goal.successCriteria, ctx),
      horizon: goal.horizon
    }
  })

  // ---- routines (cron-like standing schedules) ---------------------------
  const routines: CompanyRoutine[] = []
  for (const role of roles) {
    if (role.source === 'fleet' && role.profileId) {
      const fleetProfile = ROSTER_BY_ID.get(role.profileId)
      for (const routine of fleetProfile?.routines ?? []) {
        routines.push({
          name: routine.name,
          owner: role.id,
          trigger: routine.trigger,
          skillId: routine.skillId,
          staleData: routine.staleData,
          failureDestination: routine.failureDestination,
          partial: routine.partial
        })
      }
    } else if (role.customRole?.routine) {
      routines.push({
        name: role.customRole.routine.name,
        owner: role.id,
        trigger: role.customRole.routine.trigger,
        skillId: role.customRole.routine.skillId,
        staleData: role.customRole.routine.staleData,
        failureDestination: role.customRole.routine.failureDestination,
        partial: role.customRole.routine.partial
      })
    }
  }

  // ---- budget envelopes by department ------------------------------------
  const budgetFactor = SIZE_BUDGET_FACTORS[size]
  const actionFactor = SIZE_ACTION_FACTORS[size]
  const envelopeOrder: string[] = []
  const envelopesByDepartment = new Map<string, CompanyBudgetEnvelope>()
  for (const role of roles) {
    let envelope = envelopesByDepartment.get(role.department)
    if (!envelope) {
      envelope = {
        department: role.department,
        members: 0,
        monthlyMicros: 0,
        dailyActions: 0,
        weeklyDelegations: 0,
        rationale: ''
      }
      envelopesByDepartment.set(role.department, envelope)
      envelopeOrder.push(role.department)
    }
    envelope.members += 1
    if (role.source === 'fleet' && role.profileId) {
      const fleetProfile = ROSTER_BY_ID.get(role.profileId)
      if (fleetProfile) {
        envelope.monthlyMicros += fleetProfile.permissions.budget.monthlyMicros
        envelope.dailyActions += fleetProfile.permissions.budget.dailyActions
        envelope.weeklyDelegations += fleetProfile.permissions.budget.weeklyDelegations
      }
    } else if (role.customRole) {
      envelope.monthlyMicros += role.customRole.budget.monthlyMicros
      envelope.dailyActions += role.customRole.budget.dailyActions
      envelope.weeklyDelegations += role.customRole.budget.weeklyDelegations
    }
  }
  const budgetEnvelopes: CompanyBudgetEnvelope[] = envelopeOrder.map((department) => {
    const envelope = envelopesByDepartment.get(department)
    if (!envelope) {
      throw new SelfImpulseError('INTERNAL', `crossindustry: missing envelope for ${department}`)
    }
    return {
      department,
      members: envelope.members,
      monthlyMicros: envelope.monthlyMicros * budgetFactor,
      dailyActions: envelope.dailyActions * actionFactor,
      weeklyDelegations: envelope.weeklyDelegations * actionFactor,
      rationale: `${SIZE_LABELS[size]} envelope: ${envelope.members} seat(s) Ã— budget factor ${budgetFactor} at ${size} scale.`
    }
  })
  const totalBudget = {
    monthlyMicros: budgetEnvelopes.reduce((sum, e) => sum + e.monthlyMicros, 0),
    dailyActions: budgetEnvelopes.reduce((sum, e) => sum + e.dailyActions, 0),
    weeklyDelegations: budgetEnvelopes.reduce((sum, e) => sum + e.weeklyDelegations, 0)
  }

  // ---- risk notes --------------------------------------------------------
  const riskNotes: string[] = []
  const addRisk = (note: string | undefined): void => {
    if (note && note.length > 0 && !riskNotes.includes(note)) riskNotes.push(note)
  }
  if (spec.complianceNotes) addRisk(spec.complianceNotes)
  if (archetype) {
    for (const note of archetype.riskNotes) addRisk(note)
    if (spec.industry !== 'custom') {
      for (const note of INDUSTRY_RISK_DEFAULTS[spec.industry]) addRisk(note)
    }
  } else {
    for (const note of keywordRiskNotes(spec)) addRisk(note)
    for (const note of UNIVERSAL_RISK_NOTES) addRisk(note)
  }

  // ---- assemble ------------------------------------------------------------
  const plan: CompanyPlan = {
    planId: `${slugify(spec.businessName)}:${archetype ? archetype.id : 'custom'}:${spec.size}`,
    archetypeId: archetype ? archetype.id : null,
    spec: { ...spec },
    departments: picks.map((p) => ({
      department: p.department,
      rationale: p.rationale,
      primary: p.primary,
      viaFocus: [...p.viaFocus]
    })),
    roles,
    orgChart: buildOrgTree(roles),
    toolSurface,
    starterGoals,
    routines,
    budgetEnvelopes,
    totalBudget,
    riskNotes,
    headcount: roles.length
  }
  validateCompanyPlan(plan)
  return deepFreeze(plan)
}

// ---------------------------------------------------------------------------
// Plan validation â€” the invariant contract every plan satisfies
// ---------------------------------------------------------------------------

/**
 * Validate a company plan against the compiler's invariants: a single
 * CEO root, complete reporting lines, a tool surface that matches the
 * seats, real tool names, owners that exist, budgets that add up. A
 * plan that fails this is a compiler bug â€” this throws
 * `INVALID_INPUT`.
 */
export function validateCompanyPlan(plan: CompanyPlan): void {
  const fail = (message: string): never => {
    throw new SelfImpulseError('INVALID_INPUT', `crossindustry: invalid company plan â€” ${message}`)
  }
  if (plan === null || typeof plan !== 'object') fail('plan is not an object')
  if (typeof plan.planId !== 'string' || plan.planId.length === 0) fail('planId is missing')
  parseBusinessKindSpec(plan.spec)
  if (plan.archetypeId !== null && typeof plan.archetypeId !== 'string') fail('archetypeId is invalid')
  if (!Array.isArray(plan.roles) || plan.roles.length < 3) fail('fewer than 3 roles')
  if (plan.roles[0].id !== 'ceo') fail('the first role is not the CEO')
  if (plan.roles[0].reportsTo !== null) fail('the CEO reports to someone')

  const ids: string[] = []
  const roleById = new Map<string, CompanyRole>()
  for (const role of plan.roles) {
    if (ids.includes(role.id)) fail(`duplicate role id ${role.id}`)
    ids.push(role.id)
    roleById.set(role.id, role)
  }
  for (const role of plan.roles) {
    if (role.source !== 'fleet' && role.source !== 'custom') fail(`bad source on ${role.id}`)
    if (role.source === 'fleet' && !ROSTER_BY_ID.has(role.id)) fail(`unknown fleet seat ${role.id}`)
    if (role.source === 'custom' && !role.customRole) fail(`custom seat ${role.id} has no instance`)
    if (!DEPT_ORDER_INDEX.has(role.department)) fail(`unknown department ${role.department}`)
    if (!Array.isArray(role.tools) || role.tools.length === 0) fail(`seat ${role.id} has no tools`)
    for (const tool of role.tools) {
      if (!CROSSINDUSTRY_TOOL_REGISTRY.has(tool)) fail(`seat ${role.id} binds unknown tool "${tool}"`)
    }
    if (role.id !== 'ceo') {
      if (typeof role.reportsTo !== 'string' || !roleById.has(role.reportsTo)) {
        fail(`seat ${role.id} has no manager in the plan`)
      }
      if (role.reportsTo === role.id) fail(`seat ${role.id} reports to itself`)
    }
  }
  for (const role of plan.roles) {
    for (const managed of role.manages) {
      const child = roleById.get(managed)
      if (!child) {
        fail(`seat ${role.id} manages unknown seat ${managed}`)
      } else if (child.reportsTo !== role.id) {
        fail(`manages list of ${role.id} is inconsistent`)
      }
    }
  }

  // Tree covers every seat exactly once.
  const flatten = (nodes: readonly CompanyOrgNode[]): string[] => {
    const out: string[] = []
    for (const node of nodes) {
      out.push(node.roleId, ...flatten(node.reports))
    }
    return out
  }
  const flattened = flatten(plan.orgChart)
  if (flattened.length !== plan.roles.length) fail('org chart does not cover every seat')
  if (new Set(flattened).size !== flattened.length) fail('org chart contains a seat twice')
  if (new Set(flattened).size !== new Set(ids).size) fail('org chart does not match the roster')

  // Tool surface mirrors the seats.
  if (!Array.isArray(plan.toolSurface) || plan.toolSurface.length !== plan.roles.length) {
    fail('tool surface does not match the roles')
  }
  for (let i = 0; i < plan.roles.length; i += 1) {
    const grant = plan.toolSurface[i]
    const role = plan.roles[i]
    if (grant.roleId !== role.id) fail('tool surface is out of order')
    if (grant.department !== role.department) fail(`tool surface department mismatch on ${role.id}`)
    if (grant.tools.length !== role.tools.length || grant.tools.some((t, j) => t !== role.tools[j])) {
      fail(`tool surface does not match seat ${role.id}`)
    }
  }

  // Goals and routines reference real seats.
  const goalIds: string[] = []
  for (const goal of plan.starterGoals) {
    if (goalIds.includes(goal.id)) fail(`duplicate goal id ${goal.id}`)
    goalIds.push(goal.id)
    if (!roleById.has(goal.owner)) fail(`goal ${goal.id} has no owner in the plan`)
    if (goal.title.length === 0 || goal.successCriteria.length === 0) fail(`goal ${goal.id} is empty`)
  }
  for (const routine of plan.routines) {
    const owner = roleById.get(routine.owner)
    if (!owner) {
      fail(`routine "${routine.name}" has no owner in the plan`)
    } else if (routine.trigger.trim().length === 0) {
      fail(`routine "${routine.name}" has no trigger`)
    } else if (!owner.skills.some((s) => s.id === routine.skillId)) {
      fail(`routine "${routine.name}" references a skill its owner does not have`)
    }
  }

  // Departments are real, unique, and staffed.
  const departments: string[] = []
  let primaryCount = 0
  for (const selection of plan.departments) {
    if (departments.includes(selection.department)) fail(`duplicate department ${selection.department}`)
    departments.push(selection.department)
    if (!DEPT_ORDER_INDEX.has(selection.department)) fail(`unknown department ${selection.department}`)
    if (selection.rationale.trim().length === 0) fail(`department ${selection.department} has no rationale`)
    if (selection.primary) primaryCount += 1
    if (!plan.roles.some((r) => r.department === selection.department)) {
      fail(`department ${selection.department} is selected but unstaffed`)
    }
  }
  if (plan.departments.length > 0 && primaryCount !== 1) fail('exactly one primary department is required')
  for (const role of plan.roles) {
    if (role.department === 'executive') continue
    if (!departments.includes(role.department)) {
      fail(`seat ${role.id} sits in unselected department ${role.department}`)
    }
  }

  // Budgets add up and scale.
  const envelopeDepartments: string[] = []
  let members = 0
  let monthly = 0
  let actions = 0
  let delegations = 0
  for (const envelope of plan.budgetEnvelopes) {
    if (envelopeDepartments.includes(envelope.department)) fail(`duplicate envelope ${envelope.department}`)
    envelopeDepartments.push(envelope.department)
    if (envelope.members < 1) fail(`empty envelope ${envelope.department}`)
    if (envelope.monthlyMicros <= 0 || envelope.dailyActions <= 0) fail(`empty budget in ${envelope.department}`)
    members += envelope.members
    monthly += envelope.monthlyMicros
    actions += envelope.dailyActions
    delegations += envelope.weeklyDelegations
  }
  if (members !== plan.roles.length) fail('envelope members do not add up to headcount')
  if (monthly !== plan.totalBudget.monthlyMicros) fail('total monthly budget does not add up')
  if (actions !== plan.totalBudget.dailyActions) fail('total daily actions do not add up')
  if (delegations !== plan.totalBudget.weeklyDelegations) fail('total weekly delegations do not add up')
  if (plan.totalBudget.monthlyMicros <= 0) fail('company budget is empty')
  if (plan.headcount !== plan.roles.length) fail('headcount does not match the roles')
  if (plan.riskNotes.length === 0) fail('no risk notes')
  if (new Set(plan.riskNotes).size !== plan.riskNotes.length) fail('duplicate risk notes')
}

// ---------------------------------------------------------------------------
// deepFreeze â€” plans are immutable, shareable values
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Object.isFrozen(value)) return value
  Object.freeze(value)
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    deepFreeze(record[key])
  }
  return value
}

// ---------------------------------------------------------------------------
// The compiler â€” public entry points
// ---------------------------------------------------------------------------

/**
 * Compile a company plan from a business-kind spec.
 *
 * - `industry: 'custom'` without an explicit `archetypeId` compiles
 *   through keyword inference (`customCompanyPlan`).
 * - An explicit `archetypeId` selects that archetype (industry must
 *   match).
 * - Otherwise the best-matching archetype for the industry is selected
 *   deterministically.
 *
 * The result is a frozen, deep-equal-stable `CompanyPlan`.
 */
export function composeCompany(spec: BusinessKindSpec): CompanyPlan {
  const parsed = parseBusinessKindSpec(spec)
  const archetype = selectArchetype(parsed)
  if (!archetype) return customCompanyPlan(parsed)

  const picks = pickArchetypeDepartments(archetype, parsed)
  const pulls = focusDepartmentPulls(matchFocusAreas(parsed.focusAreas))
  return assemblePlan({ spec: parsed, archetype, picks, pulls })
}

/**
 * Compile a plan for `industry: 'custom'` businesses: departments are
 * inferred from keyword scoring over the business name, notes, focus
 * areas and sales channels, with the universal core (operations +
 * finance) always present and a rationale string explaining every
 * inclusion.
 */
export function customCompanyPlan(spec: BusinessKindSpec): CompanyPlan {
  const parsed = parseBusinessKindSpec(spec)
  if (parsed.industry !== 'custom') {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `crossindustry: customCompanyPlan is for industry "custom", got "${parsed.industry}"`
    )
  }
  const picks = pickCustomDepartments(parsed)
  const pulls = focusDepartmentPulls(matchFocusAreas(parsed.focusAreas))
  return assemblePlan({ spec: parsed, archetype: null, picks, pulls })
}

// ---------------------------------------------------------------------------
// Instantiation â€” applyCompany
// ---------------------------------------------------------------------------

/** Compute the grant for one seat of a plan. */
function grantsForRole(
  plan: CompanyPlan,
  role: CompanyRole,
  memberIds: ReadonlySet<string>
): GrantSpec {
  const budgetFactor = SIZE_BUDGET_FACTORS[plan.spec.size]
  const actionFactor = SIZE_ACTION_FACTORS[plan.spec.size]
  if (role.source === 'fleet' && role.profileId) {
    const profile = ROSTER_BY_ID.get(role.profileId)
    if (!profile) {
      throw new SelfImpulseError('INTERNAL', `crossindustry: seat ${role.id} has no fleet profile`)
    }
    return {
      dataClasses: {
        read: [...profile.permissions.dataClasses.read],
        write: [...profile.permissions.dataClasses.write]
      },
      actions: [...profile.permissions.actions],
      budgetCaps: {
        monthlyMicros: profile.permissions.budget.monthlyMicros * budgetFactor,
        dailyActions: profile.permissions.budget.dailyActions * actionFactor,
        weeklyDelegations: profile.permissions.budget.weeklyDelegations * actionFactor
      },
      delegationEdges: profile.permissions.canDelegateTo.filter((id) => memberIds.has(id)),
      tools: [...role.tools]
    }
  }
  const custom = role.customRole
  if (!custom) {
    throw new SelfImpulseError('INTERNAL', `crossindustry: seat ${role.id} has no grant source`)
  }
  const edges: string[] = []
  if (role.reportsTo !== null && memberIds.has(role.reportsTo) && !edges.includes(role.reportsTo)) {
    edges.push(role.reportsTo)
  }
  for (const managed of role.manages) {
    if (memberIds.has(managed) && !edges.includes(managed)) edges.push(managed)
  }
  return {
    dataClasses: {
      read: [...custom.grants.dataClasses.read],
      write: [...custom.grants.dataClasses.write]
    },
    actions: [...custom.grants.actions],
    budgetCaps: {
      monthlyMicros: custom.budget.monthlyMicros * budgetFactor,
      dailyActions: custom.budget.dailyActions * actionFactor,
      weeklyDelegations: custom.budget.weeklyDelegations * actionFactor
    },
    delegationEdges: edges,
    tools: [...role.tools]
  }
}

/**
 * Instantiate a company plan: activate every seat against the injected
 * `FleetApi` with its least-privilege grant (data classes, actions,
 * size-scaled budget caps, in-company delegation edges, and the tool
 * surface the plan promises). The plan is validated before anything is
 * activated â€” malformed plans activate nothing.
 */
export function applyCompany(plan: CompanyPlan, fleetApi: FleetApi): ApplyCompanyResult {
  if (plan === null || typeof plan !== 'object') {
    throw new SelfImpulseError('INVALID_INPUT', 'crossindustry: applyCompany needs a company plan')
  }
  validateCompanyPlan(plan)
  const memberIds = new Set(plan.roles.map((r) => r.id))
  for (const role of plan.roles) {
    fleetApi.activate(role.id, grantsForRole(plan, role, memberIds))
  }
  return { activated: plan.roles.map((r) => r.id), headcount: plan.headcount }
}

// ---------------------------------------------------------------------------
// The archetype table â€” 18 curated businesses
// ---------------------------------------------------------------------------

/**
 * The curated archetype table. Every entry is self-checked at module
 * load by `assertArchetypeIntegrity` (bottom of this module): ids are
 * unique, departments are real, custom role seats rank in the top three
 * recommended departments, every skill step binds a real tool, and
 * reporting lines resolve inside the archetype or the fleet roster.
 */
export const BUSINESS_ARCHETYPES: readonly BusinessArchetype[] = [
  {
    id: 'saas-startup',
    label: 'SaaS Startup',
    description:
      'A product-led software startup: self-serve trials, usage-based pricing and a subscription funnel that must convert, onboard and retain. The company lives or dies on activation numbers and ship velocity.',
    spec: {
      industry: 'custom',
      archetypeId: 'saas-startup',
      businessName: 'Northwind Labs',
      size: 'small',
      focusAreas: ['growth', 'product'],
      salesChannels: ['online', 'subscription'],
      region: 'US-Remote',
      notes: 'A product-led SaaS startup: self-serve trials, usage-based pricing and a self-serve subscription funnel.'
    },
    recommendedDepartments: [
      { department: 'engineering', rationale: 'The product is the company: engineering ships the platform the funnel runs on.' },
      { department: 'marketing', rationale: 'Product-led growth runs on content, SEO and lifecycle marketing, not a sales floor.' },
      { department: 'support', rationale: 'Self-serve signups hit support first â€” fast, honest answers are part of the product.' },
      { department: 'revenue', rationale: 'Expansion revenue needs pipeline hygiene and an account motion as soon as deals grow.' },
      { department: 'product', rationale: 'A roadmap that reflects usage evidence, not the loudest customer.' },
      { department: 'data', rationale: 'Activation, retention and usage metering must be measured from day one.' }
    ],
    customRoles: [
      {
        id: 'saas-growth-lead',
        name: 'Gia Funnello',
        title: 'Product-Led Growth Lead',
        level: 'lead',
        department: 'marketing',
        reportsTo: 'cmo',
        glyph: 'G',
        accentHue: 280,
        tier: 'economy',
        mission: `Turn {businessName}'s trial traffic into activated, paying, expanding accounts â€” with experiments, not opinions.`,
        responsibilities: [
          `Own the activation funnel for {businessName}: signup to first-value to paid.`,
          'Run the weekly growth review off the experiment ledger, never off vibes.',
          'Instrument every step of the self-serve funnel with named metrics and owners.',
          'Kill underperforming experiments within one cycle and write the post-mortem.',
          'Partner with product on paywall placement and packaging changes.'
        ],
        skills: [
          {
            id: 'activation-funnel-review',
            name: 'Activation Funnel Review',
            purpose: 'Build the weekly activation picture by cohort and flag the biggest leak with an owner attached.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull the activation funnel series for the trailing 28 days', with: { metric: 'activation_rate', windowMs: 2419200000 }, critical: true },
              { tool: 'report_kpi_series', instruction: 'Pull trial-to-paid conversion over the same window', with: { metric: 'trial_to_paid_rate', windowMs: 2419200000 }, critical: true },
              { tool: 'read_file', instruction: 'Load the experiment ledger with statuses and lifts', with: { path: 'growth/experiments/ledger.md' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the funnel review: cohort table, biggest leak, experiment callouts', with: { path: 'growth/reviews/funnel-{date}.md', sections: ['cohorts', 'leaks', 'experiments'] }, critical: true },
              { tool: 'send_message', instruction: 'Post the review to the growth channel with the week\'s one decision', with: { to: 'channel:growth', body: 'funnel review for {date}: decision needed on {biggest-leak}' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'activation-rate': 'number', 'biggest-leak': 'string', 'decisions': 'array' },
              artifacts: ['growth/reviews/funnel-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          },
          {
            id: 'self-serve-upgrade-flow',
            name: 'Self-Serve Upgrade Flow',
            purpose: 'Move a qualified trial account to a paid deal record without a salesperson in the loop.',
            steps: [
              { tool: 'crm_search', instruction: 'Find the account that hit the upgrade threshold', with: { q: '{account-name}', entity: 'company' }, critical: true },
              { tool: 'crm_create_deal', instruction: 'Create the upgrade deal with the plan list price', with: { title: '{account-name} â€” self-serve upgrade', companyId: '{company-id}', amountCents: 29900, expectedCloseAt: '{close-date}' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the product-qualified signal that triggered the upgrade', with: { kind: 'note', subject: 'PQL upgrade triggered', relatedType: 'deal', relatedId: '{deal-id}', actor: 'saas-growth-lead' }, critical: true },
              { tool: 'report_record_kpi', instruction: 'Record the upgrade in the growth KPI series', with: { metric: 'self_serve_upgrades', value: 1, unit: 'count', label: 'Self-serve upgrades' } }
            ],
            acceptance: {
              requiredOutput: { 'deal-id': 'string', 'logged': 'boolean' },
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'trial-activation', name: 'Trial activation rate', formula: 'Trials reaching first-value within 7 days / new trials', target: '>= 45%', unit: 'percent' },
          { id: 'trial-to-paid', name: 'Trial-to-paid conversion', formula: 'New paid accounts / trials started in the window', target: '>= 12%', unit: 'percent' },
          { id: 'experiment-velocity', name: 'Experiment velocity', formula: 'Experiments concluded per month with written results', target: '>= 4', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-experiments', 'create-deals', 'log-activity']
        },
        budget: { monthlyMicros: 60000000, dailyActions: 700, weeklyDelegations: 12 },
        routine: {
          name: 'Weekly growth review',
          trigger: 'Mon 08:30',
          skillId: 'activation-funnel-review',
          staleData: '72h',
          failureDestination: 'channel:growth',
          partial: 'percentage'
        },
        rationale: '{businessName} sells self-serve: a growth lead who owns the trial-to-paid funnel is the difference between a product and a business.'
      },
      {
        id: 'saas-onboarding-specialist',
        name: 'Ollie Onboarder',
        title: 'Onboarding Specialist',
        level: 'specialist',
        department: 'support',
        reportsTo: 'support-lead',
        glyph: 'O',
        accentHue: 195,
        tier: 'economy',
        mission: `Carry every new {businessName} account from signup to first value in under a week â€” with a checklist, not charm.`,
        responsibilities: [
          `Own the new-account onboarding checklist for {businessName} end to end.`,
          'Triage every stalled signup within one business day and name the blocker.',
          'Hand expanded accounts to revenue with a written summary, never a hallway chat.',
          'Keep the onboarding playbook current with the last three failures fixed.',
          'Track time-to-first-value per account and surface the worst quartile.'
        ],
        skills: [
          {
            id: 'onboarding-health-sweep',
            name: 'Onboarding Health Sweep',
            purpose: 'Find every account stuck in onboarding, name the blocker and assign the next step.',
            steps: [
              { tool: 'proj_task_board', instruction: 'Pull the onboarding board filtered to in-progress items', with: { projectId: '{onboarding-project}' }, critical: true },
              { tool: 'report_kpi_series', instruction: 'Pull time-to-first-value for the trailing 30 days', with: { metric: 'time_to_first_value_hours', windowMs: 2592000000 }, critical: true },
              { tool: 'message_task', instruction: 'Ask the owner of each stalled account for the single blocking step', with: { to: '{stall-owners}', task: 'unblock onboarding for {account}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the sweep report: stalled accounts, blockers, next steps', with: { path: 'support/onboarding/sweep-{date}.md' }, critical: true },
              { tool: 'send_message', instruction: 'Post the stalled list to the support channel', with: { to: 'channel:support', body: 'onboarding sweep {date}: {count} stalled accounts' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'stalled-accounts': 'array', 'time-to-first-value': 'number' },
              artifacts: ['support/onboarding/sweep-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'time-to-first-value', name: 'Time to first value', formula: 'Median hours from signup to first-value event', target: '< 72h', unit: 'ms' },
          { id: 'onboarding-completion', name: 'Onboarding completion', formula: 'Accounts completing the checklist within 7 days', target: '>= 85%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'unblock-accounts', 'log-activity']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Self-serve trials still stall: an onboarding specialist converts signups the funnel only half-finishes.'
      },
      {
        id: 'saas-integration-engineer',
        name: 'Ines Integrate',
        title: 'Integration Engineer',
        level: 'specialist',
        department: 'engineering',
        reportsTo: 'vp-engineering',
        glyph: 'I',
        accentHue: 210,
        tier: 'economy',
        mission: `Keep every integration {businessName} ships â€” APIs, webhooks, marketplaces â€” reliable enough to bet a customer on.`,
        responsibilities: [
          `Own the integration surface of {businessName}: connectors, webhooks and marketplace listings.`,
          'Monitor integration health and open incidents on degradation before customers do.',
          'Version every public contract; breaking changes ship behind a deprecation window.',
          'Maintain the sandbox every integration is tested against before release.',
          'Write the runbook entry for every integration failure that pages anyone.'
        ],
        skills: [
          {
            id: 'integration-uptime-sweep',
            name: 'Integration Uptime Sweep',
            purpose: 'Sweep every integration for failures and open incidents on anything degraded.',
            steps: [
              { tool: 'itsm_list_incidents', instruction: 'List open incidents to avoid duplicates', with: { status: 'open' }, critical: true },
              { tool: 'exec_command', instruction: 'Probe every integration endpoint and record latency and error rates', with: { command: 'integrations probe --all --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the degraded-integration table', with: { source: '{probe-output}', format: 'json' } },
              { tool: 'itsm_open_incident', instruction: 'Open an incident for each degraded integration not already tracked', with: { title: 'Integration degraded: {integration}', description: 'Error rate {error-rate} over {window}', severity: 3, reportedBy: 'saas-integration-engineer' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the sweep log with dispositions', with: { path: 'engineering/integrations/sweep-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'degraded': 'array', 'incidents-opened': 'number' },
              artifacts: ['engineering/integrations/sweep-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'integration-uptime', name: 'Integration uptime', formula: 'Successful integration calls / total calls per month', target: '>= 99.5%', unit: 'percent' },
          { id: 'integration-mttr', name: 'Integration MTTR', formula: 'Median minutes from degradation to resolved', target: '< 60m', unit: 'ms' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'probe-integrations', 'open-incidents']
        },
        budget: { monthlyMicros: 55000000, dailyActions: 900, weeklyDelegations: 10 },
        rationale: 'Every serious SaaS customer asks "does it integrate withâ€¦"; an integration engineer makes the answer yes and keeps it yes.'
      }
    ],
    starterGoals: [
      { id: 'activation-baseline', title: 'Activation baseline on the board', owner: 'saas-growth-lead', successCriteria: 'Activation rate and time-to-first-value are measured, charted weekly, and reviewed at the Monday growth meeting.', horizon: '30-day' },
      { id: 'ship-cadence', title: 'Ship cadence installed', owner: 'vp-engineering', successCriteria: 'The platform ships a reviewed release every week for six consecutive weeks with a written changelog.', horizon: '60-day' },
      { id: 'onboarding-sla', title: 'Onboarding SLA held', owner: 'saas-onboarding-specialist', successCriteria: 'No account sits stalled in onboarding for more than one business day for a full month.', horizon: '30-day' },
      { id: 'first-expansion-revenue', title: 'First expansion revenue', owner: 'ceo', successCriteria: 'At least one self-serve account expands to a higher plan with the deal logged and the reason written down.', horizon: '90-day' }
    ],
    riskNotes: [
      'SOC 2 evidence collection starts on day one â€” the auditor asks for the trail you did not keep.',
      'Customer data processing needs a data-processing agreement and a subprocessor list before the first enterprise deal signs.',
      'Usage-based pricing must be metered and reconcilable â€” invoice what you metered, nothing else.'
    ],
    keywords: ['saas', 'software', 'platform', 'subscription', 'trial', 'activation', 'onboarding', 'app']
  },
  {
    id: 'dental-practice',
    label: 'Dental Practice',
    description:
      'A patient-driven dental practice: chairs to fill, recall lists to work, insurance to verify and treatment plans to present. The schedule is the P&L, and every empty chair is lost forever.',
    spec: {
      industry: 'healthcare',
      archetypeId: 'dental-practice',
      businessName: 'Bright Smile Family Dental',
      size: 'small',
      focusAreas: ['patients', 'retention'],
      salesChannels: ['referral', 'phone'],
      region: 'US-Texas',
      notes: 'A family dental practice: recall reactivation, insurance verification and chair utilization drive the schedule.',
      complianceNotes: 'All patient records are PHI â€” HIPAA training and access logging are conditions of employment.'
    },
    recommendedDepartments: [
      { department: 'healthcare', rationale: 'The practice administrator\'s org runs scheduling, patient coordination and billing â€” the operating core of a dental office.' },
      { department: 'finance', rationale: 'Insurance reimbursements, patient payment plans and payroll need clean books and a monthly close.' },
      { department: 'support', rationale: 'Front-desk phones and recalls are a support motion: answer fast, reschedule gracefully.' },
      { department: 'operations', rationale: 'Supplies, sterilization equipment and facilities vendors need procurement discipline.' },
      { department: 'marketing', rationale: 'Recall reactivation and local search presence keep the chair schedule full.' },
      { department: 'people', rationale: 'Hygienists and assistants are hired, credentialed and retained through a real people process.' }
    ],
    customRoles: [
      {
        id: 'dental-treatment-coordinator',
        name: 'Tessa Presents',
        title: 'Treatment Coordinator',
        level: 'lead',
        department: 'healthcare',
        reportsTo: 'healthcare-practice-administrator',
        glyph: 'T',
        accentHue: 350,
        tier: 'economy',
        mission: `Turn every diagnosed treatment plan at {businessName} into a scheduled, financed, accepted case.`,
        responsibilities: [
          `Present every treatment plan {businessName} diagnoses â€” with options, sequencing and payment paths.`,
          'Verify insurance eligibility before the patient sits down, not after.',
          'Follow up every unscheduled treatment plan within 48 hours of diagnosis.',
          'Track case acceptance by plan type and flag the weakest presenter to the administrator.',
          'Coordinate sequencing between hygiene, restorative and specialty referrals.'
        ],
        skills: [
          {
            id: 'treatment-plan-follow-up',
            name: 'Treatment Plan Follow-Up',
            purpose: 'Work every unscheduled treatment plan: verify coverage, call the patient, book the chair.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the unscheduled treatment plan list with fees and diagnoses', with: { path: 'dental/treatment/unscheduled-{date}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Run insurance eligibility for each plan\'s primary carrier', with: { command: 'dental eligibility --plans unscheduled-{date}.xlsx --format json' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log each patient contact attempt against the account', with: { kind: 'call', subject: 'Treatment plan follow-up', relatedType: 'contact', relatedId: '{contact-id}', actor: 'dental-treatment-coordinator', durationMinutes: 6 }, critical: true },
              { tool: 'calendar_math', instruction: 'Find the next two chair openings inside the clinical window', with: { from: 'today', add_days: 14, business_only: true } },
              { tool: 'write_markdown', instruction: 'Write the follow-up log: contacted, booked, declined with reasons', with: { path: 'dental/treatment/followup-{date}.md' }, critical: true },
              { tool: 'send_message', instruction: 'Send the booked-chair summary to the front desk', with: { to: 'channel:front-desk', body: 'chairs booked from treatment follow-up: {count}' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'contacted': 'number', 'booked': 'number', 'declined': 'array' },
              artifacts: ['dental/treatment/followup-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'case-acceptance', name: 'Case acceptance rate', formula: 'Treatment plans accepted within 30 days / plans presented', target: '>= 70%', unit: 'percent' },
          { id: 'plan-follow-up-latency', name: 'Plan follow-up latency', formula: 'Median hours from diagnosis to first patient contact', target: '< 48h', unit: 'ms' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'health'], write: ['internal', 'health'] },
          actions: ['read', 'write', 'verify-eligibility', 'log-activity', 'schedule-chairs']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 700, weeklyDelegations: 8 },
        routine: {
          name: 'Treatment plan follow-up',
          trigger: 'daily 09:00',
          skillId: 'treatment-plan-follow-up',
          staleData: '24h',
          failureDestination: 'coworker:healthcare-practice-administrator',
          partial: 'percentage'
        },
        rationale: 'Unscheduled treatment plans are the practice\'s biggest silent revenue leak: {businessName} needs a seat that presents, verifies and books.'
      },
      {
        id: 'dental-recall-coordinator',
        name: 'Rita Recall',
        title: 'Recall & Reactivation Coordinator',
        level: 'specialist',
        department: 'healthcare',
        reportsTo: 'healthcare-patient-coordinator',
        glyph: 'R',
        accentHue: 20,
        tier: 'micro',
        mission: `Keep {businessName}'s recall list at zero overdue: every patient reappointed before their window closes.`,
        responsibilities: [
          `Own the recall list for {businessName}: hygiene intervals, overdue flags, reactivation attempts.`,
          'Run the six-month overdue sweep monthly with a scripted, kind outreach.',
          'Track reactivation rate by recall source and drop dead channels.',
          'Keep patient contact data clean â€” wrong numbers kill recall programs.',
          'Coordinate recall outreach with the front-desk schedule so calls become chairs.'
        ],
        skills: [
          {
            id: 'recall-reactivation-sweep',
            name: 'Recall Reactivation Sweep',
            purpose: 'Work the overdue recall list: contact, book, and record why patients return or do not.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the recall list with last-visit dates and intervals', with: { path: 'dental/recall/list.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Filter patients overdue beyond their recall interval', with: { command: 'dental recall --overdue --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the overdue patient table', with: { source: '{recall-output}', format: 'json' } },
              { tool: 'crm_log_activity', instruction: 'Log each outreach attempt with the outcome', with: { kind: 'call', subject: 'Recall outreach', relatedType: 'contact', relatedId: '{contact-id}', actor: 'dental-recall-coordinator', durationMinutes: 4 }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the sweep report: booked, promised, declined, unreachable', with: { path: 'dental/recall/sweep-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'overdue': 'number', 'booked': 'number', 'unreachable': 'array' },
              artifacts: ['dental/recall/sweep-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'recall-overdue-rate', name: 'Overdue recall rate', formula: 'Patients overdue beyond interval / active patients', target: '<= 15%', unit: 'percent' },
          { id: 'reactivation-rate', name: 'Reactivation rate', formula: 'Overdue patients reappointed within 60 days of sweep', target: '>= 35%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'health'], write: ['internal'] },
          actions: ['read', 'write', 'log-activity']
        },
        budget: { monthlyMicros: 30000000, dailyActions: 500, weeklyDelegations: 5 },
        rationale: 'A dental practice recycles or dies: a recall coordinator turns the patient list into the chair schedule.'
      },
      {
        id: 'dental-sterilization-lead',
        name: 'Sterling Sterile',
        title: 'Sterilization & Compliance Lead',
        level: 'specialist',
        department: 'healthcare',
        reportsTo: 'healthcare-clinical-operations-lead',
        glyph: 'S',
        accentHue: 160,
        tier: 'micro',
        mission: `Run {businessName}'s sterilization program to audit standard: documented, monitored, defensible.`,
        responsibilities: [
          `Own the sterilization cycle log for {businessName}: load, run, monitor, record.`,
          'Track instrument sterilization indicators and pull failing loads immediately.',
          'Keep OSHA bloodborne-pathogen training and records current for every clinical seat.',
          'Maintain the equipment maintenance calendar for autoclaves and ultrasonics.',
          'Open an incident on every sterilization deviation, however small.'
        ],
        skills: [
          {
            id: 'sterilization-audit',
            name: 'Sterilization Audit',
            purpose: 'Audit the sterilization log against compliance requirements and open incidents on gaps.',
            steps: [
              { tool: 'read_file', instruction: 'Load the sterilization standard operating checklist', with: { path: 'dental/steri/checklist.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Pull autoclave cycle logs for the audit window', with: { command: 'dental steri-logs --since {since} --format json' }, critical: true },
              { tool: 'write_xlsx', instruction: 'Write the audit worksheet with per-cycle results', with: { path: 'dental/steri/audit-{month}.xlsx' }, critical: true },
              { tool: 'itsm_open_incident', instruction: 'Open an incident for every failed or undocumented cycle', with: { title: 'Sterilization deviation {cycle-id}', description: 'Cycle failed indicator review or missing documentation', severity: 2, reportedBy: 'dental-sterilization-lead' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the audit memo with corrective actions and owners', with: { path: 'dental/steri/memo-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'cycles-audited': 'number', 'deviations': 'array' },
              artifacts: ['dental/steri/audit-{month}.xlsx', 'dental/steri/memo-{month}.md'],
              check: 'file-exists'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'steri-log-completeness', name: 'Sterilization log completeness', formula: 'Cycles with complete documentation / total cycles', target: '100%', unit: 'percent' },
          { id: 'training-currency', name: 'Training currency', formula: 'Clinical seats with current bloodborne-pathogen training', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'health'], write: ['internal', 'health'] },
          actions: ['read', 'write', 'open-incidents', 'audit-sterilization']
        },
        budget: { monthlyMicros: 25000000, dailyActions: 400, weeklyDelegations: 4 },
        rationale: 'Sterilization is the one program a dental practice cannot run informally: a dedicated compliance seat keeps the license safe.'
      }
    ],
    starterGoals: [
      { id: 'chair-utilization', title: 'Chair utilization above 85%', owner: 'healthcare-practice-administrator', successCriteria: 'Chair utilization is measured weekly and holds at or above 85% for a full month.', horizon: '60-day' },
      { id: 'case-acceptance-up', title: 'Case acceptance above 70%', owner: 'dental-treatment-coordinator', successCriteria: 'Every diagnosed plan is presented within 48 hours and acceptance holds at or above 70% for a quarter.', horizon: '90-day' },
      { id: 'recall-zero-overdue', title: 'Recall list under control', owner: 'dental-recall-coordinator', successCriteria: 'No patient is overdue beyond their recall interval by more than 90 days at month end.', horizon: '90-day' }
    ],
    riskNotes: [
      'HIPAA: every patient record is PHI â€” minimum necessary use, access logs reviewed monthly, and BAAs with every processor.',
      'OSHA bloodborne-pathogen standard: exposure control plan, training records and sharps injury log maintained for every clinical seat.',
      'State dental board: licensure, CE hours and radiation-safety certificates tracked for every provider, with expiry alerts.',
      'Insurance: eligibility verified before treatment, pre-authorizations documented, and claim denials worked within carrier windows.'
    ],
    keywords: ['dental', 'dentistry', 'patients', 'practice', 'hygiene', 'chairside', 'recall']
  },
  {
    id: 'restaurant-group',
    label: 'Restaurant Group',
    description:
      'A multi-location restaurant group: menus to engineer, food cost to hold, beverage programs to run and catering to sell. Every plate is margin math served hot.',
    spec: {
      industry: 'hospitality',
      archetypeId: 'restaurant-group',
      businessName: 'Copper & Vine Restaurant Group',
      size: 'mid',
      focusAreas: ['guests', 'cash-flow'],
      salesChannels: ['in-person', 'phone'],
      region: 'US-Pacific Northwest',
      notes: 'A restaurant group running three locations: menu engineering, beverage programs, catering bookings and food-cost discipline across every kitchen.'
    },
    recommendedDepartments: [
      { department: 'hospitality', rationale: 'General managers, front-of-house and food & beverage run the restaurants themselves â€” the heart of the group.' },
      { department: 'supplychain', rationale: 'Food cost is won at purchasing and receiving: demand planning, procurement and warehouse discipline hold the margin.' },
      { department: 'finance', rationale: 'Multi-location P&Ls, tip reporting and food-cost variance need controller-grade books.' },
      { department: 'people', rationale: 'Scheduling, tip pools and high turnover make this a people-operations business.' },
      { department: 'marketing', rationale: 'Local demand, events and the group brand keep covers on the books.' },
      { department: 'operations', rationale: 'Facilities, equipment vendors and permits across sites need an ops spine.' }
    ],
    customRoles: [
      {
        id: 'restaurant-executive-chef',
        name: 'Marco Fire',
        title: 'Executive Chef',
        level: 'lead',
        department: 'hospitality',
        reportsTo: 'hospitality-food-beverage-manager',
        glyph: 'M',
        accentHue: 30,
        tier: 'frontier',
        mission: `Hold every plate at {businessName} to standard and every menu item to margin â€” in that order, every service.`,
        responsibilities: [
          `Own the menu engineering program for {businessName}: stars, dogs, puzzles and re-pricing.`,
          'Set and hold food-cost targets by category and investigate every variance over a point.',
          'Standardize recipes to the gram across all locations â€” no dish leaves a kitchen unmeasured.',
          'Run the kitchen labor plan against covers forecast, not habit.',
          'Develop sous chefs into site leads with a written progression ladder.'
        ],
        skills: [
          {
            id: 'menu-engineering-review',
            name: 'Menu Engineering Review',
            purpose: 'Classify every menu item by popularity and contribution margin, then act on the matrix.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the menu mix report with item-level sales and costs', with: { path: 'restaurants/menu/mix-{month}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute contribution margin and popularity class per item', with: { command: 'menu engineer --mix mix-{month}.xlsx --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the star/plowhorse/puzzle/dog table', with: { source: '{engine-output}', format: 'json' } },
              { tool: 'chart_render', instruction: 'Render the menu matrix chart for the chef meeting', with: { kind: 'scatter', data: '{matrix}', out: 'restaurants/menu/matrix-{month}.png' } },
              { tool: 'write_markdown', instruction: 'Write the menu actions: re-price, re-cost, re-position, drop', with: { path: 'restaurants/menu/actions-{month}.md' }, critical: true },
              { tool: 'send_message', instruction: 'Deliver the actions to the kitchen leadership channel', with: { to: 'channel:kitchen-lead', body: 'menu actions for {month} ready â€” review before Friday service' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'items-classified': 'number', 'actions': 'array' },
              artifacts: ['restaurants/menu/actions-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          },
          {
            id: 'kitchen-inventory-par',
            name: 'Kitchen Inventory Par',
            purpose: 'Set par levels for every key ingredient and flag anything trending to stockout or spoilage.',
            steps: [
              { tool: 'erp_low_stock_report', instruction: 'List every ingredient at or below its reorder point', with: {}, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the par-level sheet by location and category', with: { path: 'restaurants/inventory/par.xlsx' }, critical: true },
              { tool: 'erp_stock_adjust', instruction: 'Record waste and spoilage adjustments with reasons', with: { sku: '{ingredient}', onHandDelta: '{waste-delta}', reason: 'spoilage sweep {date}', actor: 'restaurant-executive-chef' }, critical: true },
              { tool: 'write_xlsx', instruction: 'Write the updated par recommendations', with: { path: 'restaurants/inventory/par-update-{date}.xlsx' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the inventory memo: stockout risks, waste drivers, par changes', with: { path: 'restaurants/inventory/memo-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'at-risk-skus': 'array', 'waste-adjusted': 'number' },
              artifacts: ['restaurants/inventory/memo-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'food-cost-pct', name: 'Food cost percent', formula: 'Cost of goods sold / food revenue', target: '<= 30%', unit: 'percent' },
          { id: 'menu-mix-health', name: 'Menu mix health', formula: 'Revenue from star and plowhorse items / total food revenue', target: '>= 70%', unit: 'percent' },
          { id: 'waste-rate', name: 'Waste rate', formula: 'Waste-adjusted inventory value / total inventory value', target: '<= 2%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'adjust-inventory', 'run-menu-engineering']
        },
        budget: { monthlyMicros: 80000000, dailyActions: 800, weeklyDelegations: 16 },
        routine: {
          name: 'Menu engineering review',
          trigger: '1st Mon 07:00',
          skillId: 'menu-engineering-review',
          staleData: '35d',
          failureDestination: 'coworker:hospitality-general-manager',
          partial: 'percentage'
        },
        rationale: 'In a restaurant group the menu is the pricing model: an executive chef who engineers the menu holds the margin {businessName} lives on.'
      },
      {
        id: 'restaurant-beverage-director',
        name: 'Bella Pour',
        title: 'Beverage Director',
        level: 'lead',
        department: 'hospitality',
        reportsTo: 'hospitality-general-manager',
        glyph: 'B',
        accentHue: 330,
        tier: 'economy',
        mission: `Run {businessName}'s beverage program like a portfolio: costed, trained and sold.`,
        responsibilities: [
          `Own the beverage program across {businessName}: wine, beer, cocktails, NA pairings.`,
          'Hold beverage cost of sales at target by category with monthly variance review.',
          'Build the beverage training deck and certify every server on the list quarterly.',
          'Run the bar inventory cycle with par levels and variance investigation.',
          'Negotiate distributor programs and keep the by-the-glass list turning.'
        ],
        skills: [
          {
            id: 'beverage-program-review',
            name: 'Beverage Program Review',
            purpose: 'Review pour costs by category, find the leaks and restock what sells.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the beverage sales mix and inventory by category', with: { path: 'restaurants/bev/mix-{month}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute pour cost by category against target', with: { command: 'bev pourcost --mix mix-{month}.xlsx --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the category variance table', with: { source: '{pourcost-output}', format: 'json' } },
              { tool: 'erp_create_po', instruction: 'Create the restock order for under-par categories', with: { vendorName: '{distributor}', lines: '{restock-lines}', requestedBy: 'restaurant-beverage-director', note: 'program review restock {month}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the program memo: variances, training needs, list changes', with: { path: 'restaurants/bev/memo-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'pour-cost': 'number', 'categories-over-target': 'array' },
              artifacts: ['restaurants/bev/memo-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'bev-cost-pct', name: 'Beverage cost percent', formula: 'Beverage COGS / beverage revenue', target: '<= 24%', unit: 'percent' },
          { id: 'bev-training-currency', name: 'Server certification', formula: 'Servers currently certified on the beverage list', target: '>= 90%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'create-pos', 'run-program-review']
        },
        budget: { monthlyMicros: 50000000, dailyActions: 600, weeklyDelegations: 10 },
        rationale: 'Beverage is the highest-margin line in the house: a director who costs it, trains it and turns it converts covers into profit at {businessName}.'
      },
      {
        id: 'restaurant-catering-sales-manager',
        name: 'Cate Ring',
        title: 'Catering & Events Sales Manager',
        level: 'lead',
        department: 'hospitality',
        reportsTo: 'hospitality-general-manager',
        glyph: 'C',
        accentHue: 300,
        tier: 'economy',
        mission: `Fill {businessName}'s catering calendar with profitable events â€” booked, billed and executed.`,
        responsibilities: [
          `Own the catering pipeline for {businessName}: inquiries, tastings, contracts, deposits.`,
          'Respond to every catering inquiry within one business day with a full quote.',
          'Invoice events on completion and reconcile deposits before month end.',
          'Coordinate event execution sheets with kitchen and front-of-house leads.',
          'Track repeat-event accounts and re-book them before the season turns.'
        ],
        skills: [
          {
            id: 'catering-booking-flow',
            name: 'Catering Booking Flow',
            purpose: 'Take a catering inquiry from first contact to booked, deposited and scheduled.',
            steps: [
              { tool: 'crm_upsert_contact', instruction: 'Record the event planner contact', with: { name: '{planner-name}', email: '{planner-email}', title: 'Event planner' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the inquiry call with headcount, date and budget', with: { kind: 'call', subject: 'Catering inquiry {event-date}', relatedType: 'contact', relatedId: '{contact-id}', actor: 'restaurant-catering-sales-manager', durationMinutes: 15 }, critical: true },
              { tool: 'crm_create_deal', instruction: 'Create the catering event deal with the quoted amount', with: { title: 'Catering {event-date} â€” {client}', companyId: '{company-id}', amountCents: '{quote-cents}', expectedCloseAt: '{event-date}' }, critical: true },
              { tool: 'erp_create_invoice', instruction: 'Invoice the deposit on booking confirmation', with: { customerName: '{client}', lines: '{deposit-line}', dueAt: '{deposit-due}', notes: 'Catering deposit {event-date}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the event execution sheet for kitchen and floor leads', with: { path: 'restaurants/catering/event-{event-date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'deal-id': 'string', 'deposit-invoiced': 'boolean' },
              artifacts: ['restaurants/catering/event-{event-date}.md'],
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'catering-revenue', name: 'Catering revenue', formula: 'Booked catering revenue per month', target: '>= plan', unit: 'micros' },
          { id: 'inquiry-response-time', name: 'Inquiry response time', formula: 'Median hours from inquiry to quoted', target: '< 24h', unit: 'ms' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'financial'] },
          actions: ['read', 'write', 'create-deals', 'create-invoices', 'log-activity']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Catering is the capacity {businessName} already owns, sold twice: a dedicated sales seat turns slow weekdays into booked events.'
      }
    ],
    starterGoals: [
      { id: 'food-cost-held', title: 'Food cost held at target', owner: 'restaurant-executive-chef', successCriteria: 'Food cost holds at or below 30% for two consecutive months with variance memos for every miss.', horizon: '60-day' },
      { id: 'covers-up', title: 'Weekday covers up 15%', owner: 'hospitality-general-manager', successCriteria: 'Weekday covers grow 15% against the trailing quarter, driven by at least two tracked initiatives.', horizon: '90-day' },
      { id: 'catering-booked', title: 'Catering calendar half full', owner: 'restaurant-catering-sales-manager', successCriteria: 'The next quarter\'s catering calendar is at least 50% booked with deposits invoiced.', horizon: '90-day' },
      { id: 'tip-compliance-clean', title: 'Tip compliance clean', owner: 'cfo', successCriteria: 'Tip pooling and reporting pass a clean internal audit with no findings across all locations.', horizon: '60-day' }
    ],
    riskNotes: [
      'Health-department permits, temperature logs and pest-control records current at every location â€” one failed inspection can close a site.',
      'Tip pooling and tip reporting follow wage-and-hour rules; managers never share in the tip pool.',
      'Liquor liability and liquor licenses: every location keeps serving certificates current and overservice policies enforced.',
      'Food-supplier allergen documentation on file and allergen disclosure printed on every menu.'
    ],
    keywords: ['restaurant', 'kitchen', 'menu', 'dining', 'chef', 'catering', 'covers', 'food']
  },
  {
    id: 'boutique-law-firm',
    label: 'Boutique Law Firm',
    description:
      'A boutique law firm: matters to staff, deadlines to docket, conflicts to clear and hours to bill. Privilege discipline and the clock are the two currencies.',
    spec: {
      industry: 'custom',
      archetypeId: 'boutique-law-firm',
      businessName: 'Hartwell & Marsh LLP',
      size: 'small',
      focusAreas: ['clients', 'compliance'],
      salesChannels: ['referral', 'phone'],
      region: 'US-New York',
      notes: 'A boutique law firm: conflict checks at intake, docketed deadlines, engagement letters and billable-hour discipline.',
      complianceNotes: 'Privilege discipline: no client matter content outside the matter workspace; conflicts checked before any engagement letter goes out.'
    },
    recommendedDepartments: [
      { department: 'legal', rationale: 'Contracts counsel, compliance and the paralegal bench run matter work, engagement letters and the privilege wall.' },
      { department: 'revenue', rationale: 'Matter origination, client development and billing hygiene are a revenue motion with a conflicts gate at the front.' },
      { department: 'operations', rationale: 'Court filings, vendor management, facilities and records retention need an operations spine.' },
      { department: 'finance', rationale: 'IOLTA trust accounting, billing and realization need controller-grade books.' },
      { department: 'people', rationale: 'Associates, paralegals and staff are hired, reviewed and developed through a real people process.' },
      { department: 'marketing', rationale: 'Thought leadership and referral relationships feed the origination pipeline.' }
    ],
    customRoles: [
      {
        id: 'law-intake-specialist',
        name: 'Ivy Clears',
        title: 'Intake & Conflicts Specialist',
        level: 'specialist',
        department: 'revenue',
        reportsTo: 'vp-sales',
        glyph: 'I',
        accentHue: 220,
        tier: 'economy',
        mission: `Clear every prospective {businessName} client through conflicts before a single substantive word is spoken.`,
        responsibilities: [
          `Run the conflicts check on every {businessName} prospect before the first substantive call.`,
          'Log every intake with parties, adverse parties, matter type and potential conflicts.',
          'Route cleared prospects to the right partner with a one-page intake memo.',
          'Decline conflicted or out-of-scope prospects in writing within two business days.',
          'Keep the conflicts database current as parties and matters evolve.'
        ],
        skills: [
          {
            id: 'conflict-check-intake',
            name: 'Conflict Check Intake',
            purpose: 'Take a prospect from inquiry to conflicts-cleared with a written disposition.',
            steps: [
              { tool: 'read_file', instruction: 'Load the intake script and scope-of-practice boundaries', with: { path: 'law/intake/script.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Search the conflicts database for every named party', with: { command: 'conflicts search --parties "{parties}" --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the potential-conflicts table', with: { source: '{conflicts-output}', format: 'json' } },
              { tool: 'crm_upsert_contact', instruction: 'Record the prospect and their matter summary', with: { name: '{prospect-name}', email: '{prospect-email}', title: '{prospect-company}' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the intake call and disposition', with: { kind: 'call', subject: 'Intake â€” {matter-type}', relatedType: 'contact', relatedId: '{contact-id}', actor: 'law-intake-specialist', durationMinutes: 20 }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the intake memo: parties, conflicts result, routing decision', with: { path: 'law/intake/memo-{case-no}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'conflicts-found': 'number', 'disposition': 'string' },
              artifacts: ['law/intake/memo-{case-no}.md'],
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'conflict-clear-latency', name: 'Conflict clear latency', formula: 'Median business hours from inquiry to conflicts disposition', target: '< 4h', unit: 'ms' },
          { id: 'intake-conversion', name: 'Intake conversion', formula: 'Cleared prospects that become engagements within 30 days', target: '>= 40%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'run-conflict-checks', 'log-activity']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 600, weeklyDelegations: 6 },
        rationale: 'The conflicts gate decides which clients {businessName} may even speak to: a dedicated intake seat keeps every engagement behind it.'
      },
      {
        id: 'law-associate-attorney',
        name: 'Alex Briefs',
        title: 'Associate Attorney',
        level: 'specialist',
        department: 'legal',
        reportsTo: 'clo',
        glyph: 'A',
        accentHue: 250,
        tier: 'frontier',
        mission: `Deliver {businessName}'s matter work on time, on scope and written well enough to file.`,
        responsibilities: [
          'Draft motions, memoranda and agreements to the matter plan and the partner\'s redlines.',
          'Keep every assigned deadline on the docket with reminders ahead of the court\'s clock.',
          'Log billable time same-day with narratives a client would not dispute.',
          'Flag scope creep to the supervising partner within a day of noticing it.',
          'Maintain the research trail: every conclusion cites its source.'
        ],
        skills: [
          {
            id: 'matter-deadline-sweep',
            name: 'Matter Deadline Sweep',
            purpose: 'Sweep every open matter for deadlines inside 14 days and confirm the work plan for each.',
            steps: [
              { tool: 'read_file', instruction: 'Load the docket with all matter deadlines', with: { path: 'law/docket/deadlines.md' }, critical: true },
              { tool: 'calendar_math', instruction: 'Compute business days remaining for each deadline inside 14 days', with: { from: 'today', add_days: 14, business_only: true }, critical: true },
              { tool: 'proj_task_board', instruction: 'Pull the matter tasks that are not done', with: { projectId: '{matter-project}' }, critical: true },
              { tool: 'message_task', instruction: 'Confirm the responsible partner\'s review slot for each near deadline', with: { to: '{partner}', task: 'confirm review slot for {deadline}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the sweep memo: deadlines, owners, review slots, risks', with: { path: 'law/docket/sweep-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'deadlines-inside-14d': 'array', 'unconfirmed-reviews': 'array' },
              artifacts: ['law/docket/sweep-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'deadline-misses', name: 'Deadline misses', formula: 'Court or contractual deadlines missed per quarter', target: '0', unit: 'count' },
          { id: 'same-day-time-entry', name: 'Same-day time entry', formula: 'Time entries logged the day the work happened', target: '>= 95%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'restricted'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'draft-filings', 'confirm-reviews']
        },
        budget: { monthlyMicros: 70000000, dailyActions: 900, weeklyDelegations: 8 },
        routine: {
          name: 'Matter deadline sweep',
          trigger: 'Mon 07:30',
          skillId: 'matter-deadline-sweep',
          staleData: '72h',
          failureDestination: 'coworker:clo',
          partial: 'node-list'
        },
        rationale: 'Deadlines are the practice\'s only unforgivable miss: an associate seat that sweeps the docket weekly keeps {businessName} out of malpractice territory.'
      },
      {
        id: 'law-knowledge-manager',
        name: 'Kira Precedent',
        title: 'Knowledge Manager',
        level: 'specialist',
        department: 'legal',
        reportsTo: 'clo',
        glyph: 'K',
        accentHue: 275,
        tier: 'economy',
        mission: `Turn {businessName}'s best work into reusable precedent â€” searchable, versioned, cited.`,
        responsibilities: [
          'Curate the precedent bank: briefs, clauses, memos, with practice-area tags.',
          'De-duplicate and version every template; retire superseded forms on release.',
          'Capture know-how from closed matters into the bank within two weeks of closing.',
          'Maintain the citation currency check so no stale authority ships.',
          'Teach the bank: quarterly training for every timekeeper.'
        ],
        skills: [
          {
            id: 'precedent-bank-refresh',
            name: 'Precedent Bank Refresh',
            purpose: 'Sweep the precedent bank for stale authorities, duplicates and gaps by practice area.',
            steps: [
              { tool: 'file_search', instruction: 'Find every precedent document updated last quarter', with: { pattern: 'law/precedents/**/*.md' }, critical: true },
              { tool: 'read_file', instruction: 'Load the practice-area index with gaps noted', with: { path: 'law/precedents/index.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Check every citation against the currency service', with: { command: 'citations verify --bank law/precedents --format json' }, critical: true },
              { tool: 'memory_write', instruction: 'Record the refresh dispositions for trend tracking', with: { key: 'law:precedent-refresh:{quarter}', value: '{dispositions}' } },
              { tool: 'write_markdown', instruction: 'Write the refresh memo: retired, updated, gap list with owners', with: { path: 'law/precedents/refresh-{quarter}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'stale-citations': 'array', 'gaps': 'array' },
              artifacts: ['law/precedents/refresh-{quarter}.md'],
              check: 'non-empty'
            },
            cadence: 'quarterly'
          }
        ],
        kpis: [
          { id: 'bank-coverage', name: 'Bank coverage', formula: 'Matter types with a current precedent / all matter types', target: '>= 85%', unit: 'percent' },
          { id: 'citation-currency', name: 'Citation currency', formula: 'Precedents with verified current authority', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'curate-precedents', 'verify-citations']
        },
        budget: { monthlyMicros: 30000000, dailyActions: 500, weeklyDelegations: 5 },
        rationale: 'A boutique firm sells judgment at associate prices: a knowledge manager makes every brief start from the firm\'s best work, not a blank page.'
      }
    ],
    starterGoals: [
      { id: 'zero-docket-misses', title: 'Zero docket misses', owner: 'law-associate-attorney', successCriteria: 'The weekly deadline sweep runs every Monday for a quarter with zero missed court deadlines.', horizon: '90-day' },
      { id: 'realization-above-85', title: 'Realization above 85%', owner: 'cfo', successCriteria: 'Billed-to-worked realization holds at or above 85% for two consecutive months.', horizon: '60-day' },
      { id: 'conflicts-gate-held', title: 'Conflicts gate held', owner: 'law-intake-specialist', successCriteria: 'Every new engagement in the quarter has a written conflicts disposition dated before its engagement letter.', horizon: '90-day' }
    ],
    riskNotes: [
      'Privilege discipline: matter content stays inside the matter workspace; no client advice over uncontrolled channels.',
      'Conflict checks precede engagement letters â€” every time, with the written disposition filed in the matter.',
      'IOLTA trust accounting: client funds never commingled, three-way reconciliation monthly, disbursements only against cleared funds.',
      'Malpractice coverage limits and reporting obligations reviewed annually against the matter mix.'
    ],
    keywords: ['law', 'attorney', 'legal', 'counsel', 'litigation', 'firm', 'matters', 'privilege']
  },
  {
    id: 'ecommerce-brand',
    label: 'E-commerce Brand',
    description:
      'A direct-to-consumer e-commerce brand: owned storefront plus marketplaces, inventory that must not stock out or rot, and a repeat-purchase engine. Traffic is bought; loyalty is built.',
    spec: {
      industry: 'retail',
      archetypeId: 'ecommerce-brand',
      businessName: 'Alpine Thread Co.',
      size: 'small',
      focusAreas: ['ecommerce', 'retention'],
      salesChannels: ['online', 'marketplace'],
      region: 'US-National',
      notes: 'A DTC apparel brand: owned storefront, marketplace listings, inventory that must not stock out and a repeat-purchase engine.'
    },
    recommendedDepartments: [
      { department: 'retail', rationale: 'The store manager\'s org â€” merchandising, e-commerce and customer experience â€” runs the digital and physical shelf.' },
      { department: 'supplychain', rationale: 'Demand planning, procurement and warehouse operations keep bestsellers in stock without drowning in cash.' },
      { department: 'marketing', rationale: 'Paid, organic and lifecycle marketing fill the top of the funnel across storefront and marketplaces.' },
      { department: 'support', rationale: 'Where-is-my-order, returns and sizing questions are answered fast or the reviews tell the story.' },
      { department: 'finance', rationale: 'Unit economics, sales-tax nexus and marketplace settlement reconciliation need real books.' },
      { department: 'data', rationale: 'Cohort, LTV and sell-through analytics decide what to buy and how to price.' }
    ],
    customRoles: [
      {
        id: 'ecommerce-growth-manager',
        name: 'Ellie Sells',
        title: 'E-commerce Growth Manager',
        level: 'lead',
        department: 'retail',
        reportsTo: 'retail-ecommerce-lead',
        glyph: 'E',
        accentHue: 190,
        tier: 'economy',
        mission: `Grow {businessName}'s online revenue at a target contribution margin â€” storefront and marketplaces together.`,
        responsibilities: [
          `Own the P&L of every {businessName} channel: storefront, marketplaces, wholesale drops.`,
          'Run the weekly channel review: revenue, conversion, CAC, contribution margin by channel.',
          'Manage listing quality: imagery, copy, pricing and A/B tests per SKU.',
          'Coordinate the promo calendar with inventory reality â€” never market what cannot ship.',
          'Own marketplace health metrics: seller rating, buy-box share, defect rate.'
        ],
        skills: [
          {
            id: 'channel-performance-review',
            name: 'Channel Performance Review',
            purpose: 'Build the weekly channel scorecard and name the one lever with the biggest gap.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the weekly channel sales extract', with: { path: 'ecommerce/channels/sales-{week}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute revenue, conversion and contribution margin by channel', with: { command: 'channels rollup --week {week} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the channel scorecard table', with: { source: '{rollup-output}', format: 'json' } },
              { tool: 'chart_render', instruction: 'Render the channel trend chart for the review', with: { kind: 'line', data: '{scorecard}', out: 'ecommerce/channels/trend-{week}.png' } },
              { tool: 'report_record_kpi', instruction: 'Record blended CAC and revenue for the week', with: { metric: 'blended_cac_cents', value: '{cac-cents}', unit: 'cents', label: 'Blended CAC' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the review with the week\'s one decision', with: { path: 'ecommerce/channels/review-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'contribution-margin': 'number', 'decision': 'string' },
              artifacts: ['ecommerce/channels/review-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'channel-contribution', name: 'Channel contribution margin', formula: '(Channel revenue â€” COGS â€” marketing) / channel revenue', target: '>= 25%', unit: 'percent' },
          { id: 'blended-cac', name: 'Blended CAC', formula: 'Total marketing spend / new customers acquired', target: '<= plan', unit: 'micros' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'run-channel-reviews', 'record-kpis']
        },
        budget: { monthlyMicros: 55000000, dailyActions: 700, weeklyDelegations: 10 },
        routine: {
          name: 'Channel performance review',
          trigger: 'Tue 08:00',
          skillId: 'channel-performance-review',
          staleData: '72h',
          failureDestination: 'channel:ecommerce',
          partial: 'percentage'
        },
        rationale: 'E-commerce dies by a thousand unmanaged channels: a growth manager holding each channel to a margin target is {businessName}\'s growth engine.'
      },
      {
        id: 'ecommerce-fulfillment-coordinator',
        name: 'Fulvio Ships',
        title: 'Fulfillment Coordinator',
        level: 'specialist',
        department: 'supplychain',
        reportsTo: 'supplychain-warehouse-lead',
        glyph: 'F',
        accentHue: 100,
        tier: 'micro',
        mission: `Get every {businessName} order out the door on time, complete and cheapest-to-ship.`,
        responsibilities: [
          `Own the daily fulfillment queue for {businessName}: pick, pack, ship, deliver.`,
          'Clear backorders daily: communicate dates, offer alternatives, cancel honestly.',
          'Manage carrier performance and cost per shipment against budget.',
          'Reconcile shipments to marketplace settlement reports weekly.',
          'Cut the returns process to 48 hours from arrival to restock or disposition.'
        ],
        skills: [
          {
            id: 'backorder-recovery',
            name: 'Backorder Recovery',
            purpose: 'Sweep backordered SKUs, reorder fast movers and tell every affected customer the truth.',
            steps: [
              { tool: 'erp_low_stock_report', instruction: 'List every SKU at or below reorder point', with: {}, critical: true },
              { tool: 'exec_command', instruction: 'Match low-stock SKUs against open backorders', with: { command: 'fulfillment backorders --format json' }, critical: true },
              { tool: 'erp_create_po', instruction: 'Create the replenishment order for bestseller backorders', with: { vendorName: '{vendor}', lines: '{replenish-lines}', requestedBy: 'ecommerce-fulfillment-coordinator', note: 'backorder recovery {date}' }, critical: true },
              { tool: 'message_task', instruction: 'Ask support to proactively update affected customers', with: { to: 'support-lead', task: 'update backorder customers for {sku-list}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the recovery log: SKUs, orders, promised dates', with: { path: 'ecommerce/fulfillment/backorders-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'backorders-cleared': 'number', 'pos-created': 'number' },
              artifacts: ['ecommerce/fulfillment/backorders-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'on-time-ship', name: 'On-time ship rate', formula: 'Orders shipped within SLA / total orders', target: '>= 97%', unit: 'percent' },
          { id: 'backorder-clear-time', name: 'Backorder clear time', formula: 'Median days from backorder to shipped', target: '< 7d', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'create-pos', 'clear-backorders']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 700, weeklyDelegations: 6 },
        rationale: 'Every backorder is a promise {businessName} is breaking quietly: a fulfillment coordinator clears them before the review says so.'
      },
      {
        id: 'ecommerce-retention-manager',
        name: 'Renata Repeat',
        title: 'Retention & Lifecycle Manager',
        level: 'lead',
        department: 'marketing',
        reportsTo: 'cmo',
        glyph: 'R',
        accentHue: 320,
        tier: 'economy',
        mission: `Make the second, third and tenth purchase at {businessName} the default â€” measured in repeat revenue.`,
        responsibilities: [
          `Own the lifecycle program for {businessName}: welcome, post-purchase, winback, replenishment.`,
          'Segment customers by cohort and predicted LTV; tailor offers accordingly.',
          'Run the repeat-purchase metric: 60-day and 180-day repeat rates by cohort.',
          'Own email deliverability and list hygiene â€” the asset degrades silently otherwise.',
          'Coordinate winback offers with inventory clearance plans.'
        ],
        skills: [
          {
            id: 'repeat-purchase-program',
            name: 'Repeat Purchase Program',
            purpose: 'Run the monthly repeat-purchase review and ship the next lifecycle experiment.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull 60-day repeat rate for the trailing cohort', with: { metric: 'repeat_rate_60d', windowMs: 2592000000 }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the cohort grid with order counts', with: { path: 'ecommerce/lifecycle/cohorts-{month}.xlsx' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the winback campaign batch', with: { kind: 'email', subject: 'Winback wave {month}', relatedType: 'company', relatedId: '{segment-id}', actor: 'ecommerce-retention-manager' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the program review: repeat rates, experiment results, next wave', with: { path: 'ecommerce/lifecycle/review-{month}.md' }, critical: true },
              { tool: 'send_message', instruction: 'Post the repeat-rate number to the growth channel', with: { to: 'channel:ecommerce', body: 'repeat rate 60d: {rate}' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'repeat-rate-60d': 'number', 'experiments-live': 'number' },
              artifacts: ['ecommerce/lifecycle/review-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'repeat-rate-60d', name: '60-day repeat rate', formula: 'Customers with a second order within 60 days / first-order cohort', target: '>= 20%', unit: 'percent' },
          { id: 'ltv-cac', name: 'LTV to CAC', formula: '12-month LTV / blended CAC', target: '>= 3.0', unit: 'ratio' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-lifecycle-campaigns', 'log-activity']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Acquisition costs only fall if customers come back: a retention manager owns the repeat-purchase engine that makes {businessName}\'s CAC math work.'
      }
    ],
    starterGoals: [
      { id: 'bestseller-never-stocks-out', title: 'Bestsellers never stock out', owner: 'ecommerce-fulfillment-coordinator', successCriteria: 'Top-10 SKUs hold at or above reorder point for 60 consecutive days.', horizon: '60-day' },
      { id: 'repeat-rate-up', title: 'Repeat rate to 20%', owner: 'ecommerce-retention-manager', successCriteria: '60-day repeat rate reaches 20% with the lifecycle program running on cadence.', horizon: '90-day' },
      { id: 'contribution-margin-held', title: 'Contribution margin held', owner: 'ecommerce-growth-manager', successCriteria: 'Every channel holds at or above 25% contribution margin for two consecutive months.', horizon: '60-day' }
    ],
    riskNotes: [
      'Sales-tax nexus: every shipping state is tracked, registered and filed â€” marketplace facilitation does not cover the owned storefront.',
      'PCI-DSS: card data stays inside the processor\'s hosted fields; no card numbers in support tools, ever.',
      'Product safety and labeling: children\'s and textile labeling rules checked per SKU before listing.',
      'Marketplace terms of service: ratings, defect rates and IP complaints monitored â€” one suspension can halve revenue.'
    ],
    keywords: ['ecommerce', 'storefront', 'online', 'brand', 'dtc', 'marketplace', 'sku', 'shoppers']
  },
  {
    id: 'field-services',
    label: 'Field Services',
    description:
      'A field-services business â€” HVAC, plumbing, electrical: trucks, technicians, dispatch boards and warranty paperwork. The schedule density and the first-time-fix rate are the business.',
    spec: {
      industry: 'custom',
      archetypeId: 'field-services',
      businessName: 'Summit Service Pros',
      size: 'small',
      focusAreas: ['field', 'support'],
      salesChannels: ['field', 'phone'],
      region: 'US-Colorado',
      notes: 'A home-services company: dispatch boards, service technicians, warranty claims and maintenance memberships.',
      complianceNotes: 'Every technician carries a current trade license and liability insurance card in the truck binder.'
    },
    recommendedDepartments: [
      { department: 'support', rationale: 'The call center is the front door: emergency triage, booking and follow-up are a support motion.' },
      { department: 'operations', rationale: 'Dispatch, logistics, truck stock and facilities run the field calendar.' },
      { department: 'finance', rationale: 'Job costing, warranty recovery and technician payroll need clean books.' },
      { department: 'revenue', rationale: 'Maintenance memberships and commercial contracts are a recurring revenue motion.' },
      { department: 'it', rationale: 'Dispatch software, in-truck devices and connectivity are the operating backbone.' },
      { department: 'supplychain', rationale: 'Parts availability and vendor lead times decide how fast jobs close.' }
    ],
    customRoles: [
      {
        id: 'field-dispatch-coordinator',
        name: 'Dana Dispatch',
        title: 'Dispatch Coordinator',
        level: 'lead',
        department: 'operations',
        reportsTo: 'logistics-coordinator',
        glyph: 'D',
        accentHue: 45,
        tier: 'economy',
        mission: `Keep {businessName}'s board full and its drive time short â€” every tech, every day.`,
        responsibilities: [
          `Own tomorrow's board for {businessName}: emergencies first, then maintenance routes by geography.`,
          'Track technician status live and re-route on no-shows and overruns.',
          'Keep the promise: confirm every arrival window with the customer before the truck rolls.',
          'Escalate same-day capacity shortfalls to ops before the morning huddle, not after.',
          'Maintain route density: jobs clustered by zone, windshield time under 15% of the day.'
        ],
        skills: [
          {
            id: 'next-day-dispatch-board',
            name: 'Next-Day Dispatch Board',
            purpose: 'Build tomorrow\'s board: emergencies first, clusters second, confirmations third.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the open service requests with priorities and zones', with: { path: 'field/dispatch/requests-{date}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Cluster jobs by zone and compute route times', with: { command: 'dispatch plan --day {next-day} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the technician assignment table', with: { source: '{plan-output}', format: 'json' } },
              { tool: 'proj_task_board', instruction: 'Publish the board as tasks per technician', with: { projectId: '{dispatch-project}' }, critical: true },
              { tool: 'send_message', instruction: 'Send each tech their route for tomorrow', with: { to: '{technicians}', body: 'route for {next-day}: {stops}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the board summary: fills, gaps, unassigned emergencies', with: { path: 'field/dispatch/board-{next-day}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'jobs-assigned': 'number', 'unassigned': 'array' },
              artifacts: ['field/dispatch/board-{next-day}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'schedule-fill', name: 'Schedule fill rate', formula: 'Billable hours scheduled / billable hours available', target: '>= 85%', unit: 'percent' },
          { id: 'windshield-time', name: 'Windshield time', formula: 'Drive time / technician working hours', target: '<= 15%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'build-boards', 'publish-routes']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 900, weeklyDelegations: 12 },
        routine: {
          name: 'Next-day dispatch board',
          trigger: 'daily 16:30',
          skillId: 'next-day-dispatch-board',
          staleData: '18h',
          failureDestination: 'coworker:logistics-coordinator',
          partial: 'node-list'
        },
        rationale: 'Field businesses live and die by the board: a dispatch coordinator who builds tomorrow today is {businessName}\'s highest-leverage seat.'
      },
      {
        id: 'field-service-lead-technician',
        name: 'Lou Fixit',
        title: 'Lead Service Technician',
        level: 'specialist',
        department: 'support',
        reportsTo: 'support-lead',
        glyph: 'L',
        accentHue: 15,
        tier: 'economy',
        mission: `Raise {businessName}'s first-time-fix rate until callback visits are rare enough to measure individually.`,
        responsibilities: [
          'Own the technical escalation line: the jobs other techs cannot close.',
          'Keep the truck-stock standard current so first visits close first visits.',
          'Review every callback with the tech who ran it and fix the root cause.',
          'Maintain the diagnostic playbooks for the top equipment lines.',
          'Verify warranty claim documentation on every applicable job before submission.'
        ],
        skills: [
          {
            id: 'first-time-fix-review',
            name: 'First-Time Fix Review',
            purpose: 'Review the week\'s completed jobs for callbacks and root-cause the misses.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the completed jobs export with parts and outcomes', with: { path: 'field/jobs/completed-{week}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute first-time-fix rate and flag callback jobs', with: { command: 'jobs ftf --week {week} --format json' }, critical: true },
              { tool: 'report_record_kpi', instruction: 'Record the weekly first-time-fix rate', with: { metric: 'first_time_fix_rate', value: '{ftf-rate}', unit: 'percent', label: 'First-time fix' }, critical: true },
              { tool: 'message_task', instruction: 'Ask the owning tech for a two-line root cause per callback', with: { to: '{callback-techs}', task: 'root cause for callback {job-id}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the review: FTF rate, callbacks, root causes, truck-stock changes', with: { path: 'field/jobs/ftf-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'first-time-fix-rate': 'number', 'callbacks': 'array' },
              artifacts: ['field/jobs/ftf-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'first-time-fix', name: 'First-time fix rate', formula: 'Jobs closed on the first visit / completed jobs', target: '>= 78%', unit: 'percent' },
          { id: 'callback-rate', name: 'Callback rate', formula: 'Jobs requiring a return visit within 30 days', target: '<= 5%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'review-jobs', 'record-kpis']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 700, weeklyDelegations: 8 },
        rationale: 'A repeat visit costs double and annoys twice: a lead technician who owns first-time-fix keeps {businessName}\'s calendar profitable.'
      },
      {
        id: 'field-warranty-administrator',
        name: 'Wanda Claims',
        title: 'Warranty Administrator',
        level: 'specialist',
        department: 'finance',
        reportsTo: 'financial-controller',
        glyph: 'W',
        accentHue: 170,
        tier: 'micro',
        mission: `Recover every warranty dollar {businessName} is owed from manufacturers â€” filed right, tracked to payment.`,
        responsibilities: [
          'Own the warranty claim pipeline: documentation, submission, follow-up, payment.',
          'Reject the habit of writing off recoverable work â€” every claim gets filed or a written reason.',
          'Track claim aging by manufacturer and chase at 30, 60 and 90 days.',
          'Reconcile warranty recoveries against job costs monthly.',
          'Feed recurring failure data back to purchasing and the lead technician.'
        ],
        skills: [
          {
            id: 'warranty-claims-recovery',
            name: 'Warranty Claims Recovery',
            purpose: 'Sweep the claim pipeline, chase aged claims and reconcile recoveries to job costs.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the open warranty claims with ages and manufacturers', with: { path: 'field/warranty/claims.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute claim aging by manufacturer', with: { command: 'warranty aging --format json' }, critical: true },
              { tool: 'erp_aging_report', instruction: 'Cross-check recoveries against the receivables aging', with: {}, critical: true },
              { tool: 'send_message', instruction: 'Chase manufacturers on claims aged past 30 days', with: { to: '{manufacturer-contacts}', body: 'status of claim {claim-id}?' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the recovery report: filed, chased, paid, written off with reasons', with: { path: 'field/warranty/recovery-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'claims-open': 'number', 'recovered-micros': 'number' },
              artifacts: ['field/warranty/recovery-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'warranty-recovery-rate', name: 'Warranty recovery rate', formula: 'Recovered warranty dollars / recoverable warranty work', target: '>= 90%', unit: 'percent' },
          { id: 'claim-aging', name: 'Claim aging', formula: 'Median days from claim submission to payment', target: '< 45d', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal', 'financial'] },
          actions: ['read', 'write', 'file-claims', 'chase-recoveries']
        },
        budget: { monthlyMicros: 25000000, dailyActions: 500, weeklyDelegations: 4 },
        rationale: 'Unfiled warranty claims are donated margin: an administrator who recovers them turns paperwork into cash for {businessName}.'
      }
    ],
    starterGoals: [
      { id: 'board-fill-85', title: 'Board fill at 85%', owner: 'field-dispatch-coordinator', successCriteria: 'Schedule fill holds at or above 85% for six consecutive weeks.', horizon: '60-day' },
      { id: 'ftf-78', title: 'First-time fix at 78%', owner: 'field-service-lead-technician', successCriteria: 'First-time-fix rate holds at or above 78% for a full month.', horizon: '60-day' },
      { id: 'warranty-recovery-90', title: 'Warranty recovery at 90%', owner: 'field-warranty-administrator', successCriteria: 'Recovery rate reaches 90% with every claim filed or written off with a reason.', horizon: '90-day' }
    ],
    riskNotes: [
      'Trade licensure: every technician\'s license, EPA certification and insurance certificate tracked with expiry alerts.',
      'Wage-and-hour: travel time, on-call pay and overtime tracked per jurisdiction â€” misclassification is expensive.',
      'Liability coverage: certificate limits match job scope; additional insureds added before commercial work starts.',
      'Warranty and recall notices: manufacturer bulletins tracked so recalled parts are never reinstalled.'
    ],
    keywords: ['field', 'service', 'technicians', 'dispatch', 'trucks', 'hvac', 'plumbing', 'warranty']
  },

  {
    id: 'construction-contractor',
    label: 'Construction Contractor',
    description:
      'A general contractor: bids to win, jobsites to run, subs to coordinate and safety to hold. Backlog, margin at bid and schedule integrity are the whole game.',
    spec: {
      industry: 'manufacturing',
      archetypeId: 'construction-contractor',
      businessName: 'Ironline Construction',
      size: 'mid',
      focusAreas: ['production', 'safety'],
      salesChannels: ['partner', 'referral'],
      region: 'US-Arizona',
      notes: 'A commercial general contractor: bid preparation, jobsite production, subcontractor coordination and an OSHA-clean safety record.',
      complianceNotes: 'Every jobsite holds a current safety plan; OSHA 300 logs are maintained and reviewed monthly.'
    },
    recommendedDepartments: [
      { department: 'manufacturing', rationale: 'The production manager\'s org â€” quality, maintenance and safety â€” runs jobsite execution discipline.' },
      { department: 'revenue', rationale: 'Bids, bid/no-bid decisions and owner relationships are a revenue motion with a margin floor.' },
      { department: 'operations', rationale: 'Site logistics, facilities and vendor management hold the schedule together.' },
      { department: 'supplychain', rationale: 'Long-lead materials, procurement and warehouse planning make or break the schedule.' },
      { department: 'finance', rationale: 'Job costing, progress billing and retainage tracking are controller-grade work.' },
      { department: 'legal', rationale: 'Contracts, sub agreements, liens and insurance certificates need counsel review.' }
    ],
    customRoles: [
      {
        id: 'construction-site-superintendent',
        name: 'Sam Studs',
        title: 'Site Superintendent',
        level: 'lead',
        department: 'manufacturing',
        reportsTo: 'manufacturing-production-manager',
        glyph: 'S',
        accentHue: 25,
        tier: 'frontier',
        mission: `Deliver {businessName}'s jobs on schedule, on quality and with everyone going home safe.`,
        responsibilities: [
          `Own the daily site plan for {businessName}: crews, subs, materials, inspections.`,
          'Run the morning huddle: yesterday\'s completion, today\'s critical path, safety focus.',
          'Keep the two-week look-ahead current and flag slippage the day it appears.',
          'Enforce the site safety plan â€” stop-work authority used without asking twice.',
          'Document daily site conditions with photos and weather notes.'
        ],
        skills: [
          {
            id: 'daily-site-report',
            name: 'Daily Site Report',
            purpose: 'Close every site day with a documented report: progress, crews, safety, weather, risks.',
            steps: [
              { tool: 'read_file', instruction: 'Load the two-week look-ahead schedule', with: { path: 'construction/sites/{site}/lookahead.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Pull today\'s sub and crew attendance log', with: { command: 'site attendance --site {site} --format json' }, critical: true },
              { tool: 'calendar_math', instruction: 'Compute business days to the next milestone', with: { from: 'today', to: '{milestone-date}', business_only: true }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the daily report: progress vs plan, safety observations, risks', with: { path: 'construction/sites/{site}/reports/{date}.md' }, critical: true },
              { tool: 'proj_create_task', instruction: 'Log corrective actions as tasks with owners', with: { projectId: '{site-project}', title: 'Corrective: {issue}', assignee: '{owner}', estimateHours: 4 }, critical: true },
              { tool: 'send_message', instruction: 'Send the report to the project channel', with: { to: 'channel:site-{site}', body: 'daily site report {date} ready' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'progress-pct': 'number', 'safety-observations': 'array', 'risks': 'array' },
              artifacts: ['construction/sites/{site}/reports/{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'schedule-adherence', name: 'Schedule adherence', formula: 'Milestones hit on or before baseline date / total milestones', target: '>= 90%', unit: 'percent' },
          { id: 'safety-observations', name: 'Safety observations logged', formula: 'Documented safety observations per site per week', target: '>= 5', unit: 'count' },
          { id: 'punch-list-aging', name: 'Punch list aging', formula: 'Median days punch items stay open', target: '< 14d', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-sites', 'log-safety', 'stop-work']
        },
        budget: { monthlyMicros: 70000000, dailyActions: 900, weeklyDelegations: 16 },
        routine: {
          name: 'Daily site report',
          trigger: 'daily 17:30',
          skillId: 'daily-site-report',
          staleData: '24h',
          failureDestination: 'coworker:manufacturing-production-manager',
          partial: 'node-list'
        },
        rationale: 'The site is where {businessName} wins or loses: a superintendent who documents every day protects schedule, quality and the safety record.'
      },
      {
        id: 'construction-estimating-manager',
        name: 'Esther Bids',
        title: 'Estimating Manager',
        level: 'lead',
        department: 'revenue',
        reportsTo: 'cro',
        glyph: 'E',
        accentHue: 200,
        tier: 'frontier',
        mission: `Win {businessName} the right work at the right margin â€” no bids below the floor, ever.`,
        responsibilities: [
          `Own the bid pipeline for {businessName}: takeoff, pricing, sub quotes, submission.`,
          'Run bid/no-bid reviews with margin floors before any estimate effort starts.',
          'Maintain the unit-price database and flag drift between estimates and actuals.',
          'Close the loop: every awarded bid is reconciled against job-cost actuals.',
          'Keep sub quote coverage complete â€” no uncovered trades at submission.'
        ],
        skills: [
          {
            id: 'bid-decision-review',
            name: 'Bid Decision Review',
            purpose: 'Run the weekly bid pipeline review and decide what {businessName} pursues.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the opportunity list with scope and budgets', with: { path: 'construction/bids/pipeline.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Score each opportunity: margin floor, risk flags, coverage', with: { command: 'bids score --pipeline pipeline.xlsx --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the scorecard table', with: { source: '{score-output}', format: 'json' } },
              { tool: 'crm_log_activity', instruction: 'Log the pursuit decision on each opportunity', with: { kind: 'meeting', subject: 'Bid decision review', relatedType: 'deal', relatedId: '{deal-id}', actor: 'construction-estimating-manager', durationMinutes: 45 }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the decisions: pursue, decline, and why', with: { path: 'construction/bids/decisions-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'pursued': 'array', 'declined': 'array', 'avg-margin-floor': 'number' },
              artifacts: ['construction/bids/decisions-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'win-rate', name: 'Bid win rate', formula: 'Awards / bids submitted', target: '>= 25%', unit: 'percent' },
          { id: 'estimate-accuracy', name: 'Estimate accuracy', formula: '1 âˆ’ |actual cost âˆ’ estimate| / estimate', target: '>= 90%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'run-bid-reviews', 'log-activity']
        },
        budget: { monthlyMicros: 55000000, dailyActions: 700, weeklyDelegations: 10 },
        rationale: 'Margin is decided at the bid table, not the jobsite: an estimating manager keeps {businessName} from winning work it will regret.'
      },
      {
        id: 'construction-subcontractor-coordinator',
        name: 'Cody Subs',
        title: 'Subcontractor Coordinator',
        level: 'specialist',
        department: 'operations',
        reportsTo: 'procurement-lead',
        glyph: 'C',
        accentHue: 130,
        tier: 'economy',
        mission: `Keep {businessName}'s subs qualified, contracted, scheduled and paid on terms.`,
        responsibilities: [
          'Maintain the qualified-sub list: licenses, insurance certificates, safety history.',
          'Route every sub agreement through review before the sub steps on site.',
          'Track sub progress against the look-ahead and flag slippage the same day.',
          'Reconcile sub payment applications with completed work before approval.',
          'Chase expiring insurance certificates 30 days out â€” no lapse, no exceptions.'
        ],
        skills: [
          {
            id: 'sub-insurance-sweep',
            name: 'Sub Insurance & License Sweep',
            purpose: 'Sweep every active sub for expiring insurance and licenses before they lapse.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the active subcontractor list with certificate dates', with: { path: 'construction/subs/active.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Flag every certificate or license expiring within 30 days', with: { command: 'subs compliance --within 30d --format json' }, critical: true },
              { tool: 'contract_expiring', instruction: 'Check active sub agreements expiring soon', with: { withinDays: 60 }, critical: true },
              { tool: 'send_message', instruction: 'Notify each sub with an expiring certificate', with: { to: '{sub-contacts}', body: 'certificate {cert} expires {date} â€” renewal needed to stay on site' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the sweep report: compliant, expiring, lapsed with site bans', with: { path: 'construction/subs/compliance-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'expiring': 'array', 'lapsed': 'array' },
              artifacts: ['construction/subs/compliance-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'sub-compliance-rate', name: 'Sub compliance rate', formula: 'Active subs with current insurance and licenses', target: '100%', unit: 'percent' },
          { id: 'sub-schedule-slippage', name: 'Sub schedule slippage', formula: 'Sub tasks completed late / total sub tasks', target: '<= 10%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'track-compliance', 'notify-subs']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Subs are {businessName}\'s capacity and its risk: a coordinator keeps every license, certificate and schedule honest.'
      }
    ],
    starterGoals: [
      { id: 'zero-recordables', title: 'Zero OSHA recordables', owner: 'manufacturing-safety-officer', successCriteria: 'All sites run a full quarter with zero OSHA recordables and documented weekly safety observations.', horizon: '90-day' },
      { id: 'margin-at-bid', title: 'Estimate-to-actual within 10%', owner: 'construction-estimating-manager', successCriteria: 'Every job closing in the quarter lands within 10% of its bid cost model.', horizon: '90-day' },
      { id: 'look-ahead-discipline', title: 'Two-week look-ahead discipline', owner: 'construction-site-superintendent', successCriteria: 'Every active site publishes a current two-week look-ahead every Friday for a full month.', horizon: '30-day' }
    ],
    riskNotes: [
      'OSHA: written safety plans, toolbox talks documented, and 300 logs maintained and reviewed monthly.',
      'Contractor licensure and bonding limits verified per state before bid submission.',
      'Subcontractor insurance certificates and lien waivers collected before payment â€” every time.',
      'Retainage and release-of-lien tracking per contract terms; unclaimed retainage reconciled quarterly.'
    ],
    keywords: ['construction', 'contractor', 'jobsites', 'bids', 'subcontractors', 'builders', 'safety']
  },
  {
    id: 'fitness-studio',
    label: 'Fitness Studio',
    description:
      'A boutique fitness studio â€” memberships, classes and coaches: attendance to hold, memberships to save and certifications that cannot lapse. Community is the moat; utilization is the math.',
    spec: {
      industry: 'hospitality',
      archetypeId: 'fitness-studio',
      businessName: 'Iron Orchid Strength Club',
      size: 'small',
      focusAreas: ['guests', 'retention'],
      salesChannels: ['in-person', 'online'],
      region: 'US-California',
      notes: 'A boutique strength studio: class attendance, membership retention, coach certifications and a member community that shows up.'
    },
    recommendedDepartments: [
      { department: 'hospitality', rationale: 'The general manager\'s org runs the front desk, member experience and the class floor.' },
      { department: 'marketing', rationale: 'Class launches, referral challenges and local presence fill the intro pipeline.' },
      { department: 'revenue', rationale: 'Memberships, renewals and saves are a revenue motion measured in MRR and churn.' },
      { department: 'people', rationale: 'Coach hiring, certification tracking and shift scheduling are a real people operation.' },
      { department: 'support', rationale: 'Member questions, holds and cancellations are handled fast or they churn silently.' },
      { department: 'finance', rationale: 'Recurring billing, trainer pay and per-class economics need clean books.' }
    ],
    customRoles: [
      {
        id: 'fitness-head-coach',
        name: 'Hanna Lifts',
        title: 'Head Coach',
        level: 'lead',
        department: 'hospitality',
        reportsTo: 'hospitality-general-manager',
        glyph: 'H',
        accentHue: 8,
        tier: 'frontier',
        mission: `Make {businessName}'s classes the best hour of every member's day â€” coached to standard, every session.`,
        responsibilities: [
          `Own the coaching standard at {businessName}: programming, cueing, class energy.`,
          'Program the class calendar in four-week blocks with progression built in.',
          'Certify every coach on the standard before they coach alone.',
          'Track attendance by class and time slot; cut or rework the dead ones.',
          'Coach the coaches: one observed class and one written debrief per coach per month.'
        ],
        skills: [
          {
            id: 'attendance-and-programming-review',
            name: 'Attendance & Programming Review',
            purpose: 'Review attendance by slot, cut the dead ones and program the next block.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the attendance export by class and time slot', with: { path: 'fitness/attendance/{month}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute utilization and trend by slot', with: { command: 'attendance utilization --month {month} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the slot utilization table', with: { source: '{utilization-output}', format: 'json' } },
              { tool: 'report_record_kpi', instruction: 'Record average class utilization for the month', with: { metric: 'class_utilization', value: '{utilization}', unit: 'percent', label: 'Class utilization' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the next block program with slot decisions', with: { path: 'fitness/programming/block-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'utilization': 'number', 'slots-cut': 'array' },
              artifacts: ['fitness/programming/block-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'class-utilization', name: 'Class utilization', formula: 'Attendees / class capacity', target: '>= 70%', unit: 'percent' },
          { id: 'coach-cert-currency', name: 'Coach certification currency', formula: 'Coaches with current certifications', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'program-classes', 'record-kpis']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 600, weeklyDelegations: 10 },
        routine: {
          name: 'Attendance and programming review',
          trigger: 'last Fri 09:00',
          skillId: 'attendance-and-programming-review',
          staleData: '72h',
          failureDestination: 'coworker:hospitality-general-manager',
          partial: 'percentage'
        },
        rationale: 'Classes are the product {businessName} sells: a head coach who programs to attendance data keeps the schedule full and the standard high.'
      },
      {
        id: 'fitness-memberships-manager',
        name: 'Mia Renew',
        title: 'Memberships Manager',
        level: 'lead',
        department: 'revenue',
        reportsTo: 'account-manager',
        glyph: 'M',
        accentHue: 335,
        tier: 'economy',
        mission: `Grow {businessName}'s membership base and save the members it already has â€” MRR up, churn down.`,
        responsibilities: [
          `Own membership MRR and churn for {businessName}: signups, renewals, saves.`,
          'Run the save desk: every cancellation request gets a real retention offer.',
          'Track the intro funnel: trial class to membership conversion.',
          'Run the referral challenge quarterly and pay out on time.',
          'Reconcile billing failures weekly â€” expired cards are silent churn.'
        ],
        skills: [
          {
            id: 'churn-save-review',
            name: 'Churn & Save Review',
            purpose: 'Work the at-risk list: failed payments, cancellation requests and 30-day idle members.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull monthly churn for the trailing quarter', with: { metric: 'membership_churn_rate', windowMs: 7776000000 }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the at-risk member list with reasons', with: { path: 'fitness/membership/at-risk.xlsx' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log each save attempt and its outcome', with: { kind: 'call', subject: 'Membership save attempt', relatedType: 'contact', relatedId: '{member-id}', actor: 'fitness-memberships-manager', durationMinutes: 8 }, critical: true },
              { tool: 'message_task', instruction: 'Ask the head coach to personally reach the high-value at-risk members', with: { to: 'fitness-head-coach', task: 'personal save outreach for {member-list}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the save report: saved, lost, reasons, offer performance', with: { path: 'fitness/membership/save-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'churn-rate': 'number', 'saved': 'number', 'lost': 'array' },
              artifacts: ['fitness/membership/save-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'membership-churn', name: 'Monthly churn', formula: 'Members lost / members at start of month', target: '<= 4%', unit: 'percent' },
          { id: 'save-rate', name: 'Save rate', formula: 'Cancellation requests retained after save offer', target: '>= 30%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'run-save-desk', 'log-activity']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'A studio with leaking memberships needs new ones it does not need: a memberships manager plugs the hole before buying a bigger bucket for {businessName}.'
      },
      {
        id: 'fitness-community-coordinator',
        name: 'Cali Connects',
        title: 'Member Community Coordinator',
        level: 'specialist',
        department: 'hospitality',
        reportsTo: 'hospitality-front-office-lead',
        glyph: 'C',
        accentHue: 300,
        tier: 'micro',
        mission: `Make {businessName} a place members belong to â€” on the floor, online and at every event.`,
        responsibilities: [
          'Run the member milestones: first class, 50th class, one-year anniversaries.',
          'Own the community calendar: socials, challenges, workshops, charity lifts.',
          'Keep the member channel alive: intros, wins, and answers within the day.',
          'Own the new-member welcome flow through their first four weeks.',
          'Turn member wins into marketing content the studio is proud to post.'
        ],
        skills: [
          {
            id: 'member-milestone-sweep',
            name: 'Member Milestone Sweep',
            purpose: 'Find this week\'s milestones and make each one acknowledged within the week.',
            steps: [
              { tool: 'exec_command', instruction: 'List members hitting milestones this week', with: { command: 'members milestones --week {week} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the milestone table', with: { source: '{milestones-output}', format: 'json' } },
              { tool: 'send_message', instruction: 'Post the milestone shout-outs to the member channel', with: { to: 'channel:members', body: 'this week\'s milestones: {names}' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the outreach on each milestone member', with: { kind: 'note', subject: 'Milestone acknowledged', relatedType: 'contact', relatedId: '{member-id}', actor: 'fitness-community-coordinator' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the week\'s community recap with photos noted', with: { path: 'fitness/community/week-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'milestones': 'array', 'new-members-welcomed': 'number' },
              artifacts: ['fitness/community/week-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'new-member-4wk', name: 'New-member 4-week retention', formula: 'New members active after four weeks', target: '>= 80%', unit: 'percent' },
          { id: 'community-engagement', name: 'Community engagement', formula: 'Members active in community events per quarter', target: '>= 40%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'run-community', 'log-activity']
        },
        budget: { monthlyMicros: 25000000, dailyActions: 500, weeklyDelegations: 5 },
        rationale: 'People cancel gyms, not communities: a community coordinator makes leaving {businessName} feel like losing something.'
      }
    ],
    starterGoals: [
      { id: 'utilization-70', title: 'Classes at 70% utilization', owner: 'fitness-head-coach', successCriteria: 'Average class utilization holds at or above 70% with the bottom slots reworked or cut.', horizon: '60-day' },
      { id: 'churn-under-4', title: 'Churn under 4%', owner: 'fitness-memberships-manager', successCriteria: 'Monthly membership churn holds at or below 4% for two consecutive months.', horizon: '60-day' },
      { id: 'certs-current', title: 'Certifications always current', owner: 'fitness-head-coach', successCriteria: 'Every coach\'s certifications are tracked with 60-day expiry alerts and zero lapses for a quarter.', horizon: '90-day' }
    ],
    riskNotes: [
      'Waiver enforceability: signed liability waivers on file for every member before their first class, version-controlled.',
      'Certification expirations: coaching and CPR/AED certifications tracked with alerts â€” an expired cert is an insurance problem.',
      'Recurring-billing disclosure: cancellation and hold terms stated at signup and honored exactly.',
      'Music licensing for public playback covered; member photos used only with signed consent.'
    ],
    keywords: ['fitness', 'gym', 'studio', 'memberships', 'classes', 'coaches', 'members']
  },
  {
    id: 'consulting-boutique',
    label: 'Consulting Boutique',
    description:
      'A boutique consulting firm: engagements sold by reputation, delivered by seniors and staffed to a margin. Utilization, scope discipline and knowledge reuse decide whether the practice compounds.',
    spec: {
      industry: 'agency',
      archetypeId: 'consulting-boutique',
      businessName: 'Meridian Advisory Partners',
      size: 'small',
      focusAreas: ['clients', 'growth'],
      salesChannels: ['referral', 'partner'],
      region: 'US-Illinois',
      notes: 'A boutique strategy and operations consultancy: engagement letters, utilization tracking, deliverable quality and a partner referral engine.',
      complianceNotes: 'Engagement letters with scope and liability caps are signed before any work starts.'
    },
    recommendedDepartments: [
      { department: 'agency', rationale: 'The account director\'s org runs client engagements, staffing and delivery â€” the consulting engine room.' },
      { department: 'revenue', rationale: 'Pipeline, proposals and pricing are a revenue motion owned by partners, not an afterthought.' },
      { department: 'strategy', rationale: 'The strategy bench produces the frameworks and market research that win the work.' },
      { department: 'operations', rationale: 'Engagement logistics, vendor tooling and facilities need an operations spine.' },
      { department: 'people', rationale: 'Consultants are the product: hiring, development and utilization are people work.' },
      { department: 'finance', rationale: 'Utilization, realization and project margins are the practice\'s real P&L.' }
    ],
    customRoles: [
      {
        id: 'consulting-engagement-manager',
        name: 'Engage Ella',
        title: 'Engagement Manager',
        level: 'lead',
        department: 'agency',
        reportsTo: 'agency-account-director',
        glyph: 'E',
        accentHue: 210,
        tier: 'frontier',
        mission: `Deliver {businessName}'s engagements on scope, on margin and on time â€” with the client saying so in writing.`,
        responsibilities: [
          `Own engagement delivery for {businessName}: scope, schedule, staffing, quality.`,
          'Hold the scope line: every change goes through a written change order.',
          'Run the weekly client status with risks named and decisions requested.',
          'Track utilization and burn against the engagement budget every week.',
          'Close every engagement with a written outcome summary and a reference ask.'
        ],
        skills: [
          {
            id: 'engagement-health-review',
            name: 'Engagement Health Review',
            purpose: 'Review every active engagement for margin, scope drift and client risk.',
            steps: [
              { tool: 'proj_status', instruction: 'Pull delivery status for the engagement', with: { projectId: '{engagement-project}' }, critical: true },
              { tool: 'proj_timesheet_log', instruction: 'Log the week\'s billable hours against the engagement', with: { projectId: '{engagement-project}', personId: '{consultant-id}', day: '{week-day}', hours: '{hours}', billable: true, note: 'delivery work' }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the engagement budget with burn to date', with: { path: 'consulting/engagements/{client}-budget.xlsx' }, critical: true },
              { tool: 'message_task', instruction: 'Flag scope drift to the account director with a change-order draft', with: { to: 'agency-account-director', task: 'change order for {engagement} drift' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the weekly engagement health memo', with: { path: 'consulting/engagements/{client}-health-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'burn-pct': 'number', 'scope-drift-items': 'array' },
              artifacts: ['consulting/engagements/{client}-health-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'engagement-margin', name: 'Engagement margin', formula: '(Billed âˆ’ delivery cost) / billed per engagement', target: '>= 45%', unit: 'percent' },
          { id: 'scope-change-coverage', name: 'Scope change coverage', formula: 'Scope changes covered by signed change orders', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'run-engagements', 'log-timesheets', 'flag-drift']
        },
        budget: { monthlyMicros: 60000000, dailyActions: 700, weeklyDelegations: 12 },
        routine: {
          name: 'Engagement health review',
          trigger: 'Fri 10:00',
          skillId: 'engagement-health-review',
          staleData: '72h',
          failureDestination: 'coworker:agency-account-director',
          partial: 'node-list'
        },
        rationale: 'Boutique consulting dies by scope creep and silent overruns: an engagement manager holds the line {businessName} sold.'
      },
      {
        id: 'consulting-practice-lead',
        name: 'Praxis Pilar',
        title: 'Practice Lead',
        level: 'lead',
        department: 'agency',
        reportsTo: 'agency-account-director',
        glyph: 'P',
        accentHue: 260,
        tier: 'frontier',
        mission: `Build {businessName}'s practice into an asset: frameworks, assets and seniors that get better every engagement.`,
        responsibilities: [
          `Own the methodology library {businessName} delivers from: frameworks, templates, benchmarks.`,
          'Run the proposal factory: every proposal built from the library, never from scratch.',
          'Staff engagements from a skills matrix, not from whoever is free.',
          'Hold the quality bar: every deliverable reviewed against the practice standard.',
          'Convert every engagement\'s learning into a library update within two weeks.'
        ],
        skills: [
          {
            id: 'proposal-assembly',
            name: 'Proposal Assembly',
            purpose: 'Assemble a proposal from the library with scope, staffing and pricing in one pass.',
            steps: [
              { tool: 'read_file', instruction: 'Load the proposal template and pricing bands', with: { path: 'consulting/library/proposal-template.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Pull the closest prior engagement for reuse', with: { command: 'library closest --engagement {engagement-type} --format json' }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the staffing rate card and skills matrix', with: { path: 'consulting/library/ratecard.xlsx' }, critical: true },
              { tool: 'crm_create_deal', instruction: 'Create the pipeline record for the proposal', with: { title: '{client} â€” {engagement-type}', companyId: '{company-id}', amountCents: '{fee-cents}', expectedCloseAt: '{close-date}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the proposal draft with scope, staffing, price and assumptions', with: { path: 'consulting/proposals/{client}-draft.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'proposal-draft': 'string', 'fee-cents': 'number' },
              artifacts: ['consulting/proposals/{client}-draft.md'],
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'proposal-win-rate', name: 'Proposal win rate', formula: 'Proposals won / proposals submitted', target: '>= 40%', unit: 'percent' },
          { id: 'library-reuse', name: 'Library reuse', formula: 'Proposals assembled â‰¥80% from library assets', target: '>= 80%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'create-deals', 'run-proposals']
        },
        budget: { monthlyMicros: 50000000, dailyActions: 600, weeklyDelegations: 10 },
        rationale: 'A practice that reinvents every engagement sells hours it could sell twice: the practice lead turns {businessName}\'s work into a library.'
      },
      {
        id: 'consulting-business-development-manager',
        name: 'Dev Deal',
        title: 'Business Development Manager',
        level: 'specialist',
        department: 'revenue',
        reportsTo: 'vp-sales',
        glyph: 'D',
        accentHue: 180,
        tier: 'economy',
        mission: `Keep {businessName}'s pipeline two engagements deep â€” sourced, qualified and moving.`,
        responsibilities: [
          `Own the pipeline for {businessName}: referrals, partners, outbound, events.`,
          'Qualify every lead against the ideal-engagement profile before partner time is spent.',
          'Maintain the partner referral network with quarterly touchpoints.',
          'Track win/loss reasons and feed them back to the practice lead.',
          'Keep the CRM honest: every opportunity has a next step and a date.'
        ],
        skills: [
          {
            id: 'pipeline-scrub',
            name: 'Pipeline Scrub',
            purpose: 'Scrub the pipeline weekly: stale deals, missing next steps, at-risk closes.',
            steps: [
              { tool: 'crm_forecast', instruction: 'Pull the weighted pipeline forecast', with: {}, critical: true },
              { tool: 'crm_search', instruction: 'Find every opportunity without a logged touch in 21 days', with: { q: 'stale' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the scrub dispositions', with: { kind: 'note', subject: 'Pipeline scrub {week}', relatedType: 'company', relatedId: '{company-id}', actor: 'consulting-business-development-manager' }, critical: true },
              { tool: 'message_task', instruction: 'Ask the owning partner to re-engage or park each stale deal', with: { to: '{owning-partners}', task: 're-engage or park {deal-list}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the scrub memo: forecast, stale, actions', with: { path: 'consulting/pipeline/scrub-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'weighted-pipeline': 'number', 'stale-deals': 'array' },
              artifacts: ['consulting/pipeline/scrub-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'pipeline-coverage', name: 'Pipeline coverage', formula: 'Weighted pipeline / next-quarter revenue target', target: '>= 3.0', unit: 'ratio' },
          { id: 'stale-deal-rate', name: 'Stale deal rate', formula: 'Deals with no touch in 21 days / open deals', target: '<= 10%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-pipeline-scrubs', 'log-activity']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Boutiques that only sell when partners are free whipsaw their staffing: a BD seat keeps {businessName}\'s pipeline two deep.'
      }
    ],
    starterGoals: [
      { id: 'utilization-70', title: 'Billable utilization at 70%', owner: 'consulting-engagement-manager', successCriteria: 'Team billable utilization holds at or above 70% for a quarter with margins by engagement reported weekly.', horizon: '90-day' },
      { id: 'pipeline-3x', title: 'Pipeline at 3x', owner: 'consulting-business-development-manager', successCriteria: 'Weighted pipeline reaches 3x next-quarter revenue target and stays there for a month.', horizon: '60-day' },
      { id: 'library-live', title: 'Library live', owner: 'consulting-practice-lead', successCriteria: 'The methodology library covers the top three engagement types and every new proposal starts from it.', horizon: '90-day' }
    ],
    riskNotes: [
      'Engagement letters: scope, fees, IP ownership and liability caps signed before work starts â€” every time.',
      'Client confidentiality: deliverables and data stay inside the engagement workspace; NDAs honored on both sides.',
      'Independent-contractor classification reviewed per jurisdiction for associate consultants.',
      'Professional liability coverage limits match engagement scope and are reviewed annually.'
    ],
    keywords: ['consulting', 'advisory', 'engagements', 'clients', 'utilization', 'boutique', 'partners']
  },
  {
    id: 'nonprofit-community',
    label: 'Nonprofit / Community Organization',
    description:
      'A community nonprofit: programs to run, donors to steward, grants to win and volunteers to coordinate. Mission first â€” but the books still have to balance.',
    spec: {
      industry: 'nonprofit',
      archetypeId: 'nonprofit-community',
      businessName: 'Riverbend Community Alliance',
      size: 'small',
      focusAreas: ['donors', 'retention'],
      salesChannels: ['referral', 'online'],
      region: 'US-Missouri',
      notes: 'A community nonprofit: food security programs, donor stewardship, grant writing and a volunteer corps that shows up weekly.',
      complianceNotes: 'Donor restricted funds are tracked to purpose and reported on the annual Form 990.'
    },
    recommendedDepartments: [
      { department: 'nonprofit', rationale: 'The executive director\'s org runs programs, development and volunteers â€” the mission itself.' },
      { department: 'marketing', rationale: 'Donor communications, impact stories and community presence drive every campaign.' },
      { department: 'finance', rationale: 'Fund accounting, grant reporting and restricted-fund tracking need real books.' },
      { department: 'people', rationale: 'Small staff, big volunteer corps: screening, scheduling and appreciation are people work.' },
      { department: 'operations', rationale: 'Facilities, food logistics and vendor management keep programs running.' },
      { department: 'support', rationale: 'Donor questions and program intake need fast, warm answers.' }
    ],
    customRoles: [
      {
        id: 'nonprofit-grant-writer',
        name: 'Grant Greta',
        title: 'Grant Writer',
        level: 'lead',
        department: 'nonprofit',
        reportsTo: 'nonprofit-development-lead',
        glyph: 'G',
        accentHue: 150,
        tier: 'economy',
        mission: `Fund {businessName}'s programs with grants won on evidence â€” tracked to every restriction.`,
        responsibilities: [
          `Own the grant calendar for {businessName}: opportunities, deadlines, submissions, reports.`,
          'Write every application against the funder\'s stated priorities with program data.',
          'Track every awarded grant\'s restrictions and reporting deadlines.',
          'Keep the program-outcome data pack current so applications cite fresh numbers.',
          'Maintain the boilerplate library: mission, history, budgets, board list, IRS letters.'
        ],
        skills: [
          {
            id: 'grant-calendar-sweep',
            name: 'Grant Calendar Sweep',
            purpose: 'Sweep the grant calendar: deadlines inside 60 days get a decision and an owner.',
            steps: [
              { tool: 'read_file', instruction: 'Load the grant calendar with deadlines and status', with: { path: 'nonprofit/grants/calendar.md' }, critical: true },
              { tool: 'calendar_math', instruction: 'Compute days remaining for every open opportunity inside 60 days', with: { from: 'today', add_days: 60, business_only: false }, critical: true },
              { tool: 'exec_command', instruction: 'Match each deadline to required attachments and their freshness', with: { command: 'grants readiness --within 60d --format json' }, critical: true },
              { tool: 'message_task', instruction: 'Ask program leads for missing outcome data', with: { to: '{program-leads}', task: 'refresh outcome data for {grant}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the sweep memo: go/no-go per deadline with owners', with: { path: 'nonprofit/grants/sweep-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'deadlines-inside-60d': 'array', 'missing-data': 'array' },
              artifacts: ['nonprofit/grants/sweep-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'grant-win-rate', name: 'Grant win rate', formula: 'Grants awarded / grants submitted', target: '>= 35%', unit: 'percent' },
          { id: 'report-ontime', name: 'Grant reports on time', formula: 'Funder reports filed by deadline', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-grant-calendar', 'track-restrictions']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 600, weeklyDelegations: 8 },
        routine: {
          name: 'Grant calendar sweep',
          trigger: 'Mon 09:00',
          skillId: 'grant-calendar-sweep',
          staleData: '72h',
          failureDestination: 'coworker:nonprofit-development-lead',
          partial: 'node-list'
        },
        rationale: 'Grants fund the mission but punish missed deadlines: a grant writer keeps {businessName}\'s calendar and evidence pack ready.'
      },
      {
        id: 'nonprofit-major-gifts-officer',
        name: 'Major Meg',
        title: 'Major Gifts Officer',
        level: 'lead',
        department: 'nonprofit',
        reportsTo: 'nonprofit-development-lead',
        glyph: 'M',
        accentHue: 95,
        tier: 'frontier',
        mission: `Steward {businessName}'s major donors like the partners they are â€” known, thanked, growing.`,
        responsibilities: [
          `Own the major-donor portfolio for {businessName}: discovery, cultivation, ask, stewardship.`,
          'Keep every portfolio donor\'s next touchpoint scheduled â€” silence is attrition.',
          'Write the impact story behind every ask with program data, not adjectives.',
          'Track moves-management stages honestly; a stalled donor gets a plan, not hope.',
          'Thank within 48 hours of every gift, every time.'
        ],
        skills: [
          {
            id: 'donor-portfolio-review',
            name: 'Donor Portfolio Review',
            purpose: 'Review the major-donor portfolio: stalled relationships get a plan, gifts get thanks.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the portfolio with capacities, stages and last touches', with: { path: 'nonprofit/major/portfolio.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Flag donors with no touch in 45 days', with: { command: 'donors stale --days 45 --format json' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log each touch made during the review week', with: { kind: 'meeting', subject: 'Donor touchpoint', relatedType: 'contact', relatedId: '{donor-id}', actor: 'nonprofit-major-gifts-officer', durationMinutes: 45 }, critical: true },
              { tool: 'erp_create_invoice', instruction: 'Send the gift acknowledgment letter record for new pledges', with: { customerName: '{donor}', lines: '{pledge-line}', dueAt: '{pledge-date}', notes: 'Thank-you and acknowledgment for gift {gift-id}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the portfolio memo: asks planned, stewardship actions, risks', with: { path: 'nonprofit/major/review-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'stalled-donors': 'array', 'asks-planned': 'number' },
              artifacts: ['nonprofit/major/review-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'major-gift-revenue', name: 'Major gift revenue', formula: 'Major-gift dollars closed per quarter', target: '>= plan', unit: 'micros' },
          { id: 'donor-retention', name: 'Donor retention', formula: 'Donors giving again within 12 months', target: '>= 60%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'steward-donors', 'log-activity']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Major gifts are relationships with deadlines: an officer who works the portfolio weekly is {businessName}\'s most leveraged fundraising seat.'
      },
      {
        id: 'nonprofit-outreach-coordinator',
        name: 'Ora Outreach',
        title: 'Community Outreach Coordinator',
        level: 'specialist',
        department: 'marketing',
        reportsTo: 'cmo',
        glyph: 'O',
        accentHue: 40,
        tier: 'micro',
        mission: `Tell {businessName}'s story to the community it serves â€” and bring the community in.`,
        responsibilities: [
          'Run the community calendar: food drives, volunteer days, partner events.',
          'Own the monthly impact story with program data and a named beneficiary voice.',
          'Keep the local media and partner list warm with fresh stories.',
          'Convert community interest into volunteer signups and donations.',
          'Track what actually recruits: source every new volunteer and donor.'
        ],
        skills: [
          {
            id: 'impact-story-cycle',
            name: 'Impact Story Cycle',
            purpose: 'Produce the month\'s impact story with data, a face and a call to action.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the program outcome data for the month', with: { path: 'nonprofit/outcomes/{month}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute the headline outcome numbers', with: { command: 'outcomes summarize --month {month} --format json' }, critical: true },
              { tool: 'write_markdown', instruction: 'Draft the impact story with a named voice and the numbers', with: { path: 'nonprofit/stories/{month}.md' }, critical: true },
              { tool: 'send_message', instruction: 'Distribute the story to partners and local media', with: { to: '{media-list}', body: '{businessName} impact story for {month}' }, critical: true },
              { tool: 'report_record_kpi', instruction: 'Record volunteer signups and donations attributed to the story', with: { metric: 'story_attributed_signups', value: '{signups}', unit: 'count', label: 'Story-attributed signups' } }
            ],
            acceptance: {
              requiredOutput: { 'story-published': 'string', 'attributed-signups': 'number' },
              artifacts: ['nonprofit/stories/{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'volunteer-signups', name: 'Volunteer signups', formula: 'New volunteer signups per month', target: '>= 20', unit: 'count' },
          { id: 'story-engagement', name: 'Story engagement', formula: 'Community interactions per published story', target: '>= 100', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'public'], write: ['public'] },
          actions: ['read', 'write', 'publish-stories', 'record-kpis']
        },
        budget: { monthlyMicros: 25000000, dailyActions: 500, weeklyDelegations: 6 },
        rationale: 'A nonprofit\'s story is its fundraising funnel: an outreach coordinator keeps {businessName} visible to the community that funds it.'
      }
    ],
    starterGoals: [
      { id: 'grants-ontime', title: 'Every grant report on time', owner: 'nonprofit-grant-writer', successCriteria: 'All funder reports and compliance filings land by deadline for two consecutive quarters.', horizon: '90-day' },
      { id: 'donor-retention-60', title: 'Donor retention at 60%', owner: 'nonprofit-major-gifts-officer', successCriteria: 'Twelve-month donor retention reaches 60% with every gift thanked within 48 hours.', horizon: '120-day' },
      { id: 'volunteer-bench', title: 'A deep volunteer bench', owner: 'nonprofit-volunteer-coordinator', successCriteria: 'Every weekly program shift has a named coordinator plus two trained backups.', horizon: '60-day' }
    ],
    riskNotes: [
      'Charitable-solicitation registration current in every soliciting state; disclosure language on all materials.',
      'Restricted funds tracked to purpose, never borrowed for general operations, and reported per donor intent.',
      'Form 990 prepared on schedule with functional expense allocation documented.',
      'Volunteer screening and youth-safeguarding policies followed for any program serving minors.'
    ],
    keywords: ['nonprofit', 'donors', 'fundraising', 'grants', 'volunteers', 'community', 'mission']
  },
  {
    id: 'real-estate-brokerage',
    label: 'Real-Estate Brokerage',
    description:
      'A residential real-estate brokerage: listings to win, transactions to close and agents to develop. Compliance paperwork and lead-response speed are the twin disciplines.',
    spec: {
      industry: 'realestate',
      archetypeId: 'real-estate-brokerage',
      businessName: 'Keystone & Co. Realty',
      size: 'small',
      focusAreas: ['listings', 'growth'],
      salesChannels: ['referral', 'online'],
      region: 'US-Georgia',
      notes: 'A residential brokerage: listing presentations, buyer representation, transaction compliance and an agent development ladder.'
    },
    recommendedDepartments: [
      { department: 'realestate', rationale: 'The broker of record\'s org runs listings, leases, property management and transactions â€” the licensed core.' },
      { department: 'marketing', rationale: 'Listing marketing, agent personal brands and lead generation feed every pipeline.' },
      { department: 'revenue', rationale: 'Lead response, buyer conversion and agent production coaching are a revenue motion.' },
      { department: 'operations', rationale: 'Transaction files, compliance checklists and office logistics need an ops spine.' },
      { department: 'finance', rationale: 'Commission plans, agent splits and brokerage P&L need clean books.' },
      { department: 'support', rationale: 'Client questions between contract and close are answered fast or the deal wobbles.' }
    ],
    customRoles: [
      {
        id: 'realestate-listing-specialist',
        name: 'Lisa Lists',
        title: 'Listing Specialist',
        level: 'lead',
        department: 'realestate',
        reportsTo: 'realestate-broker-of-record',
        glyph: 'L',
        accentHue: 120,
        tier: 'frontier',
        mission: `Win {businessName} the listings that sell â€” priced on evidence, marketed on plan.`,
        responsibilities: [
          `Own the listing presentation for {businessName}: pricing analysis, marketing plan, net sheet.`,
          'Price every listing on comparable evidence with a written pricing narrative.',
          'Launch every listing with its full media kit on day one, no exceptions.',
          'Run the weekly listing performance review: showings, saves, price-adjustment triggers.',
          'Track listing-to-close conversion by source and coach the bottom quartile.'
        ],
        skills: [
          {
            id: 'listing-launch',
            name: 'Listing Launch',
            purpose: 'Take a signed listing to fully launched: media kit, channels, review cadence.',
            steps: [
              { tool: 'crm_upsert_contact', instruction: 'Record the seller contact', with: { name: '{seller-name}', email: '{seller-email}', title: 'Seller â€” {address}' }, critical: true },
              { tool: 'crm_create_deal', instruction: 'Create the listing pipeline record with expected close', with: { title: 'Listing â€” {address}', companyId: '{company-id}', amountCents: '{expected-commission-cents}', expectedCloseAt: '{expected-close}' }, critical: true },
              { tool: 'exec_command', instruction: 'Generate the pricing analysis from comparables', with: { command: 'pricing comps --address {address} --format json' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the marketing plan with channels, budget and review dates', with: { path: 'realestate/listings/{address}-plan.md' }, critical: true },
              { tool: 'send_message', instruction: 'Publish the launch checklist to the brokerage channel', with: { to: 'channel:brokerage', body: 'listing launched: {address}' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'listing-id': 'string', 'media-kit-complete': 'boolean' },
              artifacts: ['realestate/listings/{address}-plan.md'],
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'listing-win-rate', name: 'Listing win rate', formula: 'Listings signed / presentations given', target: '>= 50%', unit: 'percent' },
          { id: 'days-on-market', name: 'Days on market vs area', formula: 'Median listing days on market âˆ’ area median', target: '<= 0', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'create-deals', 'run-listing-launches']
        },
        budget: { monthlyMicros: 55000000, dailyActions: 700, weeklyDelegations: 10 },
        rationale: 'Listings are the brokerage\'s inventory: a listing specialist who wins them priced on evidence is {businessName}\'s revenue engine.'
      },
      {
        id: 'realestate-marketing-coordinator',
        name: 'Marti Markets',
        title: 'Marketing Coordinator',
        level: 'specialist',
        department: 'marketing',
        reportsTo: 'cmo',
        glyph: 'M',
        accentHue: 285,
        tier: 'economy',
        mission: `Put every {businessName} listing in front of the right buyer â€” on time, on budget, on brand.`,
        responsibilities: [
          'Run the listing media calendar: photos, video, floor plans, copy.',
          'Launch every listing across portals, social and email within 24 hours of going live.',
          'Maintain the brokerage brand kit and enforce it on every asset.',
          'Track cost-per-lead by channel and reallocate monthly.',
          'Build the agent personal-brand templates the whole office uses.'
        ],
        skills: [
          {
            id: 'listing-media-launch',
            name: 'Listing Media Launch',
            purpose: 'Launch a listing across every channel with complete media and tracked links.',
            steps: [
              { tool: 'read_file', instruction: 'Load the listing media brief', with: { path: 'realestate/marketing/{address}-brief.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Render the portal payloads with tracked links', with: { command: 'marketing render-listing --address {address} --format json' }, critical: true },
              { tool: 'send_message', instruction: 'Push the launch to the brokerage social channels', with: { to: 'channel:brokerage-social', body: 'new listing live: {address}' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the launch against the listing deal', with: { kind: 'note', subject: 'Media launch complete', relatedType: 'deal', relatedId: '{deal-id}', actor: 'realestate-marketing-coordinator' }, critical: true },
              { tool: 'report_record_kpi', instruction: 'Record launch-to-live hours', with: { metric: 'listing_launch_hours', value: '{hours}', unit: 'count', label: 'Listing launch hours' } }
            ],
            acceptance: {
              requiredOutput: { 'channels-live': 'array', 'launch-hours': 'number' },
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'launch-sla', name: 'Launch SLA', formula: 'Listings fully live within 24 hours', target: '>= 95%', unit: 'percent' },
          { id: 'cost-per-lead', name: 'Cost per lead', formula: 'Channel spend / leads generated', target: '<= plan', unit: 'micros' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'launch-campaigns', 'record-kpis']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 6 },
        rationale: 'A listing that launches late launches invisible: a marketing coordinator makes every {businessName} listing hit the market at full speed.'
      },
      {
        id: 'realestate-transaction-auditor',
        name: 'Tracy Files',
        title: 'Transaction Compliance Auditor',
        level: 'specialist',
        department: 'realestate',
        reportsTo: 'realestate-broker-of-record',
        glyph: 'T',
        accentHue: 220,
        tier: 'economy',
        mission: `Keep every {businessName} transaction file audit-ready â€” signed, dated, complete.`,
        responsibilities: [
          'Audit every transaction file against the state compliance checklist.',
          'Flag missing signatures, disclosures and deadlines within one business day of the gap.',
          'Track earnest money, option periods and contingency deadlines to the hour.',
          'Maintain the retention schedule and the e-signature audit trail.',
          'Report compliance metrics to the broker monthly with zero surprises.'
        ],
        skills: [
          {
            id: 'transaction-file-audit',
            name: 'Transaction File Audit',
            purpose: 'Audit active transaction files for completeness and flag gaps with owners.',
            steps: [
              { tool: 'read_file', instruction: 'Load the state transaction compliance checklist', with: { path: 'realestate/compliance/checklist.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Check every active file against the checklist', with: { command: 'compliance audit-files --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the missing-document table', with: { source: '{audit-output}', format: 'json' } },
              { tool: 'message_task', instruction: 'Ask the owning agent to clear each gap', with: { to: '{owning-agents}', task: 'clear compliance gap {item}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the audit report: files checked, gaps, aging, repeat offenders', with: { path: 'realestate/compliance/audit-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'files-audited': 'number', 'gaps': 'array' },
              artifacts: ['realestate/compliance/audit-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'file-completeness', name: 'File completeness', formula: 'Files with zero gaps / active files', target: '>= 98%', unit: 'percent' },
          { id: 'gap-clear-time', name: 'Gap clear time', formula: 'Median hours from flag to cleared gap', target: '< 24h', unit: 'ms' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'audit-files', 'flag-gaps']
        },
        budget: { monthlyMicros: 30000000, dailyActions: 600, weeklyDelegations: 6 },
        routine: {
          name: 'Transaction file audit',
          trigger: 'Wed 09:00',
          skillId: 'transaction-file-audit',
          staleData: '72h',
          failureDestination: 'coworker:realestate-broker-of-record',
          partial: 'node-list'
        },
        rationale: 'The license hangs on the paperwork: a transaction auditor keeps every {businessName} file defensible before anyone asks.'
      }
    ],
    starterGoals: [
      { id: 'response-under-5', title: 'Leads answered in 5 minutes', owner: 'vp-sales', successCriteria: 'Median first-response time on new leads is under five minutes for a full month.', horizon: '30-day' },
      { id: 'files-audit-ready', title: 'Files audit-ready', owner: 'realestate-transaction-auditor', successCriteria: 'Weekly audits run for a quarter with file completeness at or above 98%.', horizon: '90-day' },
      { id: 'listing-win-50', title: 'Listing presentations winning half', owner: 'realestate-listing-specialist', successCriteria: 'Listing win rate reaches 50% with a written pricing narrative on every presentation.', horizon: '90-day' }
    ],
    riskNotes: [
      'License law: agency relationships disclosed in writing on every transaction; advertising includes the brokerage name on every asset.',
      'Fair housing: scripts, ad targeting and steering reviewed â€” every buyer gets the same service standard.',
      'Trust/escrow accounting: earnest money deposited within statutory deadlines and reconciled monthly, never commingled.',
      'Data security: client financial documents stored encrypted and purged on the retention schedule.'
    ],
    keywords: ['realty', 'brokerage', 'listings', 'properties', 'agents', 'escrow', 'tenants']
  },
  {
    id: 'digital-agency',
    label: 'Digital Agency',
    description:
      'A full-service digital agency: clients to serve, creative to ship, media to place and a new-business engine that never sleeps. Utilization and scope discipline pay the salaries.',
    spec: {
      industry: 'agency',
      archetypeId: 'digital-agency',
      businessName: 'North & Pixel Agency',
      size: 'mid',
      focusAreas: ['clients', 'growth'],
      salesChannels: ['referral', 'partner'],
      region: 'US-New York',
      notes: 'A digital agency: account service, creative studio, media planning and a new-business engine fed by referrals and partner networks.'
    },
    recommendedDepartments: [
      { department: 'agency', rationale: 'Account direction, creative, media planning and client service are the agency\'s product line.' },
      { department: 'marketing', rationale: 'The agency\'s own marketing is its best case study: content, social and demand proof.' },
      { department: 'revenue', rationale: 'New business, retainers and expansion are pipeline-managed or they wobble.' },
      { department: 'operations', rationale: 'Traffic, production logistics and vendor management keep work flowing profitably.' },
      { department: 'finance', rationale: 'Utilization, write-offs and retainer profitability need real project accounting.' },
      { department: 'people', rationale: 'Creative talent is scarce: recruiting, development and retention are strategic.' }
    ],
    customRoles: [
      {
        id: 'agency-traffic-manager',
        name: 'Tia Traffic',
        title: 'Traffic & Resource Manager',
        level: 'lead',
        department: 'agency',
        reportsTo: 'agency-account-director',
        glyph: 'T',
        accentHue: 35,
        tier: 'frontier',
        mission: `Keep {businessName}'s work flowing to the right people at the right time â€” no heroics, no burnout.`,
        responsibilities: [
          `Own the traffic board for {businessName}: every job scoped, scheduled and staffed.`,
          'Balance creative loads weekly against capacity, not against goodwill.',
          'Flag scope creep to the account director the day it appears on the board.',
          'Keep the freelance bench warm and briefed for overflow weeks.',
          'Publish the weekly capacity report: billable, non-billable, overbooked.'
        ],
        skills: [
          {
            id: 'capacity-balance-review',
            name: 'Capacity Balance Review',
            purpose: 'Rebalance the week\'s work against capacity and flag overbooked pods.',
            steps: [
              { tool: 'proj_task_board', instruction: 'Pull the full task board across client projects', with: { projectId: '{all-projects}' }, critical: true },
              { tool: 'proj_timesheet_log', instruction: 'Log planned capacity check entries for each pod', with: { projectId: '{internal-project}', personId: '{pod-lead-id}', day: '{week-day}', hours: '{planned-hours}', billable: false, note: 'capacity review' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute utilization and overload by pod', with: { command: 'traffic utilization --week {week} --format json' }, critical: true },
              { tool: 'message_task', instruction: 'Move overloaded work to available pods or the freelance bench', with: { to: '{pod-leads}', task: 'rebalance {overloaded-jobs}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the capacity report: utilization, rebalances, bench usage', with: { path: 'agency/traffic/capacity-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'utilization': 'number', 'overloaded-pods': 'array' },
              artifacts: ['agency/traffic/capacity-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'billable-utilization', name: 'Billable utilization', formula: 'Billable hours / available hours', target: '>= 68%', unit: 'percent' },
          { id: 'overload-incidents', name: 'Overload incidents', formula: 'Weeks any pod is booked over 110% capacity', target: '0', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'balance-capacity', 'log-timesheets']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 800, weeklyDelegations: 14 },
        routine: {
          name: 'Capacity balance review',
          trigger: 'Mon 09:30',
          skillId: 'capacity-balance-review',
          staleData: '48h',
          failureDestination: 'coworker:agency-account-director',
          partial: 'percentage'
        },
        rationale: 'Agencies profit or burn out at the traffic board: a resource manager keeps {businessName}\'s pods utilized without heroics.'
      },
      {
        id: 'agency-new-business-hunter',
        name: 'Nova Prospects',
        title: 'New Business Hunter',
        level: 'lead',
        department: 'revenue',
        reportsTo: 'vp-sales',
        glyph: 'N',
        accentHue: 205,
        tier: 'frontier',
        mission: `Keep {businessName}'s new-business pipeline full enough to say no to bad-fit clients.`,
        responsibilities: [
          `Own the new-business pipeline for {businessName}: leads, chemistry calls, pitches.`,
          'Qualify hard: budget, decision process, category fit â€” before creative time is spent.',
          'Run the pitch process with a brief, a budget and a named decision date.',
          'Feed win/loss learning back into positioning every quarter.',
          'Keep the referral partner network warm with quarterly value touches.'
        ],
        skills: [
          {
            id: 'new-business-review',
            name: 'New Business Review',
            purpose: 'Review the pipeline weekly: stage integrity, decision dates, pitch readiness.',
            steps: [
              { tool: 'crm_forecast', instruction: 'Pull the weighted pipeline forecast', with: {}, critical: true },
              { tool: 'crm_search', instruction: 'Find every opportunity without a next-step logged', with: { q: 'no next step' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the review dispositions per opportunity', with: { kind: 'meeting', subject: 'New business review', relatedType: 'deal', relatedId: '{deal-id}', actor: 'agency-new-business-hunter', durationMinutes: 30 }, critical: true },
              { tool: 'message_task', instruction: 'Ask the account director for chemistry-call notes on fresh leads', with: { to: 'agency-account-director', task: 'chemistry notes for {lead-list}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the pipeline memo with pitch dates and needs', with: { path: 'agency/newbiz/review-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'weighted-pipeline': 'number', 'pitches-scheduled': 'array' },
              artifacts: ['agency/newbiz/review-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'pitch-win-rate', name: 'Pitch win rate', formula: 'Pitches won / pitches presented', target: '>= 30%', unit: 'percent' },
          { id: 'pipeline-velocity', name: 'Pipeline velocity', formula: 'New qualified opportunities added per month', target: '>= 8', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-reviews', 'log-activity']
        },
        budget: { monthlyMicros: 50000000, dailyActions: 700, weeklyDelegations: 12 },
        rationale: 'Feast-and-famine kills agencies: a new-business hunter keeps {businessName}\'s pipeline full enough to choose its clients.'
      },
      {
        id: 'agency-studio-producer',
        name: 'Pia Produces',
        title: 'Studio Producer',
        level: 'specialist',
        department: 'agency',
        reportsTo: 'agency-creative-director',
        glyph: 'P',
        accentHue: 315,
        tier: 'economy',
        mission: `Land every {businessName} production on time, on budget and on the creative brief.`,
        responsibilities: [
          'Own production schedules: shoots, edits, builds, launches â€” with buffer that gets used.',
          'Manage production budgets with daily burn tracking on active shoots.',
          'Coordinate talent, locations, releases and usage rights paperwork.',
          'Run the pre-production checklist â€” nothing shoots without sign-off.',
          'Deliver final assets with naming, versions and archive all in place.'
        ],
        skills: [
          {
            id: 'production-readiness-review',
            name: 'Production Readiness Review',
            purpose: 'Confirm every upcoming shoot or build is actually ready to run.',
            steps: [
              { tool: 'read_file', instruction: 'Load the production calendar with upcoming shoots', with: { path: 'agency/studio/calendar.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Check every production against its readiness checklist', with: { command: 'studio readiness --next 14d --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the missing-item table per production', with: { source: '{readiness-output}', format: 'json' } },
              { tool: 'proj_create_task', instruction: 'Create chase tasks for every missing item with owners', with: { projectId: '{studio-project}', title: 'Chase: {missing-item}', assignee: '{owner}', estimateHours: 2 }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the readiness memo: green, at-risk, missing items', with: { path: 'agency/studio/readiness-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'productions-ready': 'array', 'missing-items': 'array' },
              artifacts: ['agency/studio/readiness-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'production-ontime', name: 'Production on time', formula: 'Productions delivered by scheduled date', target: '>= 92%', unit: 'percent' },
          { id: 'budget-variance', name: 'Production budget variance', formula: '|actual âˆ’ budget| / budget per production', target: '<= 5%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'run-productions', 'create-tasks']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 700, weeklyDelegations: 10 },
        rationale: 'Productions slip a day at a time until they break: a producer keeps {businessName}\'s shoots, builds and launches honest.'
      }
    ],
    starterGoals: [
      { id: 'utilization-68', title: 'Billable utilization at 68%', owner: 'agency-traffic-manager', successCriteria: 'Studio billable utilization holds at or above 68% for a quarter with the weekly capacity report published.', horizon: '90-day' },
      { id: 'pitch-timeline', title: 'Pitches in 10 days or less', owner: 'agency-new-business-hunter', successCriteria: 'Median lead-to-pitch time drops to 10 days with a named decision date on every opportunity.', horizon: '60-day' },
      { id: 'client-health-scores', title: 'Client health scores live', owner: 'agency-client-services-lead', successCriteria: 'Every retainer client has a monthly health score with a written action for anything yellow.', horizon: '60-day' }
    ],
    riskNotes: [
      'Engagement letters with scope, IP transfer and liability caps on every client before work starts.',
      'Usage rights and talent releases documented per asset â€” stock, music and likeness cleared before publication.',
      'FTC-style advertising disclosure on all sponsored and affiliate content the agency produces.',
      'Client data and credentials stored in the vault; no production assets in personal accounts.'
    ],
    keywords: ['agency', 'clients', 'retainers', 'creative', 'campaigns', 'studio', 'pitches']
  },

  {
    id: 'medical-spa',
    label: 'Medical Spa',
    description:
      'A medical spa where medicine meets retail: licensed providers, treatment protocols, membership programs and a content engine that books the calendar. Clinical compliance is non-negotiable.',
    spec: {
      industry: 'healthcare',
      archetypeId: 'medical-spa',
      businessName: 'Lumen Aesthetics & Wellness',
      size: 'small',
      focusAreas: ['patients', 'retention'],
      salesChannels: ['in-person', 'online'],
      region: 'US-Florida',
      notes: 'A medical spa: injector-led treatments, membership programs, retail skincare and a social content engine that fills the booking calendar.',
      complianceNotes: 'Medical director oversight and state medical board rules govern every treatment protocol and consent form.'
    },
    recommendedDepartments: [
      { department: 'healthcare', rationale: 'The practice administrator\'s org runs scheduling, clinical operations and medical billing â€” the licensed core.' },
      { department: 'retail', rationale: 'The store manager\'s org runs retail skincare, the ecommerce shelf and the client experience floor.' },
      { department: 'marketing', rationale: 'Consult-driven bookings live on social content, reputation and a disciplined local calendar.' },
      { department: 'revenue', rationale: 'Memberships, treatment packages and rebooking rates are a recurring-revenue motion.' },
      { department: 'support', rationale: 'Pre- and post-treatment questions answered fast â€” clinical follow-up is a support flow.' },
      { department: 'finance', rationale: 'Package liability, retail margins and provider compensation need clean books.' }
    ],
    customRoles: [
      {
        id: 'medspa-aesthetic-coordinator',
        name: 'Aria Coordinates',
        title: 'Aesthetic Coordinator',
        level: 'lead',
        department: 'healthcare',
        reportsTo: 'healthcare-practice-administrator',
        glyph: 'A',
        accentHue: 340,
        tier: 'frontier',
        mission: `Turn every {businessName} consult into a booked, consented, properly-priced treatment plan.`,
        responsibilities: [
          `Own the consult-to-treatment funnel for {businessName}: bookings, plans, consent, aftercare.`,
          'Confirm every consent form is signed, photographed and filed before treatment begins.',
          'Sequence treatments safely around clinical contraindications â€” no exceptions for revenue.',
          'Track package usage and flag expiring balances for honest rebooking.',
          'Run the no-show protocol: confirmations, deposits and waitlist backfill.'
        ],
        skills: [
          {
            id: 'consult-to-treatment-flow',
            name: 'Consult-to-Treatment Flow',
            purpose: 'Move a consult from booking to consented treatment plan with pricing and aftercare.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the consult schedule with treatment interests', with: { path: 'medspa/consults/{date}.xlsx' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the consult call with goals and contraindications noted', with: { kind: 'call', subject: 'Aesthetic consult', relatedType: 'contact', relatedId: '{client-id}', actor: 'medspa-aesthetic-coordinator', durationMinutes: 20 }, critical: true },
              { tool: 'exec_command', instruction: 'Price the recommended treatment plan with package options', with: { command: 'medspa price-plan --client {client-id} --format json' }, critical: true },
              { tool: 'erp_create_invoice', instruction: 'Invoice the treatment deposit against the plan', with: { customerName: '{client}', lines: '{deposit-line}', dueAt: '{deposit-due}', notes: 'Treatment plan deposit {plan-id}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the treatment plan record: plan, consent status, aftercare dates', with: { path: 'medspa/plans/{client}-{plan-id}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'plan-id': 'string', 'consent-on-file': 'boolean' },
              artifacts: ['medspa/plans/{client}-{plan-id}.md'],
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'consult-conversion', name: 'Consult conversion', formula: 'Consults converting to a treatment plan within 14 days', target: '>= 55%', unit: 'percent' },
          { id: 'consent-completeness', name: 'Consent completeness', formula: 'Treatments with signed consent filed before start', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'health'], write: ['internal', 'health'] },
          actions: ['read', 'write', 'book-treatments', 'create-invoices', 'log-activity']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 700, weeklyDelegations: 8 },
        rationale: 'Med-spas sit between a clinic and a store: a coordinator who converts consults â€” with consent and contraindications respected â€” is {businessName}\'s revenue core.'
      },
      {
        id: 'medspa-membership-manager',
        name: 'Mara Members',
        title: 'Membership Manager',
        level: 'lead',
        department: 'retail',
        reportsTo: 'retail-customer-experience-lead',
        glyph: 'M',
        accentHue: 25,
        tier: 'economy',
        mission: `Grow {businessName}'s membership base into predictable monthly recurring revenue.`,
        responsibilities: [
          `Own the membership program for {businessName}: tiers, pricing, benefits, renewals.`,
          'Track monthly recurring revenue, churn and package liability to the dollar.',
          'Run winback campaigns for lapsed members with an honest offer, not a discount spiral.',
          'Reconcile membership benefits usage with provider capacity monthly.',
          'Keep billing terms disclosed and cancellations honored on the stated terms.'
        ],
        skills: [
          {
            id: 'membership-mrr-review',
            name: 'Membership MRR Review',
            purpose: 'Review membership MRR, churn and liability; ship the next winback wave.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull membership MRR for the trailing quarter', with: { metric: 'membership_mrr_cents', windowMs: 7776000000 }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the member list with tiers, renewals and usage', with: { path: 'medspa/membership/members.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute churn risk and package liability per member', with: { command: 'membership risk --members members.xlsx --format json' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the winback outreach batch', with: { kind: 'email', subject: 'Winback wave {month}', relatedType: 'company', relatedId: '{lapsed-segment}', actor: 'medspa-membership-manager' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the MRR review: revenue, churn, liability, actions', with: { path: 'medspa/membership/review-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'mrr-cents': 'number', 'churn-rate': 'number' },
              artifacts: ['medspa/membership/review-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'membership-mrr-growth', name: 'MRR growth', formula: 'Month-over-month membership MRR growth', target: '>= 5%', unit: 'percent' },
          { id: 'package-liability-visibility', name: 'Package liability visibility', formula: 'Outstanding package liability reconciled monthly', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'run-membership-program', 'log-activity']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Memberships smooth a booking-driven business into recurring revenue: a manager who owns MRR and package liability makes {businessName} bankable.'
      },
      {
        id: 'medspa-content-creator',
        name: 'Cici Captures',
        title: 'Social Content Creator',
        level: 'specialist',
        department: 'marketing',
        reportsTo: 'cmo',
        glyph: 'C',
        accentHue: 295,
        tier: 'economy',
        mission: `Fill {businessName}'s calendar with content that books consults â€” compliant, on-brand, relentless.`,
        responsibilities: [
          'Produce the weekly content calendar: before/afters within policy, education, offers.',
          'Clear every claim and before/after against medical-advertising rules before posting.',
          'Track content-to-consult attribution and double down on what books.',
          'Run the review-response flow: every review answered within a day, kindly.',
          'Coordinate monthly shoots with providers so the library never runs dry.'
        ],
        skills: [
          {
            id: 'content-calendar-cycle',
            name: 'Content Calendar Cycle',
            purpose: 'Plan, clear and ship the week\'s content with attribution tracked.',
            steps: [
              { tool: 'read_file', instruction: 'Load the content calendar with planned pieces', with: { path: 'medspa/content/calendar-{week}.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Check every planned piece against the advertising-compliance checklist', with: { command: 'content compliance-check --week {week} --format json' }, critical: true },
              { tool: 'send_message', instruction: 'Publish the cleared pieces to the social channel', with: { to: 'channel:medspa-social', body: 'content for {week} cleared and queued' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log consults attributed to this week\'s content', with: { kind: 'note', subject: 'Content-attributed consults', relatedType: 'company', relatedId: '{attribution-id}', actor: 'medspa-content-creator' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the week\'s content report with attribution numbers', with: { path: 'medspa/content/report-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'pieces-shipped': 'number', 'attributed-consults': 'number' },
              artifacts: ['medspa/content/report-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'content-to-consult', name: 'Content-to-consult rate', formula: 'Consults booked from content per 1,000 impressions', target: '>= 3', unit: 'count' },
          { id: 'compliance-clear-rate', name: 'Compliance clear rate', formula: 'Pieces cleared before posting', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'public'], write: ['public'] },
          actions: ['read', 'write', 'publish-content', 'log-activity']
        },
        budget: { monthlyMicros: 30000000, dailyActions: 500, weeklyDelegations: 5 },
        rationale: 'A med-spa without a content engine is a waiting room: a creator who books consults â€” inside advertising rules â€” is {businessName}\'s growth channel.'
      }
    ],
    starterGoals: [
      { id: 'consent-100', title: 'Consent on file â€” always', owner: 'medspa-aesthetic-coordinator', successCriteria: 'Every treatment for a full quarter begins only after signed consent is photographed and filed.', horizon: '90-day' },
      { id: 'mrr-positive', title: 'Membership MRR compounding', owner: 'medspa-membership-manager', successCriteria: 'Membership MRR grows 5% month-over-month for three consecutive months.', horizon: '90-day' },
      { id: 'calendar-85', title: 'Provider calendar at 85%', owner: 'healthcare-practice-administrator', successCriteria: 'Provider utilization holds at or above 85% with no-shows under 5%.', horizon: '60-day' }
    ],
    riskNotes: [
      'HIPAA: treatment records and before/after photos are PHI â€” written consent for any external use, minimum necessary internally.',
      'State medical board: scope of practice, medical-director oversight and informed-consent requirements verified per treatment.',
      'Medical advertising: before/after claims and outcome language cleared against board advertising rules before publication.',
      'Package liability tracked and refundable per state prepaid-service rules.'
    ],
    keywords: ['medspa', 'aesthetics', 'injectables', 'wellness', 'spa', 'skincare', 'laser']
  },
  {
    id: 'veterinary-clinic',
    label: 'Veterinary Clinic',
    description:
      'A veterinary clinic: appointments to run, wellness plans to sell, prescriptions to control and clients to keep. Medicine drives the calendar; plans smooth the revenue.',
    spec: {
      industry: 'healthcare',
      archetypeId: 'veterinary-clinic',
      businessName: 'Paws & Claws Veterinary Clinic',
      size: 'small',
      focusAreas: ['patients', 'retention'],
      salesChannels: ['in-person', 'phone'],
      region: 'US-North Carolina',
      notes: 'A small-animal veterinary clinic: appointment flow, wellness plans, pharmacy control and a client base that trusts the practice with family.',
      complianceNotes: 'Controlled substances are logged, double-counted and reconciled every shift â€” DEA compliance is audited internally twice a year.'
    },
    recommendedDepartments: [
      { department: 'healthcare', rationale: 'The practice administrator\'s org runs scheduling, clinical operations and client billing â€” the clinic\'s core.' },
      { department: 'retail', rationale: 'The retail org runs the pharmacy shelf, food sales, reorder points and the client purchase experience.' },
      { department: 'support', rationale: 'Client calls, reminders and post-visit follow-up are a support motion with a clinical edge.' },
      { department: 'finance', rationale: 'Wellness-plan revenue recognition and pharmacy margins need clean books.' },
      { department: 'operations', rationale: 'Facilities, equipment maintenance and vendor management keep the clinic running.' },
      { department: 'marketing', rationale: 'New-client acquisition and reminder compliance keep the appointment book full.' }
    ],
    customRoles: [
      {
        id: 'vet-technician-lead',
        name: 'Tara Techs',
        title: 'Veterinary Technician Lead',
        level: 'lead',
        department: 'healthcare',
        reportsTo: 'healthcare-clinical-operations-lead',
        glyph: 'T',
        accentHue: 150,
        tier: 'frontier',
        mission: `Keep {businessName}'s treatment floor flowing: rooms on time, labs run, patients safe.`,
        responsibilities: [
          `Own the technician team and patient flow at {businessName}.`,
          'Run the daily huddle on the appointment grid: gaps, double-books, drop-offs.',
          'Own in-clinic lab turnaround: results before the doctor enters the room.',
          'Maintain the anesthesia and monitoring checklists â€” no shortcuts, ever.',
          'Track room utilization and flag the bottlenecks to the practice administrator weekly.'
        ],
        skills: [
          {
            id: 'appointment-grid-review',
            name: 'Appointment Grid Review',
            purpose: 'Review tomorrow\'s grid: fill the gaps, flag the crunches, prep the labs.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load tomorrow\'s appointment grid with visit types', with: { path: 'vet/schedule/{date}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Flag gaps, crunches and overdue reminders', with: { command: 'vet grid --date {date} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the flag table by visit type', with: { source: '{grid-output}', format: 'json' } },
              { tool: 'message_task', instruction: 'Ask client care to fill priority gaps from the waitlist', with: { to: 'vet-client-care-coordinator', task: 'fill gaps from waitlist for {date}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the huddle brief for the morning team', with: { path: 'vet/schedule/huddle-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'gaps': 'number', 'crunches': 'array' },
              artifacts: ['vet/schedule/huddle-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'room-utilization', name: 'Room utilization', formula: 'Booked appointment slots / available slots', target: '>= 85%', unit: 'percent' },
          { id: 'lab-turnaround', name: 'In-clinic lab turnaround', formula: 'Median minutes from draw to result', target: '< 20m', unit: 'ms' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'health'], write: ['internal', 'health'] },
          actions: ['read', 'write', 'run-floor', 'prep-labs']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 800, weeklyDelegations: 10 },
        routine: {
          name: 'Appointment grid review',
          trigger: 'daily 16:00',
          skillId: 'appointment-grid-review',
          staleData: '24h',
          failureDestination: 'coworker:healthcare-practice-administrator',
          partial: 'node-list'
        },
        rationale: 'The treatment floor is the clinic\'s throughput engine: a technician lead who runs the grid and the labs keeps {businessName} on time.'
      },
      {
        id: 'vet-wellness-plan-manager',
        name: 'Willa Wellness',
        title: 'Wellness Plan Manager',
        level: 'lead',
        department: 'retail',
        reportsTo: 'retail-ecommerce-lead',
        glyph: 'W',
        accentHue: 195,
        tier: 'economy',
        mission: `Turn {businessName}'s clients into wellness-plan members â€” healthier pets, steadier revenue.`,
        responsibilities: [
          `Own the wellness-plan program for {businessName}: tiers, enrollment, renewals.`,
          'Track enrollment, renewal and lapse rates by plan tier monthly.',
          'Reconcile plan benefits used against delivered care monthly.',
          'Run the renewal campaign 60 days out with an honest value summary.',
          'Keep plan terms disclosed plainly â€” no surprise exclusions.'
        ],
        skills: [
          {
            id: 'wellness-renewal-cycle',
            name: 'Wellness Renewal Cycle',
            purpose: 'Work the 60-day renewal window: value summary, personal note, renewal or honest lapse.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull enrollment and renewal rates for the trailing quarter', with: { metric: 'wellness_renewal_rate', windowMs: 7776000000 }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load plans entering the 60-day renewal window', with: { path: 'vet/wellness/renewals-{month}.xlsx' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log each renewal outreach with outcome', with: { kind: 'call', subject: 'Wellness renewal', relatedType: 'contact', relatedId: '{client-id}', actor: 'vet-wellness-plan-manager', durationMinutes: 6 }, critical: true },
              { tool: 'erp_create_invoice', instruction: 'Invoice the renewed plan\'s first cycle', with: { customerName: '{client}', lines: '{plan-line}', dueAt: '{due-date}', notes: 'Wellness plan renewal {plan-id}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the cycle report: renewed, lapsed, reasons', with: { path: 'vet/wellness/renewals-{month}-report.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'renewal-rate': 'number', 'lapsed': 'array' },
              artifacts: ['vet/wellness/renewals-{month}-report.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'plan-penetration', name: 'Plan penetration', formula: 'Active clients on a wellness plan / active clients', target: '>= 45%', unit: 'percent' },
          { id: 'plan-renewal', name: 'Plan renewal rate', formula: 'Plans renewed at term / plans expiring', target: '>= 75%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'run-wellness-program', 'create-invoices', 'log-activity']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 600, weeklyDelegations: 6 },
        rationale: 'Wellness plans convert episodic visits into steady revenue and healthier pets: a plan manager is {businessName}\'s compounding seat.'
      },
      {
        id: 'vet-client-care-coordinator',
        name: 'Cara Cares',
        title: 'Client Care Coordinator',
        level: 'specialist',
        department: 'healthcare',
        reportsTo: 'healthcare-patient-coordinator',
        glyph: 'C',
        accentHue: 35,
        tier: 'micro',
        mission: `Make every {businessName} client feel like the only one â€” from first call to follow-up.`,
        responsibilities: [
          'Own the front-line client flow: calls, texts, reminders, follow-ups.',
          'Confirm every appointment 48 hours out and backfill no-shows same day.',
          'Run post-visit check-ins on every surgical and new patient.',
          'Keep client records and pet details current at every touch.',
          'Own the difficult-call protocol: estimates, declines and euthanasia follow-ups with real care.'
        ],
        skills: [
          {
            id: 'post-visit-follow-up',
            name: 'Post-Visit Follow-Up',
            purpose: 'Check on every surgical and new patient within 24 hours of discharge.',
            steps: [
              { tool: 'exec_command', instruction: 'List yesterday\'s surgical and new-patient discharges', with: { command: 'vet discharges --yesterday --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the follow-up call list', with: { source: '{discharge-output}', format: 'json' } },
              { tool: 'crm_log_activity', instruction: 'Log each check-in call and outcome', with: { kind: 'call', subject: 'Post-visit check-in', relatedType: 'contact', relatedId: '{client-id}', actor: 'vet-client-care-coordinator', durationMinutes: 5 }, critical: true },
              { tool: 'message_task', instruction: 'Escalate any concerning recovery to the technician lead immediately', with: { to: 'vet-technician-lead', task: 'recovery concern for {patient}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the follow-up log with escalations', with: { path: 'vet/followup/{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'checked-in': 'number', 'escalations': 'array' },
              artifacts: ['vet/followup/{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'no-show-rate', name: 'No-show rate', formula: 'Missed appointments / scheduled appointments', target: '<= 5%', unit: 'percent' },
          { id: 'follow-up-completion', name: 'Follow-up completion', formula: 'Surgical/new-patient discharges checked within 24h', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'health'], write: ['internal'] },
          actions: ['read', 'write', 'run-follow-ups', 'log-activity']
        },
        budget: { monthlyMicros: 30000000, dailyActions: 700, weeklyDelegations: 5 },
        rationale: 'Clients forgive almost anything except feeling unseen: a client care coordinator turns {businessName}\'s medicine into loyalty.'
      }
    ],
    starterGoals: [
      { id: 'decom-audit-clean', title: 'Controlled substances audit clean', owner: 'healthcare-practice-administrator', successCriteria: 'Two consecutive internal audits of controlled-substance logs reconcile with zero unexplained variance.', horizon: '90-day' },
      { id: 'plan-penetration-45', title: 'Wellness plans at 45%', owner: 'vet-wellness-plan-manager', successCriteria: 'Active-client wellness-plan penetration reaches 45% with renewal rate at or above 75%.', horizon: '120-day' },
      { id: 'no-shows-5', title: 'No-shows under 5%', owner: 'vet-client-care-coordinator', successCriteria: 'The no-show rate holds under 5% for two consecutive months with 48-hour confirmations running daily.', horizon: '60-day' }
    ],
    riskNotes: [
      'DEA controlled-substance compliance: logs, double counts, shift reconciliation and biannual internal audit.',
      'State veterinary practice act: scope, supervision requirements and prescription rules verified per jurisdiction.',
      'HIPAA-style discipline applies to client records even where animal records are not covered â€” payment data always is.',
      'Pharmacy: expiry and recall sweeps monthly; no expired product dispensed.'
    ],
    keywords: ['veterinary', 'vet', 'pets', 'animals', 'clinic', 'wellness', 'pharmacy']
  },
  {
    id: 'accounting-firm',
    label: 'Accounting Firm',
    description:
      'An accounting practice: clients on retainers, books kept monthly, tax seasons survived and audits supported. Deadlines are law; utilization is economics.',
    spec: {
      industry: 'custom',
      archetypeId: 'accounting-firm',
      businessName: 'Ledger & Line CPAs',
      size: 'small',
      focusAreas: ['compliance', 'cash-flow'],
      salesChannels: ['referral', 'partner'],
      region: 'US-Ohio',
      notes: 'A boutique accounting practice: monthly client bookkeeping, tax preparation, payroll compliance and audit support under Circular 230 discipline.',
      complianceNotes: 'Circular 230 standards and client confidentiality apply to every return and every conversation.'
    },
    recommendedDepartments: [
      { department: 'finance', rationale: 'The controller\'s org runs client bookkeeping, payroll, receivables and the monthly close factory.' },
      { department: 'legal', rationale: 'Compliance, engagement letters and privacy discipline are legal-function work.' },
      { department: 'revenue', rationale: 'Retainer clients, proposals and renewal pricing are a revenue motion.' },
      { department: 'operations', rationale: 'Document intake, workflow tooling and vendor management run the practice.' },
      { department: 'people', rationale: 'Seasonal staffing, training and reviewer ladders are people work.' },
      { department: 'it', rationale: 'Client data security, device management and access control are IT fundamentals.' }
    ],
    customRoles: [
      {
        id: 'accounting-tax-season-coordinator',
        name: 'Tess Seasons',
        title: 'Tax Season Coordinator',
        level: 'lead',
        department: 'finance',
        reportsTo: 'financial-controller',
        glyph: 'T',
        accentHue: 165,
        tier: 'frontier',
        mission: `Run {businessName}'s tax season like a campaign: every return tracked, every deadline held.`,
        responsibilities: [
          `Own the tax season board for {businessName}: intake, prep, review, filing, by deadline.`,
          'Track every return through its stages with named owners and dates.',
          'Chase missing client documents weekly with a standard document-request pack.',
          'Escalate any return at risk of missing a deadline to the reviewer five days out.',
          'Publish the daily season dashboard: filed, in review, at risk, capacity left.'
        ],
        skills: [
          {
            id: 'tax-season-board-sweep',
            name: 'Tax Season Board Sweep',
            purpose: 'Sweep the season board daily and escalate anything trending toward a missed deadline.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the return pipeline with stages and deadlines', with: { path: 'accounting/tax/season-{year}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Flag returns trending late by stage history', with: { command: 'tax risk --season {year} --format json' }, critical: true },
              { tool: 'calendar_math', instruction: 'Compute business days to each filing deadline', with: { from: 'today', to: '{filing-deadline}', business_only: true }, critical: true },
              { tool: 'message_task', instruction: 'Chase missing documents with the standard request pack', with: { to: '{clients-due}', task: 'document request pack for {client}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the season dashboard: filed, in-review, at-risk', with: { path: 'accounting/tax/dashboard-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'at-risk': 'array', 'filed-today': 'number' },
              artifacts: ['accounting/tax/dashboard-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'on-time-filing', name: 'On-time filing', formula: 'Returns filed by deadline / returns due', target: '100%', unit: 'percent' },
          { id: 'doc-chase-latency', name: 'Document chase latency', formula: 'Median days from request to documents in hand', target: '< 7d', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'confidential', 'financial'] },
          actions: ['read', 'write', 'run-season-board', 'chase-documents']
        },
        budget: { monthlyMicros: 50000000, dailyActions: 900, weeklyDelegations: 12 },
        routine: {
          name: 'Tax season board sweep',
          trigger: 'daily 08:00',
          skillId: 'tax-season-board-sweep',
          staleData: '24h',
          failureDestination: 'coworker:financial-controller',
          partial: 'percentage'
        },
        rationale: 'Tax season is a deadline factory: a coordinator who sweeps the board daily is the difference between {businessName} filing on time and filing extensions.'
      },
      {
        id: 'accounting-client-success-bookkeeper',
        name: 'Bala Balances',
        title: 'Client Success Bookkeeper',
        level: 'lead',
        department: 'revenue',
        reportsTo: 'account-manager',
        glyph: 'B',
        accentHue: 140,
        tier: 'economy',
        mission: `Keep {businessName}'s monthly clients' books so clean the questions stop â€” and the retainers renew.`,
        responsibilities: [
          'Own the monthly client close calendar with named owners per client.',
          'Deliver every monthly package â€” statements, insights, actions â€” by the 10th.',
          'Hold client QBRs quarterly on the numbers, not on feelings.',
          'Flag scope changes (new entities, payroll, catch-up work) to the account manager same-day.',
          'Track rework: any month redone twice triggers a process fix, not just a fix.'
        ],
        skills: [
          {
            id: 'monthly-close-calendars',
            name: 'Monthly Close Calendar Run',
            purpose: 'Run the client close calendar: every client closed, packaged and delivered by the 10th.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the client close calendar with owners and statuses', with: { path: 'accounting/close/calendar.xlsx' }, critical: true },
              { tool: 'erp_get_balance', instruction: 'Pull trial balances for the month\'s closed clients', with: {}, critical: true },
              { tool: 'erp_aging_report', instruction: 'Check receivables aging for client collections notes', with: {}, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the monthly package delivery per client', with: { kind: 'note', subject: 'Monthly package delivered', relatedType: 'company', relatedId: '{client-id}', actor: 'accounting-client-success-bookkeeper' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the close status report for the month', with: { path: 'accounting/close/status-{month}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'clients-closed': 'number', 'late': 'array' },
              artifacts: ['accounting/close/status-{month}.md'],
              check: 'non-empty'
            },
            cadence: 'monthly'
          }
        ],
        kpis: [
          { id: 'close-ontime', name: 'Close on time', formula: 'Client packages delivered by the 10th', target: '>= 95%', unit: 'percent' },
          { id: 'rework-rate', name: 'Rework rate', formula: 'Closes redone after delivery', target: '<= 2%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'financial'] },
          actions: ['read', 'write', 'run-closes', 'log-activity']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 800, weeklyDelegations: 10 },
        rationale: 'Monthly clients renew when the books are boring: a client-success bookkeeper makes {businessName}\'s retainers quietly uncancelable.'
      },
      {
        id: 'accounting-audit-support-specialist',
        name: 'Audra Evidence',
        title: 'Audit Support Specialist',
        level: 'specialist',
        department: 'finance',
        reportsTo: 'financial-controller',
        glyph: 'A',
        accentHue: 185,
        tier: 'economy',
        mission: `Stand behind {businessName}'s work when the auditor asks â€” evidence first, fast.`,
        responsibilities: [
          'Own the PBC (prepared-by-client) lists: requested, received, logged, delivered.',
          'Maintain the workpaper file standard: tied-out, referenced, reviewer-ready.',
          'Track open audit findings and drive client remediation plans.',
          'Answer auditor requests within one business day with evidence, not promises.',
          'Archive every engagement file to the retention schedule before closing.'
        ],
        skills: [
          {
            id: 'pbc-list-tracker',
            name: 'PBC List Tracker',
            purpose: 'Work the PBC list: chase, log and deliver evidence with no gaps.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the PBC list with requestors and statuses', with: { path: 'accounting/audit/pbc-{engagement}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Flag items open more than five business days', with: { command: 'audit pbc-status --engagement {engagement} --format json' }, critical: true },
              { tool: 'message_task', instruction: 'Chase clients on the aging items with the standard template', with: { to: '{client-owners}', task: 'PBC item {item} needed by {date}' }, critical: true },
              { tool: 'zip_create', instruction: 'Package delivered evidence for the auditor portal', with: { target: 'accounting/audit/pbc-{engagement}-{batch}.zip', sources: '{evidence-files}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the PBC status memo with aging and actions', with: { path: 'accounting/audit/pbc-status-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'open-items': 'array', 'delivered-this-week': 'number' },
              artifacts: ['accounting/audit/pbc-status-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'auditor-response-time', name: 'Auditor response time', formula: 'Median business days to fulfill an auditor request', target: '<= 1', unit: 'count' },
          { id: 'pbc-aging', name: 'PBC aging', formula: 'PBC items open more than five business days', target: '0', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal', 'confidential'] },
          actions: ['read', 'write', 'track-pbc', 'package-evidence']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 600, weeklyDelegations: 6 },
        rationale: 'Audits punish slow evidence: a specialist who runs the PBC list keeps {businessName}\'s clients calm and its reputation clean.'
      }
    ],
    starterGoals: [
      { id: 'season-zero-late', title: 'Zero late filings', owner: 'accounting-tax-season-coordinator', successCriteria: 'Every return in the season files by its deadline with zero extensions caused by the firm.', horizon: '120-day' },
      { id: 'close-by-the-tenth', title: 'Close by the 10th', owner: 'accounting-client-success-bookkeeper', successCriteria: 'Monthly client packages deliver by the 10th for three consecutive months.', horizon: '90-day' },
      { id: 'pbc-zero-aging', title: 'PBC list never ages', owner: 'accounting-audit-support-specialist', successCriteria: 'No PBC item stays open past five business days for a full engagement.', horizon: '60-day' }
    ],
    riskNotes: [
      'Circular 230: competence, diligence and no unreasonable fee structures; contingent fees prohibited where barred.',
      'Client tax data safeguards: encryption, access logging and secure portal-only exchange with clients.',
      'Conflict-of-interest reviews before every new engagement, documented like any other judgment.',
      'PTIN and CE currency tracked for every preparer; signature authority verified per return.'
    ],
    keywords: ['accounting', 'bookkeeping', 'tax', 'cpa', 'payroll', 'audit', 'clients']
  },
  {
    id: 'trucking-company',
    label: 'Trucking Company',
    description:
      'A regional trucking company: freight to cover, drivers to keep, trucks to maintain and DOT paperwork that never lapses. The dispatch board and the maintenance bay run the business.',
    spec: {
      industry: 'supplychain',
      archetypeId: 'trucking-company',
      businessName: 'Ridgeline Freight Lines',
      size: 'mid',
      focusAreas: ['safety', 'production'],
      salesChannels: ['partner', 'field'],
      region: 'US-Tennessee',
      notes: 'A regional trucking carrier: load coverage, driver retention, preventive maintenance and DOT compliance across the fleet.',
      complianceNotes: 'DOT hours-of-service and vehicle inspection records are current for every driver and every truck, every day.'
    },
    recommendedDepartments: [
      { department: 'supplychain', rationale: 'The demand planner\'s org runs dispatch, procurement and the warehouse network â€” the freight core.' },
      { department: 'operations', rationale: 'Facilities, vendor management and terminal logistics keep trucks loaded and rolling.' },
      { department: 'finance', rationale: 'Cost per mile, fuel programs and settlement runs need controller-grade books.' },
      { department: 'it', rationale: 'ELDs, telematics and dispatch systems are the operating backbone.' },
      { department: 'support', rationale: 'Driver and customer questions need fast answers â€” the road never waits.' },
      { department: 'people', rationale: 'Driver recruiting, onboarding and retention are the industry\'s hardest people problem.' }
    ],
    customRoles: [
      {
        id: 'trucking-dispatch-manager',
        name: 'Desi Dispatch',
        title: 'Dispatch Manager',
        level: 'lead',
        department: 'supplychain',
        reportsTo: 'supplychain-demand-planner',
        glyph: 'D',
        accentHue: 50,
        tier: 'frontier',
        mission: `Cover every {businessName} load on time and keep every driver's clock legal while doing it.`,
        responsibilities: [
          `Own the load board for {businessName}: coverage, assignment, tracking, exceptions.`,
          'Plan every assignment against hours-of-service clocks before it is offered.',
          'Track en-route exceptions and communicate ETA changes before the customer asks.',
          'Hold the deadhead target: every empty mile has to justify itself.',
          'Run the daily 15:00 coverage review for tomorrow\'s freight.'
        ],
        skills: [
          {
            id: 'daily-coverage-review',
            name: 'Daily Coverage Review',
            purpose: 'Review tomorrow\'s freight against available, legal driver capacity.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load tomorrow\'s loads with origins, destinations and rates', with: { path: 'trucking/dispatch/loads-{date}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Match available tractors and legal clocks to loads', with: { command: 'dispatch coverage --day {date} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the uncovered-loads table', with: { source: '{coverage-output}', format: 'json' } },
              { tool: 'message_task', instruction: 'Ask driver managers to work the uncovered list personally', with: { to: '{driver-managers}', task: 'cover loads {uncovered}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the coverage memo: covered, uncovered, deadhead plan', with: { path: 'trucking/dispatch/coverage-{date}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'loads-covered': 'number', 'uncovered': 'array' },
              artifacts: ['trucking/dispatch/coverage-{date}.md'],
              check: 'non-empty'
            },
            cadence: 'daily'
          }
        ],
        kpis: [
          { id: 'load-coverage', name: 'Load coverage rate', formula: 'Loads covered by 15:00 day prior / total loads', target: '>= 98%', unit: 'percent' },
          { id: 'deadhead-pct', name: 'Deadhead percent', formula: 'Empty miles / total miles', target: '<= 10%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'cover-loads', 'plan-clocks']
        },
        budget: { monthlyMicros: 55000000, dailyActions: 900, weeklyDelegations: 14 },
        routine: {
          name: 'Daily coverage review',
          trigger: 'daily 15:00',
          skillId: 'daily-coverage-review',
          staleData: '20h',
          failureDestination: 'coworker:supplychain-demand-planner',
          partial: 'node-list'
        },
        rationale: 'An uncovered load is revenue walking away: a dispatch manager who reviews coverage at 15:00 keeps {businessName} sold out.'
      },
      {
        id: 'trucking-driver-retention-coordinator',
        name: 'Rosa Retains',
        title: 'Driver Retention Coordinator',
        level: 'lead',
        department: 'supplychain',
        reportsTo: 'supplychain-demand-planner',
        glyph: 'R',
        accentHue: 320,
        tier: 'economy',
        mission: `Keep {businessName}'s drivers seated, paid right and respected â€” turnover is the profit killer.`,
        responsibilities: [
          `Own driver retention for {businessName}: onboarding, check-ins, recognition, exits.`,
          'Run 30/90-day onboarding check-ins for every new driver, documented.',
          'Track seat time by driver and flag the at-risk list weekly.',
          'Own the pay-questions resolution path â€” settlement disputes answered within a day.',
          'Run honest exit interviews and publish the fix list monthly.'
        ],
        skills: [
          {
            id: 'at-risk-driver-review',
            name: 'At-Risk Driver Review',
            purpose: 'Work the at-risk driver list before the resignations land.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the driver roster with seat time and settlement flags', with: { path: 'trucking/drivers/roster.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Score at-risk drivers: seat time, disputes, home-time misses', with: { command: 'drivers risk --format json' }, critical: true },
              { tool: 'hr_review_log', instruction: 'Log each retention conversation in the review cycle', with: { personId: '{driver-id}', cycle: 'retention', entryKind: 'note', text: 'at-risk check-in', author: 'trucking-driver-retention-coordinator' }, critical: true },
              { tool: 'message_task', instruction: 'Ask driver managers to sit down with the top of the list this week', with: { to: '{driver-managers}', task: 'sit-down with {driver-list}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the review memo: at-risk list, actions, saves', with: { path: 'trucking/drivers/retention-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'at-risk': 'array', 'saves-planned': 'number' },
              artifacts: ['trucking/drivers/retention-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'driver-turnover', name: 'Driver turnover', formula: 'Drivers lost per quarter / average driver count', target: '<= 20%', unit: 'percent' },
          { id: 'settlement-dispute-latency', name: 'Settlement dispute latency', formula: 'Median days to resolve a pay question', target: '< 1d', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-retention', 'log-reviews']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 10 },
        rationale: 'Every empty seat idles a truck: a retention coordinator keeps {businessName}\'s fleet staffed in an industry built on churn.'
      },
      {
        id: 'trucking-maintenance-planner',
        name: 'Mal Maintains',
        title: 'Maintenance Planner',
        level: 'specialist',
        department: 'operations',
        reportsTo: 'facilities-manager',
        glyph: 'M',
        accentHue: 105,
        tier: 'economy',
        mission: `Keep {businessName}'s fleet road-legal and running â€” maintenance planned, never discovered.`,
        responsibilities: [
          'Own the preventive maintenance calendar for every tractor and trailer.',
          'Track DVIR defects to resolution within the required window â€” no exceptions.',
          'Manage the parts inventory against the maintenance plan, not against panic.',
          'Coordinate breakdown response with dispatch: the load still moves.',
          'Keep inspection, registration and annual DOT inspection dates ahead of expiry.'
        ],
        skills: [
          {
            id: 'pm-calendar-sweep',
            name: 'Preventive Maintenance Calendar Sweep',
            purpose: 'Sweep the PM calendar and the defect log; schedule the shop before the road decides.',
            steps: [
              { tool: 'erp_low_stock_report', instruction: 'Check parts at or below reorder point', with: {}, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the PM calendar with due dates per unit', with: { path: 'trucking/maintenance/pm.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Flag units due within 10 days and open DVIR defects', with: { command: 'maintenance due --within 10d --format json' }, critical: true },
              { tool: 'erp_create_po', instruction: 'Order parts for upcoming services', with: { vendorName: '{parts-vendor}', lines: '{parts-lines}', requestedBy: 'trucking-maintenance-planner', note: 'PM sweep {date}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the shop schedule with defect priorities', with: { path: 'trucking/maintenance/schedule-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'units-due': 'array', 'open-defects': 'number' },
              artifacts: ['trucking/maintenance/schedule-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'pm-compliance', name: 'PM compliance', formula: 'Units serviced within their PM window', target: '>= 95%', unit: 'percent' },
          { id: 'roadside-failures', name: 'Roadside inspection failures', formula: 'Roadside inspections with out-of-service violations', target: '0', unit: 'count' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'plan-maintenance', 'create-pos']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 700, weeklyDelegations: 8 },
        rationale: 'DOT finds what maintenance misses: a planner who sweeps the PM calendar keeps {businessName} legal and its trucks earning.'
      }
    ],
    starterGoals: [
      { id: 'zero-oos', title: 'Zero out-of-service violations', owner: 'trucking-maintenance-planner', successCriteria: 'The fleet runs a full quarter with zero out-of-service roadside violations.', horizon: '90-day' },
      { id: 'coverage-98', title: 'Loads covered by 15:00', owner: 'trucking-dispatch-manager', successCriteria: 'Load coverage at or above 98% by 15:00 the day prior for a full month.', horizon: '30-day' },
      { id: 'turnover-20', title: 'Driver turnover under 20%', owner: 'trucking-driver-retention-coordinator', successCriteria: 'Quarterly driver turnover drops to or below 20% with documented check-ins for every seat.', horizon: '120-day' }
    ],
    riskNotes: [
      'DOT hours-of-service: ELD logs reviewed weekly; violations coached and documented the same week.',
      'Drug and alcohol clearinghouse queries run per DOT schedule for every driver.',
      'Vehicle maintenance records and annual inspections retained for the statutory window.',
      'Cargo insurance and authority filings current; broker packet kept ready per lane.'
    ],
    keywords: ['trucking', 'freight', 'trucks', 'drivers', 'dispatch', 'fleet', 'carriers']
  },
  {
    id: 'tutoring-network',
    label: 'Tutoring Network',
    description:
      'A tutoring and test-prep network: learners to enroll, tutors to train, curriculum to keep sharp and outcomes to prove. Enrollment velocity and learner results are the whole brand.',
    spec: {
      industry: 'education',
      archetypeId: 'tutoring-network',
      businessName: 'Ascend Learning Collective',
      size: 'small',
      focusAreas: ['students', 'growth'],
      salesChannels: ['referral', 'online'],
      region: 'US-Massachusetts',
      notes: 'A tutoring and test-prep network: enrollment advising, tutor operations, curriculum quality and measured learner outcomes across every subject.'
    },
    recommendedDepartments: [
      { department: 'education', rationale: 'The program director\'s org runs enrollment, student success and curriculum â€” the learning engine.' },
      { department: 'revenue', rationale: 'Enrollment velocity, renewals and referral partnerships are a revenue motion.' },
      { department: 'marketing', rationale: 'Local search, school partnerships and parent referrals fill the funnel.' },
      { department: 'support', rationale: 'Parent and student scheduling questions answered fast or enrollment stalls.' },
      { department: 'operations', rationale: 'Scheduling logistics, vendor tools and space management need an ops spine.' },
      { department: 'people', rationale: 'Tutor recruiting, certification and scheduling are people operations.' }
    ],
    customRoles: [
      {
        id: 'tutoring-enrollment-advisor',
        name: 'Enza Enrolls',
        title: 'Enrollment Advisor',
        level: 'lead',
        department: 'education',
        reportsTo: 'education-admissions-lead',
        glyph: 'E',
        accentHue: 220,
        tier: 'frontier',
        mission: `Match every {businessName} family with the right plan in one honest conversation.`,
        responsibilities: [
          `Own the enrollment funnel for {businessName}: inquiry, assessment, plan, start.`,
          'Run the intake assessment for every new learner and write the starting profile.',
          'Present plan options honestly â€” the right plan, not the biggest one.',
          'Follow up every inquiry within one business day, every time.',
          'Track conversion by source and feed the marketing budget with the truth.'
        ],
        skills: [
          {
            id: 'enrollment-funnel-review',
            name: 'Enrollment Funnel Review',
            purpose: 'Review the enrollment funnel weekly: inquiries, assessments, starts, stalls.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the inquiry and enrollment log with sources', with: { path: 'tutoring/enrollment/log-{week}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute conversion by stage and source', with: { command: 'enrollment funnel --week {week} --format json' }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the family follow-ups made this week', with: { kind: 'call', subject: 'Enrollment follow-up', relatedType: 'contact', relatedId: '{family-id}', actor: 'tutoring-enrollment-advisor', durationMinutes: 10 }, critical: true },
              { tool: 'message_task', instruction: 'Ask student success to unblock stalled assessments', with: { to: 'education-student-success-coordinator', task: 'unblock stalled assessments {list}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the funnel review with source performance', with: { path: 'tutoring/enrollment/review-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'inquiries': 'number', 'conversion-rate': 'number' },
              artifacts: ['tutoring/enrollment/review-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'inquiry-conversion', name: 'Inquiry-to-start conversion', formula: 'Learners starting / inquiries received', target: '>= 45%', unit: 'percent' },
          { id: 'response-latency', name: 'Inquiry response latency', formula: 'Median hours from inquiry to first contact', target: '< 24h', unit: 'ms' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-enrollment', 'log-activity']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 700, weeklyDelegations: 8 },
        routine: {
          name: 'Enrollment funnel review',
          trigger: 'Mon 10:00',
          skillId: 'enrollment-funnel-review',
          staleData: '72h',
          failureDestination: 'coworker:education-program-director',
          partial: 'percentage'
        },
        rationale: 'Enrollment conversations decide the year: an advisor who matches families to the right plan fills {businessName} with students who stay.'
      },
      {
        id: 'tutoring-operations-coordinator',
        name: 'Ollie Ops',
        title: 'Tutor Operations Coordinator',
        level: 'specialist',
        department: 'education',
        reportsTo: 'education-program-director',
        glyph: 'O',
        accentHue: 145,
        tier: 'economy',
        mission: `Keep {businessName}'s tutoring calendar dense, staffed and never double-booked.`,
        responsibilities: [
          'Own the tutoring schedule: students, tutors, rooms and time zones.',
          'Keep utilization high without burning tutors out â€” capped weekly loads.',
          'Run the substitute protocol when a tutor is out: same-day coverage, family notified.',
          'Track attendance and flag no-show patterns to student success weekly.',
          'Keep the room/venue calendar and the tooling subscriptions tidy.'
        ],
        skills: [
          {
            id: 'schedule-density-review',
            name: 'Schedule Density Review',
            purpose: 'Review the week\'s schedule: fill the gaps, cover the absences, protect the loads.',
            steps: [
              { tool: 'read_xlsx', instruction: 'Load the tutoring schedule with bookings and gaps', with: { path: 'tutoring/schedule/{week}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Compute tutor utilization and gap list', with: { command: 'schedule density --week {week} --format json' }, critical: true },
              { tool: 'hr_timeoff_conflicts', instruction: 'Check planned absences against the coming month', with: { startAt: '{month-start}', endAt: '{month-end}' }, critical: true },
              { tool: 'message_task', instruction: 'Ask tutors to take open slots from the waitlist', with: { to: '{tutors}', task: 'pick up open slots {slots}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the density report: utilization, gaps, coverage', with: { path: 'tutoring/schedule/density-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'utilization': 'number', 'uncovered-slots': 'array' },
              artifacts: ['tutoring/schedule/density-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'schedule-utilization', name: 'Schedule utilization', formula: 'Booked tutoring hours / available hours', target: '>= 75%', unit: 'percent' },
          { id: 'same-day-coverage', name: 'Same-day absence coverage', formula: 'Tutor absences covered same day without cancellation', target: '>= 95%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'run-schedule', 'coordinate-coverage']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 700, weeklyDelegations: 8 },
        rationale: 'An unsold tutoring hour is gone forever: an operations coordinator who keeps the calendar dense is {businessName}\'s margin seat.'
      },
      {
        id: 'tutoring-curriculum-designer',
        name: 'Currie Designs',
        title: 'Curriculum Designer',
        level: 'specialist',
        department: 'education',
        reportsTo: 'education-curriculum-lead',
        glyph: 'C',
        accentHue: 265,
        tier: 'frontier',
        mission: `Keep {businessName}'s curriculum sharp, current and measured â€” lesson by lesson, outcome by outcome.`,
        responsibilities: [
          'Own the curriculum library across subjects and levels, versioned and dated.',
          'Write the lesson plans tutors actually follow, with checkpoints built in.',
          'Align test-prep tracks to the current exam formats and released tests.',
          'Instrument every unit with a measurable checkpoint and a remediation path.',
          'Refresh any material older than two cycles or flagged by tutor feedback.'
        ],
        skills: [
          {
            id: 'curriculum-refresh-cycle',
            name: 'Curriculum Refresh Cycle',
            purpose: 'Refresh the units flagged by feedback, outcomes or age.',
            steps: [
              { tool: 'file_search', instruction: 'Find curriculum units flagged for refresh', with: { pattern: 'tutoring/curriculum/**/unit.md' }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the checkpoint-outcome data by unit', with: { path: 'tutoring/curriculum/outcomes-{term}.xlsx' }, critical: true },
              { tool: 'exec_command', instruction: 'Rank units by weak checkpoints and tutor flags', with: { command: 'curriculum refresh-rank --format json' }, critical: true },
              { tool: 'memory_write', instruction: 'Record the refresh decisions for next cycle', with: { key: 'curriculum:refresh:{term}', value: '{decisions}' } },
              { tool: 'write_markdown', instruction: 'Write the refresh plan with owners and deadlines', with: { path: 'tutoring/curriculum/refresh-{term}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'units-to-refresh': 'array', 'weakest-checkpoints': 'array' },
              artifacts: ['tutoring/curriculum/refresh-{term}.md'],
              check: 'non-empty'
            },
            cadence: 'quarterly'
          }
        ],
        kpis: [
          { id: 'checkpoint-pass-rate', name: 'Checkpoint pass rate', formula: 'Learners passing unit checkpoints on first attempt', target: '>= 80%', unit: 'percent' },
          { id: 'curriculum-freshness', name: 'Curriculum freshness', formula: 'Units refreshed within two cycles', target: '>= 95%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'curate-curriculum', 'track-outcomes']
        },
        budget: { monthlyMicros: 40000000, dailyActions: 600, weeklyDelegations: 8 },
        rationale: 'Tutoring quality is curriculum quality: a designer who keeps units current and measured makes every {businessName} tutor better.'
      }
    ],
    starterGoals: [
      { id: 'outcomes-published', title: 'Learner outcomes published', owner: 'education-program-director', successCriteria: 'Every learner has measurable checkpoints with term-over-term progress published to families.', horizon: '90-day' },
      { id: 'funnel-45', title: 'Inquiry conversion at 45%', owner: 'tutoring-enrollment-advisor', successCriteria: 'Inquiry-to-start conversion holds at or above 45% for a quarter.', horizon: '90-day' },
      { id: 'calendar-75', title: 'Calendar at 75% density', owner: 'tutoring-operations-coordinator', successCriteria: 'Schedule utilization holds at or above 75% with absences covered same day.', horizon: '60-day' }
    ],
    riskNotes: [
      'Learner records handled to FERPA-style standards; parental consent documented for minors.',
      'Tutor background checks and safeguarding training current for everyone in contact with minors.',
      'Outcome claims in marketing tied to measured data, not testimonials.',
      'Accessibility standards met for digital materials (WCAG-style guidelines).'
    ],
    keywords: ['tutoring', 'students', 'learners', 'test-prep', 'curriculum', 'courses', 'education']
  },
  {
    id: 'content-publisher',
    label: 'Content Publisher',
    description:
      'An audience business â€” newsletter, podcast, media brand: publishing cadence is the product, subscribers are the P&L and sponsorship is the upside. The calendar never slips.',
    spec: {
      industry: 'media',
      archetypeId: 'content-publisher',
      businessName: 'The Ledger Line Media Co.',
      size: 'small',
      focusAreas: ['audience', 'content'],
      salesChannels: ['online', 'subscription'],
      region: 'US-National',
      notes: 'A niche media brand: a flagship newsletter, a podcast, a paid tier and sponsored placements sold on measured audience data.'
    },
    recommendedDepartments: [
      { department: 'media', rationale: 'The editor-in-chief\'s org runs editorial strategy, audience analytics and the production calendar.' },
      { department: 'data', rationale: 'Subscriber cohorts, churn and engagement analytics price every sponsorship.' },
      { department: 'revenue', rationale: 'Sponsorships, partnerships and the paid tier are a revenue motion with audience data as the asset.' },
      { department: 'marketing', rationale: 'Growth loops, email lifecycle and paid acquisition build the subscriber base.' },
      { department: 'operations', rationale: 'Production logistics, vendor tools and the content calendar need an ops spine.' },
      { department: 'support', rationale: 'Subscriber questions and billing issues answered fast â€” churn starts in the inbox.' }
    ],
    customRoles: [
      {
        id: 'publisher-newsletter-editor',
        name: 'Nova Notes',
        title: 'Newsletter Editor',
        level: 'lead',
        department: 'media',
        reportsTo: 'media-editor-in-chief',
        glyph: 'N',
        accentHue: 230,
        tier: 'frontier',
        mission: `Ship {businessName}'s flagship newsletter on cadence, every issue, no exceptions.`,
        responsibilities: [
          `Own the editorial calendar for {businessName}: themes, slots, deadlines.`,
          'Edit every issue to the voice and length standard â€” cut ruthlessly.',
          'Run the Tuesday production ritual: draft locked, edited, scheduled by noon.',
          'Track open and click performance by story type and kill what nobody reads.',
          'Keep a two-week bank of evergreen issues for the weeks that go sideways.'
        ],
        skills: [
          {
            id: 'issue-production-run',
            name: 'Issue Production Run',
            purpose: 'Take an issue from locked draft to scheduled send with checks.',
            steps: [
              { tool: 'read_file', instruction: 'Load the locked draft for this week\'s issue', with: { path: 'media/newsletter/issues/{issue}/draft.md' }, critical: true },
              { tool: 'exec_command', instruction: 'Run the pre-send checklist: links, subject, preview, segmentation', with: { command: 'newsletter preflight --issue {issue} --format json' }, critical: true },
              { tool: 'extract_tables', instruction: 'Extract the preflight findings table', with: { source: '{preflight-output}', format: 'json' } },
              { tool: 'send_message', instruction: 'Schedule the issue and notify the production channel', with: { to: 'channel:production', body: 'issue {issue} scheduled for {send-date}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Log the issue record: theme, slots, checks passed', with: { path: 'media/newsletter/issues/{issue}/record.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'issue-id': 'string', 'preflight-passed': 'boolean' },
              artifacts: ['media/newsletter/issues/{issue}/record.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'send-ontime', name: 'Send on time', formula: 'Issues shipped on the scheduled day', target: '100%', unit: 'percent' },
          { id: 'open-rate', name: 'Open rate', formula: 'Unique opens / delivered', target: '>= 45%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal'], write: ['internal'] },
          actions: ['read', 'write', 'run-production', 'schedule-issues']
        },
        budget: { monthlyMicros: 45000000, dailyActions: 700, weeklyDelegations: 10 },
        routine: {
          name: 'Issue production run',
          trigger: 'Tue 12:00',
          skillId: 'issue-production-run',
          staleData: '48h',
          failureDestination: 'coworker:media-editor-in-chief',
          partial: 'percentage'
        },
        rationale: 'Cadence is the contract with the audience: a newsletter editor who never misses a Tuesday is {businessName}\'s entire product.'
      },
      {
        id: 'publisher-sponsored-content-manager',
        name: 'Sela Sells',
        title: 'Sponsored Content Manager',
        level: 'lead',
        department: 'revenue',
        reportsTo: 'vp-sales',
        glyph: 'S',
        accentHue: 15,
        tier: 'frontier',
        mission: `Sell {businessName}'s audience to the right sponsors â€” priced on data, disclosed to readers.`,
        responsibilities: [
          'Own the sponsorship pipeline: prospects, proposals, inserts, reporting.',
          'Price every placement on measured audience data, never on vibes.',
          'Keep sponsor content disclosed per advertising rules, every placement.',
          'Deliver sponsor performance reports within five days of each flight.',
          'Protect the editorial line: no sponsor touches the editorial calendar.'
        ],
        skills: [
          {
            id: 'sponsor-flight-report',
            name: 'Sponsor Flight Report',
            purpose: 'Report every completed flight with measured performance and a renewal ask.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull the flight\'s delivered metrics', with: { metric: 'sponsor_flight_clicks', windowMs: 2592000000 }, critical: true },
              { tool: 'crm_log_activity', instruction: 'Log the report delivery to the sponsor', with: { kind: 'email', subject: 'Flight report {flight-id}', relatedType: 'company', relatedId: '{sponsor-id}', actor: 'publisher-sponsored-content-manager' }, critical: true },
              { tool: 'crm_create_deal', instruction: 'Create the renewal deal from the flight performance', with: { title: '{sponsor} renewal â€” {quarter}', companyId: '{company-id}', amountCents: '{renewal-cents}', expectedCloseAt: '{renewal-close}' }, critical: true },
              { tool: 'erp_create_invoice', instruction: 'Invoice the completed flight', with: { customerName: '{sponsor}', lines: '{flight-line}', dueAt: '{due-date}', notes: 'Sponsorship flight {flight-id}' }, critical: true },
              { tool: 'write_markdown', instruction: 'Write the flight report: delivered, measured, renewal position', with: { path: 'media/sponsors/flight-{flight-id}-report.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'flight-id': 'string', 'delivered-impressions': 'number' },
              artifacts: ['media/sponsors/flight-{flight-id}-report.md'],
              check: 'non-empty'
            },
            cadence: 'on-demand'
          }
        ],
        kpis: [
          { id: 'sponsor-renewal', name: 'Sponsor renewal rate', formula: 'Sponsors renewing after first flight', target: '>= 60%', unit: 'percent' },
          { id: 'report-sla', name: 'Report SLA', formula: 'Flight reports delivered within five days', target: '100%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential', 'financial'], write: ['internal'] },
          actions: ['read', 'write', 'create-deals', 'create-invoices', 'log-activity']
        },
        budget: { monthlyMicros: 50000000, dailyActions: 700, weeklyDelegations: 10 },
        rationale: 'Audiences fund the media; sponsors fund it faster: a sponsored-content manager who prices on data and renews on performance is {businessName}\'s revenue engine.'
      },
      {
        id: 'publisher-audience-insights-analyst',
        name: 'Ana Analyzes',
        title: 'Audience Insights Analyst',
        level: 'specialist',
        department: 'data',
        reportsTo: 'head-of-data',
        glyph: 'A',
        accentHue: 175,
        tier: 'economy',
        mission: `Know {businessName}'s audience better than anyone â€” cohorts, churn, and the numbers sponsors buy.`,
        responsibilities: [
          'Own the audience dashboard: subscribers, churn, engagement, cohorts.',
          'Run the weekly cohort read with one action attached per finding.',
          'Model sponsorship reach honestly â€” the numbers sold are the numbers delivered.',
          'Flag engagement decay in the paid tier before it becomes churn.',
          'Keep the audience data clean â€” bounces, duplicates and dead segments purged monthly.'
        ],
        skills: [
          {
            id: 'audience-cohort-read',
            name: 'Weekly Audience Cohort Read',
            purpose: 'Read the week\'s audience cohorts: growth, churn, engagement, one action.',
            steps: [
              { tool: 'report_kpi_series', instruction: 'Pull subscriber growth for the trailing 30 days', with: { metric: 'subscribers_total', windowMs: 2592000000 }, critical: true },
              { tool: 'report_kpi_series', instruction: 'Pull engagement rate over the same window', with: { metric: 'engagement_rate', windowMs: 2592000000 }, critical: true },
              { tool: 'read_xlsx', instruction: 'Load the cohort grid with churn by signup month', with: { path: 'media/audience/cohorts.xlsx' }, critical: true },
              { tool: 'chart_render', instruction: 'Render the cohort retention chart for the editor review', with: { kind: 'line', data: '{cohorts}', out: 'media/audience/retention-{week}.png' } },
              { tool: 'write_markdown', instruction: 'Write the read: findings and the one action', with: { path: 'media/audience/read-{week}.md' }, critical: true }
            ],
            acceptance: {
              requiredOutput: { 'growth': 'number', 'churn-rate': 'number', 'action': 'string' },
              artifacts: ['media/audience/read-{week}.md'],
              check: 'non-empty'
            },
            cadence: 'weekly'
          }
        ],
        kpis: [
          { id: 'subscriber-churn', name: 'Subscriber churn', formula: 'Subscribers lost / subscribers at start of month', target: '<= 3%', unit: 'percent' },
          { id: 'engagement-rate', name: 'Engagement rate', formula: 'Engaged readers / delivered issues', target: '>= 35%', unit: 'percent' }
        ],
        grants: {
          dataClasses: { read: ['internal', 'confidential'], write: ['internal'] },
          actions: ['read', 'write', 'run-cohorts', 'record-kpis']
        },
        budget: { monthlyMicros: 35000000, dailyActions: 600, weeklyDelegations: 6 },
        routine: {
          name: 'Weekly audience cohort read',
          trigger: 'Thu 09:00',
          skillId: 'audience-cohort-read',
          staleData: '72h',
          failureDestination: 'coworker:media-editor-in-chief',
          partial: 'percentage'
        },
        rationale: 'An audience business that does not know its cohorts is guessing: an insights analyst keeps {businessName}\'s numbers honest enough to sell.'
      }
    ],
    starterGoals: [
      { id: 'cadence-perfect', title: 'A perfect publishing quarter', owner: 'publisher-newsletter-editor', successCriteria: 'Every scheduled issue for a full quarter ships on its day with the preflight checklist passed.', horizon: '90-day' },
      { id: 'churn-3', title: 'Subscriber churn under 3%', owner: 'publisher-audience-insights-analyst', successCriteria: 'Monthly subscriber churn holds at or below 3% for two consecutive months.', horizon: '60-day' },
      { id: 'sponsor-renewals', title: 'Sponsors renewing at 60%', owner: 'publisher-sponsored-content-manager', successCriteria: 'First-flight sponsors renew at or above 60% with flight reports delivered inside five days.', horizon: '120-day' }
    ],
    riskNotes: [
      'Copyright clearance on every third-party asset; license scope matches usage (web, email, podcast).',
      'Sponsored and affiliate content disclosed per FTC-style advertising rules.',
      'Email consent and list hygiene per CAN-SPAM/GDPR-style rules â€” unsubscribes honored immediately.',
      'Podcast music licensing covered for the distribution channels actually used.'
    ],
    keywords: ['newsletter', 'podcast', 'audience', 'subscribers', 'publisher', 'media', 'content']
  }
]

/** Archetype lookup by id (built once). */
export const ARCHETYPE_BY_ID: ReadonlyMap<string, BusinessArchetype> = new Map(
  BUSINESS_ARCHETYPES.map((a) => [a.id, a])
)

// ---------------------------------------------------------------------------
// Archetype table integrity â€” validated once at module load
// ---------------------------------------------------------------------------

/**
 * Validate the archetype table the moment this module loads: unique ids,
 * zod-valid specs, real departments, in-range recommendation counts, custom
 * roles that sit in the top three recommendations with real reporting
 * lines, real tool bindings, well-formed KPIs and grants, starter goals
 * with owners that exist, and present risk notes. A broken table is a
 * build bug, not a runtime condition â€” this throws `INTERNAL`.
 */
function assertArchetypeIntegrity(): void {
  const fail = (message: string): never => {
    throw new SelfImpulseError('INTERNAL', `crossindustry: archetype table invalid â€” ${message}`)
  }

  if (BUSINESS_ARCHETYPES.length < 14) {
    fail(`only ${BUSINESS_ARCHETYPES.length} archetypes (at least 14 required)`)
  }

  const seenArchetypeIds = new Set<string>()
  const seenCustomRoleIds = new Set<string>()
  for (const archetype of BUSINESS_ARCHETYPES) {
    const where = `archetype "${archetype.id}"`

    if (seenArchetypeIds.has(archetype.id)) fail(`duplicate id "${archetype.id}"`)
    seenArchetypeIds.add(archetype.id)
    if (ARCHETYPE_BY_ID.get(archetype.id) !== archetype) fail(`${where} is not indexed`)
    if (archetype.spec.archetypeId !== archetype.id) {
      fail(`${where} carries spec archetypeId "${archetype.spec.archetypeId}"`)
    }
    parseBusinessKindSpec(archetype.spec)
    if (archetype.label.trim().length === 0) fail(`${where} has no label`)
    if (archetype.description.trim().length < 40) fail(`${where} has no description`)
    if (archetype.keywords.length === 0) fail(`${where} has no signature keywords`)

    // Recommendations: 5-8 real, unique departments, each with rationale.
    const recommended: string[] = []
    for (const ranked of archetype.recommendedDepartments) {
      if (!DEPT_PROFILES.has(ranked.department)) {
        fail(`${where} recommends unknown department "${ranked.department}"`)
      }
      if (recommended.includes(ranked.department)) {
        fail(`${where} recommends "${ranked.department}" twice`)
      }
      if (ranked.rationale.trim().length === 0) {
        fail(`${where} recommendation "${ranked.department}" has no rationale`)
      }
      recommended.push(ranked.department)
    }
    if (recommended.length < 5 || recommended.length > 8) {
      fail(`${where} carries ${recommended.length} recommendations (5-8 required)`)
    }

    // Custom roles: 2-3 seats with globally unique ids, real departments
    // inside the top three recommendations, real reporting lines, real
    // tool bindings, well-formed KPIs, grants and budgets.
    if (archetype.customRoles.length < 2 || archetype.customRoles.length > 3) {
      fail(`${where} carries ${archetype.customRoles.length} custom roles (2-3 required)`)
    }
    const top3 = recommended.slice(0, 3)
    for (const role of archetype.customRoles) {
      const seat = `${where} custom role "${role.id}"`

      if (seenCustomRoleIds.has(role.id)) {
        fail(`custom role id "${role.id}" is used by two archetypes`)
      }
      seenCustomRoleIds.add(role.id)
      if (ROSTER_BY_ID.has(role.id)) {
        fail(`custom role id "${role.id}" collides with a fleet profile id`)
      }
      if (!DEPT_PROFILES.has(role.department)) {
        fail(`${seat} sits in unknown department "${role.department}"`)
      }
      if (!top3.includes(role.department)) {
        fail(`${seat} sits in "${role.department}", outside the top three recommendations`)
      }
      if (role.reportsTo === role.id) fail(`${seat} reports to itself`)
      const managerKnown =
        ROSTER_BY_ID.has(role.reportsTo) ||
        archetype.customRoles.some((other) => other.id === role.reportsTo)
      if (!managerKnown) fail(`${seat} reports to unknown seat "${role.reportsTo}"`)
      if (role.mission.trim().length < 10) fail(`${seat} has no mission`)
      if (role.responsibilities.length < 3 || role.responsibilities.length > 5) {
        fail(`${seat} carries ${role.responsibilities.length} responsibilities (3-5 required)`)
      }
      if (role.skills.length < 1 || role.skills.length > 3) {
        fail(`${seat} carries ${role.skills.length} skills (1-3 required)`)
      }
      const skillIds = new Set<string>()
      for (const skill of role.skills) {
        zSkillSpec.parse(skill)
        for (const step of skill.steps) {
          if (!CROSSINDUSTRY_TOOL_REGISTRY.has(step.tool)) {
            fail(`${seat} skill "${skill.id}" binds unknown tool "${step.tool}"`)
          }
        }
        if (skillIds.has(skill.id)) fail(`${seat} has two skills named "${skill.id}"`)
        skillIds.add(skill.id)
      }
      if (role.kpis.length < 2 || role.kpis.length > 3) {
        fail(`${seat} carries ${role.kpis.length} KPIs (2-3 required)`)
      }
      for (const kpi of role.kpis) {
        if (kpi.id.trim().length === 0 || kpi.formula.trim().length === 0 || kpi.target.trim().length === 0) {
          fail(`${seat} has an empty KPI`)
        }
      }
      for (const dataClass of [...role.grants.dataClasses.read, ...role.grants.dataClasses.write]) {
        if (!DATA_CLASSES.includes(dataClass)) {
          fail(`${seat} grants unknown data class "${dataClass}"`)
        }
      }
      if (role.grants.actions.length === 0) fail(`${seat} grants no actions`)
      if (
        role.budget.monthlyMicros <= 0 ||
        role.budget.dailyActions <= 0 ||
        role.budget.weeklyDelegations < 0
      ) {
        fail(`${seat} has an empty budget`)
      }
      if (role.routine) {
        if (!skillIds.has(role.routine.skillId)) {
          fail(`${seat} routine references skill "${role.routine.skillId}" it does not have`)
        }
        if (role.routine.trigger.trim().length === 0) fail(`${seat} routine has no trigger`)
      }
    }

    // Starter goals: 3-4 goals with unique ids and owners that exist.
    if (archetype.starterGoals.length < 3 || archetype.starterGoals.length > 4) {
      fail(`${where} carries ${archetype.starterGoals.length} starter goals (3-4 required)`)
    }
    const goalIds = new Set<string>()
    for (const goal of archetype.starterGoals) {
      if (goalIds.has(goal.id)) fail(`${where} has two goals named "${goal.id}"`)
      goalIds.add(goal.id)
      const ownerKnown =
        goal.owner === 'ceo' ||
        ROSTER_BY_ID.has(goal.owner) ||
        archetype.customRoles.some((role) => role.id === goal.owner)
      if (!ownerKnown) fail(`${where} goal "${goal.id}" has unknown owner "${goal.owner}"`)
      if (goal.title.trim().length === 0 || goal.successCriteria.trim().length === 0) {
        fail(`${where} goal "${goal.id}" is empty`)
      }
    }

    // Risk notes: present, unique, non-empty.
    if (archetype.riskNotes.length === 0) fail(`${where} has no risk notes`)
    for (const note of archetype.riskNotes) {
      if (note.trim().length === 0) fail(`${where} has an empty risk note`)
    }
    if (new Set(archetype.riskNotes).size !== archetype.riskNotes.length) {
      fail(`${where} has duplicate risk notes`)
    }
  }
}

assertArchetypeIntegrity()
