/**
 * Compact bitset with fast set ops. Used by skill-match bitmasks, replay
 * buffer membership, and benchmark-run bookkeeping.
 */
export class BitSet {
  private words: Uint32Array;

  /** Create a bitset holding at least `capacityBits` bits. */
  constructor(capacityBits = 1024) {
    this.words = new Uint32Array(Math.max(1, Math.ceil(capacityBits / 32)));
  }

  /** Clone the bitset. */
  clone(): BitSet {
    const out = new BitSet(this.words.length * 32);
    out.words.set(this.words);
    return out;
  }

  private ensure(bit: number): void {
    if (bit >= this.words.length * 32) {
      const needed = Math.ceil((bit + 1) / 32);
      const next = new Uint32Array(Math.max(needed, this.words.length * 2));
      next.set(this.words);
      this.words = next;
    }
  }

  /** Set bit `i` (optionally to 0). */
  set(i: number, value = true): this {
    if (i < 0) throw new RangeError('bit index must be non-negative');
    this.ensure(i);
    const word = i >>> 5;
    const mask = 1 << (i & 31);
    if (value) this.words[word] |= mask;
    else this.words[word] &= ~mask;
    return this;
  }

  /** Get bit `i`. */
  get(i: number): boolean {
    if (i < 0 || i >= this.words.length * 32) return false;
    return (this.words[i >>> 5] & (1 << (i & 31))) !== 0;
  }

  /** Clear bit `i`. */
  clear(i: number): this {
    return this.set(i, false);
  }

  /** Clear all bits. */
  clearAll(): this {
    this.words.fill(0);
    return this;
  }

  /** Flip bit `i`. */
  flip(i: number): this {
    return this.set(i, !this.get(i));
  }

  /** Number of set bits. */
  popcount(): number {
    let n = 0;
    for (let w = 0; w < this.words.length; w++) {
      let x = this.words[w]!;
      // Kernighan
      while (x !== 0) {
        x &= x - 1;
        n++;
      }
    }
    return n;
  }

  /** Highest set bit index + 1 (the "logical length"). */
  length(): number {
    for (let w = this.words.length - 1; w >= 0; w--) {
      const x = this.words[w]!;
      if (x !== 0) {
        return w * 32 + 32 - Math.clz32(x);
      }
    }
    return 0;
  }

  /** In-place intersection (this &= other). */
  andInPlace(other: BitSet): this {
    const n = Math.min(this.words.length, other.words.length);
    for (let i = 0; i < n; i++) this.words[i] &= other.words[i]!;
    for (let i = n; i < this.words.length; i++) this.words[i] = 0;
    return this;
  }

  /** In-place union (this |= other). */
  orInPlace(other: BitSet): this {
    this.ensure(other.words.length * 32 - 1);
    for (let i = 0; i < other.words.length; i++) this.words[i] |= other.words[i]!;
    return this;
  }

  /** In-place symmetric difference (this ^= other). */
  xorInPlace(other: BitSet): this {
    this.ensure(other.words.length * 32 - 1);
    for (let i = 0; i < other.words.length; i++) this.words[i] ^= other.words[i]!;
    return this;
  }

  /** New bitset = intersection. */
  and(other: BitSet): BitSet {
    return this.clone().andInPlace(other);
  }

  /** New bitset = union. */
  or(other: BitSet): BitSet {
    return this.clone().orInPlace(other);
  }

  /** New bitset = symmetric difference. */
  xor(other: BitSet): BitSet {
    return this.clone().xorInPlace(other);
  }

  /** True when no bits are shared with `other`. */
  disjoint(other: BitSet): boolean {
    const n = Math.min(this.words.length, other.words.length);
    for (let i = 0; i < n; i++) {
      if ((this.words[i]! & other.words[i]!) !== 0) return false;
    }
    return true;
  }

  /** True when every set bit of `other` is set here. */
  supersetOf(other: BitSet): boolean {
    const n = Math.min(this.words.length, other.words.length);
    for (let i = 0; i < n; i++) {
      if ((other.words[i]! & ~this.words[i]!) !== 0) return false;
    }
    for (let i = n; i < other.words.length; i++) {
      if (other.words[i] !== 0) return false;
    }
    return true;
  }

  /** Iterate set-bit indices ascending. */
  *indices(): Generator<number> {
    const len = this.length();
    for (let i = 0; i < len; i++) {
      if (this.get(i)) yield i;
    }
  }

  /** Set-bit indices as a number[]. */
  toArray(): number[] {
    return [...this.indices()];
  }

  /** Run-length encoded hex dump (compact serialization). */
  toHex(): string {
    return Buffer.from(this.words.buffer, this.words.byteOffset, this.words.byteLength).toString('hex');
  }

  /** Restore from `toHex` output. */
  static fromHex(hex: string): BitSet {
    const buf = Buffer.from(hex, 'hex');
    const words = new Uint32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const out = new BitSet(words.length * 32);
    out.words = words;
    return out;
  }
}
