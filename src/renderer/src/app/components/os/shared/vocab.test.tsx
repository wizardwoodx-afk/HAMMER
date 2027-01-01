import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FieldLabel, TextInput } from "./vocab";

afterEach(() => cleanup());

describe("shared vocabulary fields", () => {
  it("associates a field label with its input and keeps the hint", () => {
    render(
      createElement(
        "div",
        null,
        createElement(FieldLabel, {
          htmlFor: "agent-name",
          hint: "required",
          children: "Agent name",
        }),
        createElement(TextInput, { id: "agent-name" }),
      ),
    );
    expect(screen.getByLabelText(/Agent name/)).toBe(screen.getByRole("textbox"));
  });

  it("passes invalid and description hooks through to the input", () => {
    render(
      createElement(TextInput, {
        id: "agent-name",
        value: "bad value",
        onChange: () => undefined,
        "aria-invalid": true,
        "aria-describedby": "agent-name-error",
      }),
    );
    const input = screen.getByRole("textbox");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("agent-name-error");
    expect(input.className).toContain("aria-invalid:border-destructive");
    expect(input.className).toContain("focus-visible:ring-[3px]");
  });
});
