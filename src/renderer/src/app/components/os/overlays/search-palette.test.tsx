import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useSelfImpulse } from "../../../lib/stores/os-store";
import { useWindowStore } from "../../../lib/stores/window-store";
import { SearchPalette } from "./search-palette";

/* The panes action describes the mode the operator is actually in. It is
   built in a memo, and the mode used to be read once with getState():
   toggling the panes floor while the palette stayed mounted left the row
   claiming the old state. It must follow the store. */

describe("search palette panes action", () => {
  beforeEach(() => {
    useSelfImpulse.setState({ searchOpen: true });
    useWindowStore.setState({ windowsMode: false });
  });

  afterEach(() => cleanup());

  it("offers to enter the panes floor when it is closed", () => {
    render(createElement(SearchPalette));
    expect(screen.getByText("Enter workspace panes")).toBeTruthy();
  });

  it("follows the mode when the panes floor opens while mounted", () => {
    render(createElement(SearchPalette));
    expect(screen.getByText("Enter workspace panes")).toBeTruthy();
    act(() => useWindowStore.getState().setWindowsMode(true));
    expect(screen.getByText("Leave workspace panes")).toBeTruthy();
  });
});
