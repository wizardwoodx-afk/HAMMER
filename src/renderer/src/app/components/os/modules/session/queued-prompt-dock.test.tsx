import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueuedPromptDock } from "./queued-prompt-dock";
import type { QueuedPrompt } from "./queued-prompts";

/* The dock is the queued prompt's whole visible life: numbered, oldest first,
   with a spoken verb for send-now, edit and delete on every row. */

afterEach(cleanup);

const ITEMS: QueuedPrompt[] = [
  { id: "q1", content: "summarize the failing test" },
  {
    id: "q2",
    content: "then fix it",
    attachments: [{ id: "a1", name: "log.txt", path: "D:/log.txt", size: 9 }],
  },
];

function renderDock() {
  const onSendNow = vi.fn();
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  render(
    <QueuedPromptDock
      items={ITEMS}
      onSendNow={onSendNow}
      onEdit={onEdit}
      onDelete={onDelete}
    />,
  );
  return { onSendNow, onEdit, onDelete };
}

describe("queued prompt dock", () => {
  it("is a named region listing the prompts oldest first with their files", () => {
    renderDock();
    const region = screen.getByRole("region", { name: "Queued prompts" });
    expect(region.textContent).toContain("2 queued");
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("summarize the failing test");
    expect(rows[1]!.textContent).toContain("+1 file");
  });

  it("routes each row's verbs with the row's id, asking before a delete", async () => {
    const { onSendNow, onEdit, onDelete } = renderDock();
    fireEvent.click(screen.getByRole("button", { name: /Send queued prompt now: summarize/ }));
    fireEvent.click(screen.getByRole("button", { name: /Edit queued prompt: then fix it/ }));
    fireEvent.click(screen.getByRole("button", { name: /Delete queued prompt: summarize/ }));
    expect(onSendNow).toHaveBeenCalledWith("q1");
    expect(onEdit).toHaveBeenCalledWith("q2");
    expect(onDelete).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("summarize the failing test");
    fireEvent.click(screen.getByRole("button", { name: "Delete prompt" }));
    expect(onDelete).toHaveBeenCalledWith("q1");
  });

  it("is fully keyboard reachable: Tab to a row verb and Enter acts", async () => {
    const user = userEvent.setup();
    const { onSendNow, onEdit } = renderDock();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Send queued prompt now: summarize/ }),
    );
    await user.keyboard("{Enter}");
    expect(onSendNow).toHaveBeenCalledWith("q1");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onEdit).toHaveBeenCalledWith("q1");
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Delete queued prompt: summarize/ }),
    );
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toBeTruthy();
  });

  it("renders nothing when the queue is empty", () => {
    render(
      <QueuedPromptDock items={[]} onSendNow={() => undefined} onEdit={() => undefined} onDelete={() => undefined} />,
    );
    expect(screen.queryByRole("region", { name: "Queued prompts" })).toBeNull();
  });

  it("says whether the held prompts will deliver on their own", () => {
    const { rerender } = render(
      <QueuedPromptDock items={ITEMS} onSendNow={() => undefined} onEdit={() => undefined} onDelete={() => undefined} busy />,
    );
    expect(screen.getByText(/sends when this turn finishes/)).toBeTruthy();
    rerender(
      <QueuedPromptDock items={ITEMS} onSendNow={() => undefined} onEdit={() => undefined} onDelete={() => undefined} busy={false} />,
    );
    expect(screen.queryByText(/sends when this turn finishes/)).toBeNull();
    expect(screen.getByText(/waiting for you/)).toBeTruthy();
  });
});
