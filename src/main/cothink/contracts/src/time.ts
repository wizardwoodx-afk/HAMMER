/**
 * Time handling. All persisted timestamps are ISO-8601 UTC strings with
 * millisecond precision so they sort lexicographically.
 */

export type IsoTimestamp = string & { readonly __iso: unique symbol };

const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/u;

export function isIsoTimestamp(value: unknown): value is IsoTimestamp {
  if (typeof value !== "string" || !ISO_PATTERN.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

export function nowIso(): IsoTimestamp {
  return toIsoTimestamp(new Date());
}

export function toIsoTimestamp(date: Date): IsoTimestamp {
  const iso = date.toISOString();
  return iso as IsoTimestamp;
}

export function isoToDate(value: IsoTimestamp): Date {
  return new Date(value);
}

export function parseIsoTimestamp(value: string): IsoTimestamp {
  if (!isIsoTimestamp(value)) {
    throw new TypeError(`Invalid ISO-8601 timestamp: ${JSON.stringify(value.slice(0, 40))}`);
  }
  return value;
}

export function isoAfter(value: string, than: string): boolean {
  return Date.parse(value) > Date.parse(than);
}

export function isoBefore(value: string, than: string): boolean {
  return Date.parse(value) < Date.parse(than);
}

export function isoMax(a: string, b: string): string {
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export function isExpired(expiresAt: string | null, now: string): boolean {
  if (expiresAt === null) {
    return false;
  }
  return Date.parse(now) >= Date.parse(expiresAt);
}

export function addSeconds(value: string, seconds: number): string {
  const next = new Date(Date.parse(value) + Math.trunc(seconds * 1000));
  return toIsoTimestamp(next);
}

export function addMinutes(value: string, minutes: number): string {
  return addSeconds(value, minutes * 60);
}

export function durationMsBetween(from: string, to: string): number {
  return Date.parse(to) - Date.parse(from);
}

export function formatDurationMs(ms: number): string {
  if (ms < 1000) {
    return `${Math.max(0, Math.trunc(ms))}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m${seconds.toString().padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h${remMinutes.toString().padStart(2, "0")}m`;
}

/** Monotonic-ish sequence stamp used for local ordering diagnostics. */
export function highResNow(): bigint {
  return typeof process !== "undefined" && typeof process.hrtime === "function"
    ? process.hrtime.bigint()
    : BigInt(Date.now()) * 1_000_000n;
}

export function elapsedSinceMs(start: bigint): number {
  return Number(highResNow() - start) / 1_000_000;
}
