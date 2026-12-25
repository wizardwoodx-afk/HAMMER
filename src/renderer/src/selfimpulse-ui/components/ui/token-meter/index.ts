/**
 * SelfImpulse — TokenMeter barrel.
 *
 * The context-budget instruments: the segmented meter with its cost
 * estimate, the per-role breakdown ledger, and the pure telemetry math
 * (`tokenCost`, `tokenSegments`, `formatTokenCount`) that drives both.
 */
export { TokenMeter, TokenBreakdown, tokenCost, tokenSegments, formatTokenCount } from './token-meter'
export type { TokenMeterProps, TokenBreakdownProps, TokenSegment, TokenThreshold } from './token-meter'
