/**
 * Startup marks.
 *
 * `process.uptime()` is milliseconds since the process itself started, which is
 * the number a person actually experiences as "how long until the app is up" —
 * a mark relative to some arbitrary import would hide exactly the delay these
 * marks exist to show. One line per mark, one grep to read a boot.
 */

export function bootMs(): number {
  return Math.round(process.uptime() * 1000)
}

export function bootMark(label: string): void {
  console.log(`[boot] +${bootMs()}ms ${label}`)
}
