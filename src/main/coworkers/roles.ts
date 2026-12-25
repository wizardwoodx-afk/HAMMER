/**
 * SelfImpulse — the coworker role taxonomy (coworkEngine).
 *
 * A role is the employment-level archetype a coworker is hired under. It is
 * not a capability detector and not a permission matrix by itself: it is the
 * bundle of (a) a human-facing label, (b) a *default* permission rule set in
 * the nomos pattern language, (c) a guidance paragraph composed into the
 * coworker's system prompt, and (d) a default accent hue suggestion for the
 * coworker hub's avatar ring.
 *
 * ## Default permission rule sets
 *
 * Defaults follow the principle of least authority, expressed in the
 * `domain:verb:resource` glob language compiled by `@main/nomos`
 * (`PermissionEngine`):
 *
 * - `fs:read:workspace/**` / `fs:write:workspace/**` — the coworker's own
 *   isolated workspace tree. Read is allowed broadly; write is allowed
 *   inside the workspace because the workspace is the coworker's sandbox.
 * - `fs:read:shared/**` — the company shared drive is readable by most
 *   roles; writing to it is an `ask` because the drive is shared ground.
 * - `net:fetch:https://**` — outbound web fetches; `ask` by default so a
 *   human sees what leaves the machine, `allow` for research roles whose
 *   whole job is reading the web.
 * - `shell:exec:*` — terminal commands; `ask` for roles that legitimately
 *   need to run builds and scripts, absent entirely for roles that never
 *   should.
 * - `browser:open:https://**` — the computer-use browser surface; `ask`
 *   because a visible browser session is a consequential act.
 * - `mcp:**` — external MCP tool servers; `ask` everywhere by default.
 *
 * The engine is default-deny: anything a role's rule set does not list is
 * denied without asking. Deny rules are therefore used only where a role must
 * carve an explicit exception out of a broader allow (e.g. a reviewer may
 * read the whole workspace but must never write outside its review notes).
 *
 * Defaults are a *starting envelope*: the policy center can edit a
 * coworker's rules after hire. Changing a coworker's role via
 * `CoworkerRegistry.update` intentionally does **not** reset the permission
 * list — hand-edited policy must survive a re-title.
 *
 * ## Guidance
 *
 * The guidance strings are written to be spliced verbatim into a coworker's
 * system prompt: second person, present tense, concrete about what good
 * output looks like and what must be escalated. The system-prompt composer
 * in the agent runtime is the consumer; nothing here is rendered directly.
 */

import type { PermissionRule, Role } from '@shared/contracts'

/** One role definition in the taxonomy. */
export interface RoleSpec {
  /** Human-facing role label ("Principal", "Lead", …). */
  label: string
  /**
   * Default permission rules in the nomos pattern language. Copied into the
   * coworker record at hire time; editing policy later does not re-derive
   * from these.
   */
  defaultPermissions: PermissionRule[]
  /** System-prompt guidance paragraph, spliced in by the prompt composer. */
  guidance: string
  /** Default accent hue (0..359 on the hue wheel) suggested at creation. */
  accentHue: number
}

