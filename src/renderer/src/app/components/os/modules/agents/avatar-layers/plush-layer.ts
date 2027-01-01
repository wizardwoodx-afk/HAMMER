/* ============================================================================
   AGENTS module - the plush layer
   ----------------------------------------------------------------------------
   A face is not a flat mark but a small soft thing: the seed's own silhouette and the picked colour, covered in short
   strands, lit from the upper left, with two bone eyes set into it.

   The strands are drawn, not filtered. Each one starts inside the silhouette,
   leans away from the middle and a little downward, and takes its shade from
   how much light reaches its root; the ones at the edge cross the outline,
   which is what makes it read as fur. Strands of one shade share one path, so
   a face costs a handful of elements however many strands it has.

   Everything comes from the seed: one agent always has the same coat.
   ========================================================================= */

import { layerHash, layerIndex } from "./seed";

/** Which way the face looks: at you, or off to one side. */
/* "track" faces the viewer and carries its pupils in a `.si-pupils` group
   the gaze tracker steers toward the cursor (see faces/gaze-track). */
export type AvatarGaze = "ahead" | "aside" | "track";

/**
 * How a coat is cut for the size it is seen at. A small face gets fewer and
 * thicker strands: the same count would turn to noise at 24 px.
 */
export type CoatCut = "full" | "mid" | "short";

const CUTS: Record<CoatCut, { strands: number; reach: number; stroke: number; eye: number }> = {
  full: { strands: 1500, reach: 5.4, stroke: 0.95, eye: 1 },
  mid: { strands: 620, reach: 6.4, stroke: 1.35, eye: 1.06 },
  short: { strands: 240, reach: 7, stroke: 2.4, eye: 1.22 },
};

export function coatCutAt(px: number): CoatCut {
  return px >= 72 ? "full" : px >= 36 ? "mid" : "short";
}

type Point = readonly [number, number];

