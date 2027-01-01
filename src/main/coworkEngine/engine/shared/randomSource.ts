/**
 * Pluggable randomness source.
 *
 * The engine never calls `Math.random` or `crypto.*` directly; the host shell
 * injects a CSPRNG (see `host.crypto`). A pure `Math.random` fallback exists
 * only so the engine can run headless in bare contexts; composition roots
 * should always inject the real thing.
 */

/** Fallback random source — NOT for security purposes (documented as such). */
export function insecureRandom(count: number): Uint8Array {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

/**
 * UUIDv4 built from an injected byte source, per RFC 4122 variant bits.
 * Deterministic given the source — replay keeps working.
 */
export function randomUUID(source: (count: number) => Uint8Array): string {
  const bytes = source(16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}
