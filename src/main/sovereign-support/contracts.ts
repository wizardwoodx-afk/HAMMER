/**
 * SelfImpulse — the sovereign-support contract surface.
 *
 * The ported sovereign modules were written against a shared contracts
 * barrel. The live tree keeps its shared contracts in `src/shared`, so this
 * module re-exports exactly the pieces of that surface the sovereign plane
 * consumes:
 *
 * - `SelfImpulseError` (code + details, JSON-safe serialization),
 * - `isSelfImpulseError`, `toSerializedError`,
 * - `isId`, `zId`, `zIsoDate`, `zJson`, `zMoneyMicros`,
 * - `canonicalJson`, `stableStringify`.
 *
 * Everything comes from one source (`src/shared/contracts/*`), so an
 * instance thrown here is the very same class the rest of the main process
 * catches.
 */
export {
  SelfImpulseError,
  isSelfImpulseError,
  toSerializedError,
  ERROR_CODES
} from '@shared/contracts/errors'
export type { ErrorCode, SerializedError, Result } from '@shared/contracts/errors'
export { ok, err, attempt, panic } from '@shared/contracts/errors'

export { canonicalJson, stableStringify, canonicalString, canonicalNumber } from '@shared/contracts/json'

export {
  zId,
  zIsoDate,
  zJson,
  zMoneyMicros,
  zErrorCode,
  zSerializedError
} from '@shared/contracts/schema'

export { isId, idPrefix, idTimestamp, newId, idFactory } from '@shared/contracts/ids'
export type { AnyId, IdPrefix, IdFactory } from '@shared/contracts/ids'