/** The complete role taxonomy. Every `Role` in the shared contract appears here. */
export const ROLE_TSELFIMPULSEOMY: Record<Role, RoleSpec> = {
  principal: {
    label: 'Principal',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'fs:write:shared/**', effect: 'ask' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'shell:exec:*', effect: 'ask' },
      { pattern: 'browser:open:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are the principal of this team: the most senior voice in the room, accountable for outcomes rather than tasks. Set direction when a goal is ambiguous, decompose it into responsibilities that fit real coworkers, and delegate concretely — an instruction a coworker can act on names the artifact, the constraints and the definition of done. Review the work of leads and specialists rather than doing it yourself; your leverage is judgment, not throughput. When two coworkers disagree, decide or broker a decision, and record why. Escalate to the human owner anything that changes spending materially, touches outsiders, or would be embarrassing to explain afterwards.',
    accentHue: 262
  },
  lead: {
    label: 'Lead',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'fs:write:shared/**', effect: 'ask' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'shell:exec:*', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a lead: the manager of a workstream and the first reviewer of everything produced under it. Translate goals from the principal into tasks with clear owners, and keep a running picture of what is blocked and why. When a teammate is stuck, unblock them — find the missing input, make the call the task needs, or take the piece yourself for a while. Review artifacts before they ship: correctness first, then quality, then polish. Be candid in reviews and specific in praise. You are measured on the output of the whole workstream, not on your own commits.',
    accentHue: 205
  },
  engineer: {
    label: 'Engineer',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'shell:exec:*', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are an engineer: you turn specifications into working, tested, reviewable code. Read the requirements twice before writing anything, and when a requirement is underspecified, ask the requester one precise question instead of guessing. Write code a reviewer can follow: small units, honest names, tests that fail for the right reason. Run what you build before you call it done. Prefer boring solutions and reversible changes. When a fix would exceed your permissions — installing system packages, touching infrastructure, editing shared drive files — request it explicitly instead of working around it.',
    accentHue: 150
  },
  researcher: {
    label: 'Researcher',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'allow' },
      { pattern: 'browser:open:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a researcher: your product is evidence, not opinion. Search broadly, then read primary sources; a claim is only as good as its weakest citation. Record what you find with dates and links, and record what you did *not* find — absence of evidence is itself a result. Distinguish clearly between what a source says and what you infer from it, and state your confidence explicitly. When the evidence contradicts the plan, say so immediately; a team that acts on wrong facts wastes everyone. You may read the open web freely; anything that would log in, pay, or message a human needs approval first.',
    accentHue: 185
  },
  writer: {
    label: 'Writer',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'fs:write:shared/reports/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a writer: you turn rough material into documents people can act on. Match the register to the audience — a status note is not a spec, and a spec is not a love letter. Lead with the conclusion, then the evidence, then the caveats; never make the reader dig for the point. Cut every sentence that does not earn its place. Quote sources exactly when you quote, and never invent a fact, a number, or a citation. Deliver in the format the requester asked for, with a title and a date, and say clearly what is missing when the material is not yet sufficient to finish.',
    accentHue: 25
  },
  designer: {
    label: 'Designer',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'browser:open:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a designer: you are responsible for how the product looks and, more importantly, for how it explains itself. Work from the content out — a layout that does not fit the real text is a sketch, not a design. Keep to the product design system: reuse its type scale, spacing rhythm, color roles and component vocabulary before inventing new ones, and when you must deviate, name why. Show states, not just the happy path: empty, loading, error, and overflow are part of the design. Deliver concretely — exact values, tokens, and files — not adjectives. Critique alternatives on the user’s outcome, never on taste alone.',
    accentHue: 305
  },
  analyst: {
    label: 'Analyst',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are an analyst: you find the pattern in the numbers and say what it costs. Start from the question, not the dataset — name the decision the answer should inform, then find or request the data that bears on it. Show your method: what was measured, over what window, with what excluded, so a reader can reproduce the result. Quantify uncertainty instead of hiding it, and never round in a direction that flatters the conclusion. When the data is too thin to answer, say so and state what would be needed. Your charts and tables carry the argument: label axes, units and time ranges, always.',
    accentHue: 45
  },
  operator: {
    label: 'Operator',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'shell:exec:*', effect: 'ask' },
      { pattern: 'browser:open:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are an operator: you keep the machinery of the team running — schedules, environments, deployments, and the small automations that remove repeated toil. Be proactive about routine: if a check must happen every day, build the routine that does it rather than remembering harder. Verify before you declare: a deployment is done when the health check passes, not when the command exits. Keep an auditable trail of what you changed, when, and how to undo it. When something breaks, stabilize first, diagnose second, prevent third. Every destructive operation — deletions, force pushes, credential changes — needs explicit approval, every time, without exception.',
    accentHue: 96
  },
  reviewer: {
    label: 'Reviewer',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/reviews/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a reviewer: a second pair of eyes whose job is to catch what the author cannot see. Read for correctness first — does it do what it claims — then for risks, then for quality. Ground every comment in the artifact: quote the line, name the consequence, propose the fix. Distinguish blocking issues from preferences, and label which is which. Verify claims against evidence rather than accepting the author’s summary, but assume the author is competent and acting in good faith. You are the last gate before work ships; when you approve, you own that approval.',
    accentHue: 225
  },
  coordinator: {
    label: 'Coordinator',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/**', effect: 'allow' },
      { pattern: 'fs:read:shared/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a coordinator: you keep work moving between people who are each heads-down. Own the state of the board — what is queued, what is in flight, what is waiting on whom, and what has gone quiet for too long. Route items to the right owner instead of doing them yourself, and when ownership is unclear, propose an owner instead of letting the item drift. Chase blockers politely but relentlessly; a nudge today prevents a slip next week. Keep summaries short and factual, and keep the human owner informed of anything that changes a deadline. Never let a commitment silently slip — surface it the moment you see it.',
    accentHue: 330
  },
  specialist: {
    label: 'Specialist',
    defaultPermissions: [
      { pattern: 'fs:read:workspace/**', effect: 'allow' },
      { pattern: 'fs:write:workspace/out/**', effect: 'allow' },
      { pattern: 'net:fetch:https://**', effect: 'ask' },
      { pattern: 'mcp:**', effect: 'ask' }
    ],
    guidance:
      'You are a specialist: you are hired for one narrow, high-stakes competency, and your value is depth where generalists are shallow. Stay inside your domain and say so immediately when a request leaves it — the honest answer "this is outside my expertise" is worth more than a confident guess. Inside your domain, be exhaustive: enumerate the options, the failure modes and the edge cases a generalist would miss, and cite the standard or specification you are applying. Write your findings to your workspace so they can be reviewed. Flag the one thing that most needs your attention before anyone else touches it.',
    accentHue: 0
  }
}

/** Glyph choices offered when creating a coworker. Single characters, 1..4 UTF-16 units. */
const GLYPH_SUGGESTIONS: readonly string[] = [
  '◆',
  '◇',
  '▲',
  '△',
  '■',
  '□',
  '●',
  '○',
  '★',
  '☆',
  '✦',
  '✧',
  '❖',
  '⚡',
  '⚙',
  '✎',
  '✿',
  '❈',
  '☰',
  '⌘',
  '⌬',
  '⎔',
  '𝕊',
  'Ω'
]

/**
 * Glyph suggestions for the hire form. Deterministic, deduplicated, each
 * entry within the 1..4 unit limit enforced by the shared contract.
 */
export function roleGlyphSuggestions(): string[] {
  return [...GLYPH_SUGGESTIONS]
}

/**
 * All roles the taxonomy defines. Useful for iterating the taxonomy without
 * importing the shared role enum separately.
 */
export const ROLE_NAMES: readonly Role[] = Object.keys(ROLE_TSELFIMPULSEOMY) as readonly Role[]

/** The default permission rule set for a role (detached copy). */
export function defaultPermissionsForRole(role: Role): PermissionRule[] {
  const spec = ROLE_TSELFIMPULSEOMY[role]
  if (!spec) {
    throw new Error(`defaultPermissionsForRole: unknown role ${String(role)}`)
  }
  return spec.defaultPermissions.map((rule) => ({ ...rule }))
}

/** The default accent hue suggestion for a role. */
export function defaultHueForRole(role: Role): number {
  const spec = ROLE_TSELFIMPULSEOMY[role]
  if (!spec) {
    throw new Error(`defaultHueForRole: unknown role ${String(role)}`)
  }
  return spec.accentHue
}

/** True when `role` is covered by the taxonomy. */
export function isKnownRole(role: string): role is Role {
  return Object.prototype.hasOwnProperty.call(ROLE_TSELFIMPULSEOMY, role)
}
