import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { AgentAvatar } from "../agent-avatar";
import { plushSvg } from "../avatar-layers/plush-layer";
import { CAST, CAST_FACES } from "./cast";
import { drawFace } from "./draw";
import {
  AVATAR_EXPRESSIONS,
  applyExpressionToPlushSvg,
  blinkTimingForSeed,
  expressionFromPresence,
  expressionMeta,
  isAvatarExpression,
} from "./expressions";
import { readFace } from "./spec";
import { trackGaze } from "./gaze-track";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.motionMode;
  vi.restoreAllMocks();
});

const stable = (markup: string) => markup.replace(/agent-face-[\w-]+/g, "agent-face");

const FLAT =
  '<svg><g fill="url(#a)"><path d="M20 20H80V80H20Z"/><circle cx="50" cy="50" r="40"/></g><g fill="#000"/></svg>';

function specFor(face = "round.fleece.bead.smile.cat.tie.cobalt") {
  const spec = readFace(face);
  if (!spec) throw new Error(`fixture failed to parse: ${face}`);
  return spec;
}

describe("live avatar expression vocabulary", () => {
  it("exports all eight required live expressions with unique ids and labels", () => {
    const ids = AVATAR_EXPRESSIONS.map((entry) => entry.id);
    expect(ids).toEqual([
      "idle",
      "listening",
      "thinking",
      "working",
      "waiting",
      "happy",
      "concerned",
      "sleeping",
    ]);
    expect(new Set(AVATAR_EXPRESSIONS.map((entry) => entry.label)).size).toBe(8);
    for (const id of ids) {
      expect(isAvatarExpression(id)).toBe(true);
      expect(expressionMeta(id).id).toBe(id);
    }
    expect(isAvatarExpression("unknown")).toBe(false);
  });

  it("maps presence and extended runtime statuses cleanly", () => {
    expect(expressionFromPresence(undefined)).toBe("idle");
    expect(expressionFromPresence("idle")).toBe("idle");
    expect(expressionFromPresence("listening")).toBe("listening");
    expect(expressionFromPresence("thinking")).toBe("thinking");
    expect(expressionFromPresence("running")).toBe("working");
    expect(expressionFromPresence("working")).toBe("working");
    expect(expressionFromPresence("attention")).toBe("waiting");
    expect(expressionFromPresence("waiting")).toBe("waiting");
    expect(expressionFromPresence("happy")).toBe("happy");
    expect(expressionFromPresence("done")).toBe("happy");
    expect(expressionFromPresence("concerned")).toBe("concerned");
    expect(expressionFromPresence("error")).toBe("concerned");
    expect(expressionFromPresence("offline")).toBe("sleeping");
    expect(expressionFromPresence("sleeping")).toBe("sleeping");
  });
});

describe("expression rendering & ARIA", () => {
  it("renders every expression deterministically for custom FaceSpec and plush avatars", () => {
    const spec = specFor();
    const cyclops = { ...spec, eyes: "cyclops" as const };
    for (const { id } of AVATAR_EXPRESSIONS) {
      const horizonSample = CAST.find((r) => r.id === "horizon")?.faces.slice(0, 6) ?? [];
      expect(horizonSample.length).toBeGreaterThan(0);
      for (const face of [...horizonSample, CAST_FACES[0]!, CAST_FACES[42]!]) {
        const svg = drawFace(face.spec, "h", { gaze: "track", expression: id });
        expect(svg).toContain("data-eyes");
        expect(svg).not.toMatch(/NaN|undefined|Infinity/);
      }
      const a = drawFace(spec, "t", { gaze: "track", expression: id });
      const b = drawFace(spec, "t", { gaze: "track", expression: id });
      expect(a).toBe(b);
      expect(a).toContain("data-eyes");
      expect(a).not.toMatch(/NaN|undefined|Infinity/);

      const c = drawFace(cyclops, "t", { gaze: "track", expression: id });
      expect(c).toContain("data-eyes");
      expect(c).not.toMatch(/NaN|undefined|Infinity/);

      if (["listening", "thinking", "working", "waiting", "concerned"].includes(id)) {
        expect(a).toContain("data-brows");
        expect(a).toContain('class="si-pupils"');
      } else {
        expect(a).not.toContain("data-brows");
      }

      const plush = plushSvg(FLAT, "#7FA653", "expr-probe", "p", { gaze: "track" })!;
      const styled = applyExpressionToPlushSvg(plush, id);
      expect(styled).not.toMatch(/NaN|undefined|Infinity/);
      const openGroups = (styled.match(/<g\b[^>]*>/g) ?? []).length;
      const closeGroups = (styled.match(/<\/g>/g) ?? []).length;
      expect(openGroups).toBe(closeGroups);
      if (["listening", "thinking", "working", "waiting", "concerned"].includes(id)) {
        expect(styled).toContain("data-brows");
        expect(styled).toContain('class="si-pupils"');
      }
      if (id === "happy" || id === "sleeping") {
        expect(styled).not.toContain('class="si-pupils"');
        expect(styled).not.toContain("<rect");
      }
    }
  });

  it("renders AgentAvatar with deterministic markup and clean ARIA attributes", () => {
    for (const { id, label } of AVATAR_EXPRESSIONS) {
      const decorative = render(
        <AgentAvatar seed="atlas" size="xl" gaze="track" expression={id} />,
      );
      const root = decorative.container.querySelector("[data-agent-avatar]");
      expect(root?.getAttribute("aria-hidden")).toBe("true");
      expect(root?.getAttribute("role")).toBeNull();
      const face = decorative.container.querySelector("[data-avatar-face]") as HTMLElement;
      expect(face.getAttribute("data-expression")).toBe(id);
      expect(face.getAttribute("data-expression-label")).toBe(label);
      expect(face.getAttribute("data-expression-explicit")).toBe("true");
      expect(face.getAttribute("data-gaze-track")).toBe("");
      const firstHtml = stable(decorative.container.innerHTML);
      cleanup();

      const named = render(
        <AgentAvatar
          seed="atlas"
          size="xl"
          gaze="track"
          expression={id}
          label={`Atlas, ${label}`}
        />,
      );
      const img = named.container.querySelector('[role="img"]');
      expect(img?.getAttribute("aria-label")).toBe(`Atlas, ${label}`);
      const secondHtml = stable(named.container.querySelector("[data-avatar-face]")?.outerHTML ?? "");
      expect(firstHtml).toContain(secondHtml);
      cleanup();
    }
  });

  it("derives live expression from status prop when expression prop is omitted", () => {
    const cases: Array<[Parameters<typeof AgentAvatar>[0]["status"], string]> = [
      ["idle", "idle"],
      ["running", "working"],
      ["attention", "waiting"],
      ["offline", "sleeping"],
    ];
    for (const [status, expected] of cases) {
      const { container } = render(<AgentAvatar seed="vela" status={status} />);
      const face = container.querySelector("[data-avatar-face]");
      expect(face?.getAttribute("data-expression")).toBe(expected);
      expect(face?.getAttribute("data-expression-explicit")).toBeNull();
      cleanup();
    }
  });
});

