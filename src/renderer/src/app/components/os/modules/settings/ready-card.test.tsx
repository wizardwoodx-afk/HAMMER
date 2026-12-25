import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OwnModelSection, ReadyCard } from "./ready-card";

afterEach(cleanup);

describe("ready state", () => {
  it("announces the working path first, with its detail", () => {
    render(
      <ReadyCard detail="Built-in service · a model">
        The built-in model works right now.
      </ReadyCard>,
    );
    expect(screen.getByRole("heading", { name: "Ready to go" })).toBeTruthy();
    expect(screen.getByText("The built-in model works right now.")).toBeTruthy();
    expect(screen.getByText("Built-in service · a model")).toBeTruthy();
  });

  it("keeps the own-model section collapsed by default and one click away", () => {
    render(
      <OwnModelSection id="own-models" label="Use your own model" defaultOpen={false}>
        <p>the provider form</p>
      </OwnModelSection>,
    );
    const trigger = screen.getByRole("button", { name: "Use your own model" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("own-models")?.hidden).toBe(true);
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("own-models")?.hidden).toBe(false);
    expect(screen.getByText("the provider form")).toBeTruthy();
  });

  it("follows the loaded truth until the owner chooses, then keeps their choice", () => {
    const { rerender } = render(
      <OwnModelSection id="own-models" label="Use your own model" defaultOpen>
        <p>form</p>
      </OwnModelSection>,
    );
    expect(document.getElementById("own-models")?.hidden).toBe(false);
    /* settings load and say the built-in path is ready: collapse */
    rerender(
      <OwnModelSection id="own-models" label="Use your own model" defaultOpen={false}>
        <p>form</p>
      </OwnModelSection>,
    );
    expect(document.getElementById("own-models")?.hidden).toBe(true);
    /* an explicit choice wins over later defaults */
    fireEvent.click(screen.getByRole("button", { name: "Use your own model" }));
    rerender(
      <OwnModelSection id="own-models" label="Use your own model" defaultOpen={false}>
        <p>form</p>
      </OwnModelSection>,
    );
    expect(document.getElementById("own-models")?.hidden).toBe(false);
  });
});
