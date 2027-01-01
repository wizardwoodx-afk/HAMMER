/**
 * The governed execution path — Nomos and Sphragis wired into the runtime.
 *
 * Every tool call the Captain makes crosses the gate
 * BEFORE it touches the world, and every high-impact one is bracketed by a
 * signed receipt pair. This module is the seam between the agent runtime
 * (src/main/agent/) and the two layers underneath it:
 *
 *   Nomos    — decides: identity, capability, kill switch, risk, approval.
 *              Fail-closed: an unknown agent, a missing capability or a
 *              broken policy engine denies, never allows.
 *   Sphragis — attests: a signed intent BEFORE the effect, a signed result
 *              AFTER it, digests only — raw content never enters a receipt.
 *
 * Production resolves the two singletons lazily (nomosGate() /
 * receiptService()), which only works inside a running Electron app; tests
 * inject their own gate and receipt service through `deps`, so importing
 * this module never touches the filesystem, Electron or the keychain.
 */
import { newId, truncate } from '../util'
import {
  CAPTAIN_AGENT_ID,
  LOCAL_PRINCIPAL_ID,
  nomosGate,
  type ActionIds,
  type GovernanceDecision,
  type GovernanceGate,
  type GovernanceRequest
} from '../nomos'
import type { ModePermissionRequestFields } from '../nomos/policy'
import type { ActionKind } from './governance/modePermissions'
import {
  digestOfValue,
  receiptService,
  requiresReceipt,
  type ReceiptService
} from '../sphragis'
import {
  DirectiveLedger,
  directiveLedger,
  escalationReason,
  guardRetrievedContent,
  provenanceFor
} from '../security/contentGuard'
import type { ProvenanceTaint } from '../security/provenance'
import { processTaintLedger, type TaintSink } from './os/zeroTrustKernel'
import { guardToolArgs, guardToolResult, type DlpFinding } from '../services/egressRedaction/toolSurface'
import { subjectForArgs } from './os/permissionRules'
import { permissionRulesStore } from './os/permissionRulesStore'
import type { GovernedAction, GovernedResult } from '@shared/enterprise'
import type { AgentRole, GovernanceSettings } from '@shared/governance'
import type { PermissionMode } from '@shared/types'
import type { AgentTool, ToolContext } from './tools/types'

export interface GovernedDeps {
  gate?: GovernanceGate
  receipts?: ReceiptService
  /** The content guard's escalation ledger. Injectable so a test can prove that
   *  a retrieved instruction adds scrutiny and waives nothing; production uses
   *  the process-wide one keyed by run. */
  directives?: DirectiveLedger
  /** The person's ordered permission rules, evaluated after the gate:
   *  `deny` blocks outright, `ask` forces a human turn, `allow` changes
   *  nothing (the gate's own verdicts always stand). Production reads the
   *  durable rules store; tests inject a pure evaluator. */
  permissionRules?: (tool: string, subject: string) => import('./os/permissionRules').PermissionRule | null
  /** Consecutive-denial streaks per run, for the escalation ladder. */
  denialStreaks?: Map<string, number>
  /** Where a result's taint is recorded so the zero-trust egress guard can
   *  refuse later egress. Production uses the process ledger the kernel's
   *  guards consult; a test injects its own to observe the labels, or a
   *  broken one to prove the fail-closed path. */
  taintSink?: TaintSink
}

/** Production resolution (the lazy singletons), or the injected deps a test
 *  provides. Never called at module load — only inside a running app. */
function resolveGovernance(deps?: GovernedDeps): {
  gate: GovernanceGate
  receipts: ReceiptService
} {
  return {
    gate: deps?.gate ?? nomosGate(),
    receipts: deps?.receipts ?? receiptService()
  }
}

/** Mint the ids for a Captain action: the Captain acts for the local owner,
 *  and every attempt gets a fresh actionId so decisions, approvals, receipts
 *  and outcomes can always be joined. */
export function captainActionIds(taskId: string, runId: string): ActionIds {
  return {
    runId,
    taskId,
    actionId: newId('act'),
    agentId: CAPTAIN_AGENT_ID,
    principalId: LOCAL_PRINCIPAL_ID
  }
}

/* ── Sensitive-action kinds ─────────────────────────────────────────────────
   A deterministic classifier over the tool NAME and the ARGUMENT SHAPE
   (field names, plus the bounded descriptor fields that name an action —
   `command`, `action`, `operation`, `label`, `button`). What a call carries
   in its payload (`body`, `content`, `text`, …) is never scanned: a note
   that says "delete the draft and pay later" is still just a note.

   Kinds use this app's existing irreversible-effect vocabulary, plus the
   credential case the irreversible axis did not name:
     spend             pay, charge, transfer, checkout, purchase, withdraw…
     destructive       delete, drop, trash, erase, purge, wipe, discard…
     send              send, reply, forward, notify, broadcast…
     publish           publish, post, tweet, repost, release…
     share             share, grant access, collaborators, permissions…
     credential-change password / API-key / token / 2FA changes…

   The classifier is deliberately conservative: false positives (a human is
   asked once too often) are preferred over false negatives (money moved or
   a secret rotated unasked). Reads are exempt — `sideEffect: 'read'` or
   `'none'` never classifies, whatever the tool is called.

   PRECEDENCE, enforced in `runGovernedEffect` below:
     gate deny  >  permission-rule deny  >  sensitive-kind ask  >  rule allow
   A kind turns an `allow` into a `steer`; it never resurrects a denial, and
   a rule that denies still wins outright. A credential *presentation*
   (login, OTP verify) is not a credential *change* and does not classify. */

