// ============================================================================
// DIFF ENGINE BARREL — unified diff surface
// ----------------------------------------------------------------------------
//
// Line-level diffing (Myers O(ND) with bounded fallbacks), token-level
// wordDiff for intra-line highlighting, and patch application for the
// approval Accept path. DiffPreview/DiffHunk types come from shared contracts.
// ============================================================================

export { diffLines, wordDiff, applyUnifiedPatch, stats, splitDiffLines } from './unified';
export type { DiffOptions, WordSegment } from './unified';
