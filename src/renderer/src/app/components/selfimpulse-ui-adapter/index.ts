/**
 * SelfImpulse - selfimpulse-ui adapter barrel.
 *
 * The import surface for app code that uses a selfimpulse-ui family. Every
 * adapter renders its family inside `.si-ui-scope` (portaled surfaces inherit
 * it from the shared layer root - see ./layer-root).
 */
export { SiScope } from "./scope";
export type { SiScopeProps } from "./scope";

export { ensureSiLayerRoot } from "./layer-root";

export { SiBadge } from "./badge";
export type { SiBadgeProps, SiBadgeTone } from "./badge";

export { SiEmpty } from "./empty";
export type { SiEmptyProps } from "./empty";

export { SiMessage } from "./message";
export type { SiMessageProps, SiMessageVoice } from "./message";

export { SiToolCard, toToolCallStatus } from "./tool-card";
export type { SiToolCardProps, SiToolStatus } from "./tool-card";

export { SiTrace, SiTraceEntry } from "./trace";
export type { SiTraceEntryProps, SiTraceStatus } from "./trace";

export { SiTokenMeter } from "./token-meter";
export type { SiTokenMeterProps } from "./token-meter";
