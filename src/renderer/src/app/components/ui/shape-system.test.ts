import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* Shape-token law (WS2): the app stops being a pile of capsules. Controls
   wear the 11px signature (--shape-control), surfaces the deep squircle
   radius (--shape-surface), chips 10px. Capsules survive only as tiny
   status pills, dots and avatars — and the switch (track + knob), by
   design. The CTA chamfer rides a fill layer so clip-path never touches
   the focus ring; the user bubble keeps one tight tail corner. */
describe("shape system tokens and their consumers", () => {
  const css = readFileSync(resolve(__dirname, "../../globals.css"), "utf8");
  const ui = (f: string) =>
    readFileSync(resolve(__dirname, f), "utf8");

  it("defines the --shape-* token family without touching the radius scale", () => {
    for (const token of [
      "--shape-surface",
      "--shape-control",
      "--shape-chip",
      "--shape-bubble",
      "--shape-chamfer",
    ]) {
      expect(css).toContain(`${token}:`);
    }
    // the pre-existing radius token names stay frozen
    for (const token of ["--radius-sm", "--radius-md", "--radius-lg", "--radius-xl"]) {
      expect(css).toMatch(new RegExp(`${token}:`));
    }
    expect(css).toContain(".shape-chamfer");
    expect(css).toContain(".shape-bubble");
  });

  it("buttons wear the control radius — no capsule buttons", () => {
    const button = ui("button.tsx");
    expect(button).toContain("rounded-[var(--shape-control)]");
    expect(button).not.toMatch(/rounded-full/);
  });

  it("the switch keeps its capsule track and knob", () => {
    const sw = ui("switch.tsx");
    expect(sw.match(/rounded-full/g)?.length).toBe(2);
  });

  it("surfaces map to the surface radius, controls to the control radius", () => {
    expect(ui("dialog.tsx")).toContain("rounded-[var(--shape-surface)]");
    expect(ui("popover.tsx")).toContain("rounded-[var(--shape-surface)]");
    expect(ui("dropdown-menu.tsx")).toContain("rounded-[var(--shape-surface)]");
    expect(ui("input.tsx")).toContain("rounded-[var(--shape-control)]");
    expect(ui("textarea.tsx")).toContain("rounded-[var(--shape-control)]");
    expect(ui("tooltip.tsx")).toContain("rounded-[var(--shape-chip)]");
  });

  it("the user chat bubble keeps one tight tail corner", () => {
    const rows = readFileSync(
      resolve(__dirname, "../os/modules/session/turn-rows.tsx"),
      "utf8",
    );
    expect(rows).toContain("shape-bubble");
  });

  it("send CTAs paint a clean rounded fill — no chamfer clip, focus ring untouched", () => {
    // The chamfered-corner fill was retired on composer send buttons (owner
    // direction: the cut corner read as a half-missing button). The fill
    // layer itself stays a sibling so the focus ring remains untouched.
    for (const file of [
      "../os/modules/home/composer.tsx",
      "../os/modules/session/session-composer.tsx",
    ]) {
      const src = ui(file);
      const send = src.slice(src.indexOf('className="si-send'));
      expect(send).not.toContain("shape-chamfer");
      expect(send.slice(0, 160)).toContain("focus-visible:ring-[3px]");
    }
  });
});