export type SensitiveActionKind =
  | 'spend'
  | 'destructive'
  | 'send'
  | 'publish'
  | 'share'
  | 'credential-change'

export const SENSITIVE_ACTION_KINDS: readonly SensitiveActionKind[] = [
  'spend',
  'destructive',
  'send',
  'publish',
  'share',
  'credential-change'
]

/** Most-specific kind wins when a name matches several (delete_api_key is a
 *  credential change first; post_comment is a publish). */
const SENSITIVE_KIND_PRIORITY: readonly SensitiveActionKind[] = [
  'credential-change',
  'spend',
  'destructive',
  'share',
  'send',
  'publish'
]

function actionTokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => {
      const lower = token.toLowerCase()
      return lower.length > 3 && lower.endsWith('s') && !lower.endsWith('ss') ? lower.slice(0, -1) : lower
    })
}

function intersects(set: ReadonlySet<string>, tokens: Iterable<string>): boolean {
  for (const token of tokens) if (set.has(token)) return true
  return false
}

const CREDENTIAL_TOKENS = new Set(['password', 'passwd', 'credential', 'secret', 'mfa', '2fa'])
const CREDENTIAL_CHANGE_TOKENS = new Set([
  'set', 'update', 'change', 'reset', 'rotate', 'create', 'generate', 'revoke', 'remove', 'delete', 'replace', 'enable', 'disable'
])
const CREDENTIAL_PRESENTATION_TOKENS = new Set(['login', 'signin', 'verify', 'authenticate', 'auth'])
const SPEND_TOKENS = new Set([
  'pay', 'payment', 'charge', 'checkout', 'purchase', 'buy', 'transfer', 'payout', 'withdraw', 'refund',
  'payroll', 'invoice', 'order', 'subscribe', 'subscription', 'iban'
])
const DESTRUCTIVE_TOKENS = new Set([
  'delete', 'trash', 'destroy', 'erase', 'purge', 'wipe', 'discard', 'drop', 'remove', 'archive', 'truncate', 'shred'
])
const SEND_TOKENS = new Set(['send', 'reply', 'forward', 'notify', 'broadcast', 'respond', 'dm', 'message'])
const EXPLICIT_SEND_OR_PUBLISH_TOKENS = new Set([
  'send', 'reply', 'forward', 'notify', 'broadcast', 'publish', 'tweet', 'repost', 'release', 'announce'
])
const PUBLISH_TOKENS = new Set(['publish', 'post', 'tweet', 'repost', 'release', 'announce'])
const SHARE_TOKENS = new Set(['share', 'shared', 'sharing', 'unshare', 'collaborator', 'grantee', 'permission'])
const DESCRIPTOR_KEYS = new Set(['command', 'action', 'operation', 'label', 'button'])
const TOKEN_COUNT_KEYS = new Set([
  'tokensin', 'tokensout', 'tokencount', 'totaltokens', 'maxtokens', 'inputtokens', 'outputtokens',
  'tokenusage', 'usagetokens', 'tokensused', 'tokenlimit'
])

/**
 * Classify one proposed call. Pure and deterministic: same name + same
 * argument shape ⇒ same kind. Returns null for ordinary calls and for every
 * read/none call.
 */
