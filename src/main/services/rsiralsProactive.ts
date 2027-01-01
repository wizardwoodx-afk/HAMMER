/**
 * RSIRALS ↔ proactive bridge - the learning substrate and the standing-watch
 * engine talking to each other, in both directions.
 *
 * ## Direction 1: RSIRALS as a proactive signal source
 *
 * `factsFromSnapshot` turns the RSIRALS product snapshot into `RsiralsFacts`
 * (skill library, pending proposals, the regression guard, the reflection
 * backlog), and `proactiveLoop`'s collector scores them on the same saturating
 * curves as every other signal source. A fact is pressure, never a decision:
 * watches with severity floors and cool-downs still decide what may fire.
 *
 * ## Direction 2: proactive as an RSIRALS trigger
 *
 * A proactive initiative can dispatch exactly one RSIRALS loop:
 *
 *   - `reflect` - runs an L1 cycle over recent episodes (no approval needed);
 *   - `evolve`  - opens an L4 proposal. It is consequential by construction:
 *     the initiative carries `requiresApproval`, and the ledger refuses to
 *     dispatch it until a human approval id is recorded. The L4 port is never
 *     called before that gate passes.
 *
 * Both ride the existing initiative ledger, so the proactive master pause and
 * the daily dispatch budget fence are enforced by the same code that fences
 * every other self-initiated act - the bridge adds no second budget.
 *
 * ## The engine is a port, not an import
 *
 * The bridge talks to the two loop entry points through structural ports; the
 * composition root (`agentSystems.ts`) binds them to the RSIRALS engine under
 * `src/main/selfimpulse/rsirals/src/`:
 *
 *   - reflect -> the L1 barrel (`rsirals/src/l1/index.ts`): `L1Loop` over
 *     `L1Engine`, fed with the substrate's measured outcome episodes, with
 *     deterministic hashing embeddings and the offline heuristic reflector;
 *   - evolve  -> the L4 barrel (`rsirals/src/l4/index.ts`): `EvolutionLoop`
 *     behind the `HumanApprovalGate`, whose `ApprovalGate` port resolves the
 *     proactive initiative's recorded human approval id.
 *
 * Ports the tree cannot satisfy (the L4 model client, the benchmark executor)
 * fail with a typed error that names the port: an initiative settles as a
 * failure, never as a success on a loop that did not run.
 */
import { newId } from '../util'
import {
  PROACTIVE_STREAM,
  ProactiveLoopError,
  type Initiative,
  type InitiativeLedger,
  type ProactiveEventSink,
  type RsiralsFacts,
  type SignalKind
} from './proactiveLoop'
import type { RsiralsSnapshot } from '@shared/rsirals'

/* ── Vocabulary ────────────────────────────────────────────────────────── */

/** The two RSIRALS loops a proactive initiative can dispatch. */
export type RsiralsLoopKind = 'reflect' | 'evolve'

/** The signal kind each trigger answers to (the initiative's provenance). */
export const RSIRALS_TRIGGER_SIGNAL: Readonly<Record<RsiralsLoopKind, SignalKind>> = {
  reflect: 'rsirals_reflection_backlog',
  evolve: 'rsirals_proposal_pending'
}

export const RSIRALS_TRIGGER_KINDS: readonly RsiralsLoopKind[] = ['reflect', 'evolve']

/**
 * Default budget cap per trigger, in micros. `evolve` is the more expensive
 * loop (it proposes and evaluates a harness patch), so it gets the larger cap;
 * the ledger's daily fence still governs both.
 */
export const DEFAULT_RSIRALS_TRIGGER_BUDGET_MICROS: Readonly<Record<RsiralsLoopKind, number>> = {
  reflect: 250_000,
  evolve: 1_000_000
}

/** One dispatched loop's measured outcome, in plain words. */
export interface RsiralsLoopOutcome {
  /** One sentence: what the loop did (recorded as the initiative outcome). */
  summary: string
}

/** Input of one L1 reflection cycle. */
export interface RsiralsReflectionInput {
  initiativeId: string
  /** What to reflect on - the initiative title. */
  focus: string | null
  budgetMicros: number
}

