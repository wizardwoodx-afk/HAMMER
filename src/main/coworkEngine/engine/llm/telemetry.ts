/**
 * Local telemetry hook for LLM routing and cache events.
 *
 * The engine emits fire-and-forget observability records; the application
 * supplies the sink. With no sink installed every emission is a no-op, so the
 * module stays usable in isolation and in tests.
 */

import type { TelemetryKind } from '../shared/domainConstants';

/** One LLM telemetry record. */
export interface LlmTelemetryEvent {
  readonly runId: string | null;
  readonly kind: TelemetryKind;
  readonly data: Readonly<Record<string, string | number>>;
}

/** Consumer of LLM telemetry records. */
export type TelemetrySink = (event: LlmTelemetryEvent) => void;

let activeSink: TelemetrySink | null = null;

/** Install (or clear, with null) the telemetry sink. */
export function setTelemetrySink(sink: TelemetrySink | null): void {
  activeSink = sink;
}

/** Emit a telemetry record to the installed sink, if any. */
export function recordTelemetry(
  runId: string | null,
  kind: TelemetryKind,
  data: Readonly<Record<string, string | number>>,
): void {
  activeSink?.({ runId, kind, data });
}
