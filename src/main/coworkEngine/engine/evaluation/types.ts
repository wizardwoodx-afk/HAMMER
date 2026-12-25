/**
 * Local Result adapter for the evaluation module.
 *
 * The shared Result envelope defaults its error type to `Error`, while every
 * evaluation operation carries a `DomainError` on its failure channel. This
 * alias re-pins that default and delegates the runtime helpers to the shared
 * modules so the rest of the harness keeps one failure convention.
 */

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';
