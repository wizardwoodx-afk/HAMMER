/**
 * SelfImpulse — formatting.
 *
 * All display formatting flows through here so every panel prints the
 * same value the same way. Deterministic: locale and reference time are
 * always explicit inputs (tests never depend on the wall clock).
 */

const compactFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const groupFormatter = new Intl.NumberFormat('en-US')

/** 1234 → "1.2K", 918_000 → "918K", 2_500_000 → "2.5M". */
export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) < 1000) return String(Math.round(value))
  return compactFormatter.format(value)
}

/** 1234567 → "1,234,567". */
export function formatGrouped(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return groupFormatter.format(Math.round(value))
}

/** Token-style: 12.4k / 3.1M with one decimal. */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) < 1000) return String(Math.round(value))
  return compactFormatter.format(value)
}

/** Byte formatting, SI (kB) by request of the console style. */
export function formatBytes(bytes: number, opts: { binary?: boolean } = {}): string {
  if (!Number.isFinite(bytes)) return '—'
  if (bytes === 0) return '0 B'
  const unit = opts.binary === true ? 1024 : 1000
  const units = opts.binary === true
    ? ['B', 'KiB', 'MiB', 'GiB', 'TiB']
    : ['B', 'kB', 'MB', 'GB', 'TB']
  const magnitude = Math.min(Math.floor(Math.log(bytes) / Math.log(unit)), units.length - 1)
  const scaled = bytes / unit ** magnitude
  const decimals = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2
  return `${scaled.toFixed(decimals)} ${units[magnitude] as string}`
}

/**
 * Elapsed clock in mm:ss or h:mm:ss (agent runs, tool invocations).
 * Always shows minutes; negative input clamps to 0.
 */
export function formatClock(ms: number): string {
  const safe = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const seconds = safe % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  const hh = String(hours).padStart(2, '0')
  return hours > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
}

/**
 * Short duration: "412ms", "1.2s", "3m 41s", "2h 05m".
 * For compact surfaces (tool rows, leaderboard deltas).
 */
export function formatDurationShort(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  if (ms < 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')}s`
  if (ms < 3_600_000) {
    const minutes = Math.floor(ms / 60_000)
    const seconds = Math.round((ms % 60_000) / 1000)
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${String(seconds).padStart(2, '0')}s`
  }
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.round((ms % 3_600_000) / 60_000)
  return minutes === 0 ? `${hours}h` : `${hours}h ${String(minutes).padStart(2, '0')}m`
}

/**
 * Relative time vs an explicit `now` (never the wall clock — live
 * tickers pass a ticking now). "now", "4s", "12m", "3h", "2d",
 * then a short date.
 */
export function formatRelative(timestampMs: number, nowMs: number): string {
  const delta = nowMs - timestampMs
  if (delta < 0) return 'now'
  if (delta < 10_000) return 'now'
  if (delta < 60_000) return `${Math.floor(delta / 1000)}s`
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h`
  if (delta < 7 * 86_400_000) return `${Math.floor(delta / 86_400_000)}d`
  return formatDateShort(timestampMs)
}

/** "Dec 21" style short date, UTC-deterministic. */
export function formatDateShort(timestampMs: number): string {
  const date = new Date(timestampMs)
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${month[date.getUTCMonth()] ?? 'Jan'} ${date.getUTCDate()}`
}

/** "14:32" / "14:32:05" 24h clock, UTC-deterministic. */
export function formatTime(timestampMs: number, seconds = false): string {
  const date = new Date(timestampMs)
  const hh = String(date.getUTCHours()).padStart(2, '0')
  const mm = String(date.getUTCMinutes()).padStart(2, '0')
  if (!seconds) return `${hh}:${mm}`
  return `${hh}:${mm}:${String(date.getUTCSeconds()).padStart(2, '0')}`
}

/** Percentage with fixed decimals; clamps to [0, 100] when asked. */
export function formatPercent(value: number, decimals = 0, clampTo100 = false): string {
  if (!Number.isFinite(value)) return '—'
  const v = clampTo100 ? Math.min(Math.max(value, 0), 100) : value
  return `${v.toFixed(decimals)}%`
}

/** US dollars, always 2 decimals under $100, else compact to 2 decimals. */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1_000_000) {
    return `$${(value / 1_000_000).toFixed(2)}M`
  }
  if (Math.abs(value) >= 1_000) {
    return `$${(value / 1_000).toFixed(2)}K`
  }
  const sign = value < 0 ? '-' : ''
  return `${sign}$${Math.abs(value).toFixed(2)}`
}

/** Signed delta with explicit + / − for movement indicators. */
export function formatDelta(value: number, formatter: (v: number) => string = formatCompact): string {
  if (!Number.isFinite(value)) return '—'
  if (value > 0) return `+${formatter(value)}`
  if (value < 0) return `−${formatter(Math.abs(value))}`
  return '±0'
}

/** Rate per second, compact. */
export function formatRate(perSecond: number): string {
  if (!Number.isFinite(perSecond)) return '—'
  return `${formatCompact(perSecond)}/s`
}

/** Truncate a string in the middle: filenames, ids keep their ends. */
export function truncateMiddle(value: string, max = 24): string {
  if (value.length <= max) return value
  if (max < 5) return value.slice(0, max)
  const keep = Math.floor((max - 1) / 2)
  return `${value.slice(0, keep)}…${value.slice(value.length - keep)}`
}

/** Truncate the end with an ellipsis. */
export function truncateEnd(value: string, max = 32): string {
  if (value.length <= max) return value
  if (max < 2) return value.slice(0, max)
  return `${value.slice(0, max - 1)}…`
}
