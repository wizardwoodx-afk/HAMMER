/**
 * Local Result adapter for the agent module.
 *
 * The shared Result envelope defaults its error channel to `Error`. Agent
 * operations report a `DomainError` on failure, so the alias below re-pins
 * that default while delegating the runtime helpers to the shared module.
 */

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
