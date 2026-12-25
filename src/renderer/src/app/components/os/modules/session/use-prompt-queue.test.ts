import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { usePromptQueue } from "./use-prompt-queue";
import type { QueuedPrompt } from "./queued-prompts";

/* The controller's contract: prompts hold while a turn runs, exactly one is
   delivered per settled turn, and an interrupt delivers none (its prompt was
   taken back into the field instead). */

afterEach(cleanup);

/** run one hook call inside act and keep its typed result */
function actResult<T>(run: () => T): T {
  let value!: T;
  act(() => {
    value = run();
  });
  return value;
}

function harness(initialStreaming = true) {
  const delivered: QueuedPrompt[] = [];
  const onDeliver = vi.fn((prompt: QueuedPrompt) => delivered.push(prompt));
  const view = renderHook(
    ({ isStreaming }: { isStreaming: boolean }) =>
      usePromptQueue({ isStreaming, onDeliver }),
    { initialProps: { isStreaming: initialStreaming } },
  );
  return { ...view, onDeliver, delivered };
}

describe("usePromptQueue delivery", () => {
  it("holds prompts while streaming and delivers the head once the turn settles", () => {
    const h = harness(true);
    h.result.current.enqueue("first");
    h.result.current.enqueue("second");
    expect(h.onDeliver).not.toHaveBeenCalled();

    h.rerender({ isStreaming: false });
    expect(h.onDeliver).toHaveBeenCalledTimes(1);
    expect(h.onDeliver.mock.calls[0]![0].content).toBe("first");
    expect(h.result.current.items.map((p) => p.content)).toEqual(["second"]);

    /* the next turn settles: the second prompt goes out */
    h.rerender({ isStreaming: true });
    h.rerender({ isStreaming: false });
    expect(h.onDeliver).toHaveBeenCalledTimes(2);
    expect(h.onDeliver.mock.calls[1]![0].content).toBe("second");
    expect(h.result.current.items).toEqual([]);
  });

  it("delivers nothing after an interrupt (the take-back owns that prompt)", () => {
    const h = harness(true);
    h.result.current.enqueue("first");
    h.result.current.enqueue("second");
    h.result.current.markInterrupted();

    h.rerender({ isStreaming: false });
    expect(h.onDeliver).not.toHaveBeenCalled();
    expect(h.result.current.items.map((p) => p.content)).toEqual(["first", "second"]);

    /* the flag is one-shot: the next natural settle delivers again */
    h.rerender({ isStreaming: true });
    h.rerender({ isStreaming: false });
    expect(h.onDeliver).toHaveBeenCalledTimes(1);
    expect(h.onDeliver.mock.calls[0]![0].content).toBe("first");
  });

  it("never delivers from an idle mount", () => {
    const h = harness(false);
    h.result.current.enqueue("first");
    h.rerender({ isStreaming: false });
    expect(h.onDeliver).not.toHaveBeenCalled();
    expect(h.result.current.items).toHaveLength(1);
  });
});

describe("usePromptQueue moves", () => {
  it("takes, restores at the head, and removes by id", () => {
    const h = harness(true);
    act(() => {
      h.result.current.enqueue("a");
      h.result.current.enqueue("b");
      h.result.current.enqueue("c");
    });

    const taken = actResult(() => h.result.current.take(h.result.current.items[2]!.id));
    expect(taken?.content).toBe("c");
    expect(h.result.current.items.map((p) => p.content)).toEqual(["a", "b"]);

    act(() => h.result.current.restore(taken!));
    expect(h.result.current.items.map((p) => p.content)).toEqual(["c", "a", "b"]);

    act(() => h.result.current.remove(h.result.current.items[1]!.id));
    expect(h.result.current.items.map((p) => p.content)).toEqual(["c", "b"]);
  });

  it("takeFirst hands back the oldest prompt", () => {
    const h = harness(true);
    act(() => {
      h.result.current.enqueue("a");
      h.result.current.enqueue("b");
    });
    const first = actResult(() => h.result.current.takeFirst());
    expect(first?.content).toBe("a");
    expect(h.result.current.items.map((p) => p.content)).toEqual(["b"]);
    expect(h.result.current.take("gone")).toBeNull();
  });

  it("carries attachments and the permission law with the prompt", () => {
    const h = harness(true);
    const files = [{ id: "a1", name: "x.md", path: "D:/x.md", size: 1 }];
    act(() => {
      h.result.current.enqueue("with files", files, "plan");
    });
    const [held] = h.result.current.items;
    expect(held?.attachments).toEqual(files);
    expect(held?.permissionMode).toBe("plan");
  });

  it("ignores an empty draft", () => {
    const h = harness(true);
    const held = actResult(() => h.result.current.enqueue("   "));
    expect(held).toBeNull();
    expect(h.result.current.items).toEqual([]);
  });
});
