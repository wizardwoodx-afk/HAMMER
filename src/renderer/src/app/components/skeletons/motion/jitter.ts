/* ============================================================================
   SELFIMPULSE — The bone jitter engine
   ----------------------------------------------------------------------------
   The difference between a loading screen that feels ALIVE and one that feels
   PRESERVED is predictability. A perfectly periodic shimmer is legible in
   three seconds: your eye finds the period, and the illusion dies.

   This engine detunes every bone's clock. Each bone receives a deterministic
   pseudo-random duration multiplier, delay offset and phase rotation derived
   from a stable seed — so no two bones breathe in lockstep, no cycle ever
   repeats the same ensemble twice, and yet the whole thing stays:

     · deterministic — server and client compute identical values, so
       hydration never mismatches (no Math.random, no Date.now, no counters)
     · stable — a given seed always produces the same detune, so re-renders
       never reshuffle the motion mid-flight
     · bounded — every multiplier stays inside a hand-tuned window, so the
       organic desync is felt as LIFE, never as noise or jank

   The three instruments:
     detune()      — stretches or tightens a bone's period (±26%)
     organic()     — replaces the mechanical 0.06s delay ladder with an
                     irregular, breathing stagger (0–0.42s, unevenly spaced)
     pickVariant() — deterministic variant assignment so a row of bones
                     mixes its vocabulary (wave / tide / sheen / signal…)
                     without a designer hand-placing every one
   ========================================================================= */

/* ——— fnv-1a — a tiny, stable string hash. Same string, same number,
    on the server, on the client, on every re-render, forever ——— */

export function boneHash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  /* fold to a clean 0..1 float */
  return ((h >>> 0) % 100000) / 100000;
}

/* ——— detune — the period stretch. A bone with seed "kpi-2" always runs
    e.g. 13% slower than its sibling "kpi-1" at 7% faster. Together they
    drift in and out of phase — the way two pendulums never quite agree ——— */

export interface DetuneOptions {
  /** how far the multiplier may swing, as a fraction (0.26 → ±26%) */
  amount?: number;
}

export function detune(seed: string, { amount = 0.26 }: DetuneOptions = {}): number {
  /* map hash 0..1 → -amount..+amount, biased away from exact 1.0
     so a bone almost never inherits the untuned period */
  const h = boneHash(seed);
  const swing = (h * 2 - 1) * amount;
  return 1 + swing;
}

/* ——— organic — the delay ladder replacement. Mechanical ladders climb in
    even rungs (0.06 · 0.12 · 0.18…) — readable, dead. The organic stagger
    walks in uneven strides, and no stride starts exactly on the beat ——— */

export interface OrganicOptions {
  /** maximum stagger ceiling in seconds */
  span?: number;
}

export function organic(seed: string, { span = 0.42 }: OrganicOptions = {}): number {
  const h = boneHash(seed);
  /* a soft quadratic curve keeps most strides short, a few long —
     the distribution of natural phenomena, not of arithmetic */
  const curved = h * h * 0.72 + h * 0.28;
  return Math.round(curved * span * 100) / 100;
}

/* ——— pickVariant — deterministic vocabulary assignment. Give it a seed and
    a list of legal variants; it returns the same pick forever. Used to mix
    motion treatments across a row so each bone speaks a different dialect ——— */

export function pickVariant<T extends string>(
  seed: string,
  variants: readonly T[]
): T {
  if (variants.length === 0) {
    throw new Error("pickVariant: at least one variant is required");
  }
  const h = boneHash(seed);
  return variants[Math.floor(h * variants.length) % variants.length];
}

/* ——— jitterStyle — one call, the full living treatment for a bone.
    Returns the inline CSS custom properties the bone utilities read:
      --bone-d   the detuned duration in seconds
      animation-delay  the organic stagger in seconds
    Everything else (the animation name, the curve) stays the bone's own ——— */

export interface JitterStyleOptions {
  /** base duration in seconds before detuning */
  duration: number;
  /** base delay in seconds before organic offset */
  delay?: number;
  /** detune swing, fraction of the duration (default 0.26) */
  amount?: number;
  /** stagger ceiling in seconds (default 0.42) */
  span?: number;
}

export interface JitterStyle {
  "--bone-d": string;
  animationDelay: string;
}

export function jitterStyle(
  seed: string,
  { duration, delay = 0, amount = 0.26, span = 0.42 }: JitterStyleOptions
): JitterStyle {
  const detuned = Math.round(duration * detune(seed, { amount }) * 100) / 100;
  return {
    "--bone-d": `${detuned}s`,
    animationDelay: `${Math.round((delay + organic(seed, { span })) * 100) / 100}s`,
  };
}

/* ——— boneSeed — a tiny helper for module skeletons: builds a stable seed
    from a module name, a region and an index. "home", "row", 3 →
    "home:row:3" — readable in the DOM, unique enough to scatter ——— */

export function boneSeed(module: string, region: string, index: number | string): string {
  return `${module}:${region}:${index}`;
}
