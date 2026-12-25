// ============================================================================
// Simulation lab — deterministic scenarios and bounded analyses.
// ----------------------------------------------------------------------------
// Seeded generators, safe expressions, a discrete-tick engine, and pure
// Monte Carlo, sensitivity, policy, twin and comparison passes. Seeds and
// clocks are injected; every loop is bounded by SIM_LIMITS.
// ============================================================================

export * from './types';
export * from './rng';
export * from './expr';
export * from './stats';
export * from './scenario';
export * from './engine';
export * from './montecarlo';
export * from './sensitivity';
export * from './policy';
export * from './twin';
export * from './compare';
