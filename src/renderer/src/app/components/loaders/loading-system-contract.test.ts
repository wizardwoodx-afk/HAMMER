import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/* ============================================================================
   LOADING SYSTEM CONTRACT
   ----------------------------------------------------------------------------
   Mechanical guarantees over every file the loader + skeleton system owns
   (loaders/ and skeletons/), so the rules survive the next addition:

     1. token-clean sources: no raw hex colour literal anywhere;
     2. animations only ever move compositor properties (the opacity /
        transform family) - one grandfathered legacy exception, named below;
     3. every animation name a stylesheet uses is defined in that stylesheet;
     4. every stylesheet that animates has a reduced-motion story (an app-mode
        gate or an explicit html[data-motion-mode='reduced'] tier);
     5. the in-service loaders take the delayed-loading hook;
     6. sources are deterministic - no Math.random() / Date.now().

   This is a static sweep: it reads the files, it does not render them. The
   per-component suites cover behaviour (delayed visibility, aria, reserved
   boxes, determinism).
   ========================================================================= */

const COMPONENTS = resolve(__dirname, "..");
const OWNED_DIRS = ["loaders", "skeletons"] as const;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(ts|tsx|css)$/.test(entry.name) ? [path] : [];
  });
}

const FILES = OWNED_DIRS.flatMap((dir) => walk(resolve(COMPONENTS, dir)));

const read = (file: string) => readFileSync(file, "utf8");

const pathOf = (file: string) => relative(COMPONENTS, file).split(sep).join("/");

const cssFiles = FILES.filter((file) => file.endsWith(".css"));

/* ── 1 · token-clean sources ─────────────────────────────────────────────── */

