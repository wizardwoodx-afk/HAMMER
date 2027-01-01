#!/usr/bin/env node
/* WS2 shape sweep classifier (print-only / apply).
   KEEP: tiny status pills, dots, thin bars, count badges, dials, avatars,
   skeleton bones, switch track+knob — plan: "rounded-full survives only as
   tiny status pills; avatars stay circular".
   CHANGE: every capsule control (buttons, chips, pill inputs, segmented
   tracks, CTA pills, round icon buttons) -> the shape-control radius. */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "src/renderer/src/app");
const apply = process.argv.includes("--apply");

const KEEP_PATTERNS = [
  /(?<![:\w-])size-(?:1|1\.5|2|2\.5|3|3\.5|4)(?![\d.])/, // dots, knobs, tiny glyph badges <= 16px
  /\bh-(?:0?\.5|1|1\.5|2|2\.5|3|3\.5)\b.*\bw-(?:0?\.5|1|1\.5|2|2\.5|3|3\.5)\b/, // small dot pairs
  /\bw-\[2px\]|\bh-\[2px\]|\bh-\[1\.5px\]|\bh-\[1px\]|\bh-\[3px\]|\bw-\[2\.5px\]|\bw-\[3px\]/, // thin bars / line caps
  /\bh-(?:0?\.5|1|1\.5)\b/, // thin progress bars
  /min-w-4\b|min-w-5\b|min-w-6\b/, // count pills
  /inset-\[|inset-0|inset-y-0/, // circles inside containers (dials, rings)
  /h-\[\d+(?:\.\d+)?%\]|w-\[\d+(?:\.\d+)?%\]|\b(?:top|bottom|left|right)-\[\d+(?:\.\d+)?%\]/, // dial/chart geometry
  /h-full w-full|transition-\[width\]|transition-\[height\]/, // spinner rings, progress fills
  /object-cover|bg-gradient|from-\[|from-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)/, // avatars
  /os-bone|os-status-pulse|os-emotion-pill|bone-|status-pill|severityTone|py-px/, // skeleton bones, status pills, tiny badges
  /mix-blend-screen|blur-(?:2xl|3xl)/, // ambient glow orbs
  /animate-glow-breathe|animate-orbit|"absolute top-1\/2 rounded-full"/, // glow dots, orbit beads
  /left-1\/2/, // centered decorative circles (pendulum bobs, orbit hubs, spinners, floating hints)
  /dotClass|rungClass|beadClass|glowClass|fillTone/, // dial parts, progress fills (named)
  /ring-2 ring-|border-current|border-2 border-card/, // status dots with ring cutout, spinner rings, slider knobs
  /\bh-full rounded-full/, // bar/track fills
  /ml-0\.5 rounded-full|hover:opacity-100/, // avatar-stack items
  /^\s*(?:xs|sm|md|lg|full): "rounded-full|^\s*(?:xs|sm|md|lg): "size-/, // avatar/shape variant maps
  /(?:border|bg)-(?:ring|success|warning|destructive|primary)\/\d+.*(?:py-0?\.5|py-1\b|px-1\.5|px-2\b|px-2\.5)/, // tiny tinted status badges
];
/* numbered/initials glyph badges: monogram circles even when row-tinted */
const BADGE = /font-mono|font-semibold/;
const BADGE_CONTEXT = /size-\d|justify-center/;
const BADGE_EXCLUDE = /uppercase/;
/* meter/sparkline bars: short bar shapes with no control chrome */
const BAR = /\bh-(?:2|3|4|5|6|7)(?![\d.])/;
const BAR_CHROME = /px-|py-|border|text-\[|gap-|bg-/;
/* mid-size circles that stay round: avatars/glyph badges (no interaction
   signals). Interactive circles (hover/active/absolute-right clear buttons)
   are controls and change. */
const CIRCLE_KEEP = /size-(?:5|6|7|8|9|10|11)(?![\d.])[^"']*(?:justify-center|shrink-0)|size-\[[0-9.]+rem\][^"']*justify-center/;
const INTERACTIVE = /hover:|active:scale|group\/send|group-hover|absolute right-\d|ml-auto/;
const KEEP_FILES = [/[\\/]switch\.tsx$/]; // switch track + knob: capsule by design

function classify(line, file) {
  if (KEEP_FILES.some((re) => re.test(file))) return "keep";
  if (KEEP_PATTERNS.some((re) => re.test(line))) return "keep";
  if (BADGE.test(line) && BADGE_CONTEXT.test(line) && !BADGE_EXCLUDE.test(line)) return "keep";
  if (CIRCLE_KEEP.test(line) && !INTERACTIVE.test(line)) return "keep";
  if (BAR.test(line) && !BAR_CHROME.test(line)) return "keep";
  return "change";
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}

const files = walk(ROOT);
let changeCount = 0;
let keepCount = 0;
const changeShapes = new Map();

for (const file of files) {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  let dirty = false;
  lines.forEach((line, i) => {
    if (!line.includes("rounded-full")) return;
    const verdict = classify(line, file);
    if (verdict === "keep") {
      keepCount++;
      return;
    }
    changeCount++;
    const shape = line.trim().replace(/\s+/g, " ").slice(0, 120);
    changeShapes.set(shape, (changeShapes.get(shape) ?? 0) + 1);
    if (apply) {
      lines[i] = line.split("rounded-full").join("rounded-[var(--shape-control)]");
      dirty = true;
    }
  });
  if (apply && dirty) fs.writeFileSync(file, lines.join("\n"));
}

console.log(`KEEP (pills/dots/avatars/switch): ${keepCount}`);
console.log(`CHANGE (capsule controls): ${changeCount}`);
if (!apply) {
  console.log("\n--- CHANGE bucket, unique shapes ---");
  for (const [shape, n] of [...changeShapes.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`${n}\t${shape}`);
  }
} else {
  console.log("APPLIED.");
}