/** Input of one L4 proposal opening. */
export interface RsiralsEvolutionInput {
  initiativeId: string
  /** The human approval recorded on the initiative (never empty here). */
  approvalId: string
  /** Why the proposal exists - the initiative brief. */
  rationale: string
  budgetMicros: number
}

/** Runs one L1 reflection cycle over recent episodes. */
export interface ReflectionCyclePort {
  run(input: RsiralsReflectionInput): Promise<RsiralsLoopOutcome>
}

/** Opens one L4 evolution proposal (applied only after the HITL approval). */
export interface EvolutionProposalPort {
  open(input: RsiralsEvolutionInput): Promise<RsiralsLoopOutcome>
}

/** The bundle the bridge is composed from. */
export interface RsiralsProactivePorts {
  /** The governed initiative ledger (approval check + daily budget fence). */
  initiatives: InitiativeLedger
  /** True while the proactive master switch is paused. */
  paused: () => Promise<boolean>
  /** The RSIRALS facts for the proactive collector. */
  facts: () => Promise<RsiralsFacts>
  /** The L1 cycle entry point. */
  reflect: ReflectionCyclePort
  /** The L4 proposal entry point (HITL-gated by the ledger). */
  evolve: EvolutionProposalPort
  /** Optional durable event trail. */
  events?: ProactiveEventSink
}

/** What one successful dispatch produced. */
export interface RsiralsDispatchResult {
  /** The settled initiative (status `settled`, outcome recorded). */
  initiative: Initiative
  outcome: RsiralsLoopOutcome
}

/* ── Facts from the existing RSIRALS snapshot ─────────────────────────── */

/** The snapshot sections the facts need (structural, so tests can pass less). */
export type RsiralsFactSource = Pick<RsiralsSnapshot, 'skills' | 'candidate' | 'learned'>

/**
 * Maps the RSIRALS product snapshot onto the collector's facts.
 *
 * Honest mappings only: skills proposed and approved are the live library;
 * a candidate variant plus every proposed skill are awaiting a person; the
 * guard's last reason is a regression fact; pending episodes are the
 * reflection backlog. The snapshot carries no proposal timestamp yet, so the
 * oldest-proposal age is 0 until the L4 approval records supply it.
 */
export function factsFromSnapshot(snapshot: RsiralsFactSource): RsiralsFacts {
  const learned = snapshot.learned
  return {
    skillLibraryGrowth: snapshot.skills.approved + snapshot.skills.proposed,
    pendingProposals: (snapshot.candidate ? 1 : 0) + snapshot.skills.proposed,
    oldestProposalHours: 0,
    regressionFailures: learned.lastGuardReason ? 1 : 0,
    reflectionBacklog: learned.pendingEpisodes
  }
}

/* ── The trigger mapping ──────────────────────────────────────────────── */

/** The loop an initiative dispatches, from its signal provenance. */
export function triggerKindOf(initiative: Pick<Initiative, 'signalKinds'>): RsiralsLoopKind | null {
  if (initiative.signalKinds.includes(RSIRALS_TRIGGER_SIGNAL.evolve)) return 'evolve'
  if (initiative.signalKinds.includes(RSIRALS_TRIGGER_SIGNAL.reflect)) return 'reflect'
  return null
}

/* ── The bridge ───────────────────────────────────────────────────────── */

/**
 * One bridge over one initiative ledger. Stateless by design: every fact and
 * every dispatch decision is re-read from its source, so a restart never
 * resumes a half-remembered trigger.
 */
export class RsiralsProactiveBridge {
  constructor(private readonly ports: RsiralsProactivePorts) {}

  /** The current RSIRALS facts (the heartbeat's `rsirals` port calls this). */
  async facts(): Promise<RsiralsFacts> {
    return this.ports.facts()
  }