describe("blink desynchronization", () => {
  it("gives a row of agents distinct irregular blink intervals and phases", () => {
    const seeds = Array.from({ length: 24 }, (_, i) => `agent-${i}`);
    const timings = seeds.map((s) => blinkTimingForSeed(s));
    const pairs = new Set(timings.map((t) => `${t.blinkDurMs}:${t.blinkDelayMs}`));
    const durations = new Set(timings.map((t) => t.blinkDurMs));
    const delays = new Set(timings.map((t) => t.blinkDelayMs));
    expect(pairs.size).toBe(seeds.length);
    expect(durations.size).toBeGreaterThanOrEqual(20);
    expect(delays.size).toBeGreaterThanOrEqual(20);
    for (const t of timings) {
      expect(t.blinkDurMs).toBeGreaterThanOrEqual(4100);
      expect(t.blinkDurMs).toBeLessThanOrEqual(8790);
      expect(t.blinkDelayMs).toBeLessThanOrEqual(0);
      expect(Math.abs(t.blinkDelayMs)).toBeLessThan(t.blinkDurMs);
    }

    const { container } = render(
      <div>
        {["Marlow", "Ledger", "Odette", "Pip", "Atlas", "Vela"].map((seed) => (
          <AgentAvatar key={seed} seed={seed} size="xl" />
        ))}
      </div>,
    );
    const faces = Array.from(container.querySelectorAll<HTMLElement>("[data-avatar-face]"));
    const styleSignatures = new Set(
      faces.map((el) => `${el.style.getPropertyValue("--blink-dur")}|${el.style.getPropertyValue("--blink-delay")}`),
    );
    expect(styleSignatures.size).toBe(faces.length);
  });
});

describe("reduced-motion stillness & GPU-only stylesheet invariants", () => {
  it("honors both prefers-reduced-motion and html[data-motion-mode='reduced']", () => {
    const css = readFileSync(resolve(__dirname, "expressions.css"), "utf8");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain('html[data-motion-mode="reduced"]');
    expect(css).toContain("animation: none !important;");
    expect(css).toContain("transition: none !important;");
    expect(css).toContain("transform: none !important;");
    /* strictly GPU-only animated properties: never filter/box-shadow/width/height/top/left */
    expect(css).not.toMatch(/^\s*(filter|box-shadow|width|height|top|left|margin|padding):/m);
  });

  it("parks gaze tracking variables at 0 when html[data-motion-mode='reduced'] is set", () => {
    let rafCallback: FrameRequestCallback | null = null;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafCallback = cb;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    document.documentElement.dataset.motionMode = "reduced";
    const el = document.createElement("span");
    el.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => {} }) as DOMRect;
    document.body.appendChild(el);
    const cleanupTrack = trackGaze(el);

    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 300 }));
    if (rafCallback) (rafCallback as FrameRequestCallback)(16);

    expect(el.style.getPropertyValue("--gx")).toBe("0.000");
    expect(el.style.getPropertyValue("--gy")).toBe("0.000");

    cleanupTrack();
    el.remove();
    vi.unstubAllGlobals();
  });
});