describe("loading sources are token-clean", () => {
  it("has no raw hex colour literal", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const matches = read(file).match(/#[0-9a-fA-F]{3,8}\b/g);
      if (matches) offenders.push(`${pathOf(file)}: ${matches.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });
});

/* ── 2 · keyframes move compositor properties only ──────────────────────── */

const COMPOSITOR_PROPERTIES = new Set(["opacity", "transform", "translate", "rotate", "scale"]);

/* Recorded: light crossing the letters of a live word can only be drawn by
   moving a text-clipped background (a paint property, not layout). It runs on
   the few words that are live - every other keyframe must comply. */
const LEGACY_KEYFRAME_EXCEPTIONS: Record<string, readonly string[]> = {
  "loaders/fade-glow-text.css": ["si-letter-swell"],
};

interface KeyframeBlock {
  name: string;
  body: string;
}

function keyframeBlocks(css: string): KeyframeBlock[] {
  const blocks: KeyframeBlock[] = [];
  const opening = /@keyframes\s+([\w-]+)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = opening.exec(css))) {
    let depth = 1;
    let i = opening.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
    }
    blocks.push({ name: match[1]!, body: css.slice(opening.lastIndex, i - 1) });
    opening.lastIndex = i;
  }
  return blocks;
}

function declaredProperties(body: string): string[] {
  const props = new Set<string>();
  for (const match of body.matchAll(/[{;]\s*([a-z-]+)\s*:/g)) props.add(match[1]!);
  return [...props];
}

describe("loader + skeleton keyframes", () => {
  it("animate only compositor properties", () => {
    const offenders: string[] = [];
    for (const file of cssFiles) {
      const exempt = LEGACY_KEYFRAME_EXCEPTIONS[pathOf(file)] ?? [];
      for (const block of keyframeBlocks(read(file))) {
        if (exempt.includes(block.name)) continue;
        for (const prop of declaredProperties(block.body)) {
          if (!COMPOSITOR_PROPERTIES.has(prop)) {
            offenders.push(`${pathOf(file)}: @keyframes ${block.name} animates ${prop}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

/* ── 3 · every animation name resolves in its own stylesheet ───────────── */

const ANIMATION_KEYWORDS = new Set([
  "none",
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
  "infinite",
  "both",
  "forwards",
  "backwards",
  "alternate",
  "alternate-reverse",
  "normal",
  "reverse",
  "paused",
  "running",
  "important",
]);

function referencedAnimations(css: string): string[] {
  const names = new Set<string>();
  for (const match of css.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)) {
    for (const segment of match[1]!.split(",")) {
      const token = segment.trim().split(/\s+/)[0];
      if (!token || ANIMATION_KEYWORDS.has(token)) continue;
      if (token.startsWith("var(") || /^[\d.]/.test(token)) continue;
      names.add(token);
    }
  }
  return [...names];
}

describe("loader + skeleton animation names", () => {
  it.each(cssFiles.map((file) => [pathOf(file), file] as const))(
    "%s defines every animation it uses",
    (_name, file) => {
      const css = read(file);
      const defined = new Set(keyframeBlocks(css).map((block) => block.name));
      const dangling = referencedAnimations(css).filter((name) => !defined.has(name));
      expect(dangling).toEqual([]);
    },
  );
});

/* ── 4 · every animation has a reduced-motion story ────────────────────── */

interface Rule {
  selector: string;
  body: string;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

function scanRules(css: string): Rule[] {
  const rules: Rule[] = [];
  const stack: { head: string; body: string }[] = [];
  let pending = "";
  for (const ch of stripComments(css)) {
    if (ch === "{") {
      stack.push({ head: pending.trim(), body: "" });
      pending = "";
    } else if (ch === "}") {
      const frame = stack.pop();
      if (frame && !frame.head.startsWith("@")) rules.push({ selector: frame.head, body: frame.body });
      pending = "";
    } else if (stack.length > 0) {
      stack[stack.length - 1]!.body += ch;
    } else {
      pending += ch;
    }
  }
  return rules;
}

const APP_GATE = /:not\(\[data-motion-mode=['"]reduced['"]\]\)/;
const APP_REDUCED = /\[data-motion-mode=['"]reduced['"]\]/;

/** Animation values declared outside the app-mode gate (the reduced tier excluded). */
function ungatedAnimations(css: string): string[] {
  const values: string[] = [];
  for (const rule of scanRules(css)) {
    if (APP_GATE.test(rule.selector) || APP_REDUCED.test(rule.selector)) continue;
    for (const match of rule.body.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)) {
      if (!match[1]!.trim().startsWith("none")) values.push(`${rule.selector}: ${match[1]!.trim()}`);
    }
  }
  return values;
}

describe("loader + skeleton reduced motion", () => {
  it.each(cssFiles.map((file) => [pathOf(file), file] as const))(
    "%s keeps a reduced-motion story for anything ungated",
    (_name, file) => {
      const css = read(file);
      if (ungatedAnimations(css).length === 0) return;
      expect(APP_REDUCED.test(css)).toBe(true);
    },
  );

  it("gates the new progress segment both ways", () => {
    const css = read(resolve(COMPONENTS, "loaders/progress-loader.css"));
    expect(ungatedAnimations(css)).toEqual([]);
    expect(css).toMatch(/html\[data-motion-mode=['"]reduced['"]\][^{]*\.progress-loader__fill/);
  });
});

/* ── 5 · the in-service loaders take the delayed rule ──────────────────── */

describe("in-service loaders", () => {
  it.each(["os-loader.tsx", "inline-shimmer.tsx", "progress-loader.tsx"])(
    "%s uses the delayed-loading hook",
    (name) => {
      const source = read(resolve(COMPONENTS, "loaders", name));
      expect(source).toContain("useDelayedLoading(");
    },
  );
});

/* ── 6 · sources are deterministic ─────────────────────────────────────── */

describe("loading sources are deterministic", () => {
  it("never read the wall clock or a random source", () => {
    const offenders: string[] = [];
    const sources = FILES.filter(
      (path) => /\.(ts|tsx)$/.test(path) && !/\.test\.(ts|tsx)$/.test(path),
    );
    for (const file of sources) {
      if (/Math\.random\(|Date\.now\(/.test(read(file))) offenders.push(pathOf(file));
    }
    expect(offenders).toEqual([]);
  });
});
