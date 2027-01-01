/**
 * SelfImpulse OS — tools/home/moments
 *
 * off_record_chat — the seed row's name for the off-record switch (the task
 * list calls it moment_off_record_chat; the curated policy seed says
 * `off_record_chat`, so the ToolDef carries THAT name verbatim). Flipping a
 * conversation to off-record writes exactly ONE row: the Conversation's
 * mode. Nothing else — no messages, no moments, no memories, no audit
 * content: off-record chats write NOTHING, and the summary says so.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zId } from "@/main/os/schemas/zod";
import type { Conversation } from "@/main/os/schemas/shared";
import type { ToolDef } from "@/main/os/tools/types";
import { guarded, latestOf, nowIso, previewOf } from "./support";
import { conversationsOf } from "./support";

/** Input accepted by off_record_chat. */
const offRecordInput = z
  .object({
    conversationId: zId.optional(),
    /** true (default) enters off-record; false returns to the record. */
    on: z.boolean().optional(),
    title: z.string().min(1).max(300).optional(),
  })
  .passthrough();

/** Args type for off_record_chat. */
export type OffRecordArgs = z.infer<typeof offRecordInput>;

/**
 * off_record_chat — switch this conversation to (or from) off-record. The
 * run persists ONLY the conversation row's mode: no memory proposals, no
 * journal rows, no message copies — the memory rules see the mode and write
 * nothing for the rest of the conversation.
 */
export const offRecordChat: ToolDef<OffRecordArgs> = {
  name: "off_record_chat",
  title: "Go off the record",
  description:
    "Switch this conversation to off-record — nothing from it is saved or remembered. Say the word again " +
    "to return to the record.",
  space: "home",
  level: "free",
  reversible: true,
  input: offRecordInput,
  preview(args) {
    const on = args.on ?? true;
    return previewOf(
      on ? "Go off the record (this conversation saves nothing)" : "Return this conversation to the record",
      { dataDestination: "nowhere — off the record" },
    );
  },
  async run(args, tctx) {
    return guarded(async () => {
      const on = args.on ?? true;
      const table = conversationsOf(tctx.store);
      let conversation = args.conversationId
        ? await table.get(args.conversationId)
        : await latestOf(table);

      if (conversation === null) {
        const created: Conversation = {
          id: newId.conversationId(),
          userId: tctx.ctx.userId,
          space: "home",
          title: args.title ?? "Off the record",
          mode: on ? "off_record" : "chat",
          createdAt: nowIso(),
          updatedAt: nowIso(),
          lastMessagePreview: null,
        };
        await table.put(created);
        conversation = created;
      } else if (conversation.mode !== (on ? "off_record" : "chat")) {
        const updated = await table.update(conversation.id, (row) => ({
          ...row,
          mode: on ? "off_record" : "chat",
          updatedAt: nowIso(),
        }));
        conversation = updated ?? { ...conversation, mode: on ? "off_record" : "chat" };
      }

      return {
        ok: true,
        summary: on
          ? "Off the record from here — nothing in this conversation is saved or remembered."
          : "Back on the record.",
        data: {
          conversationId: conversation.id,
          mode: conversation.mode,
          on,
          writesNothing: on,
        },
      };
    });
  },
};

/** All moment-domain tools (see tools/home/index.ts for the barrel). */
export const MOMENT_TOOLS: readonly ToolDef[] = [offRecordChat];
