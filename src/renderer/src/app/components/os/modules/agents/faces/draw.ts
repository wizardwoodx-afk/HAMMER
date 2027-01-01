/* ============================================================================
   FACES - drawing
   ----------------------------------------------------------------------------
   One spec in, one SVG string out. No filters and no images: every coat is
   made of drawn marks (strands, curls, stitches, glaze), so a face is sharp at
   any size and costs a handful of paths. The same spec always gives the same
   drawing.

   Order, back to front: spines, ears, body, coat, mouth and eyes, mood
   marks, what it wears. Round nineteen adds the menagerie traits: dorsal
   spines behind the body, squinting eyes, a held happiness (or grump, or
   drowsiness) across brows, cheeks and mouth, and eye motions that change
   how far the pupils travel after the cursor.
   ========================================================================= */

import type { AvatarGaze, CoatCut } from "../avatar-layers/plush-layer";
import { layerHash } from "../avatar-layers/seed";
import { browsMarkup, expressionEyesMarkup, type AvatarExpression } from "./expressions";
import {
  DYES,
  DYE_IDS,
  faceMood,
  faceMotion,
  faceSpine,
  writeFace,
  type Body,
  type EyeMotion,
  type FaceSpec,
  type Mood,
  type Spine,
} from "./spec";

type Point = readonly [number, number];
const TAU = Math.PI * 2;
const CX = 50;
const CY = 54;

const n = (value: number) => (Math.round(value * 10) / 10).toString();

