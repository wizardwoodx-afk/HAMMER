/**
 * Local contracts for the documents module.
 *
 * The shared Result envelope defaults its error type to `Error`, while the
 * documents pipeline carries a `DomainError` on every failure channel. This
 * alias re-pins that default and delegates the runtime helpers to the shared
 * module; only the shape the pipeline consumes is reproduced here.
 */

import type { DomainError } from '../shared/wireErrors'
import type { Result as SharedResult } from '../shared/result'

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>
export { err, ok } from '../shared/result'
export type { Err, Ok } from '../shared/result'
export { domainError, Errors } from '../shared/wireErrors'
export type { DomainError, ErrorCode } from '../shared/wireErrors'
