/* ============================================================================
   SELFIMPULSE — CHAT ACTIVITY · barrel
   The agent activity animation system: semantic glyphs (what the agent is
   doing), the registry that maps tools/notes onto kinds, the status pill,
   and the transcript feed. Deliberately directive-free so the registry's
   pure resolvers stay callable from server components; the interactive
   pieces carry their own "use client".
   ========================================================================= */

export {
  BrowserGlyph,
  CodeEditGlyph,
  ConnectingGlyph,
  FileReadGlyph,
  FileWriteGlyph,
  MemoryGlyph,
  PlanningGlyph,
  SubAgentsGlyph,
  TerminalGlyph,
  ThinkingGlyph,
  WebSearchGlyph,
  WritingGlyph,
  type GlyphProps,
} from "./activity-glyphs";
export {
  ACTIVITY_META,
  activityLabel,
  activityPhaseLabels,
  humanizeToolName,
  isEditActivity,
  isFetchTool,
  isKnownActivity,
  normalizeToolName,
  resolveActivity,
  resolveNoteActivity,
  type ActivityKind,
  type ActivityMeta,
  type ActivityPhaseLabels,
} from "./activity-registry";
export {
  countUnifiedDiff,
  diffCountsFor,
  parseEditSummary,
  sumEditStats,
  type ActivityDiffCounts,
} from "./activity-diff";
export {
  ActivityStatusLine,
  formatElapsed,
  useLiveElapsed,
  type ActivityStatusLineProps,
} from "./activity-status-line";