/* ——— colour ——————————————————————————————————————————————— */

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}
function mix(hex: string, other: string, by: number): string {
  const a = channels(hex);
  const b = channels(other);
  return `#${a.map((value, i) => Math.round(value + (b[i]! - value) * by).toString(16).padStart(2, "0")).join("")}`;
}
/** Up goes toward a warm light, down toward a cool dark: never plain grey. */
function shade(hex: string, amount: number): string {
  return amount >= 0 ? mix(hex, "#fff6e4", amount) : mix(hex, "#0d0a18", -amount);
}
function lightness(hex: string): number {
  const [r, g, b] = channels(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/* ——— bodies: one radius for each direction ——————————————————— */

const lobes = (count: number, depth: number, turn = 0) => (a: number) =>
  34 * (1 - depth / 2 + (depth / 2) * Math.cos(count * (a + turn)));
const block = (w: number, h: number, power: number) => (a: number) =>
  1 / Math.pow(Math.pow(Math.abs(Math.cos(a)) / w, power) + Math.pow(Math.abs(Math.sin(a)) / h, power), 1 / power);
/** A regular polygon with its corners softened. */
const polygon = (sides: number, r: number, soft: number, turn: number) => (a: number) => {
  const step = TAU / sides;
  const off = ((((a + turn) % step) + step) % step) - step / 2;
  const edge = (r * Math.cos(step / 2)) / Math.cos(off);
  return edge * (1 - soft) + r * 0.9 * soft;
};

/* `a` runs clockwise from the right; -PI/2 is up */
const RADIUS: Record<Body, (a: number) => number> = {
  round: () => 34,
  egg: (a) => 34 * (1 + 0.1 * Math.sin(a) - 0.05 * Math.cos(2 * a)),
  bean: (a) => 34 * (1 + 0.13 * Math.cos(2 * (a - 0.35)) - 0.09 * Math.sin(a - 0.5) * Math.cos(a)),
  squircle: block(33, 33, 4.4),
  gem: polygon(4, 43, 0.3, Math.PI / 4 + Math.PI / 4),
  hex: polygon(6, 38, 0.24, 0),
  clover: (a) => 38 * (0.7 + 0.3 * Math.sqrt(Math.abs(Math.cos(2 * (a + Math.PI / 4))))),
  star: lobes(5, 0.32, Math.PI / 2),
  cloud: (a) => 34 * (0.95 + 0.075 * Math.abs(Math.sin(3.5 * (a + 0.3))) * 1.6 - (Math.sin(a) > 0.5 ? 0.09 : 0)) * (1 + 0.09 * Math.abs(Math.cos(a))),
  drop: (a) => 32 * (1 + 0.36 * Math.pow(Math.max(0, -Math.sin(a)), 9) + 0.05 * Math.sin(a)),
  pill: block(26.5, 38, 3),
  bell: (a) => {
    const down = Math.sin(a);
    return down > 0 ? block(33, 33, 5.5)(a) * (1 + 0.045 * Math.cos(a * 9)) : block(30, 36, 2.1)(a) * (1 + 0.1 * (1 + down));
  },
  tri: polygon(3, 44, 0.42, Math.PI / 6 + Math.PI / 3),
  flower: lobes(6, 0.22),
  heart: (a) => {
    const up = Math.max(0, -Math.sin(a));
    const down = Math.max(0, Math.sin(a));
    return 34 * (1 - 0.3 * Math.pow(up, 14) + 0.1 * Math.pow(up, 2) + 0.14 * Math.pow(down, 7) - 0.12 * down * (1 - Math.pow(down, 6)));
  },
  pebble: (a) => block(38, 29, 2.5)(a) * (1 + 0.03 * Math.cos(a * 3 + 1)),
  arch: (a) => (Math.sin(a) > 0 ? block(31, 32, 7)(a) : block(31, 35, 2)(a)),
  burst: lobes(11, 0.15, 0.2),
  loaf: (a) => (Math.sin(a) > 0 ? block(31, 29, 6)(a) : block(37, 32, 2.7)(a) * (1 - 0.16 * Math.pow(Math.abs(Math.cos(a)), 14))),
  shield: (a) => (Math.sin(a) > 0 ? block(32, 40, 1.55)(a) : block(32, 30, 5)(a)),
  gumdrop: (a) => (Math.sin(a) > 0 ? block(35, 28, 4.5)(a) : block(35, 38, 1.75)(a)),
  trefoil: lobes(3, 0.24, Math.PI / 2),
  /* round nineteen's menagerie bodies */
  acorn: (a) => block(Math.sin(a) > 0 ? 27 : 36, Math.sin(a) > 0 ? 40 : 30, 2.6)(a) * (1 + 0.05 * Math.cos(a * 2)),
  mushroom: (a) => (Math.sin(a) > 0 ? block(26, 24, 5)(a) : block(39, 30, 1.9)(a) * (1 - 0.1 * Math.pow(Math.abs(Math.cos(a)), 8))),
  cactus: (a) => block(27, 40, 3.2)(a) * (1 + 0.045 * Math.cos(a * 6)),
  onion: (a) => 33 * (1 + 0.34 * Math.pow(Math.max(0, Math.sin(a)), 9) - 0.08 * Math.sin(a) + 0.03 * Math.cos(3 * a)),
  rocket: (a) => (Math.sin(a) < 0 ? block(24, 44, 2.2)(a) : block(31, 30, 3.4)(a) * (1 - 0.12 * Math.pow(Math.abs(Math.cos(a)), 12))),
  turnip: (a) => block(Math.sin(a) > 0 ? 24 : 35, Math.sin(a) > 0 ? 42 : 31, 2.4)(a),
  mango: (a) => 34 * (1 + 0.16 * Math.cos(2 * (a - 0.5)) - 0.1 * Math.sin(a - 0.4) * Math.cos(a)),
  comet: (a) => 33 * (1 + 0.22 * Math.pow(Math.max(0, Math.cos(a - 2.4)), 6) - 0.06 * Math.sin(a)),
};

const outlines = new Map<Body, Point[]>();
function outline(body: Body): Point[] {
  const kept = outlines.get(body);
  if (kept) return kept;
  const raw = Array.from({ length: 96 }, (_, i): Point => {
    const a = (i / 96) * TAU;
    const r = RADIUS[body](a);
    return [CX + Math.cos(a) * r, CY + Math.sin(a) * r];
  });
  /* one pass of smoothing takes the crease out of the corners */
  const points = raw.map((point, i): Point => {
    const before = raw[(i + 95) % 96]!;
    const after = raw[(i + 1) % 96]!;
    return [(before[0] + point[0] * 2 + after[0]) / 4, (before[1] + point[1] * 2 + after[1]) / 4];
  });
  outlines.set(body, points);
  return points;
}
function pathOf(points: readonly Point[]): string {
  const at = (i: number) => points[(i + points.length) % points.length]!;
  const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const start = mid(at(-1), at(0));
  let d = `M${n(start[0])} ${n(start[1])}`;
  points.forEach((point, i) => {
    const to = mid(point, at(i + 1));
    d += `Q${n(point[0])} ${n(point[1])} ${n(to[0])} ${n(to[1])}`;
  });
  return `${d}Z`;
}
/* Every outline is a radius function of its angle, hence star-shaped about
   the centre: a point is inside when its distance from the centre is within
   the outline's radius on that ray (interpolated between neighbours). That
   is O(1) where a ray-cast is O(96), and coat coverage — thousands of
   candidate strands per face — is exactly where the difference shows. */
function within(points: readonly Point[], x: number, y: number): boolean {
  const dx = x - CX;
  const dy = y - CY;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return true;
  let a = Math.atan2(dy, dx);
  if (a < 0) a += TAU;
  const pos = (a / TAU) * points.length;
  const base = Math.floor(pos);
  const i0 = ((base % points.length) + points.length) % points.length;
  const i1 = (i0 + 1) % points.length;
  const f = pos - base;
  const p0 = points[i0]!;
  const p1 = points[i1]!;
  const r0 = Math.hypot(p0[0] - CX, p0[1] - CY);
  const r1 = Math.hypot(p1[0] - CX, p1[1] - CY);
  return dist <= r0 + (r1 - r0) * f;
}

/* ——— the coats ————————————————————————————————————————————— */

const TONES = [-0.5, -0.34, -0.2, -0.07, 0.05, 0.17, 0.31, 0.46] as const;

const STRANDS: Record<CoatCut, { count: number; reach: number; stroke: number }> = {
  full: { count: 1500, reach: 5.6, stroke: 0.95 },
  mid: { count: 620, reach: 6.6, stroke: 1.4 },
  short: { count: 230, reach: 7.2, stroke: 2.5 },
};

interface CoatInput {
  points: readonly Point[];
  hex: string;
  cut: CoatCut;
  random: () => number;
  box: { left: number; right: number; top: number; bottom: number };
}

function lightAt(x: number, y: number, box: CoatInput["box"]): number {
  const nx = (x - (box.left + box.right) / 2) / ((box.right - box.left) / 2);
  const ny = (y - (box.top + box.bottom) / 2) / ((box.bottom - box.top) / 2);
  return 0.56 - 0.3 * nx - 0.44 * ny - 0.18 * (nx * nx + ny * ny);
}
const toneAt = (light: number) => Math.min(TONES.length - 1, Math.max(0, Math.round(light * (TONES.length - 1))));

function strands({ points, hex, cut, random, box }: CoatInput, banded: boolean): string {
  const { count, reach, stroke } = STRANDS[cut];
  const paths = TONES.map(() => "");
  const second = TONES.map(() => "");
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  const mx = box.left + w / 2;
  const my = box.top + h / 2;
  for (let drawn = 0, tries = 0; drawn < count && tries < count * 4; tries++) {
    const x = box.left + random() * w;
    const y = box.top + random() * h;
    if (!within(points, x, y)) continue;
    drawn++;
    const nx = (x - mx) / (w / 2);
    const ny = (y - my) / (h / 2);
    const tone = toneAt(lightAt(x, y, box) + (random() - 0.5) * 0.5);
    const angle = Math.atan2(ny + 0.28, nx) + (random() - 0.5) * 1.1;
    const length = reach * (0.55 + random() * 0.6) * (0.55 + 0.45 * Math.min(1, Math.hypot(nx, ny)));
    const bend = angle + (random() - 0.5) * 1.2;
    const mark =
      `M${n(x)} ${n(y)}q${n(Math.cos(bend) * length * 0.5)} ${n(Math.sin(bend) * length * 0.5)} ` +
      `${n(Math.cos(angle) * length)} ${n(Math.sin(angle) * length)}`;
    /* a tabby's bars follow the crown, and leave the face itself clear */
    const bar = banded && Math.sin(Math.hypot(x - mx, (y - box.bottom) * 0.9) * 0.62) > 0.25 && (ny < -0.25 || Math.abs(nx) > 0.62);
    if (bar) second[tone] += mark;
    else paths[tone] += mark;
  }
  const other = lightness(hex) > 0.5 ? shade(hex, -0.55) : shade(hex, 0.5);
  const draw = (set: string[], base: string) =>
    set.map((d, tone) => (d ? `<path d="${d}" stroke="${shade(base, TONES[tone]!)}"/>` : "")).join("");
  return `<g fill="none" stroke-width="${stroke}" stroke-linecap="round">${draw(paths, hex)}${draw(second, other)}</g>`;
}

/** Fleece: small open curls, packed, spilling a little over the edge. */
function curls({ points, hex, cut, random, box }: CoatInput): string {
  const size = cut === "full" ? 2.1 : cut === "mid" ? 2.7 : 4;
  const paths = TONES.map(() => "");
  const base = TONES.map(() => "");
  for (let y = box.top; y <= box.bottom; y += size * 1.25) {
    for (let x = box.left; x <= box.right; x += size * 1.35) {
      const px = x + (random() - 0.5) * size;
      const py = y + (random() - 0.5) * size;
      if (!within(points, px, py)) continue;
      const tone = toneAt(lightAt(px, py, box) + (random() - 0.5) * 0.34);
      const r = size * (0.8 + random() * 0.45);
      const turn = random() * TAU;
      const [ax, ay] = [px + Math.cos(turn) * r, py + Math.sin(turn) * r];
      const [bx, by] = [px + Math.cos(turn + 4.2) * r, py + Math.sin(turn + 4.2) * r];
      base[Math.max(0, tone - 1)] += `M${n(px - r)} ${n(py)}a${n(r)} ${n(r)} 0 1 0 ${n(r * 2)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-r * 2)} 0`;
      paths[Math.min(TONES.length - 1, tone + 1)] += `M${n(ax)} ${n(ay)}A${n(r)} ${n(r)} 0 1 1 ${n(bx)} ${n(by)}`;
    }
  }
  return (
    base.map((d, tone) => (d ? `<path d="${d}" fill="${shade(hex, TONES[tone]!)}"/>` : "")).join("") +
    `<g fill="none" stroke-width="${n(size * 0.4)}" stroke-linecap="round">` +
    paths.map((d, tone) => (d ? `<path d="${d}" stroke="${shade(hex, TONES[tone]!)}"/>` : "")).join("") +
    "</g>"
  );
}

/** Knit: rows of V stitches, and one contrast band near the hem. */
function stitches({ points, hex, cut, box }: CoatInput): string {
  const w = cut === "full" ? 4 : cut === "mid" ? 5.4 : 8;
  const h = w * 0.82;
  const paths = TONES.map(() => "");
  const band = TONES.map(() => "");
  const hem = box.bottom - (box.bottom - box.top) * 0.2;
  for (let y = box.top; y <= box.bottom; y += h) {
    for (let x = CX - Math.ceil((CX - box.left) / w) * w; x <= box.right; x += w) {
      const mx = x + w / 2;
      if (!within(points, mx, y + h * 0.4)) continue;
      const tone = toneAt(lightAt(mx, y, box) + 0.08);
      const mark = `M${n(x + w * 0.16)} ${n(y)}L${n(mx)} ${n(y + h)}L${n(x + w * 0.84)} ${n(y)}`;
      if (y > hem && y < hem + h * 2.2) band[tone] += mark;
      else paths[tone] += mark;
    }
  }
  const trim = lightness(hex) > 0.55 ? shade(hex, -0.55) : "#efe4cf";
  return (
    `<g fill="none" stroke-width="${n(w * 0.38)}" stroke-linecap="round" stroke-linejoin="round">` +
    paths.map((d, tone) => (d ? `<path d="${d}" stroke="${shade(hex, TONES[tone]! + 0.06)}"/>` : "")).join("") +
    band.map((d, tone) => (d ? `<path d="${d}" stroke="${shade(trim, TONES[tone]! * 0.7)}"/>` : "")).join("") +
    "</g>"
  );
}

/* ——— the parts of a face ————————————————————————————————————— */

function eyesMarkup(
  kind: FaceSpec["eyes"],
  ink: string,
  dark: boolean,
  gaze: AvatarGaze,
  motion: EyeMotion = "track",
): string {
  const aside = gaze === "aside";
  const gap = 8.4;
  const bead = (x: number, r: number) =>
    `<circle cx="${n(x)}" cy=".7" r="${n(r + 0.5)}" fill="#000" opacity=".25"/><circle cx="${n(x)}" cy="0" r="${n(r)}" fill="#15120f"/>` +
    `<circle cx="${n(x - r * 0.32)}" cy="${n(-r * 0.36)}" r="${n(r * 0.32)}" fill="#fff"/><circle cx="${n(x + r * 0.34)}" cy="${n(r * 0.36)}" r="${n(r * 0.15)}" fill="#fff" opacity=".7"/>`;
  const lid = (x: number, w: number, h: number, rx = Math.min(w, h) / 2.2, turn = 0) =>
    `<rect x="${n(x - w / 2)}" y="${n(-h / 2)}" width="${n(w)}" height="${n(h)}" rx="${n(rx)}"${turn ? ` transform="rotate(${turn} ${n(x)} 0)"` : ""}/>`;
  const line = (d: string, width = 2.5) =>
    `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  /* googly eyes split into [white, pupil] so a tracking gaze can steer the
     pupil inside its white instead of sliding the whole eye */
  const googlyParts = (x: number, r: number, px: number, py: number): [string, string] => [
    `<circle cx="${n(x)}" cy=".8" r="${n(r + 0.3)}" fill="#000" opacity=".25"/><circle cx="${n(x)}" cy="0" r="${n(r)}" fill="#fbf8f0"/>`,
    `<circle cx="${n(x + px)}" cy="${n(py)}" r="${n(r * 0.52)}" fill="#15120f"/><circle cx="${n(x + px - r * 0.16)}" cy="${n(py - r * 0.18)}" r="${n(r * 0.15)}" fill="#fff"/>`,
  ];
  const look = aside ? 1.7 : 0;
  const near = aside ? 1.08 : 1;
  const far = aside ? 0.92 : 1;
  const g = (inner: string) => `<g fill="${ink}">${inner}</g>`;
  /* a tracking gaze carries its moving parts in a `.si-pupils` group; the
     stylesheet translates it by the tracker's --gx/--gy (faces/gaze-track).
     A "steady" mascot keeps its gaze parked even on a tracking surface:
     the group is simply never emitted, whatever the host asked for. */
  const track = gaze === "track" && motion !== "steady";
  const pupils = (inner: string) => (track ? `<g class="si-pupils">${inner}</g>` : inner);
  switch (kind) {
    case "slit": return g(lid(-gap * 0.86, 5.6 * near, 13.6 * near) + lid(gap * 0.86, 5.6 * far, 13.6 * far));
    case "bead": return pupils(bead(-gap, 4.3 * near) + bead(gap, 4.3 * far));
    case "googly": {
      const [wl, pl] = googlyParts(-gap, 7 * near, look + 0.8, 1);
      const [wr, pr] = googlyParts(gap, 6.2 * far, look - 0.9, -0.8);
      return wl + pupils(pl) + wr + pupils(pr);
    }
    case "diamond": return `<g fill="#1a1613" stroke="#f3dfae" stroke-width="1">${lid(-gap, 7.2 * near, 7.2 * near, 1.2, 45)}${lid(gap, 7.2 * far, 7.2 * far, 1.2, 45)}</g><path d="M${n(-gap - 2.4)} -1.4l2.4 -2.4M${n(gap - 2.4)} -1.4l2.4 -2.4" stroke="#fff" stroke-width="1.1" stroke-linecap="round" opacity=".85"/>`;
    case "closed": return line(`M${-gap - 4} 0q4 4 8 0M${gap - 4} 0q4 4 8 0`);
    case "happy": return line(`M${-gap - 4} 2.4q4 -6.4 8 0M${gap - 4} 2.4q4 -6.4 8 0`, 2.8);
    case "wink": return (dark ? bead(-gap, 4.3) : g(lid(-gap, 5.8, 11.6))) + line(`M${gap - 4} .6q4 -4.4 8 0`, 2.8);
    case "wide": {
      const [wl, pl] = googlyParts(-gap, 6.6 * near, look, 0);
      const [wr, pr] = googlyParts(gap, 6.6 * far, look, 0);
      return wl + pupils(pl) + wr + pupils(pr);
    }
    case "sleepy": return (
      `<g fill="${ink}"><path d="M${-gap - 4.6} -.6h9.2a4.6 5.2 0 0 1 -9.2 0ZM${gap - 4.6} -.6h9.2a4.6 5.2 0 0 1 -9.2 0Z"/></g>` +
      line(`M${-gap - 5.4} -.8h10.8M${gap - 5.4} -.8h10.8`, 1.7)
    );
    case "cyclops": {
      const [w, p] = googlyParts(0, 10.5, look, 0.4);
      return w + pupils(p);
    }
    case "dot": return g(pupils(`<circle cx="${-gap}" cy="0" r="${n(2.7 * near)}"/><circle cx="${gap}" cy="0" r="${n(2.7 * far)}"/>`));
    case "spark": {
      const spark = (x: number, r: number) =>
        `<path d="M${n(x)} ${n(-r)}Q${n(x + r * 0.16)} ${n(-r * 0.16)} ${n(x + r)} 0Q${n(x + r * 0.16)} ${n(r * 0.16)} ${n(x)} ${n(r)}Q${n(x - r * 0.16)} ${n(r * 0.16)} ${n(x - r)} 0Q${n(x - r * 0.16)} ${n(-r * 0.16)} ${n(x)} ${n(-r)}Z"/>`;
      return g(spark(-gap, 7.4 * near) + spark(gap, 7.4 * far));
    }
    case "lash": return (
      g(pupils(`<ellipse cx="${-gap}" cy="0" rx="${n(3.5 * near)}" ry="${n(5.2 * near)}"/><ellipse cx="${gap}" cy="0" rx="${n(3.5 * far)}" ry="${n(5.2 * far)}"/>`)) +
      line(`M${-gap - 3} -4l-3.2 -2.2M${-gap - 3.8} -1.2l-3.6 -.8M${gap + 3} -4l3.2 -2.2M${gap + 3.8} -1.2l3.6 -.8`, 1.5)
    );
    case "square": return g(lid(-gap, 7.8 * near, 7.8 * near, 1.9) + lid(gap, 7.8 * far, 7.8 * far, 1.9));
    case "heart": {
      const heart = (x: number, k: number) => `<path transform="translate(${n(x)} 0) scale(${n(k)})" d="M0 6Q-7 1 -6 -3Q-4.6 -6.6 0 -2.8Q4.6 -6.6 6 -3Q7 1 0 6Z"/>`;
      return g(heart(-gap, near) + heart(gap, far));
    }
    case "star": {
      const star = (x: number, r: number) =>
        `<path d="M${Array.from({ length: 10 }, (_, i) => {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const at = i % 2 ? r * 0.5 : r;
          return `${n(x + Math.cos(a) * at)} ${n(Math.sin(a) * at)}`;
        }).join("L")}Z" stroke="${ink}" stroke-width="1.2" stroke-linejoin="round"/>`;
      return g(star(-gap, 6.2 * near) + star(gap, 6.2 * far));
    }
    case "moon": {
      const moon = (x: number) => `<path d="M${n(x + 2.4)} -5.4a5.6 5.6 0 1 0 2.4 7.8a5 5 0 0 1 -2.4 -7.8Z"/>`;
      return g(moon(-gap) + moon(gap));
    }
    case "half": return (
      `<circle cx="${n(-gap)}" cy="0" r="6.4" fill="#fbf8f0"/><circle cx="${n(gap)}" cy="0" r="6.4" fill="#fbf8f0"/>` +
      pupils(`<circle cx="${n(-gap + look)}" cy="1.4" r="3.3" fill="#15120f"/><circle cx="${n(gap + look)}" cy="1.4" r="3.3" fill="#15120f"/>`) +
      `<g fill="${dark ? "#4a4550" : "#2a2320"}"><path d="M${n(-gap - 6.8)} .2a6.8 6.8 0 0 1 13.6 0Z"/><path d="M${n(gap - 6.8)} .2a6.8 6.8 0 0 1 13.6 0Z"/></g>`
    );
    case "stern": return g(lid(-gap, 9.4 * near, 4.6 * near, 2, 9) + lid(gap, 9.4 * far, 4.6 * far, 2, -9));
    /* shine: a big glossy eye — deep top, bright pool of light at the base,
       one fat highlight and a small one. The cute read at any size. */
    case "shine": {
      const shine = (x: number, k: number) => {
        const w = 4.9 * k, h = 7.1 * k;
        return (
          `<ellipse cx="${n(x)}" cy="0" rx="${n(w)}" ry="${n(h)}" fill="#15120f"/>` +
          `<ellipse cx="${n(x)}" cy="${n(h * 0.42)}" rx="${n(w * 0.62)}" ry="${n(h * 0.34)}" fill="#fff" opacity=".28"/>` +
          `<circle cx="${n(x - w * 0.34)}" cy="${n(-h * 0.3)}" r="${n(w * 0.42)}" fill="#fff"/>` +
          `<circle cx="${n(x + w * 0.4)}" cy="${n(h * 0.38)}" r="${n(w * 0.2)}" fill="#fff"/>`
        );
      };
      return pupils(shine(-gap, near) + shine(gap, far));
    }
    /* round nineteen: the squint family. Narrowed lids with the pupil still
       in there — happiness squeezing, suspicion side-eyeing, sleep winning. */
    case "squint": {
      const squeezed = (x: number, k: number) =>
        `<ellipse cx="${n(x)}" cy="0" rx="${n(4.9 * k)}" ry="${n(2.7 * k)}" fill="#15120f"/>` +
        `<circle cx="${n(x - 1.4 * k)}" cy="${n(-0.9 * k)}" r="${n(0.9 * k)}" fill="#fff"/>`;
      return (
        pupils(squeezed(-gap, near) + squeezed(gap, far)) +
        line(`M${n(-gap - 5.2)} -1.7q5 -3.6 10.4 0M${n(gap - 5.2)} -1.7q5 -3.6 10.4 0`, 2.1) +
        line(`M${n(-gap - 5.6)} 2.4l-2.6 1.8M${n(gap + 5.6)} 2.4l2.6 1.8`, 1.5)
      );
    }
    case "sideeye": {
      const [wl, pl] = googlyParts(-gap, 6.4 * near, look + 2.4, 0.6);
      return (
        wl + pupils(pl) +
        `<circle cx="${n(gap)}" cy=".6" r="${n(6.3 * far + 0.3)}" fill="#000" opacity=".22"/><circle cx="${n(gap)}" cy="0" r="${n(6.3 * far)}" fill="#fbf8f0"/>` +
        pupils(`<circle cx="${n(gap + look + 2.3)}" cy=".8" r="${n(3 * far)}" fill="#15120f"/><circle cx="${n(gap + look + 1.5)}" cy="-.4" r="1" fill="#fff"/>`) +
        `<rect x="${n(gap - 6.9)}" y="${n(-8.4)}" width="13.8" height="7.4" rx="3.4" fill="${ink}" transform="rotate(-9 ${n(gap)} -4)"/>` +
        line(`M${n(gap - 6.4)} -9.4q6.4 -3.4 12.8 -.6`, 1.8)
      );
    }
    case "drowsy":
      return (
        `<g fill="${ink}"><path d="M${n(-gap - 4.8)} 1.8h9.6a4.8 5.4 0 0 1 -9.6 0ZM${n(gap - 4.8)} 1.8h9.6a4.8 5.4 0 0 1 -9.6 0Z"/></g>` +
        line(`M${n(-gap - 5.8)} 1.6h11.6M${n(gap - 5.8)} 1.6h11.6`, 1.9) +
        line(`M${n(-gap - 5.6)} -2.2q5.6 -3 11.2 -.8M${n(gap - 5.6)} -2.2q5.6 -3 11.2 -.8M${n(-gap - 3)} 3.4l-1.4 2.2M${n(gap + 3)} 3.4l1.4 2.2`, 1.4)
      );
    case "twinkle": {
      const tw = (x: number, r: number, px: number, py: number): string => {
        const sx = x + px - r * 0.34;
        const sy = py - r * 0.4;
        const s = r * 0.34;
        return `<path d="M${n(sx)} ${n(sy - s)}Q${n(sx + s * 0.18)} ${n(sy - s * 0.18)} ${n(sx + s)} ${n(sy)}Q${n(sx + s * 0.18)} ${n(sy + s * 0.18)} ${n(sx)} ${n(sy + s)}Q${n(sx - s * 0.18)} ${n(sy + s * 0.18)} ${n(sx - s)} ${n(sy)}Q${n(sx - s * 0.18)} ${n(sy - s * 0.18)} ${n(sx)} ${n(sy - s)}Z" fill="#fff"/>`;
      };
      const [wl, pl] = googlyParts(-gap, 6.2 * near, look, 0);
      const [wr, pr] = googlyParts(gap, 6.2 * far, look, 0);
      return wl + pupils(pl + tw(-gap, 6.2 * near, look, 0)) + wr + pupils(pr + tw(gap, 6.2 * far, look, 0));
    }
  }
}

