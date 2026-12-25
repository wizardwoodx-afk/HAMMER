/**
 * @cowork/engine — dataplane: dependency-free checksums.
 *
 * Table-driven CRC-32 (IEEE, reflected) and FNV-1a 32 for the columnar
 * format's integrity header. Both are pure and deterministic. No crypto
 * dependency: these are integrity checks, not security primitives.
 */

let CRC_TABLE: Uint32Array | null = null;

function crcTable(): Uint32Array {
  if (CRC_TABLE !== null) return CRC_TABLE;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  CRC_TABLE = table;
  return table;
}

/** CRC-32 over a string, folding code units above 0xFF through two bytes. */
export function crc32(text: string): number {
  const table = crcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i) ?? 0;
    if (code > 0xff) {
      crc = (crc >>> 8) ^ (table[(crc ^ (code & 0xff)) & 0xff] ?? 0);
      crc = (crc >>> 8) ^ (table[(crc ^ ((code >> 8) & 0xff)) & 0xff] ?? 0);
    } else {
      crc = (crc >>> 8) ^ (table[(crc ^ code) & 0xff] ?? 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** CRC-32 over raw bytes. */
export function crc32Bytes(bytes: Uint8Array): number {
  const table = crcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ (table[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Lowercase 8-hex-digit CRC-32, the columnar header format. */
export function crc32Hex(text: string): string {
  return crc32(text).toString(16).padStart(8, "0");
}

/** FNV-1a 32-bit hash of a string (cheap equality probes). */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Lowercase 8-hex-digit FNV-1a rendering. */
export function fnv1aHex(text: string): string {
  return fnv1a(text).toString(16).padStart(8, "0");
}