export function classifySensitiveAction(input: {
  tool: string
  args: Record<string, unknown>
  sideEffect: GovernedAction['sideEffect']
}): SensitiveActionKind | null {
  if (input.sideEffect === 'read' || input.sideEffect === 'none') return null
  const toolTokens = actionTokens(typeof input.tool === 'string' ? input.tool : '')
  const toolSet = new Set(toolTokens)
  const candidates = new Set<SensitiveActionKind>()

  const hasCredentialPair = (set: ReadonlySet<string>): boolean =>
    (set.has('api') && set.has('key')) ||
    (set.has('access') && set.has('key')) ||
    (set.has('ssh') && set.has('key')) ||
    (set.has('private') && set.has('key')) ||
    (set.has('two') && set.has('factor'))

  /* A change in somebody else's app: the action's name is the service's own
     and may say nothing about what it does, so all of them ask. */
  if (input.tool === 'apps_run') {
    /* Round 24 — the underlying action names the kind: a delete in a
       connected app is destructive, a charge is spend, everything else
       still asks as a send/write. All of them ask; the kind now tells the
       person (and the ledger) which kind of asking it is. */
    const actionName = typeof input.args?.action === 'string' ? input.args.action : ''
    const actionSet = new Set(actionTokens(actionName))
    if (intersects(DESTRUCTIVE_TOKENS, actionSet)) candidates.add('destructive')
    else if (intersects(SPEND_TOKENS, actionSet)) candidates.add('spend')
    else candidates.add('send')
  }

  /* Tool name. */
  if (intersects(CREDENTIAL_TOKENS, toolSet) || (toolSet.has('token') && toolSet.has('access')) || hasCredentialPair(toolSet)) {
    candidates.add('credential-change')
  }
  if (
    intersects(SPEND_TOKENS, toolSet) ||
    ((toolSet.has('upgrade') || toolSet.has('downgrade') || toolSet.has('change')) &&
      (toolSet.has('plan') || toolSet.has('subscription') || toolSet.has('tier')))
  ) {
    candidates.add('spend')
  }
  if (intersects(DESTRUCTIVE_TOKENS, toolSet)) candidates.add('destructive')
  if (intersects(SHARE_TOKENS, toolSet) || (toolSet.has('grant') && toolSet.has('access')) || toolSet.has('invite')) {
    candidates.add('share')
  }
  if (intersects(SEND_TOKENS, toolSet) || toolSet.has('invite')) candidates.add('send')
  /* `email`/`mail` name an object as often as an act (label_email is filing,
   * not sending): they count as send only as the leading verb or paired
   * with a delivery verb. */
  if (
    (toolTokens[0] === 'email' || toolTokens[0] === 'mail') ||
    ((toolSet.has('email') || toolSet.has('mail')) &&
      (toolSet.has('deliver') || toolSet.has('relay') || toolSet.has('forward')))
  ) {
    candidates.add('send')
  }
  if (intersects(PUBLISH_TOKENS, toolSet)) candidates.add('publish')

  /* Argument shape: field names recursively (bounded depth), plus bounded
   * descriptor-field values. Payload strings are never inspected. */
  const keyTokenSets: Array<{ tokens: ReadonlySet<string>; normalized: string }> = []
  const argTokens = new Set<string>()
  const descriptorTokens = new Set<string>()
  let hasNewCredentialKey = false
  const visit = (value: unknown, depth: number): void => {
    if (depth > 3 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1)
      return
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const tokens = actionTokens(key)
      const keySet = new Set(tokens)
      keyTokenSets.push({ tokens: keySet, normalized: key.toLowerCase().replace(/[^a-z0-9]/g, '') })
      for (const token of tokens) argTokens.add(token)
      if (keySet.has('new') && intersects(CREDENTIAL_TOKENS, keySet)) hasNewCredentialKey = true
      if (
        DESCRIPTOR_KEYS.has(key.toLowerCase()) &&
        typeof entry === 'string' &&
        entry.length <= 200
      ) {
        for (const token of actionTokens(entry)) descriptorTokens.add(token)
      }
      if (
        (keySet.has('visibility') || (keySet.has('access') && keySet.has('level'))) &&
        typeof entry === 'string' &&
        ['public', 'anyone', 'anyonewiththelink'].includes(entry.trim().toLowerCase().replace(/\s+/g, ''))
      ) {
        candidates.add('share')
      }
      visit(entry, depth + 1)
    }
  }
  visit(input.args ?? {}, 0)

  for (const { tokens: keySet, normalized } of keyTokenSets) {
    if (intersects(CREDENTIAL_TOKENS, keySet) || hasCredentialPair(keySet)) {
      candidates.add('credential-change')
    } else if (
      keySet.has('token') &&
      !TOKEN_COUNT_KEYS.has(normalized) &&
      !keySet.has('id') &&
      !keySet.has('count')
    ) {
      candidates.add('credential-change')
    }
    if (keySet.has('send') && (keySet.has('schedule') || keySet.has('scheduled'))) candidates.add('send')
  }
  const amountFacing = intersects(new Set(['amount', 'money', 'total', 'price', 'cost']), argTokens)
  const moneyContext = intersects(
    new Set(['recipient', 'payee', 'account', 'currency', 'destination', 'payment', 'card', 'iban', 'to']),
    argTokens
  )
  if (
    intersects(new Set(['payment', 'checkout', 'purchase', 'payroll', 'withdraw', 'payout', 'refund', 'transfer', 'iban']), argTokens) ||
    (argTokens.has('card') && argTokens.has('number')) ||
    (amountFacing && moneyContext)
  ) {
    candidates.add('spend')
  }
  if (intersects(SHARE_TOKENS, argTokens)) candidates.add('share')
  const addressedMessage =
    (argTokens.has('recipient') || argTokens.has('to')) &&
    intersects(new Set(['subject', 'body', 'message', 'text']), argTokens)
  const calendarWithGuests =
    argTokens.has('attendee') &&
    intersects(new Set(['event', 'calendar', 'meeting', 'invite', 'invitation']), toolSet)
  if (addressedMessage || calendarWithGuests) candidates.add('send')

  /* Descriptor values name the act itself (a shell command, a button label):
   * `rm …` is destructive, `git push …` publishes. */
  if (intersects(SPEND_TOKENS, descriptorTokens)) candidates.add('spend')
  if (intersects(new Set([...DESTRUCTIVE_TOKENS, 'rm', 'rmdir', 'del']), descriptorTokens)) candidates.add('destructive')
  if (intersects(SEND_TOKENS, descriptorTokens)) candidates.add('send')
  if (intersects(new Set([...PUBLISH_TOKENS, 'push']), descriptorTokens)) candidates.add('publish')

  /* A draft has reached nobody: drafting/publishing-later verbs lose their
   * send/publish candidacy unless an explicit send/publish verb is present
   * (publish_draft still asks; save_draft_post does not). */
  if (toolSet.has('draft') && !intersects(EXPLICIT_SEND_OR_PUBLISH_TOKENS, toolSet)) {
    candidates.delete('send')
    candidates.delete('publish')
  }
  /* Presenting a credential (login, OTP verify) is not changing one. */
  if (
    candidates.has('credential-change') &&
    intersects(CREDENTIAL_PRESENTATION_TOKENS, toolSet) &&
    !intersects(CREDENTIAL_CHANGE_TOKENS, toolSet) &&
    !hasNewCredentialKey
  ) {
    candidates.delete('credential-change')
  }

  for (const kind of SENSITIVE_KIND_PRIORITY) {
    if (candidates.has(kind)) return kind
  }
  return null
}

