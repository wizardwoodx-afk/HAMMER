import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SiScope } from "./scope";

afterEach(cleanup);

describe("SiScope", () => {
  it("renders its children inside an .si-ui-scope container", () => {
    render(
      <SiScope>
        <span data-testid="child">surface</span>
      </SiScope>,
    );
    const child = screen.getByTestId("child");
    expect(child.closest(".si-ui-scope")).not.toBeNull();
  });

  it("defaults to display: contents so inline atoms keep their layout", () => {
    render(<SiScope>x</SiScope>);
    const scope = document.querySelector("[data-si-ui-scope]") as HTMLElement;
    expect(scope.className).toContain("contents");
  });

  it("lets a caller replace the display utility for block-level families", () => {
    render(<SiScope className="block mt-2">x</SiScope>);
    const scope = document.querySelector("[data-si-ui-scope]") as HTMLElement;
    expect(scope.className).toContain("block");
    expect(scope.className).not.toContain("contents");
    expect(scope.className).toContain("mt-2");
  });
});
