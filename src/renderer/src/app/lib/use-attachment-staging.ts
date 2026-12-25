"use client";

/* ============================================================================
   ATTACHMENT STAGING
   ----------------------------------------------------------------------------
   The composers used to stage {name,size,type} metadata only, so a staged file
   never reached the agent: SendMessageInput.attachments wants AttachmentRef,
   which points at a real file on disk. The bridge already knows how to write
   one (attachDroppedFiles for files with a path, attachPastedImage for
   clipboard bytes), so staging goes through it and the chips show exactly
   what will travel.
   ========================================================================= */

import { useCallback, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type { AttachmentRef } from "@shared/types";

type Bridge = NonNullable<typeof window.selfimpulse>;

function bridge(): Bridge | undefined {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

/** base64 without blowing the argument limit on a large image */
function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface AttachmentStaging {
  attachments: AttachmentRef[];
  /** Why the last staging attempt added nothing, until dismissed or retried.
      A failed attach is never silently dropped. */
  error: string | null;
  /** stage dropped or pasted files; a file that cannot be staged is reported */
  stageFiles: (files: File[]) => Promise<void>;
  /** the native picker, writing straight into the attachment folder */
  pickFiles: () => Promise<void>;
  removeAttachment: (id: string) => void;
  dismissError: () => void;
  clear: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "the attachment could not be written";
}

export function useAttachmentStaging(taskId?: string): AttachmentStaging {
  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [error, setError] = useState<string | null>(null);

  /** One failed stage becomes a visible message, not a missing chip. */
  const report = useCallback((message: string) => {
    setError(message);
    toast.error("Attachments not added", { description: message });
  }, []);

  const stageFiles = useCallback(
    async (files: File[]) => {
      const api = bridge();
      if (!api || files.length === 0) return;
      setError(null);
      const refs: AttachmentRef[] = [];
      const failures: { name: string; reason: string }[] = [];
      for (const file of files) {
        const name = file.name || file.type || "attachment";
        let failure: unknown;
        /* a dropped file has a real path; a clipboard image does not, and the
           drop path returns nothing for it, so its bytes are written instead */
        let dropped: AttachmentRef | undefined;
        if (typeof api.attachDroppedFiles === "function") {
          try {
            [dropped] = await api.attachDroppedFiles([file]);
          } catch (error) {
            failure = error;
          }
        }
        if (dropped) {
          refs.push(dropped);
          continue;
        }
        if (file.type.startsWith("image/") && typeof api.attachPastedImage === "function") {
          try {
            const ref = await api.attachPastedImage({
              taskId,
              mimeType: file.type || "image/png",
              data: toBase64(new Uint8Array(await file.arrayBuffer())),
            });
            refs.push(ref);
            continue;
          } catch (error) {
            failure ??= error;
          }
        }
        /* only a real rejection is a failure: a file the bridge simply does
           not handle (no path, not an image) keeps its old silent skip */
        if (failure !== undefined) failures.push({ name, reason: messageOf(failure) });
      }
      if (refs.length > 0) setAttachments((prev) => [...prev, ...refs]);
      if (failures.length > 0) {
        const message =
          failures.length === 1
            ? `Could not attach ${failures[0].name}: ${failures[0].reason}`
            : `Could not attach ${failures.length} files (${failures.map((f) => f.name).join(", ")}): ${failures[0].reason}`;
        report(message);
      }
    },
    [report, taskId],
  );

  const pickFiles = useCallback(async () => {
    const api = bridge();
    if (typeof api?.pickFiles !== "function") return;
    setError(null);
    try {
      const refs = await api.pickFiles();
      if (refs.length > 0) setAttachments((prev) => [...prev, ...refs]);
    } catch (pickError) {
      report(`Could not add the picked files: ${messageOf(pickError)}`);
    }
  }, [report]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((file) => file.id !== id));
  }, []);

  const dismissError = useCallback(() => setError(null), []);

  const clear = useCallback(() => {
    setAttachments([]);
    setError(null);
  }, []);

  return { attachments, error, stageFiles, pickFiles, removeAttachment, dismissError, clear };
}
