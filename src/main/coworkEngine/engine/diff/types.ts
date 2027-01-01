// ============================================================================
// Local diff contracts
// ----------------------------------------------------------------------------
//
// (Errors / DomainError) and `result` (ok / err / Result, whose error parameter
// defaults to `Error`). The ported diff engine imports `Result` with a
// `DomainError` default, so this adapter re-pins that default while delegating
// the implementation to `../shared/result`. It reproduces only the shape the
// ported engine consumes: no brand, mode, or runtime behavior.
// ============================================================================

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope with the diff engine's original DomainError default. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
