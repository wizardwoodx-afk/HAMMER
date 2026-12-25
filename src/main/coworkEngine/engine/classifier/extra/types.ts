// ============================================================================
// Local classifier contracts
// ----------------------------------------------------------------------------
// These are minimal, local adapters for the two interfaces the ported deep
// classifier pack used to import from modules that are NOT ported into
// SelfImpulse (`../signatures` and `../../shared/contracts`). They reproduce
// only the shape the deep pack actually consumes; they are not a replacement
// for either Work engine module and introduce no brand/mode/runtime behavior.
//
// `shared/errors` module into `wireErrors` (Errors / DomainError) and `result`
// (ok / err / Result, whose error parameter defaults to `Error`). The deep
// pack was written against `Result<T, DomainError>` as the default, so this
// file re-pins that default while delegating the implementation to
// `../../shared/result`.
// ============================================================================

import type { StructuralKind } from '../../shared/domainConstants';
import type { DomainError } from '../../shared/wireErrors';
import type { Result as SharedResult } from '../../shared/result';

/** Result envelope with the deep pack's original DomainError default. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../../shared/result';
export type { Err, Ok } from '../../shared/result';

/** Adapter for Work engine's `../../shared/contracts` SignatureMatch. */
export interface SignatureMatch {
  /** Registry id, e.g. 'png', 'zip-lfh', 'elf'. */
  readonly signatureId: string;
  readonly label: string;
  readonly offset: number;
  /** Hex preview of the matched window. */
  readonly matchedHex: string;
  /** Signature specificity 0..1 — higher wins on multi-match. */
  readonly specificity: number;
}

/** Adapter for Work engine's `../signatures` MagicSignature registry entry. */
export interface MagicSignature {
  /** Registry id, e.g. 'png', 'zip', 'elf'. */
  readonly id: string;
  readonly label: string;
  readonly mime: string;
  readonly structuralKind: StructuralKind;
  readonly offset: number;
  /** Hex bytes, e.g. '89504E470D0A1A0A'; whitespace tolerated, case-insensitive. */
  readonly hex: string;
  /** Optional per-byte AND mask; match iff (byte & mask) === (hex & mask). */
  readonly maskHex?: string;
  readonly extensions: readonly string[];
  /** 0..1 — longer/more-specific signatures score higher and win multi-match. */
  readonly specificity: number;
  readonly formatFamily: string;
  readonly description: string;
  /** Hint for the pipeline about which specialized analyzer to run. */
  readonly extractor?: string;
}
