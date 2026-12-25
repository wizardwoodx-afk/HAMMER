/**
 * UUID v7 generation (RFC 9562): 48-bit unix-ms timestamp + random bits.
 * Preferred for agent-side identifiers that need k-sortability without a
 * central allocator.
 */

const hex = '0123456789abcdef';

function randomBytesLocal(count: number): number[] {
  const out: number[] = [];
  const g = globalThis as { crypto?: { getRandomValues(b: Uint8Array): Uint8Array } };
  if (g.crypto) {
    const b = new Uint8Array(count);
    g.crypto.getRandomValues(b);
    for (const x of b) out.push(x);
  } else {
    for (let i = 0; i < count; i++) out.push(Math.floor(Math.random() * 256));
  }
  return out;
}

/** Generate a RFC 9562 UUID v7 string. */
export function uuidv7(now: () => number = Date.now): string {
  const ts = now();
  const rand = randomBytesLocal(10);
  let tsHex = '';
  let t = BigInt(Math.max(0, Math.floor(ts))) & 0xffffffffffffn;
  for (let i = 0; i < 12; i++) {
    tsHex = hex[Number(t & 0xfn)] + tsHex;
    t >>= 4n;
  }
  const bytes = [
    (rand[0]! & 0x0f) | 0x70, rand[1]!,
    (rand[2]! & 0x3f) | 0x80, rand[3]!,
    rand[4]!, rand[5]!, rand[6]!, rand[7]!, rand[8]!, rand[9]!,
  ];
  const all = tsHex + bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${all.slice(0, 8)}-${all.slice(8, 12)}-${all.slice(12, 16)}-${all.slice(16, 20)}-${all.slice(20, 32)}`;
}

/** True if `s` parses as a UUID v7. */
export function isUuidv7(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
}
