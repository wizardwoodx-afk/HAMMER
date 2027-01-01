/* Agent UI: the agent-interface patterns this app speaks, each in its own
   folder with a colocated test. One module boundary, so a consumer imports
   from "@/components/agent-ui" instead of guessing file names. */

export { formatPercent, formatSpan, formatTokens } from "./format";

export { ContextMeter, contextLevel } from "./context-meter/context-meter";
export type {
  ContextLevel,
  ContextMeterCategory,
  ContextMeterProps,
} from "./context-meter/context-meter";

export { SourcesList } from "./sources-list/sources-list";
export type { SourceItem, SourcesListProps } from "./sources-list/sources-list";

export { InlineCitation } from "./inline-citation/inline-citation";
export type {
  InlineCitationProps,
  InlineCitationSource,
} from "./inline-citation/inline-citation";

export { StackTrace, stackTraceText } from "./stack-trace/stack-trace";
export type {
  StackFrame,
  StackSourceLine,
  StackTraceProps,
} from "./stack-trace/stack-trace";

export {
  TestResults,
  deriveTestStatus,
  summarizeTests,
} from "./test-results/test-results";
export type {
  TestCaseResult,
  TestOutcome,
  TestResultsProps,
  TestResultsSummary,
  TestRunStatus,
  TestSuiteResult,
} from "./test-results/test-results";

export { AgentUiGallery, AGENT_UI_SPECIMEN_COUNT } from "./gallery";
