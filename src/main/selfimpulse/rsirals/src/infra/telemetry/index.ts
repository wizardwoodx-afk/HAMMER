/** Infra telemetry barrel: tracing, exporters, metrics bridge, events, finops. */
export * from './tracing.js';
export * from './exporters.js';
export * from './metrics-bridge.js';
export * from './events.js';
export * from './finops.js';
export * from './log-exporter.js';
export * from './span-metrics.js';

import { Tracer } from './tracing.js';
import { MultiSpanExporter } from './exporters.js';
import type { SpanExporter } from './exporters.js';
import type { TracerOptions } from './tracing.js';

/** Convenience factory: Tracer over a set of exporters. */
export function createTracer(exporters: SpanExporter[], opts: TracerOptions = {}): Tracer {
  const multi = new MultiSpanExporter(exporters);
  return new Tracer({ ...opts, exporter: (span) => void multi.export([span]) });
}
