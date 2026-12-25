import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "@/lib/orbit-toast";
import { useOrbitStore } from "@/lib/orbit-store";
import { Toaster } from "@/components/ui/sonner";

/* Orbit placement: ONE morphing pill at the ranged top-center of the
   window, on the highest layer, a small quiet pill at rest. The newest note
   fronts it; older notes queue behind. Escape (focus inside) dismisses the
   front note; Alt+T focuses its close key. The host mounts once at the app
   root; nothing else floats a second stack. */

afterEach(() => {
  act(() => useOrbitStore.getState().clear());
  cleanup();
});

beforeEach(() => {
  useOrbitStore.getState().clear();
});

function host(): HTMLElement | null {
  return document.querySelector("[data-orbit-host]");
}

async function renderWithOneNote(): Promise<void> {
  render(<Toaster />);
  act(() => {
    toast.success("Placement probe", { description: "orbit checking in" });
  });
  await waitFor(() => expect(screen.getByText("Placement probe")).toBeTruthy());
}

describe("orbit placement", () => {
  it("rests as a small quiet pill, then fronts the newest note at the top center", async () => {
    render(<Toaster />);
    expect(host()?.getAttribute("data-state")).toBe("idle");
    expect(document.querySelector(".si-orbit-rest")).toBeTruthy();
    act(() => {
      toast.success("Placement probe", { description: "orbit checking in" });
    });
    await waitFor(() => expect(screen.getByText("orbit checking in")).toBeTruthy());
    expect(host()?.getAttribute("data-state")).toBe("note");
  });

  it("sits on the highest layer, clear of the composer dock", () => {
    const css = readFileSync(resolve(__dirname, "orbit.css"), "utf8");
    expect(css).toMatch(/z-index:\s*2147483000/);
    expect(css).toContain("top: max(10px");
    expect(css).toContain("translateX(-50%)");
    /* a note never renders at the bottom of the window */
    expect(css).not.toMatch(/bottom:\s*max\(/);
  });

  it("announces the front note through one polite live region", async () => {
    await renderWithOneNote();
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toContain("Placement probe");
  });

  it("fronts the newest note and keeps older ones queued behind it", async () => {
    render(<Toaster />);
    act(() => {
      toast.message("First");
      toast.message("Second");
    });
    await waitFor(() => expect(screen.getByText("Second")).toBeTruthy());
    expect(useOrbitStore.getState().notes.map((n) => n.title)).toEqual(["Second", "First"]);
    act(() => toast.dismiss());
    await waitFor(() => expect(host()?.getAttribute("data-state")).toBe("idle"));
  });

  it("dismisses the front note on Escape while focus is inside the island", async () => {
    await renderWithOneNote();
    const pill = document.querySelector(".si-orbit-pill") as HTMLElement;
    pill.focus();
    act(() => {
      fireEvent.keyDown(pill, { key: "Escape" });
    });
    await waitFor(() => expect(screen.queryByText("Placement probe")).toBeNull());
  });

  it("leaves Escape alone when focus is outside the island", async () => {
    await renderWithOneNote();
    act(() => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect(screen.getByText("Placement probe")).toBeTruthy();
  });

  it("documents the keyboard contract it implements", () => {
    const source = readFileSync(resolve(__dirname, "../../ui/sonner.tsx"), "utf8");
    expect(source).toContain("Alt+T");
    expect(source).toContain("toast.dismiss()");
    expect(source).toContain("Escape");
    const hostSource = readFileSync(resolve(__dirname, "orbit.tsx"), "utf8");
    expect(hostSource).toContain("data-orbit-close");
  });

  it("carries a real close button per note", async () => {
    await renderWithOneNote();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    await waitFor(() => expect(screen.queryByText("Placement probe")).toBeNull());
  });
});
