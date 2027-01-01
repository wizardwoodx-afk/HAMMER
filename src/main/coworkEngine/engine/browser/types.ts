/**
 * Local result adapter for the browser module.
 * Re-pins the shared Result failure channel to the wire domain error.
 */

import type { DomainError } from '../shared/wireErrors'
import type { Result as SharedResult } from '../shared/result'

/** Result envelope whose failure channel defaults to a wire domain error. */
export type Result<T, E = DomainError> = SharedResult<T, E>

export { err, ok } from '../shared/result'
export type { Err, Ok } from '../shared/result'
