import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

/* The home chunk is held behind a gate so the cold-boot state can be
   observed: the outlet must paint NOTHING for the first 160ms, then the page's
   own shape under a spoken label, and a warm module must paint at once. */
const gate = vi.hoisted(() => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
});

vi.mock("@/components/os/modules/home", async () => {
  await gate.promise;
  const Home = () => <div>HOME ARRIVED</div>;
  return { default: Home, HomeModule: Home };
});

import { ModuleOutlet } from "./module-outlet";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("module outlet boot hand-off", () => {
  it("waits 160ms, shows the page's shape under a spoken label, then the content; warm skips the wait", async () => {
    vi.useFakeTimers();
    const { container } = render(<ModuleOutlet />);

    /* first frame: no skeleton, no indicator - a fast load shows nothing */
    expect(container.querySelector("[role='status']")).toBeNull();
    expect(container.querySelector("[data-component='module-page-skeleton']")).toBeNull();
    expect(container.querySelector("[data-component='quiet-loader']")).toBeNull();

    advance(159);
    expect(container.querySelector("[role='status']")).toBeNull();

    advance(1);
    expect(screen.getByRole("status").textContent).toContain("Loading Home…");
    expect(container.querySelector(".si-skeleton")).toBeTruthy();

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });

    expect(screen.getByText("HOME ARRIVED")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    /* warm: the chunk is in the session cache, so the next mount is content
       on the first frame and the status never paints */
    cleanup();
    render(<ModuleOutlet />);
    expect(screen.getByText("HOME ARRIVED")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