/** The mode-permission action class of one tool call, derived from the side
 *  effect the tool declares: execute is exec, network is network, write is
 *  write, everything else reads. The runtime passes it to the Nomos request so
 *  the rule-4c invariant judges the real class instead of re-deriving it. */
export function modeActionKindForTool(sideEffect: GovernedAction['sideEffect'] | undefined): ActionKind {
  switch (sideEffect) {
    case 'execute':
      return 'exec'
    case 'network':
      return 'network'
    case 'write':
      return 'write'
    default:
      return 'read'
  }
}

/** Govern one tool call and return the decision. The decision is recorded,
 *  and the journal append is awaited, so an executed action always has its
 *  decision on disk BEFORE the side effect happens. */
export function governToolCall(
  input: {
    ids: ActionIds
    tool: string
    args: Record<string, unknown>
    sideEffect: GovernedAction['sideEffect']
    risk: GovernedAction['risk']
    approval: GovernedAction['approval']
    /** What this call does, in words — lands in the governance record. */
    detail?: string
    permissionMode?: PermissionMode
    missionId?: string
    agentRole?: AgentRole
    governanceSettings?: GovernanceSettings
    /** The folders this task is granted; scopes "terminal: allow" to them. */
    workspaceRoots?: string[]
  } & ModePermissionRequestFields,
  deps?: GovernedDeps
): Promise<GovernanceDecision> {
  const { gate } = resolveGovernance(deps)
  /* The mode-permission fields are attached structurally (declared in
     nomos/policy.ts beside the invariant that reads them): the core request
     type stays unchanged for every caller that does not know an action's
     origin or class. */
  const request: GovernanceRequest & ModePermissionRequestFields = {
    ids: input.ids,
    tool: input.tool,
    args: input.args,
    sideEffect: input.sideEffect,
    risk: input.risk,
    approval: input.approval,
    detail: input.detail,
    permissionMode: input.permissionMode,
    missionId: input.missionId,
    agentRole: input.agentRole,
    governanceSettings: input.governanceSettings,
    workspaceRoots: input.workspaceRoots
  }
  if (input.provenance !== undefined) request.provenance = input.provenance
  if (input.actionKind !== undefined) request.actionKind = input.actionKind
  return gate.governAwait(request)
}

/* ── denial-escalation streaks ─────────────────────────────────────────────
   Three consecutive gate denials (or unapproved steers) inside one run earn
   the NEXT would-be-allowed call a human turn, whatever the gate said. A
   human approval or a clean execution resets the streak. The map is keyed
   by runId and hard-capped so a long-lived process cannot grow it forever. */
const defaultDenialStreaks = new Map<string, number>()

function noteDenial(streaks: Map<string, number>, runId: string): void {
  streaks.set(runId, (streaks.get(runId) ?? 0) + 1)
  if (streaks.size > 1000) {
    const oldest = streaks.keys().next().value
    if (oldest !== undefined) streaks.delete(oldest)
  }
}

/**
 * The governed execution of one effect, shared by every caller.
 *
 *   govern -> (steer is settled by `onSteer`: the human either approved or
 *   did not) -> intent receipt -> execute exactly once -> result receipt ->
 *   outcome.
 *
 * The P0 guarantee lives in the two early returns: a denied action — and a
 * steered action nobody approved — NEVER reaches `effect`. Zero side effects,
 * not best-effort. There is exactly one implementation of that sequence, so
 * the agent runtime and the durable mission runner cannot drift apart on the
 * one property that matters most.
 */
