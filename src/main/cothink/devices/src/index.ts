/**
 * @co-think/devices — cross-device orchestration.
 *
 * Machines are scored for each unit of work, forbidden zones act as hard
 * exclusions, an append-only hash-chained journal records decisions, leases
 * prevent double execution, and handoffs move work with re-verification.
 */

export * from "./types.js";
export * from "./router.js";
export * from "./defaults.js";
export * from "./selection.js";
export * from "./coordinator.js";
