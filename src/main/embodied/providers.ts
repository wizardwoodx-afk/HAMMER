/**
 * providers.ts - provider ports for the embodied module.
 *
 * The planner (ModelProviderPort) and the fast decider (DeciderPort) are
 * INTERFACES ONLY: this module never imports a vendor SDK and never opens a
 * socket. The composition root injects an adapter built on the app's own
 * model transport, and tests inject the scripted implementations below.
 *
 * The voice ports (SttProviderPort / TtsProviderPort) follow the same rule -
 * the app's existing speech providers are wired in from outside.
 *
 * Imports only ./contracts - zero external dependencies.
 */

import { embodiedError, type DeciderAnswer, type DeciderPort, type DeciderQuestion, type ModelProviderPort, type ModelRequest, type ModelStreamDelta } from './contracts'

export type {
  ActionSinkPort,
  DeciderAnswer,
  DeciderPort,
  DeciderQuestion,
  ModelProviderPort,
  ModelRequest,
  ModelStreamDelta,
  SttProviderPort,
  TtsProviderPort,
} from './contracts'

/** One scripted stream step (test fixture drives adversarial sequences). */
export interface ScriptedStreamStep {
  readonly delta?: string
  readonly offset?: number
  readonly attempt?: number
  readonly done?: boolean
  readonly truncated?: boolean
  /** Scripted transport failure (EMBODIED_PROVIDER_FAILED). */
  readonly failWith?: 'provider'
}

/**
 * ScriptedPlannerProvider - TEST FIXTURE ONLY. Serves scripted delta
 * sequences per stream() call (the last script repeats when exhausted) and
 * records every request for assertions. Deterministic, no I/O.
 */
export class ScriptedPlannerProvider implements ModelProviderPort {
  readonly requests: ModelRequest[] = []
  private call = 0

  constructor(private readonly scripts: readonly (readonly ScriptedStreamStep[] | string)[]) {}

  async *stream(req: ModelRequest): AsyncIterable<ModelStreamDelta> {
    this.requests.push(req)
    const script = this.scripts[this.call] ?? this.scripts[this.scripts.length - 1]
    this.call++
    if (script === undefined) {
      throw embodiedError('EMBODIED_PROVIDER_FAILED', 'scripted provider has no scripts configured')
    }
    if (typeof script === 'string') {
      yield { delta: script, offset: 0, done: false }
      yield { delta: '', offset: script.length, done: true }
      return
    }
    for (const step of script) {
      if (step.failWith === 'provider') {
        throw embodiedError('EMBODIED_PROVIDER_FAILED', 'scripted provider failure')
      }
      if (req.signal?.aborted === true) {
        throw embodiedError('EMBODIED_PROVIDER_FAILED', 'scripted stream aborted', {}, true)
      }
      yield {
        delta: step.delta ?? '',
        offset: step.offset,
        attempt: step.attempt,
        done: step.done ?? false,
        truncated: step.truncated,
      }
    }
  }
}

/** A decider answer, a thrown error, or 'hang' (never resolves). */
export type ScriptedDeciderAnswer = DeciderAnswer | Error | 'hang'

/**
 * ScriptedDecider - TEST FIXTURE ONLY. Answers from a fixed list (the last
 * answer repeats), records every question, and can script failures or a
 * hanging promise for the fail-closed paths.
 */
export class ScriptedDecider implements DeciderPort {
  readonly questions: DeciderQuestion[] = []
  private call = 0

  constructor(private readonly answers: readonly ScriptedDeciderAnswer[]) {}

  ask(question: DeciderQuestion): Promise<DeciderAnswer> {
    this.questions.push(question)
    const answer =
      this.answers[this.call] ?? this.answers[this.answers.length - 1]
    this.call++
    if (answer === undefined) {
      return Promise.reject(embodiedError('EMBODIED_PROVIDER_FAILED', 'scripted decider has no answers'))
    }
    if (answer === 'hang') return new Promise<DeciderAnswer>(() => undefined)
    if (answer instanceof Error) return Promise.reject(answer)
    return Promise.resolve(answer)
  }
}
