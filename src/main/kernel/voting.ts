/**
 * SelfImpulse — cross-model majority voting (the kernel's deliberation gate).
 *
 * Consequential actions are put to a vote before they run: the caller
 * collects ballots from at least two independent models (through the
 * injected `ModelBallotPort` — the router owns the actual model calls) and
 * hands them to `castRound`, which tallies:
 *
 * - **Quorum** — at least two non-abstain ballots, else the round is a
 *   `tie` with `humanTiebreak` set (a single opinion is not a quorum).
 * - **Majority** — strictly more than 50% of the non-abstain ballots must
 *   approve; strictly more than 50% rejecting means `rejected`; an exact
 *   split (including the minimal 1-1) is a `tie` for the human.
 * - **Confidence weighting** — the optional weighted mode compares the
 *   summed confidences of the approve camp against the reject camp; an
 *   exact weighted tie still goes to the human. Weights never manufacture
 *   a majority out of an exact tie.
 *
 * Every round is persisted (`VotingRound` in a bounded ring through
 * `AtomicJsonFile`) so the audit journal can answer "which models voted
 * for what, when". The service never talks to models itself — the port is
 * the trust boundary, and `castRound` is pure tallying plus persistence.
 *
 * Node builtins only.
 */

import { join } from 'node:path'
import { AtomicJsonFile } from '../sovereign-support'
import {
  SelfImpulseError, zVotingRound, type VotingRound, type VotingRoundId } from '@shared/sovereign'
import { newId } from '../sovereign-support/contracts'

/** How many rounds the persisted ring keeps. */
export const VOTE_RING_BOUND = 200

/** One model's ballot on a proposal. */
export interface Ballot {
  /** Ballot source, e.g. `anthropic`. */
  provider: string
  /** The model that voted, e.g. `claude-sonnet-4`. */
  model: string
  verdict: 'approve' | 'reject' | 'abstain'
  /** The model's self-reported confidence, 0..1. */
  confidence: number
}

/** The port through which ballots are collected from models. */
export interface ModelBallotPort {
  /** Collects ballots for one proposal (the caller decides the models). */
  collect(proposal: string): Promise<Ballot[]>
}

/** Options for `tallyBallots`. */
export interface TallyOptions {
  /** Compare summed confidences instead of head counts. */
  weighted?: boolean
}

/** The tally of one round, before persistence. */
export interface BallotTally {
  outcome: 'approved' | 'rejected' | 'tie'
  humanTiebreak: boolean
  approveCount: number
  rejectCount: number
  abstainCount: number
  /** Weighted mode only: summed confidence per camp. */
  approveWeight: number
  rejectWeight: number
  /** The quorum rule fired (fewer than two non-abstain ballots). */
  quorumFailed: boolean
}

/**
 * Pure tallying, exported for tests and previews. Validates the ballots
 * (at least two total, well-formed fields) and applies the quorum,
 * majority and weighting rules described in the file header.
 */
export function tallyBallots(ballots: Ballot[], opts: TallyOptions = {}): BallotTally {
  assertBallots(ballots)
  let approveCount = 0
  let rejectCount = 0
  let abstainCount = 0
  let approveWeight = 0
  let rejectWeight = 0
  for (const ballot of ballots) {
    if (ballot.verdict === 'approve') {
      approveCount++
      // Weights accumulate rounded to three decimals: 0.1 + 0.2 must
      // equal 0.3 exactly (floating-point sums must never decide votes).
      approveWeight = Math.round((approveWeight + ballot.confidence) * 1e3) / 1e3
    } else if (ballot.verdict === 'reject') {
      rejectCount++
      rejectWeight = Math.round((rejectWeight + ballot.confidence) * 1e3) / 1e3
    } else {
      abstainCount++
    }
  }
  const nonAbstain = approveCount + rejectCount
  if (nonAbstain < 2) {
    return {
      outcome: 'tie',
      humanTiebreak: true,
      approveCount,
      rejectCount,
      abstainCount,
      approveWeight: round3(approveWeight),
      rejectWeight: round3(rejectWeight),
      quorumFailed: true
    }
  }
  if (opts.weighted === true) {
    if (approveWeight > rejectWeight && approveCount > 0) {
      return tally('approved', false, { approveCount, rejectCount, abstainCount, approveWeight, rejectWeight })
    }
    if (rejectWeight > approveWeight && rejectCount > 0) {
      return tally('rejected', false, { approveCount, rejectCount, abstainCount, approveWeight, rejectWeight })
    }
    return tally('tie', true, { approveCount, rejectCount, abstainCount, approveWeight, rejectWeight })
  }
  const majority = nonAbstain / 2
  if (approveCount > majority) {
    return tally('approved', false, { approveCount, rejectCount, abstainCount, approveWeight, rejectWeight })
  }
  if (rejectCount > majority) {
    return tally('rejected', false, { approveCount, rejectCount, abstainCount, approveWeight, rejectWeight })
  }
  return tally('tie', true, { approveCount, rejectCount, abstainCount, approveWeight, rejectWeight })
}

