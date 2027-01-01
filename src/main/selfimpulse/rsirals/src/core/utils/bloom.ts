/**
 * Bloom filter for cheap membership tests over experience-record ids and
 * trajectory content hashes (L3 dedup pre-filter). False positives possible,
 * false negatives impossible — follow-up exact checks stay in the caller.
 */

/** FNV-1a 32-bit hash used to derive k probe positions. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export class BloomFilter {
  private readonly bits: Uint8Array;
  private readonly numBits: number;
  private readonly numHashes: number;
  private inserted = 0;

  /**
   * @param expectedItems expected insertions (sizing)
   * @param falsePositiveRate target FP rate in (0,1)
   */
  constructor(expectedItems = 10_000, falsePositiveRate = 0.01, restore?: BloomState) {
    if (restore) {
      this.numBits = restore.numBits;
      this.numHashes = restore.numHashes;
      this.inserted = restore.inserted;
      this.bits = new Uint8Array(Buffer.from(restore.bits, 'base64'));
      return;
    }
    if (expectedItems < 1) throw new RangeError('expectedItems must be >= 1');
    const fpr = Math.min(0.5, Math.max(1e-6, falsePositiveRate));
    const m = Math.ceil((-expectedItems * Math.log(fpr)) / (Math.LN2 * Math.LN2));
    this.numBits = Math.max(64, m);
    const k = Math.max(1, Math.round((this.numBits / expectedItems) * Math.LN2));
    this.numHashes = Math.min(16, k);
    this.bits = new Uint8Array(Math.ceil(this.numBits / 8));
  }

  add(item: string): void {
    const h1 = fnv1a(item);
    const h2 = fnv1a(`${item}#salt`);
    for (let i = 0; i < this.numHashes; i++) {
      const pos = ((h1 + i * h2) >>> 0) % this.numBits;
      this.bits[pos >> 3]! |= 1 << (pos & 7);
    }
    this.inserted++;
  }

  /** Possibly-contains: false means definitely-absent. */
  mightContain(item: string): boolean {
    const h1 = fnv1a(item);
    const h2 = fnv1a(`${item}#salt`);
    for (let i = 0; i < this.numHashes; i++) {
      const pos = ((h1 + i * h2) >>> 0) % this.numBits;
      if ((this.bits[pos >> 3]! & (1 << (pos & 7))) === 0) return false;
    }
    return true;
  }

  /** Estimated false-positive rate at current fill. */
  estimateFalsePositiveRate(): number {
    const m = this.numBits;
    const k = this.numHashes;
    const setBits = Math.min(m, this.inserted * k);
    const ratio = 1 - Math.exp((-k * this.inserted) / m);
    void setBits;
    return Math.pow(ratio, k);
  }

  get count(): number {
    return this.inserted;
  }

  /** Serialize to a portable form for snapshots. */
  toState(): { numBits: number; numHashes: number; inserted: number; bits: string } {
    return {
      numBits: this.numBits,
      numHashes: this.numHashes,
      inserted: this.inserted,
      bits: Buffer.from(this.bits).toString('base64'),
    };
  }

  /** Rebuild from `toState` output. */
  static fromState(state: BloomState): BloomFilter {
    return new BloomFilter(1, 0.01, state);
  }
}

/** Portable serialized filter state. */
export interface BloomState {
  numBits: number;
  numHashes: number;
  inserted: number;
  bits: string;
}