/* A held mood finishes the mouth the picker chose: joy opens a plain mouth
   into a grin, a grump pulls a smile into a pout, surprise pops an "oh"
   where there was only a line. Mouths already speaking keep their word. */
function effectiveMouth(kind: FaceSpec["mouth"], mood: Mood): FaceSpec["mouth"] {
  switch (mood) {
    case "joyful":
      return kind === "none" || kind === "line" || kind === "smile" ? "grin" : kind === "cat" ? "giggle" : kind;
    case "happy":
      return kind === "none" || kind === "line" ? "smile" : kind;
    case "grumpy":
      return kind === "smile" || kind === "cat" || kind === "smirk" || kind === "grin" || kind === "giggle" ? "pout" : kind;
    case "surprised":
      return kind === "none" || kind === "line" ? "wow" : kind;
    case "sleepy":
      return kind === "smile" || kind === "cat" ? "line" : kind;
    default:
      return kind;
  }
}

function mouthMarkup(kind: FaceSpec["mouth"], ink: string): string {
  const line = (d: string) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`;
  switch (kind) {
    case "none": return "";
    case "smile": return line("M-4.4 0q4.4 4.6 8.8 0");
    case "line": return line("M-3.4 1h6.8");
    case "oh": return `<ellipse cx="0" cy="1.6" rx="2.5" ry="3" fill="#2a1218"/>`;
    case "cat": return line("M-5 0q2.5 3.2 5 0q2.5 3.2 5 0");
    case "tooth": return `${line("M-4.6 0h9.2")}<path d="M.8 .8h3v2.4a1.5 1.5 0 0 1 -3 0Z" fill="#fff"/>`;
    case "tongue": return `<path d="M-1.6 1.2h4.6v2.6a2.3 2.3 0 0 1 -4.6 0Z" fill="#f0708a"/>${line("M-4.4 0q4.4 3 8.8 0")}`;
    case "smirk": return line("M-3.6 1.4q4.4 1.6 7.6 -2");
    /* round nineteen: happiness with its mouth open */
    case "grin":
      return `<path d="M-6.4 -1q6.4 7.4 12.8 0q-.8 5.4 -6.4 5.4q-5.6 0 -6.4 -5.4Z" fill="#2a1218"/><path d="M-5.2 -.6q5.2 5.6 10.4 0l-.5 2.2q-4.7 2.6 -9.4 0Z" fill="#fff"/>`;
    case "giggle":
      return `<path d="M-5.6 -.6q5.6 6.4 11.2 0q-.4 5 -5.6 5q-5.2 0 -5.6 -5Z" fill="#2a1218"/><path d="M-2.4 3.2q2.4 1.8 4.8 0q-.4 1.8 -2.4 1.8q-2 0 -2.4 -1.8Z" fill="#f0708a"/>${line("M-5.6 -.6q5.6 3.4 11.2 0")}`;
    case "pout": return line("M-3.4 2.6q3.4 -2.4 6.8 0") + `<circle cx="0" cy="3.4" r="1" fill="${ink}"/>`;
    case "wow":
      return `<ellipse cx="0" cy="1.8" rx="3.6" ry="4.4" fill="#2a1218"/><ellipse cx="0" cy="4" rx="2" ry="1.7" fill="#f0708a"/><ellipse cx="-1.1" cy="-.2" rx="1" ry="1.4" fill="#fff" opacity=".75"/>`;
  }
}

function earsMarkup(kind: FaceSpec["ears"], hex: string, top: number, half: number): string {
  const fill = shade(hex, -0.12);
  const inner = shade(hex, 0.36);
  const y = top + 6;
  const x = Math.min(half * 0.62, 21);
  const pair = (left: string) => `${left}<g transform="translate(100 0) scale(-1 1)">${left}</g>`;
  const L = CX - x;
  switch (kind) {
    case "none": return "";
    case "cat": return pair(
      `<path d="M${n(L - 9)} ${n(y + 9)}Q${n(L - 11)} ${n(y - 9)} ${n(L - 7)} ${n(y - 12)}Q${n(L + 4)} ${n(y - 9)} ${n(L + 11)} ${n(y + 3)}Z" fill="${fill}"/>` +
      `<path d="M${n(L - 5)} ${n(y + 4)}Q${n(L - 7)} ${n(y - 5)} ${n(L - 5)} ${n(y - 7)}Q${n(L + 2)} ${n(y - 5)} ${n(L + 6)} ${n(y + 3)}Z" fill="${inner}"/>`);
    case "bear": return pair(`<circle cx="${n(L - 3)}" cy="${n(y)}" r="8.6" fill="${fill}"/><circle cx="${n(L - 3)}" cy="${n(y + 0.5)}" r="4.6" fill="${inner}"/>`);
    case "bunny": return pair(
      `<g transform="rotate(-11 ${n(CX - 10)} ${n(y)})"><rect x="${n(CX - 16)}" y="${n(y - 20)}" width="11" height="30" rx="5.5" fill="${fill}"/><rect x="${n(CX - 13)}" y="${n(y - 15)}" width="5" height="22" rx="2.5" fill="${inner}"/></g>`);
    case "horns": return pair(`<path d="M${n(L - 4)} ${n(y + 5)}Q${n(L - 11)} ${n(y - 3)} ${n(L - 9)} ${n(y - 11)}Q${n(L - 1)} ${n(y - 8)} ${n(L + 6)} ${n(y + 1)}Z" fill="#efe2c6"/><path d="M${n(L - 9)} ${n(y - 3)}q4 -1 6 -3" stroke="#c9b48a" stroke-width="1.2" fill="none"/>`);
    case "antenna": return pair(`<path d="M${n(CX - 8)} ${n(y + 2)}Q${n(CX - 9)} ${n(y - 8)} ${n(CX - 15)} ${n(y - 12)}" stroke="${shade(hex, -0.3)}" stroke-width="2" fill="none" stroke-linecap="round"/><circle cx="${n(CX - 15.5)}" cy="${n(y - 12.5)}" r="3.6" fill="${inner}"/>`);
    case "sprout": return `<path d="M50 ${n(y + 2)}V${n(y - 7)}" stroke="#4c8a3f" stroke-width="2" stroke-linecap="round"/><path d="M50 ${n(y - 6)}Q38 ${n(y - 6)} 37 ${n(y - 15)}Q49 ${n(y - 17)} 50 ${n(y - 6)}Z" fill="#6fb257"/><path d="M50 ${n(y - 6)}Q61 ${n(y - 5)} 63 ${n(y - 13)}Q52 ${n(y - 16)} 50 ${n(y - 6)}Z" fill="#59a04a"/>`;
    case "tuft": return `<path d="M44 ${n(y + 3)}Q40 ${n(y - 8)} 47 ${n(y - 11)}Q46 ${n(y - 5)} 50 ${n(y - 4)}Q50 ${n(y - 13)} 58 ${n(y - 13)}Q54 ${n(y - 6)} 57 ${n(y + 3)}Z" fill="${shade(hex, -0.2)}"/>`;
    case "floppy": return pair(`<path d="M${n(L - 1)} ${n(y + 2)}Q${n(L - 16)} ${n(y - 2)} ${n(L - 17)} ${n(y + 15)}Q${n(L - 15)} ${n(y + 25)} ${n(L - 8)} ${n(y + 20)}Q${n(L - 4)} ${n(y + 12)} ${n(L + 5)} ${n(y + 5)}Z" fill="${shade(hex, -0.3)}"/>`);
    case "fin": return `<path d="M40 ${n(y + 4)}Q44 ${n(y - 12)} 61 ${n(y - 13)}Q55 ${n(y - 5)} 60 ${n(y + 4)}Z" fill="${fill}"/><path d="M47 ${n(y)}Q50 ${n(y - 7)} 55 ${n(y - 9)}M52 ${n(y + 1)}Q53 ${n(y - 4)} 56 ${n(y - 6)}" stroke="${inner}" stroke-width="1.2" fill="none" stroke-linecap="round"/>`;
  }
}

/* ——— the spine: what grows down the back, drawn behind the body ——— */

/**
 * The dorsal trait, sampled off the body's own outline along its top arc
 * (outline index 48 is the left shoulder, 72 the crown, 96 the right), so
 * plates and crests follow whatever silhouette they were born on. Points
 * point outward from the body's centre; bases sit a touch inside the hide.
 */
function spineMarkup(
  kind: Spine,
  hex: string,
  points: readonly Point[],
  box: { left: number; right: number; top: number; bottom: number },
): string {
  if (kind === "none") return "";
  const plate = lightness(hex) > 0.55 ? shade(hex, -0.34) : shade(hex, 0.36);
  const edge = shade(hex, -0.32);
  const cream = "#f3e7cf";
  const cy = (box.top + box.bottom) / 2;
  const at = (index: number): Point => points[Math.max(0, Math.min(95, Math.round(index)))]!;
  const outward = (p: Point): Point => {
    const dx = p[0] - CX;
    const dy = p[1] - cy;
    const len = Math.hypot(dx, dy) || 1;
    return [dx / len, dy / len];
  };
  const spike = (index: number, len: number, w: number): string => {
    const p = at(index);
    const [dx, dy] = outward(p);
    const bx = p[0] - dx * 2.4;
    const by = p[1] - dy * 2.4;
    const tipx = p[0] + dx * len;
    const tipy = p[1] + dy * len;
    return (
      `<path d="M${n(bx - dy * w)} ${n(by + dx * w)}L${n(tipx)} ${n(tipy)}L${n(bx + dy * w)} ${n(by - dx * w)}Z" fill="${plate}" stroke="${edge}" stroke-width="0.9" stroke-linejoin="round"/>` +
      `<path d="M${n(bx)} ${n(by)}L${n(p[0] + dx * len * 0.55)} ${n(p[1] + dy * len * 0.55)}" stroke="${cream}" stroke-width="1.1" stroke-linecap="round" opacity=".8"/>`
    );
  };
  switch (kind) {
    case "plates":
      return [56, 64, 72, 80, 88].map((index, i) => spike(index, [9.5, 13, 15.5, 13, 9.5][i]!, 5.6)).join("");
    case "crest":
      return [65, 72, 79].map((index, i) => spike(index, [15, 20, 15][i]!, 4.6)).join("");
    case "sawtooth":
      return Array.from({ length: 9 }, (_, i) => spike(54 + i * 4.5, 7.6, 3.3)).join("");
    case "nubs":
      return Array.from({ length: 7 }, (_, i) => {
        const p = at(55 + i * 5.6);
        const [dx, dy] = outward(p);
        return `<circle cx="${n(p[0] + dx * 2.6)}" cy="${n(p[1] + dy * 2.6)}" r="4.3" fill="${plate}" stroke="${edge}" stroke-width="1"/>`;
      }).join("");
    case "frill": {
      const bumps: Point[] = [];
      for (let i = 0; i <= 10; i++) {
        const p = at(50 + i * 4.4);
        const [dx, dy] = outward(p);
        const lift = 8.5 + 4.2 * Math.abs(Math.sin(i * 1.25));
        bumps.push([p[0] + dx * lift, p[1] + dy * lift]);
      }
      const d = bumps.map((p, i) => `${i === 0 ? "M" : "L"}${n(p[0])} ${n(p[1])}`).join("");
      const rays = bumps
        .filter((_, i) => i % 2 === 0)
        .map((p) => {
          const [dx, dy] = outward(p);
          return `<path d="M${n(p[0] - dx * 6)} ${n(p[1] - dy * 6)}L${n(p[0])} ${n(p[1])}" stroke="${cream}" stroke-width="1.1" stroke-linecap="round" opacity=".75"/>`;
        })
        .join("");
      return `<path d="${d}L${n(at(94)[0])} ${n(at(94)[1])}L${n(at(50)[0])} ${n(at(50)[1])}Z" fill="${mix(plate, cream, 0.45)}" stroke="${edge}" stroke-width="1" stroke-linejoin="round"/>${rays}`;
    }
    case "rings": {
      const band = (lift: number, width: number, dash: string): string => {
        let d = "";
        for (let i = 0; i <= 16; i++) {
          const p = at(54 + i * 2.3);
          const [dx, dy] = outward(p);
          d += `${i === 0 ? "M" : "L"}${n(p[0] + dx * lift)} ${n(p[1] + dy * lift)}`;
        }
        return `<path d="${d}" fill="none" stroke="${plate}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${dash}"/>`;
      };
      return band(2.2, 3.4, "8 5") + band(6.2, 3, "8 5") + band(10, 2.4, "8 5");
    }
    default:
      return "";
  }
}

/* ——— the held mood: brows, cheeks and small weather, over the eyes ——— */

/**
 * Happiness (or its neighbours) as marks: raised soft brows and rosy cheeks
 * for happy, sparkles for joyful, drooping brows and drifting z's for sleepy,
 * one flat brow for suspicious, high arcs for surprised, inward-slanted
 * brows for grumpy, little hearts where the blush goes for inlove.
 */
function moodMarkup(
  kind: Mood,
  ink: string,
  eyeX: number,
  eyeY: number,
  size: number,
): string {
  if (kind === "calm") return "";
  const u = (v: number) => n(v * size);
  const browY = eyeY - 8.6 * size;
  const cheekY = eyeY + 8.2 * size;
  const stroke = (d: string, width: number, opacity = 1) =>
    `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${n(width * size)}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`;
  const browPair = (lift: number, curve: number, width: number): string =>
    stroke(
      `M${n(eyeX - 13.4 * size)} ${n(browY - lift * size)}q${u(4.6)} ${u(curve)} ${u(9)} 0` +
        `M${n(eyeX + 4.4 * size)} ${n(browY - lift * size)}q${u(4.6)} ${u(curve)} ${u(9)} 0`,
      width,
    );
  const blush = (opacity: number, rx: number, ry: number): string =>
    `<ellipse cx="${n(eyeX - 13.6 * size)}" cy="${n(cheekY)}" rx="${u(rx)}" ry="${u(ry)}" fill="#f08a7a" opacity="${opacity}"/>` +
    `<ellipse cx="${n(eyeX + 13.6 * size)}" cy="${n(cheekY)}" rx="${u(rx)}" ry="${u(ry)}" fill="#f08a7a" opacity="${opacity}"/>`;
  const sparkle = (x: number, y: number, r: number): string =>
    `<path d="M${n(x)} ${n(y - r)}Q${n(x + r * 0.2)} ${n(y - r * 0.2)} ${n(x + r)} ${n(y)}Q${n(x + r * 0.2)} ${n(y + r * 0.2)} ${n(x)} ${n(y + r)}Q${n(x - r * 0.2)} ${n(y + r * 0.2)} ${n(x - r)} ${n(y)}Q${n(x - r * 0.2)} ${n(y - r * 0.2)} ${n(x)} ${n(y - r)}Z" fill="#fff7d6" stroke="${ink}" stroke-width="${n(0.7 * size)}"/>`;
  switch (kind) {
    case "happy":
      return browPair(0.4, -3.4, 1.9) + blush(0.5, 4.4, 2.7);
    case "joyful":
      return (
        browPair(1.8, -4, 2.3) + blush(0.66, 5.2, 3.2) +
        sparkle(eyeX - 20 * size, eyeY - 1 * size, 3.4 * size) +
        sparkle(eyeX + 20 * size, eyeY - 3.4 * size, 2.6 * size)
      );
    case "sleepy": {
      const droop =
        stroke(`M${n(eyeX - 13.4 * size)} ${n(browY - 1 * size)}L${n(eyeX - 4.6 * size)} ${n(browY + 1.4 * size)}`, 1.8) +
        stroke(`M${n(eyeX + 13.4 * size)} ${n(browY - 1 * size)}L${n(eyeX + 4.6 * size)} ${n(browY + 1.4 * size)}`, 1.8);
      const z = (x: number, y: number, s: number, opacity: number) =>
        stroke(`M${n(x)} ${n(y)}h${u(s)}l${u(-s)} ${u(s)}h${u(s)}`, 1.5, opacity);
      return droop + z(eyeX + 17 * size, eyeY - 15 * size, 4.6, 0.85) + z(eyeX + 22 * size, eyeY - 20 * size, 3.4, 0.55);
    }
    case "suspicious":
      return (
        stroke(`M${n(eyeX - 13.6 * size)} ${n(browY + 0.8 * size)}h${u(9.4)}`, 2.2) +
        stroke(`M${n(eyeX + 4.6 * size)} ${n(browY - 2.8 * size)}q${u(4.6)} ${u(-3.4)} ${u(9)} 0`, 1.9) +
        blush(0.22, 3.4, 2)
      );
    case "surprised":
      return browPair(3.2, -4.4, 2) + blush(0.3, 2.2, 1.6);
    case "grumpy":
      return (
        stroke(`M${n(eyeX - 13.6 * size)} ${n(browY - 1.6 * size)}L${n(eyeX - 5 * size)} ${n(browY + 2.2 * size)}`, 2.3) +
        stroke(`M${n(eyeX + 13.6 * size)} ${n(browY - 1.6 * size)}L${n(eyeX + 5 * size)} ${n(browY + 2.2 * size)}`, 2.3) +
        `<ellipse cx="${n(eyeX - 13.6 * size)}" cy="${n(cheekY)}" rx="${u(4.6)}" ry="${u(2.8)}" fill="${ink}" opacity="0.12"/>` +
        `<ellipse cx="${n(eyeX + 13.6 * size)}" cy="${n(cheekY)}" rx="${u(4.6)}" ry="${u(2.8)}" fill="${ink}" opacity="0.12"/>`
      );
    case "inlove": {
      const heart = (x: number, y: number, k: number): string =>
        `<path transform="translate(${n(x)} ${n(y)}) scale(${n(k)})" d="M0 6Q-7 1 -6 -3Q-4.6 -6.6 0 -2.8Q4.6 -6.6 6 -3Q7 1 0 6Z" fill="#e86a92"/>`;
      return browPair(0.8, -3.6, 1.9) + heart(eyeX - 13.6 * size, cheekY - 3 * size, 0.62 * size) + heart(eyeX + 13.6 * size, cheekY - 3 * size, 0.62 * size);
    }
    default:
      return "";
  }
}

interface Place {
  top: number;
  bottom: number;
  half: number;
  eyeX: number;
  eyeY: number;
  tilt: number;
}

function wearMarkup(kind: FaceSpec["wear"], cloth: string, place: Place): string {
  const { top, bottom, half, eyeX, eyeY, tilt } = place;
  const dark = shade(cloth, -0.35);
  const pale = shade(cloth, 0.3);
  const face = (inner: string) => `<g transform="translate(${n(eyeX)} ${n(eyeY)}) rotate(${tilt})">${inner}</g>`;
  const wire = "#1b1815";
  switch (kind) {
    case "none": return "";
    case "specs": return face(`<g fill="#fff" fill-opacity=".14" stroke="${wire}" stroke-width="2"><circle cx="-9" cy="0" r="8"/><circle cx="9" cy="0" r="8"/></g><path d="M-1.2 -1q1.2 -1.6 2.4 0M-17 -1l-6 -2M17 -1l6 -2" stroke="${wire}" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M-13 -3.6l3 -2.4M5 -3.6l3 -2.4" stroke="#fff" stroke-width="1.2" stroke-linecap="round" opacity=".75"/>`);
    case "square": return face(`<g fill="#fff" fill-opacity=".12" stroke="#4a2f1c" stroke-width="2.6"><rect x="-17.4" y="-7.4" width="15.4" height="14" rx="3.6"/><rect x="2" y="-7.4" width="15.4" height="14" rx="3.6"/></g><path d="M-2 -2h4M-17.4 -3l-6 -1.4M17.4 -3l6 -1.4" stroke="#4a2f1c" stroke-width="2.4" fill="none" stroke-linecap="round"/>`);
    case "shades": return face(`<path d="M-19 -6.4h16.4q1 11.6 -7.4 12.4q-9 0 -9 -12.4ZM2.6 -6.4h16.4q0 12.4 -9 12.4q-8.4 -.8 -7.4 -12.4Z" fill="#101014"/><path d="M-20 -6.4h40" stroke="#101014" stroke-width="2.4" stroke-linecap="round"/><path d="M-14.6 -4.4l4.6 0M7 -4.4l4.6 0" stroke="#fff" stroke-width="1.5" stroke-linecap="round" opacity=".5"/>`);
    case "monocle": return face(`<circle cx="8.6" cy="0" r="8.4" fill="#fff" fill-opacity=".14" stroke="#d8b25a" stroke-width="2"/><path d="M15.4 5q4 8 1 17" stroke="#d8b25a" stroke-width="1.2" fill="none" stroke-dasharray="1.6 1.5"/>`);
    case "beret": return `<g transform="rotate(-8 50 ${n(top + 4)})"><path d="M${n(50 - half * 0.72)} ${n(top + 7.5)}Q${n(50 - half * 0.98)} ${n(top - 7)} 46 ${n(top - 8)}Q${n(50 + half * 0.9)} ${n(top - 8)} ${n(50 + half * 0.66)} ${n(top + 7)}Q50 ${n(top + 11)} ${n(50 - half * 0.72)} ${n(top + 7.5)}Z" fill="${cloth}"/><path d="M${n(50 - half * 0.7)} ${n(top + 7.5)}Q50 ${n(top + 11.4)} ${n(50 + half * 0.65)} ${n(top + 7)}" stroke="${dark}" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M47 ${n(top - 7.4)}l1 -4.6" stroke="${dark}" stroke-width="2.2" stroke-linecap="round"/><path d="M${n(50 - half * 0.62)} ${n(top + 1)}Q${n(50 - half * 0.55)} ${n(top - 4)} 42 ${n(top - 5)}" stroke="${pale}" stroke-width="1.6" fill="none" stroke-linecap="round" opacity=".7"/></g>`;
    case "cap": return `<path d="M${n(50 - half * 0.66)} ${n(top + 9)}Q${n(50 - half * 0.66)} ${n(top - 8)} 50 ${n(top - 8)}Q${n(50 + half * 0.66)} ${n(top - 8)} ${n(50 + half * 0.66)} ${n(top + 9)}Z" fill="${cloth}"/><path d="M50 ${n(top - 8)}V${n(top + 7)}" stroke="${dark}" stroke-width="1.2" opacity=".6"/><path d="M${n(50 - half * 0.2)} ${n(top + 7.5)}Q${n(50 + half * 0.7)} ${n(top + 3)} ${n(50 + half * 1.14)} ${n(top + 12)}Q${n(50 + half * 0.5)} ${n(top + 10.4)} ${n(50 - half * 0.66)} ${n(top + 10.4)}Z" fill="${dark}"/><circle cx="50" cy="${n(top - 8.4)}" r="1.9" fill="${dark}"/>`;
    case "beanie": return `<path d="M${n(50 - half * 0.68)} ${n(top + 9)}Q${n(50 - half * 0.62)} ${n(top - 9)} 50 ${n(top - 9)}Q${n(50 + half * 0.62)} ${n(top - 9)} ${n(50 + half * 0.68)} ${n(top + 9)}Z" fill="${cloth}"/><rect x="${n(50 - half * 0.74)}" y="${n(top + 4)}" width="${n(half * 1.48)}" height="7.4" rx="3.6" fill="${dark}"/><path d="${[-0.5, -0.25, 0, 0.25, 0.5].map((at) => `M${n(50 + half * at)} ${n(top + 5.6)}v4.2`).join("")}" stroke="${cloth}" stroke-width="1.5" stroke-linecap="round"/><circle cx="50" cy="${n(top - 10)}" r="4.8" fill="${pale}"/>`;
    case "headset": return `<path d="M${n(50 - half - 1)} ${n(eyeY + 2)}Q${n(50 - half - 1)} ${n(top - 7)} 50 ${n(top - 7)}Q${n(50 + half + 1)} ${n(top - 7)} ${n(50 + half + 1)} ${n(eyeY + 2)}" fill="none" stroke="#5a544d" stroke-width="3.6" stroke-linecap="round"/><path d="M${n(50 - half * 0.5)} ${n(top - 3.6)}Q50 ${n(top - 8.6)} ${n(50 + half * 0.5)} ${n(top - 3.6)}" fill="none" stroke="#a39a8e" stroke-width="1" stroke-linecap="round"/><rect x="${n(50 - half - 5)}" y="${n(eyeY - 6)}" width="9" height="16" rx="4.4" fill="${cloth}"/><rect x="${n(50 + half - 4)}" y="${n(eyeY - 6)}" width="9" height="16" rx="4.4" fill="${cloth}"/>`;
    case "bow": return `<g transform="translate(50 ${n(bottom - 5)})"><path d="M0 0Q-13 -9 -14 -2Q-14 7 0 2Q14 7 14 -2Q13 -9 0 0Z" fill="${cloth}"/><path d="M-11 -1.6l7 2M11 -1.6l-7 2" stroke="${dark}" stroke-width="1.2" stroke-linecap="round"/><circle cx="0" cy=".6" r="3" fill="${dark}"/></g>`;
    case "tie": return `<g transform="translate(50 ${n(bottom - 14)})"><path d="M-14 -1.6L0 4L14 -1.6L10 7.4L0 4L-10 7.4Z" fill="#f4efe4"/><path d="M-3.4 3h6.8l-1.4 4.4h-4Z" fill="${dark}"/><path d="M-2 7.4h4l3 10l-5 5l-5 -5Z" fill="${cloth}"/></g>`;
    case "scarf": return `<path d="M${n(50 - half * 0.86)} ${n(bottom - 12)}Q50 ${n(bottom - 1)} ${n(50 + half * 0.86)} ${n(bottom - 12)}Q${n(50 + half * 0.94)} ${n(bottom - 5)} ${n(50 + half * 0.8)} ${n(bottom - 3)}Q50 ${n(bottom + 8)} ${n(50 - half * 0.8)} ${n(bottom - 3)}Q${n(50 - half * 0.94)} ${n(bottom - 5)} ${n(50 - half * 0.86)} ${n(bottom - 12)}Z" fill="${cloth}"/><path d="M${n(50 + half * 0.26)} ${n(bottom - 3)}l9 -1l2.6 13l-9.6 1.4Z" fill="${dark}"/><path d="M${n(50 - half * 0.5)} ${n(bottom - 6)}l-2 6M${n(50 - half * 0.1)} ${n(bottom - 4)}l-1 6" stroke="${pale}" stroke-width="2" stroke-linecap="round" opacity=".8"/>`;
    case "collar": return `<g transform="translate(50 ${n(bottom - 10)})"><path d="M-19 -3Q-9 5 0 6L-7 14Q-17 9 -21 1Z" fill="#f6f1e6"/><path d="M19 -3Q9 5 0 6L7 14Q17 9 21 1Z" fill="#e6dfd0"/><circle cx="0" cy="10" r="1.5" fill="${cloth}"/></g>`;
    case "visor": return `<path d="M${n(50 - half * 0.7)} ${n(top + 9)}Q50 ${n(top + 2)} ${n(50 + half * 0.7)} ${n(top + 9)}Q50 ${n(top + 7)} ${n(50 - half * 0.7)} ${n(top + 9)}Z" fill="${dark}"/><path d="M${n(50 - half * 0.8)} ${n(top + 10)}Q50 ${n(top + 1)} ${n(50 + half * 0.8)} ${n(top + 10)}Q50 ${n(top + 20)} ${n(50 - half * 0.8)} ${n(top + 10)}Z" fill="${cloth}" opacity=".78"/><path d="M${n(50 - half * 0.5)} ${n(top + 9)}Q50 ${n(top + 5)} ${n(50 + half * 0.2)} ${n(top + 7)}" stroke="#fff" stroke-width="1.4" fill="none" stroke-linecap="round" opacity=".6"/>`;
    case "crown": return `<path d="M36 ${n(top + 5)}L34 ${n(top - 9)}L42.4 ${n(top - 3)}L50 ${n(top - 12)}L57.6 ${n(top - 3)}L66 ${n(top - 9)}L64 ${n(top + 5)}Q50 ${n(top + 8)} 36 ${n(top + 5)}Z" fill="#e3b23c"/><path d="M36.4 ${n(top + 2)}Q50 ${n(top + 5)} 63.6 ${n(top + 2)}" stroke="#a87817" stroke-width="1.6" fill="none"/><circle cx="50" cy="${n(top - 1)}" r="2" fill="#c93a55"/>`;
    case "toque": return `<path d="M${n(50 - half * 0.46)} ${n(top + 6)}L${n(50 - half * 0.5)} ${n(top - 4)}Q${n(50 - half * 0.92)} ${n(top - 8)} ${n(50 - half * 0.62)} ${n(top - 16)}Q${n(50 - half * 0.34)} ${n(top - 21)} 50 ${n(top - 18)}Q${n(50 + half * 0.34)} ${n(top - 21)} ${n(50 + half * 0.62)} ${n(top - 16)}Q${n(50 + half * 0.92)} ${n(top - 8)} ${n(50 + half * 0.5)} ${n(top - 4)}L${n(50 + half * 0.46)} ${n(top + 6)}Q50 ${n(top + 9)} ${n(50 - half * 0.46)} ${n(top + 6)}Z" fill="#f7f3ea"/><path d="M${n(50 - half * 0.49)} ${n(top - 2)}Q50 ${n(top + 1.4)} ${n(50 + half * 0.49)} ${n(top - 2)}M${n(50 - half * 0.2)} ${n(top - 5)}l-1.4 -8M${n(50 + half * 0.2)} ${n(top - 5)}l1.4 -8" stroke="#cfc6b4" stroke-width="1.5" fill="none" stroke-linecap="round"/>`;
    case "hardhat": return `<path d="M${n(50 - half * 0.7)} ${n(top + 7)}Q${n(50 - half * 0.7)} ${n(top - 10)} 50 ${n(top - 10)}Q${n(50 + half * 0.7)} ${n(top - 10)} ${n(50 + half * 0.7)} ${n(top + 7)}Z" fill="${cloth}"/><path d="M44.6 ${n(top + 5)}V${n(top - 10.6)}Q50 ${n(top - 13)} 55.4 ${n(top - 10.6)}V${n(top + 5)}Z" fill="${pale}"/><path d="M${n(50 - half * 0.92)} ${n(top + 9)}Q50 ${n(top + 1)} ${n(50 + half * 0.92)} ${n(top + 9)}Q50 ${n(top + 7.4)} ${n(50 - half * 0.92)} ${n(top + 9)}Z" fill="${dark}" stroke="${dark}" stroke-width="2.4" stroke-linejoin="round"/>`;
    case "straw": return `<path d="M${n(50 - half * 0.5)} ${n(top + 4)}Q${n(50 - half * 0.5)} ${n(top - 11)} 50 ${n(top - 11)}Q${n(50 + half * 0.5)} ${n(top - 11)} ${n(50 + half * 0.5)} ${n(top + 4)}Z" fill="#e2bd6c"/><path d="M${n(50 - half * 0.5)} ${n(top - 1)}Q50 ${n(top + 3)} ${n(50 + half * 0.5)} ${n(top - 1)}V${n(top + 5)}H${n(50 - half * 0.5)}Z" fill="${cloth}"/><ellipse cx="50" cy="${n(top + 6)}" rx="${n(half * 1.08)}" ry="5.2" fill="#d3a950"/><path d="M${n(50 - half * 0.96)} ${n(top + 5.6)}Q50 ${n(top + 1)} ${n(50 + half * 0.96)} ${n(top + 5.6)}" stroke="#f0d691" stroke-width="1.3" fill="none"/>`;
    case "tophat": return `<path d="M${n(50 - half * 0.44)} ${n(top + 5)}L${n(50 - half * 0.52)} ${n(top - 17)}Q50 ${n(top - 21)} ${n(50 + half * 0.52)} ${n(top - 17)}L${n(50 + half * 0.44)} ${n(top + 5)}Z" fill="#26242c"/><path d="M${n(50 - half * 0.46)} ${n(top - 2)}Q50 ${n(top + 1)} ${n(50 + half * 0.46)} ${n(top - 2)}V${n(top + 5)}H${n(50 - half * 0.45)}Z" fill="${cloth}"/><ellipse cx="50" cy="${n(top + 5.6)}" rx="${n(half * 0.8)}" ry="4" fill="#1b1a20"/><path d="M${n(50 - half * 0.38)} ${n(top - 14)}l1.4 10" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".25"/>`;
    case "goggles": return `<path d="M${n(50 - half * 0.86)} ${n(top + 13)}Q50 ${n(top + 4)} ${n(50 + half * 0.86)} ${n(top + 13)}" stroke="${dark}" stroke-width="4.4" fill="none" stroke-linecap="round"/><g fill="#bfe3ea" stroke="${cloth}" stroke-width="2.8"><circle cx="41.4" cy="${n(top + 7)}" r="6.8"/><circle cx="58.6" cy="${n(top + 7)}" r="6.8"/></g><path d="M37.8 ${n(top + 6)}l3.4 -3M55 ${n(top + 6)}l3.4 -3" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`;
    case "bandana": return `<path d="M${n(50 - half * 0.74)} ${n(top + 11)}Q${n(50 - half * 0.6)} ${n(top - 5)} 50 ${n(top - 5)}Q${n(50 + half * 0.6)} ${n(top - 5)} ${n(50 + half * 0.74)} ${n(top + 11)}Q50 ${n(top + 4)} ${n(50 - half * 0.74)} ${n(top + 11)}Z" fill="${cloth}"/><g fill="${pale}"><circle cx="43" cy="${n(top + 2)}" r="1.4"/><circle cx="50" cy="${n(top - 1)}" r="1.4"/><circle cx="57" cy="${n(top + 2)}" r="1.4"/></g><path d="M${n(50 + half * 0.72)} ${n(top + 9)}q9 -2 11 4M${n(50 + half * 0.72)} ${n(top + 10)}q6 3 5 9" stroke="${dark}" stroke-width="4" fill="none" stroke-linecap="round"/>`;
    case "patch": return face(`<path d="M-24 -9L24 -1" stroke="#17151a" stroke-width="1.8"/><path d="M1.6 -6.4h14q1.4 13 -7 13.4q-8.4 -.4 -7 -13.4Z" fill="#17151a"/><path d="M4 -4h6" stroke="#fff" stroke-width="1.2" stroke-linecap="round" opacity=".3"/>`);
    case "moustache": return face(`<path d="M0 9.4Q-5 6 -9 10Q-12 13 -16 10.4Q-14 17 -8 16.4Q-3 16 0 12.4Q3 16 8 16.4Q14 17 16 10.4Q12 13 9 10Q5 6 0 9.4Z" fill="#2c1e18"/>`);
    case "blossom": return `<g transform="translate(${n(50 + half * 0.56)} ${n(top + 8)}) rotate(14)">${[0, 72, 144, 216, 288].map((turn) => `<ellipse cx="0" cy="-6" rx="4.2" ry="5.4" fill="${turn % 144 ? cloth : pale}" transform="rotate(${turn})"/>`).join("")}<circle r="3" fill="#f3c843"/></g>`;
    case "halo": return `<ellipse cx="50" cy="${n(top - 8)}" rx="${n(half * 0.56)}" ry="5" fill="none" stroke="#f0c04a" stroke-width="3.4"/><path d="M${n(50 - half * 0.46)} ${n(top - 10.4)}Q50 ${n(top - 14.4)} ${n(50 + half * 0.3)} ${n(top - 11.8)}" stroke="#fff3c9" stroke-width="1.3" fill="none" stroke-linecap="round"/>`;
    case "lanyard": return `<path d="M${n(50 - half * 0.6)} ${n(bottom - 13)}L50 ${n(bottom - 1)}L${n(50 + half * 0.6)} ${n(bottom - 13)}" stroke="${cloth}" stroke-width="2.6" fill="none" stroke-linejoin="round" stroke-linecap="round"/><rect x="42.4" y="${n(bottom - 2)}" width="15.2" height="11" rx="2" fill="#f6f1e6"/><circle cx="46.6" cy="${n(bottom + 2.4)}" r="2" fill="${dark}"/><path d="M50.6 ${n(bottom + 1.8)}h4.6M45 ${n(bottom + 6)}h10" stroke="#a79f90" stroke-width="1.2" stroke-linecap="round"/>`;
    case "stethoscope": return `<path d="M${n(50 - half * 0.62)} ${n(bottom - 14)}Q${n(50 - half * 0.5)} ${n(bottom + 1)} 50 ${n(bottom - 1)}Q${n(50 + half * 0.5)} ${n(bottom - 3)} ${n(50 + half * 0.62)} ${n(bottom - 14)}" stroke="#30343c" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M50 ${n(bottom - 1)}q1 6 8 5" stroke="#30343c" stroke-width="2.6" fill="none" stroke-linecap="round"/><circle cx="61" cy="${n(bottom + 4)}" r="4.6" fill="#dfe3e8"/><circle cx="61" cy="${n(bottom + 4)}" r="2.2" fill="${cloth}"/>`;
    case "pencil": return `<g transform="translate(${n(50 + half * 0.82)} ${n(eyeY - 10)}) rotate(28)"><rect x="-2.2" y="-14" width="4.4" height="21" fill="#e9b53a"/><path d="M-2.2 7h4.4L0 12.6Z" fill="#f2e2c4"/><path d="M-.8 10.6h1.6L0 12.6Z" fill="#222"/><rect x="-2.2" y="-17" width="4.4" height="3.4" rx="1" fill="#e58b94"/></g>`;
  }
}

