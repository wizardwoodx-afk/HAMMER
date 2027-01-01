/** @vitest-environment happy-dom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageTitle, usePageSaysItsName } from "./page-title";

let see: (on: boolean) => void = () => {};
beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", class {
    constructor(tell: (seen: { isIntersecting: boolean }[]) => void) {
      see = (on) => tell([{ isIntersecting: on }]);
    }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const Bar = () => <p data-testid="bar">{usePageSaysItsName() ? "" : "Inbox"}</p>;
const bar = () => screen.getByTestId("bar").textContent;

describe("the name of a page is said once", () => {
  it("leaves the bar while the heading is on screen and returns when it scrolls away", () => {
    render(<><Bar /><PageTitle>Inbox</PageTitle></>);
    expect(bar()).toBe("Inbox");
    act(() => see(true));
    expect(bar()).toBe("");
    act(() => see(false));
    expect(bar()).toBe("Inbox");
  });
  it("gives the name back when the page goes away", () => {
    const view = render(<><Bar /><PageTitle>Inbox</PageTitle></>);
    act(() => see(true));
    view.rerender(<><Bar /></>);
    expect(bar()).toBe("Inbox");
  });
});
