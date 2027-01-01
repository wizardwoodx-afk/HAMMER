import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SiMessage } from "./message";

afterEach(cleanup);

describe("SiMessage", () => {
  it("renders a transcript turn inside the selfimpulse-ui scope", () => {
    render(<SiMessage variant="user" sender="You">Plan my week.</SiMessage>);
    const message = screen.getByTestId("message");
    expect(message.closest(".si-ui-scope")).not.toBeNull();
    expect(message.getAttribute("data-variant")).toBe("user");
    expect(screen.getByText("Plan my week.")).toBeTruthy();
  });

  it("maps the app's assistant spelling onto the agent voice", () => {
    render(<SiMessage variant="assistant" sender="Atlas">On it.</SiMessage>);
    expect(screen.getByTestId("message").getAttribute("data-variant")).toBe("agent");
  });

  it("renders the system voice as a centered note", () => {
    render(<SiMessage variant="system">Context compacted</SiMessage>);
    expect(screen.getByTestId("message").getAttribute("data-variant")).toBe("system");
    expect(screen.getByText("Context compacted")).toBeTruthy();
  });

  it("carries the tool lifecycle into the tool column", () => {
    render(
      <SiMessage variant="tool" sender="search_files" status="error" duration="120ms">
        {"no such file"}
      </SiMessage>,
    );
    expect(screen.getByTestId("message").getAttribute("data-variant")).toBe("tool");
    expect(screen.getByText("search_files")).toBeTruthy();
    expect(screen.getByText(/120ms/)).toBeTruthy();
  });

  it("marks a streaming agent turn", () => {
    render(<SiMessage variant="agent" streaming>Still writing</SiMessage>);
    expect(screen.getByTestId("message").getAttribute("data-streaming")).toBe("true");
  });
});
