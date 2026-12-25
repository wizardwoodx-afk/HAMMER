import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ONE_CELL_SEQUENCES, restingFrame } from "./one-cell-motion";
import { OneCellLoader } from "./one-cell-loader";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.motionMode;
});

describe("OneCellLoader", () => {
  it("announces through the stage and keeps the cell decorative", () => {
    render(<OneCellLoader label="Saving" showLabel />);
    const status = screen.getByRole("status", { name: "Saving" });
    expect(status).toBeTruthy();
    expect(screen.getByText("Saving")).toBeTruthy();
    expect(status.querySelector("[aria-hidden='true']")).toBeTruthy();
  });

  it("rests on the most visible frame under reduced motion", () => {
    document.documentElement.dataset.motionMode = "reduced";
    render(<OneCellLoader sequence="kindle" />);
    const status = screen.getByRole("status", { name: "one cell" });
    const cell = status.querySelector<HTMLElement>("[aria-hidden='true'] > span");
    expect(cell).toBeTruthy();
    expect(cell!.style.opacity).toBe(String(restingFrame(ONE_CELL_SEQUENCES.kindle).alpha));
  });
});
