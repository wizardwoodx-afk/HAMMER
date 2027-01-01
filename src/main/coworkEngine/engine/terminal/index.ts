// ============================================================================

// ============================================================================
// TERMINAL COMMAND ENGINE — public surface
// ----------------------------------------------------------------------------
// Work engine's barrel re-exported only the DB-bound session facade (`sessions.ts`),
// which is deliberately excluded from this stage along with `commands/history.ts`.
// The pure engine modules live alongside this file and are imported directly;
// no barrel or tool wiring is added yet. This placeholder keeps the original
// public-surface file present without reintroducing a Prisma/db dependency.
// ============================================================================

export {}
