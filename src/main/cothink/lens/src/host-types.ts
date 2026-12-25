/** Health probe result shared with the host diagnostics surface. */
export interface HealthReport {
  readonly healthy: boolean;
  readonly detail: string;
}
