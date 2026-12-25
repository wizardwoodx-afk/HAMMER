import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_AGENT } from "./local-agent";
import { SessionAgentPicker } from "./session-agent-picker";

/* The composer's agent key wears the agent's Blobatar face on the trigger and
   in the roster - never an initials chip. */

const VELA = {
  ...LOCAL_AGENT,
  id: "mate-vela",
  slug: "vela",
  name: "Vela",
  title: "Researcher",
  isPrimary: false,
  accentIndex: 1,
};

const ATLAS = {
  ...LOCAL_AGENT,
  id: "mate-atlas",
  slug: "atlas",
  name: "Atlas",
  title: "Engineer",
  isPrimary: false,
  accentIndex: 3,
};

afterEach(cleanup);

describe("SessionAgentPicker", () => {
  it("draws the selected agent's face on the trigger, not its initial", () => {
    render(
      <SessionAgentPicker agents={[VELA, ATLAS]} selectedId="mate-vela" onSelect={() => {}} />,
    );
    const trigger = screen.getByRole("button", { name: /Switch agent/ });
    expect(trigger.querySelector("[data-agent-avatar]")).toBeTruthy();
    expect(trigger.querySelector("[data-avatar-face]")).toBeTruthy();
    expect(trigger.textContent).toContain("Vela");
  });

  it("lists the roster with faces and reports the pick", async () => {
    const onSelect = vi.fn();
    render(
      <SessionAgentPicker agents={[VELA, ATLAS]} selectedId="mate-vela" onSelect={onSelect} />,
    );
    const trigger = screen.getByRole("button", { name: /Switch agent/ });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
    const atlas = await screen.findByRole("menuitem", { name: /Atlas/ });
    expect(atlas.querySelector("[data-agent-avatar]")).toBeTruthy();
    fireEvent.click(atlas);
    expect(onSelect).toHaveBeenCalledWith("mate-atlas");
  });

  it("renders nothing with an empty roster", () => {
    const { container } = render(
      <SessionAgentPicker agents={[]} selectedId={null} onSelect={() => {}} />,
    );
    expect(container.innerHTML).toBe("");
  });
});