  /**
   * Mints the candidate initiative for one loop kind. `evolve` is marked
   * consequential, so the ledger will demand an approval before dispatch.
   */
  async propose(
    kind: RsiralsLoopKind,
    input: {
      coworkerId: string
      title: string
      brief: string
      budgetCapMicros?: number
    }
  ): Promise<Initiative> {
    if (!RSIRALS_TRIGGER_KINDS.includes(kind)) {
      throw new ProactiveLoopError('INVALID_INPUT', `unknown RSIRALS loop "${String(kind)}"`)
    }
    return this.ports.initiatives.propose({
      coworkerId: input.coworkerId,
      watchId: null,
      signalKinds: [RSIRALS_TRIGGER_SIGNAL[kind]],
      title: input.title,
      brief: input.brief,
      requiresApproval: kind === 'evolve',
      budgetCapMicros: input.budgetCapMicros ?? DEFAULT_RSIRALS_TRIGGER_BUDGET_MICROS[kind]
    })
  }

  /** Triages a proposed loop that needs no approval (candidate -> triaged). */
  async triage(initiativeId: string): Promise<Initiative> {
    return this.ports.initiatives.transition(initiativeId, 'triaged')
  }

  /**
   * Records the human approval on a consequential proposal and triages it in
   * one step. The approval itself is owned elsewhere (the approval broker);
   * the ledger only checks that an approved id is present.
   */
  async approve(initiativeId: string, approvalId: string): Promise<Initiative> {
    if (!approvalId.trim()) {
      throw new ProactiveLoopError('INVALID_INPUT', 'an approval id is required')
    }
    return this.ports.initiatives.transition(initiativeId, 'triaged', { approvalId })
  }

  /**
   * Dispatches one proposed loop and runs it.
   *
   * The order is the governance: the master pause is checked first, the loop
   * kind and the HITL gate next, and only then does the ledger authorise the
   * dispatch (which books the estimated spend against the day's fence). The
   * engine port runs after the authorisation, and the initiative settles with
   * the measured outcome - or with the failure, before the error rethrows.
   */
  async dispatch(
    initiativeId: string,
    input: { estimatedCostMicros: number; runId?: string }
  ): Promise<RsiralsDispatchResult> {
    if (!(input.estimatedCostMicros >= 0)) {
      throw new ProactiveLoopError('INVALID_INPUT', 'estimated cost cannot be negative')
    }
    if (await this.ports.paused()) {
      throw new ProactiveLoopError('PAUSED', 'proactivity is paused; the RSIRALS trigger is refused')
    }
    const initiative = await this.ports.initiatives.get(initiativeId)
    const kind = triggerKindOf(initiative)
    if (kind === null) {
      throw new ProactiveLoopError(
        'INVALID_INPUT',
        `initiative ${initiativeId} is not an RSIRALS trigger (no RSIRALS signal kind)`
      )
    }
    if (kind === 'evolve' && initiative.approvalId === null) {
      throw new ProactiveLoopError(
        'APPROVAL_REQUIRED',
        'an evolution proposal is consequential: record a human approval before dispatch'
      )
    }

    const runId = input.runId ?? newId('run')
    await this.ports.initiatives.dispatch({
      initiativeId,
      runId,
      estimatedCostMicros: input.estimatedCostMicros
    })

    let outcome: RsiralsLoopOutcome
    try {
      outcome =
        kind === 'reflect'
          ? await this.ports.reflect.run({
              initiativeId,
              focus: initiative.title,
              budgetMicros: initiative.budgetCapMicros
            })
          : await this.ports.evolve.open({
              initiativeId,
              approvalId: initiative.approvalId as string,
              rationale: initiative.brief,
              budgetMicros: initiative.budgetCapMicros
            })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      await this.ports.initiatives
        .settle(initiativeId, `failed: ${detail}`.slice(0, 500))
        .catch(() => undefined)
      throw error
    }

    await this.ports.initiatives.settle(initiativeId, outcome.summary.slice(0, 500))
    await this.ports.events?.append(PROACTIVE_STREAM, 'rsirals_trigger_settled', {
      initiativeId,
      loop: kind,
      runId
    })
    return { initiative: await this.ports.initiatives.get(initiativeId), outcome }
  }
}