/* ——— the whole face ————————————————————————————————————————— */

export interface DrawOptions {
  gaze?: AvatarGaze;
  cut?: CoatCut;
  expression?: AvatarExpression;
}

export function drawFace(
  spec: FaceSpec,
  id: string,
  { gaze = "aside", cut = "mid", expression = "idle" }: DrawOptions = {},
): string {
  const key = writeFace(spec);
  let state = layerHash(key, "draw") || 1;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const hex = DYES[spec.dye].hex;
  const spine = faceSpine(spec);
  const mood = faceMood(spec);
  const motion = faceMotion(spec);
  const points = outline(spec.body);
  const d = pathOf(points);
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  const half = (box.right - box.left) / 2;
  const input: CoatInput = { points, hex, cut, random, box };

  const fill = `${id}-f`;
  const sheen = `${id}-s`;
  const clip = `${id}-c`;
  const stops = (list: Array<[number, string, number?]>) =>
    list.map(([at, color, alpha]) => `<stop offset="${at}" stop-color="${color}"${alpha === undefined ? "" : ` stop-opacity="${alpha}"`}/>`).join("");
  const radial = (gid: string, at: string, list: Array<[number, string, number?]>) =>
    `<radialGradient id="${gid}" ${at}>${stops(list)}</radialGradient>`;

  let defs = "";
  let coat = `<path d="${d}" fill="url(#${fill})"/>`;
  /* the ground an eye is drawn on: pale ground, dark eyes */
  let ground: string = hex;
  switch (spec.coat) {
    case "plush":
    case "tabby":
      defs = radial(fill, 'cx="36%" cy="16%" r="94%"', [[0, shade(hex, 0.24)], [0.5, shade(hex, -0.06)], [1, shade(hex, -0.46)]]);
      coat += strands(input, spec.coat === "tabby");
      break;
    case "fleece":
      defs = radial(fill, 'cx="36%" cy="16%" r="94%"', [[0, shade(hex, 0.2)], [1, shade(hex, -0.4)]]);
      coat += curls(input);
      break;
    case "knit":
      defs = radial(fill, 'cx="36%" cy="16%" r="94%"', [[0, shade(hex, -0.12)], [1, shade(hex, -0.5)]]);
      coat += stitches(input);
      break;
    case "glossy":
      defs =
        radial(fill, 'cx="34%" cy="20%" r="92%"', [[0, shade(hex, 0.5)], [0.26, shade(hex, 0.14)], [0.62, shade(hex, -0.12)], [0.9, shade(hex, -0.46)], [1, shade(hex, -0.3)]]) +
        radial(sheen, 'cx="50%" cy="50%" r="50%"', [[0, "#ffffff", 0.75], [1, "#ffffff", 0]]) +
        `<clipPath id="${clip}"><path d="${d}"/></clipPath>`;
      coat +=
        `<g clip-path="url(#${clip})"><ellipse cx="${n(CX - half * 0.36)}" cy="${n(box.top + 11)}" rx="${n(half * 0.5)}" ry="7.4" fill="url(#${sheen})" transform="rotate(-20 ${n(CX - half * 0.36)} ${n(box.top + 11)})"/>` +
        `<ellipse cx="${n(CX + half * 0.3)}" cy="${n(box.bottom - 2)}" rx="${n(half * 0.75)}" ry="7" fill="url(#${sheen})" opacity=".34"/></g>`;
      break;
    case "clay": {
      defs = radial(fill, 'cx="38%" cy="18%" r="96%"', [[0, shade(hex, 0.22)], [0.55, hex], [1, shade(hex, -0.3)]]);
      let specks = "";
      const count = cut === "short" ? 0 : cut === "mid" ? 26 : 54;
      for (let i = 0; i < count; i++) {
        const x = box.left + random() * half * 2;
        const y = box.top + random() * (box.bottom - box.top);
        if (within(points, x, y)) specks += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(0.35 + random() * 0.7)}" fill="${random() > 0.4 ? "#1a120c" : "#fff4dc"}" opacity="${n(0.25 + random() * 0.3)}"/>`;
      }
      coat += specks;
      break;
    }
    case "glaze": {
      /* fired bone below, glaze poured over the top and run to a drip line */
      const bone = "#e9dfcd";
      defs =
        radial(fill, 'cx="36%" cy="14%" r="98%"', [[0, "#fbf5e8"], [0.6, bone], [1, "#a9977d"]]) +
        radial(sheen, 'cx="34%" cy="12%" r="100%"', [[0, shade(hex, 0.42)], [0.45, hex], [1, shade(hex, -0.34)]]) +
        `<clipPath id="${clip}"><path d="${d}"/></clipPath>`;
      const edge = CY - (spec.wear === "specs" || spec.wear === "square" ? 19 : 17);
      let run = `M${n(box.left - 4)} ${n(box.top - 4)}H${n(box.right + 4)}V${n(edge)}`;
      const drips = 6;
      const step = (box.right - box.left + 8) / drips;
      for (let i = 0; i < drips; i++) {
        const fall = 1.5 + random() * 5.5;
        run += `q${n(-step * 0.12)} ${n(fall)} ${n(-step * 0.42)} ${n(fall)}t${n(-step * 0.58)} ${n(-fall)}`;
      }
      coat += `<g clip-path="url(#${clip})"><path d="${run}Z" fill="url(#${sheen})"/><ellipse cx="${n(CX - half * 0.4)}" cy="${n(box.top + 9)}" rx="${n(half * 0.34)}" ry="3.4" fill="#fff" opacity=".5" transform="rotate(-24 ${n(CX - half * 0.4)} ${n(box.top + 9)})"/></g>`;
      ground = bone;
      break;
    }
    case "glass":
      defs =
        radial(fill, 'cx="50%" cy="62%" r="62%"', [[0, shade(hex, 0.62), 0.95], [0.5, shade(hex, 0.12), 0.82], [0.86, shade(hex, -0.3), 0.9], [1, shade(hex, 0.5), 0.95]]) +
        radial(sheen, 'cx="50%" cy="50%" r="50%"', [[0, "#ffffff", 0.9], [1, "#ffffff", 0]]) +
        `<clipPath id="${clip}"><path d="${d}"/></clipPath>`;
      coat +=
        `<g clip-path="url(#${clip})"><path d="${d}" fill="none" stroke="${shade(hex, 0.6)}" stroke-width="2.4" opacity=".7"/>` +
        `<ellipse cx="${n(CX - half * 0.42)}" cy="${n(box.top + 11)}" rx="${n(half * 0.36)}" ry="5" fill="url(#${sheen})" transform="rotate(-32 ${n(CX - half * 0.42)} ${n(box.top + 11)})"/></g>`;
      ground = shade(hex, 0.2);
      break;
    /* round nineteen coats: deep-pile velvet, ribbed corduroy, heavy
       speckle and a frosted glaze — drawn with the same strand/speck tools. */
    case "velvet":
      defs = radial(fill, 'cx="38%" cy="14%" r="96%"', [[0, shade(hex, 0.1)], [0.55, shade(hex, -0.18)], [1, shade(hex, -0.52)]]);
      coat += strands(input, false);
      ground = shade(hex, -0.06);
      break;
    case "corduroy": {
      defs = radial(fill, 'cx="36%" cy="16%" r="94%"', [[0, shade(hex, 0.18)], [0.6, shade(hex, -0.1)], [1, shade(hex, -0.42)]]);
      let ribs = "";
      for (let x = box.left + 2; x <= box.right; x += 4.4) {
        let topY = -1;
        let botY = -1;
        for (let y = box.top; y <= box.bottom; y += 2) {
          if (within(points, x, y)) {
            if (topY < 0) topY = y;
            botY = y;
          }
        }
        if (topY >= 0 && botY > topY) ribs += `M${n(x)} ${n(topY)}V${n(botY)}`;
      }
      coat += `<path d="${ribs}" fill="none" stroke="${shade(hex, -0.2)}" stroke-width="1.3" stroke-linecap="round" opacity=".55"/>`;
      break;
    }
    case "speckle": {
      defs = radial(fill, 'cx="38%" cy="18%" r="96%"', [[0, shade(hex, 0.22)], [0.55, hex], [1, shade(hex, -0.32)]]);
      let specks = "";
      const count = cut === "short" ? 42 : cut === "mid" ? 84 : 130;
      for (let i = 0; i < count; i++) {
        const x = box.left + random() * half * 2;
        const y = box.top + random() * (box.bottom - box.top);
        if (within(points, x, y)) specks += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(0.6 + random() * 1.3)}" fill="${random() > 0.42 ? "#1a120c" : "#fff4dc"}" opacity="${n(0.3 + random() * 0.4)}"/>`;
      }
      coat += specks;
      break;
    }
    case "frost": {
      const bone = "#eef0f2";
      defs =
        radial(fill, 'cx="36%" cy="14%" r="98%"', [[0, "#ffffff"], [0.6, bone], [1, "#b9c1c9"]]) +
        radial(sheen, 'cx="34%" cy="12%" r="100%"', [[0, shade(hex, 0.34)], [0.5, hex], [1, shade(hex, -0.3)]]) +
        `<clipPath id="${clip}"><path d="${d}"/></clipPath>`;
      const edge = box.top + (box.bottom - box.top) * 0.36;
      let run = `M${n(box.left - 4)} ${n(box.top - 4)}H${n(box.right + 4)}V${n(edge)}`;
      const drips = 7;
      const step = (box.right - box.left + 8) / drips;
      for (let i = 0; i < drips; i++) {
        const fall = 1 + random() * 4;
        run += `q${n(-step * 0.12)} ${n(fall)} ${n(-step * 0.42)} ${n(fall)}t${n(-step * 0.58)} ${n(-fall)}`;
      }
      coat += `<g clip-path="url(#${clip})"><path d="${run}Z" fill="url(#${sheen})"/><ellipse cx="${n(CX - half * 0.38)}" cy="${n(box.top + 9)}" rx="${n(half * 0.34)}" ry="3.2" fill="#fff" opacity=".55" transform="rotate(-24 ${n(CX - half * 0.38)} ${n(box.top + 9)})"/></g>`;
      ground = bone;
      break;
    }
  }

  const pale = lightness(ground) > 0.6;
  const ink = pale ? "#1c1714" : "#f6f0e2";
  /* furry coats hide a thin line, so a face on them is drawn a touch larger */
  const furry =
    spec.coat === "plush" || spec.coat === "tabby" || spec.coat === "fleece" ||
    spec.coat === "velvet" || spec.coat === "corduroy";
  const small = cut === "short" ? 1.2 : cut === "mid" ? 1.06 : 1;
  const narrow = Math.min(1, half / 31);
  const size = small * narrow * (furry ? 1.04 : 1);
  const low =
    ({
      tri: 7, drop: 7, heart: -2, mushroom: -3, rocket: -4, acorn: 3, turnip: 3, onion: -2,
    } as Record<string, number>)[spec.body] ?? 0;
  const hat = ["beret", "cap", "beanie", "visor", "crown"].includes(spec.wear) ? 3 : 0;
  const neck = ["tie", "bow", "scarf", "collar"].includes(spec.wear) ? -5 : 0;
  const mouthKind = effectiveMouth(spec.mouth, mood);
  const eyeY = CY - (gaze === "aside" ? 4 : 2) + low + hat + neck - (mouthKind === "none" ? 0 : 2.5);
  const eyeX = CX + (gaze === "aside" ? half * 0.13 : 0);
  const tilt = gaze === "aside" ? -6 : 0;
  const isCyclops = spec.eyes === "cyclops";
  const replacedEyes = expressionEyesMarkup(expression, ink, { cyclops: isCyclops });
  const eyes = replacedEyes ?? eyesMarkup(spec.eyes, ink, pale, gaze, motion);
  const brows = replacedEyes
    ? ""
    : browsMarkup(expression, ink, { cyclops: isCyclops, y: isCyclops ? -13.6 : -10.8 });
  const mouth = mouthMarkup(mouthKind, ink);
  const moodMarks = moodMarkup(mood, ink, eyeX, eyeY, size);

  /* cloth never matches the coat it is worn on */
  const others = DYE_IDS.filter((dye) => dye !== spec.dye && Math.abs(lightness(DYES[dye].hex) - lightness(hex)) > 0.14);
  const cloth = DYES[others[layerHash(key, "cloth") % others.length]!].hex;
  const place: Place = { top: box.top, bottom: box.bottom, half, eyeX, eyeY, tilt };

  /* ears, hats and spines need the headroom; a bare face fills the frame */
  const spineRoom = spine === "crest" || spine === "frill" ? 0.9 : spine !== "none" ? 0.98 : 1.14;
  const tall = Math.min(
    spec.ears === "bunny" ? 0.86 : spec.ears !== "none" || hat || spec.wear === "headset" ? 0.98 : 1.14,
    spineRoom,
  );
  const zoom = Math.min(
    tall,
    47 / Math.max(
      half + (spec.wear === "headset" ? 5 : 0) + (spine === "crest" || spine === "frill" ? 4 : spine !== "none" ? 2 : 0),
      (box.bottom - box.top) / 2,
    ),
  );
  const drop = tall < 1 ? (spec.ears === "bunny" ? 4 : 1.5) : 0;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" data-mood="${mood}" data-spine="${spine}" data-eye-motion="${motion}">` +
    `<defs>${defs}</defs>` +
    `<g transform="translate(50 ${n(50 + drop)}) scale(${zoom.toFixed(3)}) translate(-50 ${n(-(box.top + box.bottom) / 2)})">` +
    `<g class="si-mascot" data-mood="${mood}">` +
    `<g data-spine="${spine}">${spineMarkup(spine, hex, points, box)}</g>` +
    `<g data-ears>${earsMarkup(spec.ears, hex, box.top, half)}</g>` +
    coat +
    (mouth ? `<g transform="translate(${n(eyeX)} ${n(eyeY + (spec.eyes === "cyclops" ? 16 : 12.4) * size)}) rotate(${tilt}) scale(${size.toFixed(2)})">${mouth}</g>` : "") +
    `<g transform="translate(${n(eyeX)} ${n(eyeY)}) rotate(${tilt}) scale(${size.toFixed(2)})"><g data-eyes>${eyes}</g>${brows}</g>` +
    (moodMarks ? `<g class="si-mood" data-mood="${mood}">${moodMarks}</g>` : "") +
    wearMarkup(spec.wear, cloth, place) +
    "</g></g></svg>"
  );
}
