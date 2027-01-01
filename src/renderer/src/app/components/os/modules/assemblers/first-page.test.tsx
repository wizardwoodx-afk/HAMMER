/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AssemblersView } from "./assemblers-view";

afterEach(cleanup);

describe("Assemblers with nothing drawn", () => {
  it("says it is a drawing, and will not draw a team for nothing", () => {
    render(<AssemblersView />);
    expect(screen.getByRole("heading", { level: 1, name: "Assemblers" })).toBeTruthy();
    expect(screen.getByText(/nothing runs from here/i)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Draw it" }).disabled).toBe(true);
  });
  it("opens the drawing when a ready one is chosen", () => {
    render(<AssemblersView />);
    fireEvent.click(screen.getByRole("button", { name: /A support team/ }));
    expect(screen.queryByText("Nothing drawn yet")).toBeNull();
    expect(screen.getByRole("button", { name: "New drawing" })).toBeTruthy();
  });
});