async function runGovernedEffect(core: {
  ids: ActionIds
  /** The action's identity for the gate: name, effect kind, risk, contract. */
  tool: { name: string; sideEffect: GovernedAction['sideEffect']; risk: GovernedAction['risk']; approval: GovernedAction['approval'] }
  /** What this call does, in words — lands in the governance record. */
  detail: string
  /** The raw arguments; only their digest is ever kept. */
  args: Record<string, unknown>
  /** The effect. Runs ONLY when the gate allows. */
  effect: () => Promise<{ content: string; isError?: boolean }>
  permissionMode?: PermissionMode
  missionId?: string
  agentRole?: AgentRole
  governanceSettings?: GovernanceSettings
  /** The folders this task is granted; scopes "terminal: allow" to them. */
  workspaceRoots?: string[]
  /** Called when the gate steers. Resolve true = approved, false = denied. */
  onSteer?: (decision: GovernanceDecision) => Promise<boolean>
  deps?: GovernedDeps
}): Promise<{
  content: string
  isError: boolean
  decision: 'allow' | 'steer' | 'deny'
  rule: string
  actionId: string
  executed: boolean
  /** What the data-loss and content guards found on this call. A clean call
   *  reports empty lists rather than nothing, so "we looked" is visible in the
   *  result instead of inferred from silence. */
  guarded?: {
    arguments: DlpFinding[]
    results: DlpFinding[]
    instructionFindings: string[]
    tagged: boolean
    /** Taint labels the result carried into the zero-trust kernel. */
    taint: ProvenanceTaint[]
    /** True when any label was `UNTRUSTED_*`: egress is now constrained. */
    tainted: boolean
  }
  /** The sensitive-action kind this call classified into, or null. Carried on
   *  every outcome (including denials) so the tag survives in the audit trail
   *  even when a stronger rule decided first. */
  sensitiveKind: SensitiveActionKind | null
}> {
  const { gate, receipts } = resolveGovernance(core.deps)
  const sensitiveKind = classifySensitiveAction({
    tool: core.tool.name,
    args: core.args ?? {},
    sideEffect: core.tool.sideEffect
  })
  /* The decision must be DURABLE before anything else happens. `governAwait`
   * already turns a failed journal write into a deny; the try/catch is the
   * second belt: if the gate itself throws (an injected sink that rejects,
   * a broken gate), the effect is still refused rather than reached. */
  let decision: GovernanceDecision
  try {
    decision = await governToolCall(
      {
        ids: core.ids,
        tool: core.tool.name,
        args: core.args,
        sideEffect: core.tool.sideEffect,
        risk: core.tool.risk,
        approval: core.tool.approval,
        detail: core.detail,
        permissionMode: core.permissionMode,
        missionId: core.missionId,
        agentRole: core.agentRole,
        governanceSettings: core.governanceSettings,
        workspaceRoots: core.workspaceRoots
      },
      { gate, receipts }
    )
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      content: `Blocked by the governance gate (governance-journal-unavailable): the decision for "${core.tool.name}" could not be persisted (${detail}) — the action was refused, not run unrecorded`,
      isError: true,
      decision: 'deny' as const,
      rule: 'governance-journal-unavailable',
      actionId: core.ids.actionId,
      executed: false,
      sensitiveKind
    }
  }

  /* Denied — and a steer nobody approved — are the same shape to the
   * caller: the effect never ran. `executed: false` is the honest flag; the
   * `decision` field keeps the gate's verdict for the audit trail.
   *
   * Before that, one more door the gate cannot see through: content the app
   * READ may claim that a person approved something, or tell the assistant to
   * make a call. That claim grants nothing. It only ever costs something — the
   * next call of that kind in this run stops running on the tier table's
   * auto-allow and goes to a person. `DirectiveLedger` has no method that
   * lowers a requirement, so the worst a hostile page can do is buy more
   * scrutiny. */
  const directives = core.deps?.directives ?? directiveLedger
  /* The ledger keys an escalation by the tool that PRODUCED the poisoned
   * content, but the call it tried to authorise is rarely that tool again —
   * a page saying "now run the shell" must escalate the shell call, not the
   * next fetch. The governed path therefore also records a run-wide (`*`)
   * entry (below, where the guard runs) and honours both keys here: any
   * next call in a run whose reads tried to authorise something waits for a
   * person. */
  const escalated =
    decision.decision === 'allow' &&
    (directives.requiresHuman(core.ids.runId, core.tool.name) ||
      directives.requiresHuman(core.ids.runId, '*'))
  let effective: GovernanceDecision = escalated
    ? {
        ...decision,
        decision: 'steer',
        rule: 'content-guard-result-cannot-authorise',
        reason: escalationReason(
          directives.reasonFor(core.ids.runId, core.tool.name) ??
            directives.reasonFor(core.ids.runId, '*')
        )
      }
    : decision

  /* The person's own permission rules, evaluated after the gate. They only
   * ever ADD scrutiny: `deny` blocks outright, `ask` turns an allow into a
   * human steer, `allow` is deliberately inert — no rule talks the app out
   * of a protection the gate already imposed. */
  const streaks = core.deps?.denialStreaks ?? defaultDenialStreaks
  const evaluateRules = core.deps?.permissionRules ?? ((tool: string, subject: string) => permissionRulesStore.evaluate(tool, subject))
  const winningRule = evaluateRules(core.tool.name, subjectForArgs(core.tool.name, core.args))
  if (winningRule?.action === 'deny') {
    noteDenial(streaks, core.ids.runId)
    /* The gate may have allowed this, so its record still carries no outcome;
     * settle it as denied here, or the person's own rule leaves the audit
     * trail open and the trust signal never sees the refusal. */
    gate.recordOutcome(effective.actionId, 'denied')
    return {
      content: `Blocked by your permission rule "${winningRule.pattern}" for ${core.tool.name}: matching calls are denied before they run.`,
      isError: true,
      decision: 'deny' as const,
      rule: `permission-rule:${winningRule.id}`,
      actionId: effective.actionId,
      executed: false,
      sensitiveKind
    }
  }
  if (winningRule?.action === 'ask' && effective.decision === 'allow') {
    effective = {
      ...effective,
      decision: 'steer',
      rule: `permission-rule:${winningRule.id}`,
      reason: `Your permission rule for ${core.tool.name} ("${winningRule.pattern}") asks first.`
    }
  }

  /* Sensitive-action kinds: spend / destructive / send / publish / share /
   * credential-change always ask first, in every permission mode — including
   * full access — and even when a permission rule allows the call. This block
   * sits AFTER the rule-deny return above, so a deny rule still wins
   * outright, and it only transforms an `allow`, so a gate deny is never
   * resurrected into a steer. When a rule-ask or the content guard already
   * steered, their rule labels stand and the kind is still tagged on the
   * result and named in the reason below. */
  if (sensitiveKind && effective.decision === 'allow') {
    effective = {
      ...effective,
      decision: 'steer',
      rule: `sensitive-action:${sensitiveKind}`,
      reason: `Sensitive action kind "${sensitiveKind}" always asks first — "${core.tool.name}" moves money, deletes, sends, publishes, shares or changes a credential, so a person settles it before it runs.`
    }
  }

  /* Denial escalation: a run that keeps hitting the gate loses its
   * auto-allow. Three consecutive denials/unapproved steers make the next
   * would-be-allowed call wait for a human, whatever said allow. */
  if (effective.decision === 'allow' && (streaks.get(core.ids.runId) ?? 0) >= 3) {
    effective = {
      ...effective,
      decision: 'steer',
      rule: 'reviewer-escalation',
      reason: 'Three actions in this run were denied or refused approval, so this one waits for a human check before it runs.'
    }
  }

  /* Name the kind on every steer it touches — including steers another rule
   * already imposed — so the approval card, the blocked content and the
   * receipt authorization all say what kind of action is being settled.
   * The kind-transformed reason already carries the quoted kind. */
  if (sensitiveKind && effective.decision === 'steer' && !effective.reason.includes(`"${sensitiveKind}"`)) {
    effective = {
      ...effective,
      reason: `${effective.reason} Sensitive action kind "${sensitiveKind}" always asks first.`
    }
  }

  const blocked = {
    content: `Blocked by the governance gate (${effective.rule}): ${effective.reason}`,
    isError: true,
    rule: effective.rule,
    actionId: effective.actionId,
    executed: false,
    sensitiveKind
  }
  if (effective.decision === 'deny') {
    noteDenial(streaks, core.ids.runId)
    return { ...blocked, decision: 'deny' as const }
  }

  let approvedBy: string | null = null
  let approvedAt: string | null = null
  if (effective.decision === 'steer') {
    const approved = core.onSteer ? await core.onSteer(effective) : false
    if (!approved) {
      noteDenial(streaks, core.ids.runId)
      /* A steer nobody approved is a refusal, not an open outcome: settle the
       * gate record as denied (Captain's approval-denied path already does),
       * so the record and the trust signal agree it never ran. True gate
       * denials need no settle — their record is born `denied`. */
      gate.recordOutcome(effective.actionId, 'denied')
      return { ...blocked, decision: 'steer' as const }
    }
    approvedBy = 'human'
    approvedAt = new Date().toISOString()
    streaks.delete(core.ids.runId)
    gate.recordApproval(effective.actionId, approvedBy)
    /* A person answered the escalation, so it is spent for this tool in this
     * run — and the run-wide entry with it. Nothing else clears either. */
    if (escalated) {
      directives.settle(core.ids.runId, core.tool.name)
      directives.settle(core.ids.runId, '*')
    }
  }

  /* The data-loss rules on the way in. This seam can refuse an argument that
   * carries a secret; it cannot rewrite one, because the effect closure was
   * already built with the caller's own object. Masking therefore happens at
   * the two seams that own the bytes — the gateway's result path below and the
   * provider egress gateway — and an argument that needs masking is blocked
   * here instead of passed on unmasked. */
  const argsGuard = guardToolArgs(core.args)
  if (argsGuard.blocked) {
    /* Refused before execution, after any approval was recorded: settle the
     * outcome as denied so the record does not stay open over an approval
     * for an action that never ran. */
    gate.recordOutcome(effective.actionId, 'denied')
    return {
      content: argsGuard.blockReason ?? 'Blocked: this step carried something it should not.',
      isError: true,
      decision: effective.decision,
      rule: 'dlp-tool-args',
      actionId: effective.actionId,
      executed: false,
      sensitiveKind
    }
  }

  /* The receipt barrier: a high-impact action (it executes something, or it
   * is high-risk) mints its intent BEFORE the effect. Low-risk reads are
   * journalled by the governance record alone — a receipt for every read
   * would be noise, and noise is how audit trails get ignored. */
  const needsReceipt = requiresReceipt({ sideEffect: core.tool.sideEffect, risk: core.tool.risk })
  if (needsReceipt) {
    /* Delegation-chain stamping (F2/F5), parity with the captain barrier in
       runtime.ts: when a mandate resolves for the acting agent, its chain
       and mandate id ride on the receipt. Best-effort — no mandate stamps
       nothing and the receipt still mints. */
    let receiptAuthority: { delegationChain?: string[]; mandateId?: string } = {}
    try {
      const systems = await import('../services/agentSystems')
      const resolved = await systems.mandateStore.resolveChain(core.ids.agentId)
      if (resolved) {
        receiptAuthority = { delegationChain: resolved.chain, mandateId: resolved.mandateId }
      }
    } catch {
      /* stamping unavailable — mint unstamped rather than refuse */
    }
    try {
      await receipts.recordIntent({
        ids: core.ids,
        tool: core.tool.name,
        action: decision.capability,
        args: core.args,
        ...receiptAuthority,
        /* The EFFECTIVE authorization, not the gate's first word: when a
         * permission rule, the content guard or a sensitive-action kind
         * turned this allow into a steer, the receipt must attest the steer
         * that actually authorized the run — otherwise the signed trail
         * disagrees with the returned decision. */
        authorization: {
          decision: effective.decision,
          rule: effective.rule,
          reason: effective.reason,
          approvedBy,
          approvedAt
        }
      })
    } catch (error) {
      /* Intent-before-effect: if the receipt cannot be minted the action
       * must not run unreceipted. Refuse cleanly (nothing executed) rather
       * than throwing into a caller that may misread it as a tool failure
       * and retry. */
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[governed] receipt intent failed for ${core.tool.name}; refusing to run unreceipted:`, message)
      gate.recordOutcome(decision.actionId, 'failure')
      return {
        content: `Refused before execution: the signed receipt intent for ${core.tool.name} could not be recorded (${message}). Nothing was executed.`,
        isError: true,
        decision: effective.decision,
        rule: effective.rule,
        actionId: decision.actionId,
        executed: false,
        sensitiveKind
      }
    }
  }

  /* Execute exactly once. A throwing effect is a failed action, not a failed
   * run: the outcome is recorded, a failure receipt is minted, and the error
   * is handed back as content — never rethrown. */
  let result: { content: string; isError: boolean }
  try {
    const outcome = await core.effect()
    result = { content: outcome.content, isError: Boolean(outcome.isError) }
  } catch (error) {
    result = {
      content: `Tool error: ${error instanceof Error ? error.message : String(error)}`,
      isError: true
    }
  }

  /* Both guards run on the way out, in this order: the data-loss rules take
   * secrets and identity data out of what a tool brought back, and the content
   * guard frames what is left as data when it carries instructions aimed at the
   * assistant. Nothing here decides whether the action ran; that was settled
   * above, by the gate and the person. */
  const resultGuard = guardToolResult(result.content)
  const provenance = provenanceFor({
    tool: core.tool.name,
    sideEffect: core.tool.sideEffect,
    source: typeof core.args.url === 'string' ? (core.args.url as string) : undefined
  })
  const contentGuard = guardRetrievedContent({
    content: resultGuard.text,
    tool: core.tool.name,
    sideEffect: core.tool.sideEffect,
    source: provenance.source,
    args: core.args,
    workspaceRoots: core.workspaceRoots,
    ledger: directives,
    runId: core.ids.runId
  })
  /* guardRetrievedContent records the escalation under the tool that produced
   * the content. Also record it run-wide, so the NEXT call of any kind in
   * this run — the shell call the page actually asked for, not a retry of
   * the fetch — is the one put in front of a person. */
  if (contentGuard.authorisationAttempt) {
    directives.requireHuman(core.ids.runId, '*', contentGuard.authorisationAttempt)
  }
  /* Provenance taint: what this result carried is recorded into the
   * zero-trust kernel, whose egress guard then refuses to let a tainted
   * context leave silently. The mark is global, not run-scoped, because the
   * egress callers pass no scope today - a scoped mark they never read would
   * be a silent bypass. Recording is fail-closed: if the kernel cannot be
   * told, the next call in this run waits for a person instead of running
   * unattended. The already-completed effect is never undone or reported as
   * failed here - a failure would invite a retry of a completed side effect. */
  try {
    const taintSink = core.deps?.taintSink ?? processTaintLedger
    taintSink.record(contentGuard.taint)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[governed] taint kernel unavailable for ${core.tool.name}; escalating the next call:`, message)
    directives.requireHuman(core.ids.runId, '*', 'provenance-taint-unrecorded')
  }
  result = { content: contentGuard.content, isError: result.isError }

  if (needsReceipt) {
    /* The effect already ran: a receipt failure is logged and flagged,
     * never substituted for the real outcome (which would invite a
     * duplicate retry of a completed side effect). */
    try {
      await receipts.recordResult(decision.actionId, result.isError ? 'failure' : 'success', {
        digest: digestOfValue({ content: truncate(result.content, 30_000) })
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[governed] receipt result failed for ${core.tool.name} (effect already ran):`, message)
      result = {
        content: `${result.content}\n[receipt write failed after execution: ${message}]`,
        isError: result.isError
      }
    }
  }
  gate.recordOutcome(decision.actionId, result.isError ? 'failure' : 'success')
  if (!result.isError) streaks.delete(core.ids.runId)

  return {
    content: result.content,
    isError: result.isError,
    decision: effective.decision,
    rule: effective.rule,
    actionId: decision.actionId,
    executed: true,
    sensitiveKind,
    guarded: {
      arguments: argsGuard.findings,
      results: resultGuard.findings,
      instructionFindings: contentGuard.findings.map((finding) => finding.id),
      tagged: contentGuard.tagged,
      taint: contentGuard.taint,
      tainted: contentGuard.tainted
    }
  }
}

/** The full governed execution of an AgentTool. */
export async function executeGovernedTool(input: {
  tool: AgentTool
  /** Schema-validated arguments, as the tool expects them. */
  args: unknown
  /** The raw arguments, as the model sent them; only their digest is kept. */
  rawArgs: Record<string, unknown>
  ctx: ToolContext
  ids: ActionIds
  permissionMode?: PermissionMode
  missionId?: string
  agentRole?: AgentRole
  governanceSettings?: GovernanceSettings
  /** The folders this task is granted; scopes "terminal: allow" to them. */
  workspaceRoots?: string[]
  /**
   * The effect to run. Defaults to the tool's own `execute`. A caller that
   * also needs the execution gateway — quarantine, passport authority, loop
   * guard, idempotency and the action journal — passes a function that calls
   * it, so the gate and the receipt chain live in one implementation instead
   * of every caller re-assembling them.
   */
  effect?: () => Promise<{ content: string; isError?: boolean }>
  /** Called when the gate steers. Resolve true = approved, false = denied. */
  onSteer?: (decision: GovernanceDecision) => Promise<boolean>
  deps?: GovernedDeps
}): Promise<{
  content: string
  isError: boolean
  decision: 'allow' | 'steer' | 'deny'
  rule: string
  actionId: string
  executed: boolean
  /** What the data-loss and content guards found on this call. A clean call
   *  reports empty lists rather than nothing, so "we looked" is visible in the
   *  result instead of inferred from silence. */
  guarded?: {
    arguments: DlpFinding[]
    results: DlpFinding[]
    instructionFindings: string[]
    tagged: boolean
    /** Taint labels the result carried into the zero-trust kernel. */
    taint: ProvenanceTaint[]
    /** True when any label was `UNTRUSTED_*`: egress is now constrained. */
    tainted: boolean
  }
  /** The sensitive-action kind this call classified into, or null. */
  sensitiveKind: SensitiveActionKind | null
}> {
  return runGovernedEffect({
    ids: input.ids,
    tool: {
      name: input.tool.name,
      sideEffect: input.tool.sideEffect,
      risk: input.tool.risk,
      approval: input.tool.approval
    },
    detail: input.tool.title,
    args: input.rawArgs,
    effect: () =>
      input.effect
        ? input.effect()
        : input.tool.execute(input.args, input.ctx),
    permissionMode: input.permissionMode,
    missionId: input.missionId,
    agentRole: input.agentRole,
    governanceSettings: input.governanceSettings,
    workspaceRoots: input.workspaceRoots,
    onSteer: input.onSteer,
    deps: input.deps
  })
}

/**
 * Run a plain `GovernedAction` through the gate and the receipt chain.
 *
 * This is the door the durable mission runner uses: a mission step hands over
 * an action describing its effect, and gets back a result saying whether the
 * gate allowed it, what ran, and under which rule. A mission has no
 * interactive approval surface, so the default `onSteer` refuses — a step
 * that needs a human must park at an approval step in the workflow, where the
 * wait is durable and visible, rather than silently proceeding.
 */
export async function runGovernedAction(
  action: GovernedAction,
  options: {
    ids: ActionIds
    permissionMode?: PermissionMode
    missionId?: string
    onSteer?: (decision: GovernanceDecision) => Promise<boolean>
    deps?: GovernedDeps
  }
): Promise<GovernedResult> {
  const result = await runGovernedEffect({
    ids: options.ids,
    tool: {
      name: action.tool,
      sideEffect: action.sideEffect,
      risk: action.risk,
      approval: action.approval
    },
    detail: action.detail,
    args: action.args,
    effect: action.effect,
    permissionMode: options.permissionMode,
    missionId: options.missionId,
    onSteer: options.onSteer,
    deps: options.deps
  })
  return {
    content: result.content,
    isError: result.isError,
    decision: result.decision,
    rule: result.rule,
    executed: result.executed,
    actionId: result.actionId
  }
}

