/**
 * Local Result adapter for the LLM module.
 *
 * The shared Result envelope defaults its error type to `Error`. This module
 * carries a `DomainError` on every failure channel, so the alias below re-pins
 * that default while delegating the runtime implementation to the shared
 * helpers. Only the shape the module consumes is reproduced here.
 */

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
