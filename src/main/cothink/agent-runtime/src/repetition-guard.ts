/**
 * Detects a model stuck in a generation loop inside a single visible-text or
 * reasoning block.
 *
 * The watcher only examines a bounded tail of recent characters and checks at
 * fixed intervals, so a long but healthy answer is never scanned in full.
 * Detection combines two independent signals: one line repeated often enough
 * to dominate the block, and a high share of repeated character grams. A block
 * with many distinct short records is deliberately excluded — retry logs and
 * itemised lists legitimately share prefixes.
 */

const FIRST_CHECK_CHARS = 16_000;
const TAIL_LIMIT = 64_000;
const LINE_REPEAT_MIN = 5;
const GRAM_SIZE = 48;
const GRAM_STRIDE = 2;
const GRAM_REPEAT_MIN = 6;
const DOMINANCE = 0.55;

function isDominatedByRepetition(tail: string): boolean {
  const lines = new Map<string, number>();
  let nonEmptyLines = 0;
  for (const raw of tail.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0) continue;
    nonEmptyLines += 1;
    lines.set(line, (lines.get(line) ?? 0) + 1);
  }

  if (nonEmptyLines >= LINE_REPEAT_MIN && lines.size <= nonEmptyLines / 2) {
    let repeatedChars = 0;
    for (const [line, count] of lines) {
      if (count >= LINE_REPEAT_MIN) repeatedChars += line.length * count;
    }
    if (repeatedChars >= tail.length * DOMINANCE) return true;
  }

  const grams = new Set<string>();
  let sampled = 0;
  let duplicates = 0;
  for (let offset = 0; offset + GRAM_SIZE <= tail.length; offset += GRAM_STRIDE) {
    const gram = tail.slice(offset, offset + GRAM_SIZE);
    sampled += 1;
    if (grams.has(gram)) duplicates += 1;
    else grams.add(gram);
  }
  return sampled >= GRAM_REPEAT_MIN && duplicates / sampled >= DOMINANCE;
}

export class RepetitionWatch {
  private pending: string[] = [];
  private buffered = 0;
  private nextCheck = FIRST_CHECK_CHARS;
  private tripped = false;

  /** Returns true once a loop is detected; all later calls also return true. */
  feed(delta: string): boolean {
    if (this.tripped) return true;

    let offset = 0;
    while (offset < delta.length) {
      const take = Math.min(delta.length - offset, this.nextCheck - this.buffered);
      this.pending.push(delta.slice(offset, offset + take));
      this.buffered += take;
      offset += take;

      if (this.buffered < this.nextCheck) continue;

      let tail = this.pending.join("");
      if (tail.length > TAIL_LIMIT) tail = tail.slice(-TAIL_LIMIT);
      this.pending = [tail];
      this.buffered = tail.length;
      this.nextCheck = this.buffered + TAIL_LIMIT;

      if (isDominatedByRepetition(tail)) {
        this.tripped = true;
        return true;
      }
    }
    return false;
  }
}
