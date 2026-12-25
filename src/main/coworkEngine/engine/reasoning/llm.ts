/**
 * Completion surface for the reasoning strategies.
 *
 * The engine's LLM module exposes its router through a factory rather than as
 * standalone functions, so this adapter gives the strategies the small
 * complete/completeJson surface they call. A completion function can be
 * installed here to drive the strategies deterministically; the default routes
 * through the shared completion transport.
 */

import type {
  CompleteInput,
  CompleteJsonInput,
  CompleteJsonResult,
  CompleteResult,
  ProviderMessage,
} from '../llm';
import { extractJsonBlock, rawComplete } from '../llm';
import type { ModelRole } from '../shared/domainConstants';
import { err, ok, type Result } from './types';

/** Input handed to a completion function. */
export interface ReasoningCompletionInput {
  readonly messages: ReadonlyArray<ProviderMessage>;
  readonly role: ModelRole;
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly runId?: string | null;
}

/** Raw text plus token counters from one completion. */
export interface ReasoningCompletionResult {
  readonly content: string;
  readonly tokensIn: number;
  readonly tokensOut: number;
}

/** A swappable completion function. */
export type ReasoningCompletion = (
  input: ReasoningCompletionInput,
) => Promise<Result<ReasoningCompletionResult>>;

let installed: ReasoningCompletion | null = null;

/** Install a completion function, or pass null to restore the router-backed default. */
export function setReasoningCompletion(fn: ReasoningCompletion | null): void {
  installed = fn;
}

const routerCompletion: ReasoningCompletion = async (input) => {
  const response = await rawComplete(input.messages, {
    maxTokens: input.maxTokens,
    temperature: input.temperature,
  });
  if (!response.ok) return err(response.error);
  return ok({
    content: response.value.content,
    tokensIn: response.value.tokensIn,
    tokensOut: response.value.tokensOut,
  });
};

export async function complete(input: CompleteInput): Promise<Result<CompleteResult>> {
  const response = await (installed ?? routerCompletion)(input);
  if (!response.ok) return err(response.error);
  return ok({
    content: response.value.content,
    usage: {
      tokensIn: response.value.tokensIn,
      tokensOut: response.value.tokensOut,
      costUsdMicros: 0,
      model: '',
    },
    model: '',
  });
}

export async function completeJson<T>(input: CompleteJsonInput): Promise<Result<CompleteJsonResult<T>>> {
  const response = await complete(input);
  if (!response.ok) return err(response.error);
  return ok({
    parsed: extractJsonBlock<T>(response.value.content),
    content: response.value.content,
    usage: response.value.usage,
  });
}
