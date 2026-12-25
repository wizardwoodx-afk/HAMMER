import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useAttachmentStaging } from "./use-attachment-staging";

type WindowWithBridge = { selfimpulse?: unknown };

function installBridge(bridge: Record<string, unknown>): void {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
});

describe("useAttachmentStaging error honesty", () => {
  it("reports a dropped file the bridge refused instead of dropping it silently", async () => {
    installBridge({
      attachDroppedFiles: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    const { result } = renderHook(() => useAttachmentStaging());

    await act(async () => {
      await result.current.stageFiles([new File(["x"], "report.pdf", { type: "application/pdf" })]);
    });

    expect(result.current.attachments).toHaveLength(0);
    expect(result.current.error).toBe("Could not attach report.pdf: disk full");

    act(() => result.current.dismissError());
    expect(result.current.error).toBeNull();
  });

  it("reports a failed native picker instead of returning nothing", async () => {
    installBridge({
      pickFiles: vi.fn(async () => {
        throw new Error("picker offline");
      }),
    });
    const { result } = renderHook(() => useAttachmentStaging());

    await act(async () => {
      await result.current.pickFiles();
    });

    expect(result.current.attachments).toHaveLength(0);
    expect(result.current.error).toContain("picker offline");
  });

  it("keeps a clipboard image stageable when the drop path rejects for it", async () => {
    const attachPastedImage = vi.fn(async () => ({
      id: "img-1",
      name: "shot.png",
      path: "C:/tmp/shot.png",
      mimeType: "image/png",
    }));
    installBridge({
      attachDroppedFiles: vi.fn(async () => {
        throw new Error("no path for clipboard bytes");
      }),
      attachPastedImage,
    });
    const { result } = renderHook(() => useAttachmentStaging("task-1"));

    await act(async () => {
      await result.current.stageFiles([new File(["png"], "shot.png", { type: "image/png" })]);
    });

    expect(attachPastedImage).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "task-1", mimeType: "image/png" }),
    );
    expect(result.current.attachments.map((file) => file.id)).toEqual(["img-1"]);
    /* the file did stage, so the failed drop attempt is not reported as a loss */
    expect(result.current.error).toBeNull();
  });

  it("keeps the files that did stage and reports the ones that did not", async () => {
    installBridge({
      attachDroppedFiles: vi.fn(async (files: File[]) => {
        if (files[0]?.name === "bad.pdf") throw new Error("permission denied");
        return [{ id: "ok-1", name: files[0]?.name ?? "ok", path: "C:/tmp/ok.txt" }];
      }),
    });
    const { result } = renderHook(() => useAttachmentStaging());

    await act(async () => {
      await result.current.stageFiles([
        new File(["x"], "bad.pdf", { type: "application/pdf" }),
        new File(["y"], "good.txt", { type: "text/plain" }),
      ]);
    });

    expect(result.current.attachments.map((file) => file.id)).toEqual(["ok-1"]);
    expect(result.current.error).toBe("Could not attach bad.pdf: permission denied");
  });
});