/** Assembles a non-quorum tally. */
function tally(
  outcome: 'approved' | 'rejected' | 'tie',
  humanTiebreak: boolean,
  counts: {
    approveCount: number
    rejectCount: number
    abstainCount: number
    approveWeight: number
    rejectWeight: number
  }
): BallotTally {
  return {
    outcome,
    humanTiebreak,
    approveCount: counts.approveCount,
    rejectCount: counts.rejectCount,
    abstainCount: counts.abstainCount,
    approveWeight: round3(counts.approveWeight),
    rejectWeight: round3(counts.rejectWeight),
    quorumFailed: false
  }
}

/** Rounds a weight to three decimals (float hygiene for ledger equality). */
function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/**
 * The voting service: collects ballots through the injected port, tallies
 * them, and persists every round.
 */
export class VotingService {
  readonly #ring: AtomicJsonFile<VotingRound[]>
  readonly #port: ModelBallotPort
  readonly #now: () => Date

  constructor(opts: {
    storeDir: string
    port: ModelBallotPort
    now?: () => Date
  }) {
    if (typeof opts?.storeDir !== 'string' || opts.storeDir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'voting: storeDir must be a non-empty path')
    }
    if (typeof opts.port?.collect !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'voting: a ModelBallotPort is required')
    }
    this.#port = opts.port
    this.#now = opts.now ?? ((): Date => new Date())
    this.#ring = new AtomicJsonFile<VotingRound[]>(
      join(opts.storeDir, 'kernel-votes.json'),
      (raw: unknown): VotingRound[] => {
        const parsed = zVotingRound.array().safeParse(raw)
        if (!parsed.success) {
          throw new SelfImpulseError('INVALID_INPUT', 'voting round ring failed validation')
        }
        return parsed.data
      },
      (): VotingRound[] => []
    )
  }

  /**
   * Collects ballots for `proposal` through the injected port and runs the
   * round. The port decides which models vote; this service only tallies
   * and persists.
   */
  async vote(proposal: string, opts?: TallyOptions): Promise<VotingRound> {
    assertProposal(proposal)
    const ballots = await this.#port.collect(proposal)
    return this.castRound(proposal, ballots, opts)
  }

  /**
   * Tallies caller-collected ballots (at least two models' worth) and
   * persists the round. Weighted mode is opt-in through
   * `{ weighted: true }`.
   */
  async castRound(proposal: string, ballots: Ballot[], opts?: TallyOptions): Promise<VotingRound> {
    assertProposal(proposal)
    const tallyResult = tallyBallots(ballots, opts)
    const round: VotingRound = {
      id: newId<VotingRoundId>('vot'),
      at: this.#now().toISOString(),
      proposal,
      ballots: ballots.map((b) => ({
        provider: b.provider,
        model: b.model,
        verdict: b.verdict,
        confidence: b.confidence
      })),
      outcome: tallyResult.outcome,
      humanTiebreak: tallyResult.humanTiebreak
    }
    await this.#ring.mutate((ring: VotingRound[]): VotingRound[] => {
      const next = [...ring, round]
      if (next.length > VOTE_RING_BOUND) next.splice(0, next.length - VOTE_RING_BOUND)
      return next
    })
    return round
  }

  /** The persisted round ring (oldest first). */
  async listRounds(): Promise<VotingRound[]> {
    return [...(await this.#ring.read())]
  }
}

/** Validates the ballot list: at least two, well-formed, non-duplicate. */
function assertBallots(ballots: Ballot[]): void {
  if (!Array.isArray(ballots) || ballots.length < 2) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `voting requires ballots from at least two models (got ${Array.isArray(ballots) ? ballots.length : 'none'})`
    )
  }
  const seen = new Set<string>()
  for (const ballot of ballots) {
    if (ballot === null || typeof ballot !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'each ballot must be an object')
    }
    if (typeof ballot.provider !== 'string' || ballot.provider.length === 0 || ballot.provider.length > 64) {
      throw new SelfImpulseError('INVALID_INPUT', 'ballot provider must be a string of 1..64 characters')
    }
    if (typeof ballot.model !== 'string' || ballot.model.length === 0 || ballot.model.length > 128) {
      throw new SelfImpulseError('INVALID_INPUT', 'ballot model must be a string of 1..128 characters')
    }
    if (ballot.verdict !== 'approve' && ballot.verdict !== 'reject' && ballot.verdict !== 'abstain') {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `ballot verdict must be approve | reject | abstain (got '${String(ballot.verdict)}')`
      )
    }
    if (
      typeof ballot.confidence !== 'number' ||
      !Number.isFinite(ballot.confidence) ||
      ballot.confidence < 0 ||
      ballot.confidence > 1
    ) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'ballot confidence must be a finite number between 0 and 1'
      )
    }
    const key = `${ballot.provider}\u0000${ballot.model}`
    if (seen.has(key)) {
      throw new SelfImpulseError(
        'CONFLICT',
        `model ${ballot.provider}/${ballot.model} cast more than one ballot in the same round`
      )
    }
    seen.add(key)
  }
}

/** Proposals are bounded, non-empty strings. */
function assertProposal(proposal: string): void {
  if (typeof proposal !== 'string' || proposal.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'a voting proposal must be a non-empty string')
  }
  if (proposal.length > 2048) {
    throw new SelfImpulseError('INVALID_INPUT', 'a voting proposal is limited to 2048 characters')
  }
}
