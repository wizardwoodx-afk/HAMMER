import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StatCard } from "./index";

/* A StatCard with a click is a control, not a decorated div: it must expose
   the button role, take a tab stop, and answer Enter and Space. Without a
   click it stays a plain readout with no control semantics. */

afterEach(() => cleanup());

describe("StatCard", () => {
  it("is a plain readout when nothing happens on click", () => {
    render(createElement(StatCard, { label: "Tokens", value: "1.2K" }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("exposes button semantics when clickable", () => {
    render(
      createElement(StatCard, { label: "Tokens", value: "1.2K", onClick: () => undefined }),
    );
    const card = screen.getByRole("button");
    expect(card.getAttribute("tabindex")).toBe("0");
  });

  it("answers Enter and Space like a real button", () => {
    const onClick = vi.fn();
    render(createElement(StatCard, { label: "Tokens", value: "1.2K", onClick }));
    const card = screen.getByRole("button");
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(card, { key: " " });
    expect(onClick).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(card, { key: "a" });
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