/** Flattens the renderer's absolute M/L/H/V/C/Z path into one polygon. */
export function flattenPath(d: string): Point[] {
  const tokens = d.match(/[MLHVCQZ]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const points: Point[] = [];
  let at = 0;
  let command = "";
  let x = 0;
  let y = 0;
  const take = () => Number(tokens[at++]);
  while (at < tokens.length) {
    if (/[A-Z]/.test(tokens[at]!)) command = tokens[at++]!;
    if (command === "Z") {
      if (at < tokens.length && !/[A-Z]/.test(tokens[at]!)) at++;
      continue;
    }
    if (command === "C") {
      const [x1, y1, x2, y2, x3, y3] = [take(), take(), take(), take(), take(), take()];
      for (let step = 1; step <= 10; step++) {
        const t = step / 10;
        const u = 1 - t;
        points.push([
          u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
          u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
        ]);
      }
      x = x3;
      y = y3;
      continue;
    }
    if (command === "Q") {
      const [x1, y1, x2, y2] = [take(), take(), take(), take()];
      for (let step = 1; step <= 6; step++) {
        const t = step / 6;
        const u = 1 - t;
        points.push([
          u * u * x + 2 * u * t * x1 + t * t * x2,
          u * u * y + 2 * u * t * y1 + t * t * y2,
        ]);
      }
      x = x2;
      y = y2;
      continue;
    }
    if (command === "H") x = take();
    else if (command === "V") y = take();
    else {
      x = take();
      y = take();
    }
    points.push([x, y]);
  }
  return points;
}

function inside(polygon: readonly Point[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function shade(hex: string, amount: number): string {
  const target = amount > 0 ? 255 : 0;
  const by = Math.abs(amount);
  const channel = (from: number) => {
    const value = parseInt(hex.slice(from, from + 2), 16);
    return Math.round(value + (target - value) * by)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

/** Dark to light, the coat's shades from the shadow side to the lit side. */
const SHADES = [-0.46, -0.32, -0.19, -0.07, 0.04, 0.15, 0.28, 0.42] as const;

const EYE = "#F4EFE2";

/** One eye pair: half the gap, then the width and height of a lid. */
const EYE_CUTS = [
  { gap: 3.8, w: 7.2, h: 14 },
  { gap: 3.4, w: 7.8, h: 11.4 },
  { gap: 4.8, w: 6, h: 15.4 },
  { gap: 3.2, w: 9.4, h: 9.4 },
] as const;

function eyes(x: number, y: number, size: number, gaze: AvatarGaze, seed: string): string {
  const aside = gaze === "aside";
  const { gap, w, h } = EYE_CUTS[layerIndex(seed, "eyes", EYE_CUTS.length)]!;
  const lid = (px: number, lw: number, lh: number) => {
    const at = `y="${(-lh / 2).toFixed(1)}" width="${lw.toFixed(1)}" height="${lh.toFixed(1)}" rx="${(Math.min(lw, lh) / 2.4).toFixed(1)}"`;
    return (
      `<rect x="${(px + 0.5).toFixed(1)}" ${at} transform="translate(0 1.3)" fill="#000" opacity=".28"/>` +
      `<rect x="${px.toFixed(1)}" ${at} fill="${EYE}"/>`
    );
  };
  /* turned aside, the near eye is a little bigger than the far one */
  const pair = aside
    ? lid(-gap - w * 1.05, w * 1.05, h * 1.05) + lid(gap, w * 0.9, h * 0.94)
    : lid(-gap - w, w, h) + lid(gap, w, h);
  const tracked = gaze === "track" ? `<g class="si-pupils">${pair}</g>` : pair;
  return (
    `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${aside ? -11 : 0}) ` +
    `scale(${size.toFixed(2)})"><g data-eyes>${tracked}</g></g>`
  );
}

/**
 * The plush face as an SVG string, from the flat face the renderer drew.
 * Returns null when the flat face holds no outline this can read.
 */
export function plushSvg(
  flat: string,
  hex: string,
  seed: string,
  id: string,
  { gaze = "aside", cut = "mid" }: { gaze?: AvatarGaze; cut?: CoatCut } = {},
): string | null {
  const body = /<g fill="url\([^)]*\)"[^>]*>([\s\S]*?)<\/g>/.exec(flat)?.[1];
  if (!body) return null;
  const polygons = [...body.matchAll(/ d="([^"]+)"/g)].map((match) => flattenPath(match[1]!));
  for (const match of body.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.]+)"/g)) {
    const [px, py, r] = [Number(match[1]), Number(match[2]), Number(match[3])];
    polygons.push(
      Array.from({ length: 20 }, (_, step): Point => {
        const turn = (step / 20) * Math.PI * 2;
        return [px + Math.cos(turn) * r, py + Math.sin(turn) * r];
      }),
    );
  }
  const points = polygons.flat();
  if (points.length < 3) return null;

  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const w = right - left;
  const h = bottom - top;
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;

  let state = layerHash(seed, "coat") || 1;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  const strands: string[] = SHADES.map(() => "");
  const { strands: wanted, reach, stroke, eye } = CUTS[cut];
  const covers = (x: number, y: number) => polygons.some((polygon) => inside(polygon, x, y));
  let drawn = 0;
  let weight = 0;
  for (let tries = 0; drawn < wanted && tries < wanted * 4; tries++) {
    const x = left + random() * w;
    const y = top + random() * h;
    if (!covers(x, y)) continue;
    drawn++;
    weight += y;
    const nx = (x - cx) / (w / 2);
    const ny = (y - cy) / (h / 2);
    /* lit from the upper left; the foot and the far side fall away */
    const light = 0.55 - 0.3 * nx - 0.44 * ny - 0.18 * (nx * nx + ny * ny) + (random() - 0.5) * 0.5;
    const tone = Math.min(SHADES.length - 1, Math.max(0, Math.round(light * (SHADES.length - 1))));
    const angle = Math.atan2(ny + 0.28, nx) + (random() - 0.5) * 1.1;
    const length = reach * (0.55 + random() * 0.6) * (0.55 + 0.45 * Math.min(1, Math.hypot(nx, ny)));
    const bend = angle + (random() - 0.5) * 1.2;
    const mx = Math.cos(bend) * length * 0.5;
    const my = Math.sin(bend) * length * 0.5;
    strands[tone] +=
      `M${x.toFixed(1)} ${y.toFixed(1)}q${mx.toFixed(1)} ${my.toFixed(1)} ` +
      `${(Math.cos(angle) * length).toFixed(1)} ${(Math.sin(angle) * length).toFixed(1)}`;
  }

  /* the eyes sit at the body's weight, not the middle of its box, so a pointed
     head keeps them where it is wide; and never closer to the edge than a lid */
  const eyeSize = eye * Math.min(1, Math.max(0.74, w / 66));
  const eyeY = weight / Math.max(1, drawn) - (gaze === "aside" ? 2.5 : 0.5);
  let edge = cx;
  while (edge < right && covers(edge, eyeY - 6 * eyeSize)) edge += 1;
  const eyeX = gaze === "aside" ? Math.min(cx + w * 0.17, edge - 13.5 * eyeSize) : cx;

  /* the coat fills the frame: the flat face leaves room for a crown, and a
     plush face wears none */
  const zoom = Math.min(1.36, 88 / Math.max(w, h));
  const core = `${id}-core`;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
    `<defs><radialGradient id="${core}" cx="36%" cy="16%" r="94%">` +
    `<stop offset="0" stop-color="${shade(hex, 0.24)}"/>` +
    `<stop offset=".5" stop-color="${shade(hex, -0.06)}"/>` +
    `<stop offset="1" stop-color="${shade(hex, -0.44)}"/></radialGradient></defs>` +
    `<g transform="translate(50 50) scale(${zoom.toFixed(3)}) translate(${(-cx).toFixed(2)} ${(-cy).toFixed(2)})">` +
    `<g fill="url(#${core})">${body}</g>` +
    `<g fill="none" stroke-width="${stroke}" stroke-linecap="round">` +
    strands
      .map((d, tone) => (d ? `<path d="${d}" stroke="${shade(hex, SHADES[tone]!)}"/>` : ""))
      .join("") +
    "</g>" +
    eyes(eyeX, eyeY, eyeSize, gaze, seed) +
    "</g></svg>"
  );
}
