import { describe, expect, it } from "vitest";
import type { AttachmentRef, PermissionMode } from "@shared/types";
import {
  enqueuePrompt,
  isQueueChord,
  mergeTakenPrompt,
  removePrompt,
  restorePrompt,
  takeFirstPrompt,
  takePrompt,
  type QueuedPrompt,
} from "./queued-prompts";

/* The queue is a plain list with named moves: append, withdraw, put back,
   take the head. The composer's dock and its auto-delivery both read these
   rules, so they are pinned here without rendering anything. */

function prompt(id: string, content = `prompt ${id}`): QueuedPrompt {
  return { id, content };
}

const file: AttachmentRef = {
  id: "att_1",
  name: "notes.md",
  path: "D:/work/notes.md",
  size: 12,
};

describe("enqueuePrompt", () => {
  it("appends in typed order", () => {
    const queue = enqueuePrompt(enqueuePrompt([], prompt("a")), prompt("b"));
    expect(queue.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("never queues an empty or whitespace draft", () => {
    expect(enqueuePrompt([], prompt("a", "   "))).toEqual([]);
    expect(enqueuePrompt([prompt("x")], prompt("a", "\n\t"))).toEqual([prompt("x")]);
  });
});

describe("removePrompt / takePrompt / takeFirstPrompt", () => {
  it("withdraws by id and keeps the rest in order", () => {
    const queue = [prompt("a"), prompt("b"), prompt("c")];
    expect(removePrompt(queue, "b").map((p) => p.id)).toEqual(["a", "c"]);
    expect(removePrompt(queue, "gone")).toEqual(queue);
  });

  it("takePrompt returns the prompt and the shortened queue", () => {
    const result = takePrompt([prompt("a"), prompt("b")], "a");
    expect(result?.prompt.id).toBe("a");
    expect(result?.queue.map((p) => p.id)).toEqual(["b"]);
    expect(takePrompt([prompt("a")], "gone")).toBeNull();
  });

  it("takeFirstPrompt hands over the oldest item", () => {
    const result = takeFirstPrompt([prompt("a"), prompt("b")]);
    expect(result?.prompt.id).toBe("a");
    expect(result?.queue.map((p) => p.id)).toEqual(["b"]);
    expect(takeFirstPrompt([])).toBeNull();
  });
});

describe("restorePrompt", () => {
  it("puts a failed send-now back at the head without duplicating it", () => {
    const queue = [prompt("b"), prompt("c")];
    expect(restorePrompt(queue, prompt("a")).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(restorePrompt(queue, prompt("b")).map((p) => p.id)).toEqual(["b", "c"]);
  });
});

describe("mergeTakenPrompt", () => {
  it("an empty draft takes the text outright", () => {
    expect(mergeTakenPrompt("", "  new task  ")).toBe("new task");
  });

  it("a live draft keeps its lines above the taken prompt", () => {
    expect(mergeTakenPrompt("my draft\n", "queued text")).toBe("my draft\n\nqueued text");
  });

  it("ignores an empty taken prompt", () => {
    expect(mergeTakenPrompt("draft", "   ")).toBe("draft");
  });
});

describe("isQueueChord", () => {
  const enter = (mods: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) => ({
    key: "Enter",
    ...mods,
  });

  it("queues on Ctrl/Cmd+Enter only while the agent is replying", () => {
    expect(isQueueChord(enter({ ctrlKey: true }), true)).toBe(true);
    expect(isQueueChord(enter({ metaKey: true }), true)).toBe(true);
    expect(isQueueChord(enter({ ctrlKey: true }), false)).toBe(false);
  });

  it("leaves plain Enter and Shift+Enter alone", () => {
    expect(isQueueChord(enter({}), true)).toBe(false);
    expect(isQueueChord(enter({ shiftKey: true, ctrlKey: true }), true)).toBe(false);
    expect(isQueueChord({ key: "Escape", ctrlKey: true }, true)).toBe(false);
  });
});

describe("permission law travels with the prompt", () => {
  it("keeps the queued item's mode and files intact", () => {
    const mode: PermissionMode = "plan";
    const queued: QueuedPrompt = {
      id: "q1",
      content: "read the diff",
      attachments: [file],
      permissionMode: mode,
    };
    const [held] = enqueuePrompt([], queued);
    expect(held).toEqual(queued);
  });
});
