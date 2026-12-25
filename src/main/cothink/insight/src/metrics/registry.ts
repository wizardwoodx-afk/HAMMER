import { spoonsMetricDiagnostics } from './spoons-metric';
import { engagementMetricDiagnostics } from './engagement-metric';
import { freshnessMetricDiagnostics } from './freshness-metric';
import { trustMetricDiagnostics } from './trust-metric';
import { coverageMetricDiagnostics } from './coverage-metric';
import { interventionMetricDiagnostics } from './intervention-metric';
import { latencyMetricDiagnostics } from './latency-metric';
import { consentMetricDiagnostics } from './consent-metric';

/** Module catalog: the ids this family ships, in registration order. */
export const DISTILLERY_METRICS_MODULES: readonly string[] = [
  "spoons-metric",
  "engagement-metric",
  "freshness-metric",
  "trust-metric",
  "coverage-metric",
  "intervention-metric",
  "latency-metric",
  "consent-metric",
];

/** Diagnostics for every module. */
export function distilleryMetricsDiagnostics() {
  return [
    spoonsMetricDiagnostics(),
    engagementMetricDiagnostics(),
    freshnessMetricDiagnostics(),
    trustMetricDiagnostics(),
    coverageMetricDiagnostics(),
    interventionMetricDiagnostics(),
    latencyMetricDiagnostics(),
    consentMetricDiagnostics(),
  ];
}
