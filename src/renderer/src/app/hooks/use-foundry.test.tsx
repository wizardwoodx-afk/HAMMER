import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useInterval, useKeyboardShortcut } from "./use-foundry";

/* The shell passes inline arrow handlers to useKeyboardShortcut. Depending on
   the handler re-bound the global keydown listener on every render; the hook
   must keep one binding and still dispatch to the latest handler. */

function Probe({ label, onKey }: { label: string; onKey: () => void }) {
  useKeyboardShortcut("k", onKey);
  return <span>{label}</span>;
}

describe("useKeyboardShortcut", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("binds one global keydown listener across re-renders with inline handlers", () => {
    const add = vi.spyOn(window, "addEventListener");
    const keydownBinds = () =>
      add.mock.calls.filter(([type]) => type === "keydown").length;

    const { rerender } = render(<Probe label="a" onKey={() => {}} />);
    const afterMount = keydownBinds();
    expect(afterMount).toBe(1);
    rerender(<Probe label="b" onKey={() => {}} />);
    rerender(<Probe label="c" onKey={() => {}} />);
    expect(keydownBinds()).toBe(afterMount);
  });

  it("fires the handler from the latest render", () => {
    const seen: string[] = [];
    const { rerender } = render(
      <Probe label="a" onKey={() => seen.push("first")} />,
    );
    rerender(<Probe label="b" onKey={() => seen.push("second")} />);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
    expect(seen).toEqual(["second"]);
  });
});

function IntervalProbe({ onTick }: { onTick: () => void }) {
  useInterval(onTick, 1000);
  return null;
}

describe("useInterval", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps one timer across re-renders that pass inline callbacks", () => {
    vi.useFakeTimers();
    const start = vi.spyOn(globalThis, "setInterval");
    const { rerender } = render(<IntervalProbe onTick={() => {}} />);
    const afterMount = start.mock.calls.length;
    rerender(<IntervalProbe onTick={() => {}} />);
    rerender(<IntervalProbe onTick={() => {}} />);
    expect(start.mock.calls.length).toBe(afterMount);
  });
});
