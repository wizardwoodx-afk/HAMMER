import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import type { BootData } from "@/lib/stores/os-boot-store";
import { NewAgentPage } from "./new-agent-page";

let previousData: BootData;

beforeEach(() => {
  previousData = useOsBoot.getState().data;
  useOsBoot.setState({
    data: { ...previousData, models: [], providers: [], defaultModel: null, defaultProviderId: null },
  });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  useOsBoot.setState({ data: previousData });
});

function renderPage() {
  const onCancel = vi.fn();
  const onCreated = vi.fn();
  render(<NewAgentPage onCancel={onCancel} onCreated={onCreated} />);
  return { onCancel, onCreated };
}

describe("NewAgentPage sheet anatomy", () => {
  it("keeps the preview live: the name repaints it letter by letter", () => {
    renderPage();
    const face = (): string => {
      const preview = screen.getByRole("img", { name: /^Avatar preview for / });
      return (preview.querySelector("[data-avatar-face]") as HTMLElement).innerHTML;
    };
    const before = face();

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    const atlas = face();
    expect(atlas).not.toBe(before);

    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlasa" } });
    expect(face()).not.toBe(atlas);
  });

  it("selects the whole name on focus", () => {
    renderPage();
    const name = screen.getByLabelText(/^Name/) as HTMLInputElement;
    fireEvent.change(name, { target: { value: "Atlas" } });
    fireEvent.focus(name);
    expect(name.selectionStart).toBe(0);
    expect(name.selectionEnd).toBe(5);
  });

  it("shows the fade-glow dot and Creating while the one create call runs", async () => {
    const create = vi.fn(() => new Promise(() => undefined));
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      engines: { checkModel: vi.fn(async () => ({ ok: true, dataLeavesDevice: false })) },
      teammate: { create },
    };
    renderPage();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Atlas" } });
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Create agent" }));

    await waitFor(() => expect(screen.getByText("Creating")).toBeTruthy());
    expect(document.querySelector(".agent-presence-glow")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create agent" })).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
  });
});
