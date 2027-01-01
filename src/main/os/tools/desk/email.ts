/**
 * SelfImpulse OS — tools/desk/email
 *
 * The email cluster — `emails` table (EmailThread rows). The product law
 * here: the agent DRAFTS and TRIAGES, the USER sends. `email_draft` seals a
 * reply into `triage.draftReplyEnc` (or opens a new thread with a draft) and
 * never appends a sent message; `email_triage_scan` counts threads by
 * category and lists what needs a reply; `email_followup_track` flags a
 * thread for follow-up; `email_send` is the external-effect tool that
 * REFUSES without a live connector session (default hook: none → refusal).
 */

import { newId } from "@/main/os/kernel/ids";
import type { EmailThread } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, sealDesk } from "./support";
import { callDeskConnector, deskConnectorRefusal } from "./external";

/* ---------------------------------------------------------------- */
/* email_draft                                                        */
/* ---------------------------------------------------------------- */

const EmailDraftInput = z
  .object({
    to: z.string().min(1).optional(),
    subject: z.string().min(1).optional(),
    threadId: zId.optional(),
    tone: z.string().min(1).optional(),
    /** Topics the reply should cover (planner spelling). */
    about: z.array(z.string().min(1)).optional(),
  })
  .passthrough();
type EmailDraftArgs = z.infer<typeof EmailDraftInput>;

/** Compose the draft body (honest placeholder scaffolding, never fake facts). */
function composeDraft(args: EmailDraftArgs): string {
  const tone = args.tone ?? "professional";
  const about = args.about ?? [];
  const lines = [
    `Hi${args.to !== undefined ? ` ${args.to.split("@")[0]}` : ""},`,
    "",
    about.length > 0
      ? about.map((topic) => `Regarding ${topic}: [point to verify before sending]`).join("\n\n")
      : "[Draft body — fill in before sending]",
    "",
    "Best,",
    `[me] — drafted by Desk (${tone} tone), NOT SENT`,
  ];
  return lines.join("\n");
}

/**
 * `email_draft` — prepare a sealed reply draft in an existing thread, or open
 * a new thread with a draft. NEVER sends (that is `email_send`, level
 * confirm); the thread keeps its needs_reply state until the user acts.
 * Level `notify`.
 */
const emailDraft: ToolDef<EmailDraftArgs> = {
  name: "email_draft",
  title: "Email draft",
  description:
    "Draft a reply in a thread (or a new thread) and seal it as triage.draftReplyEnc — " +
    "never sends; sending is email_send behind confirmation.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: EmailDraftInput,
  preview: (args) => ({
    headline: `Draft a reply${args.threadId !== undefined ? ` in thread ${args.threadId}` : ""} (nothing is sent)`,
    recipient: args.to ?? null,
    amountOrCount: "1 draft",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("email_draft", async () => {
      const emails = tctx.store.table<EmailThread>("emails");
      const draft = composeDraft(args);
      const now = deskNow();

      if (args.threadId !== undefined) {
        const thread = await emails.get(args.threadId);
        if (thread === null || thread.space !== "desk") {
          return errDesk("not_found", `email thread '${args.threadId}' not found`, { tool: "email_draft" });
        }
        const updated: EmailThread = {
          ...thread,
          triage: { ...thread.triage, draftReplyEnc: sealDesk(draft) },
          lastAt: now,
        };
        await emails.put(updated);
        return okDesk(`draft reply prepared in thread ${updated.id} (${draft.length} chars) — NOT sent`, {
          threadId: updated.id,
          sent: false,
          draftChars: draft.length,
          note: "email_draft never sends; the user reviews and sends via email_send (confirm level)",
        });
      }

      const subject = args.subject ?? `Draft — ${(args.about ?? ["new thread"])[0]}`;
      const thread: EmailThread = {
        id: newId.emailThreadId(),
        userId: tctx.ctx.userId,
        space: "desk",
        clientId: null,
        subject,
        participants: [args.to ?? "recipient@unknown"],
        messages: [],
        lastAt: now,
        triage: { priority: "normal", draftReplyEnc: sealDesk(draft) },
        createdAt: now,
      };
      await emails.put(thread);
      return okDesk(`draft thread '${subject}' opened (${thread.id}) with a sealed reply — NOT sent`, {
        threadId: thread.id,
        sent: false,
        draftChars: draft.length,
        note: "email_draft never sends; the user reviews and sends via email_send (confirm level)",
      });
    }),
};

/* ---------------------------------------------------------------- */
/* email_triage_scan                                                  */
/* ---------------------------------------------------------------- */

const EmailTriageScanInput = z
  .object({
    folder: z.string().min(1).optional(),
    unreadOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .passthrough();
type EmailTriageScanArgs = z.infer<typeof EmailTriageScanInput>;

/**
 * `email_triage_scan` — scan threads and count them by the category of their
 * LAST message; list needs_reply threads and follow-up flags. Honest about
 * assumptions: read-state is not tracked, so `unreadOnly` is noted, not
 * faked. Level `free`.
 */
const emailTriageScan: ToolDef<EmailTriageScanArgs> = {
  name: "email_triage_scan",
  title: "Email triage scan",
  description: "Scan the inbox: counts by category, the needs-reply list and follow-up flags.",
  space: "desk",
  level: "free",
  reversible: true,
  input: EmailTriageScanInput,
  preview: (args) => ({
    headline: `Scan the inbox${args.unreadOnly ? " (unread-first assumption)" : ""}`,
    recipient: null,
    amountOrCount: "triage scan",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("email_triage_scan", async () => {
      const emails = tctx.store.table<EmailThread>("emails");
      const threads = await emails.find({
        where: { space: "desk" },
        orderBy: { field: "lastAt", order: "desc" },
        limit: args.limit ?? 25,
      });
      const counts: Record<string, number> = {
        needs_reply: 0,
        fyi: 0,
        action_item: 0,
        client_update: 0,
        other: 0,
      };
      const needsReply: Array<Record<string, unknown>> = [];
      let followUps = 0;
      for (const thread of threads) {
        const last = thread.messages[thread.messages.length - 1];
        const category = last?.category ?? "other";
        counts[category] = (counts[category] ?? 0) + 1;
        if (category === "needs_reply") {
          needsReply.push({
            threadId: thread.id,
            subject: thread.subject,
            lastAt: thread.lastAt,
            hasDraft: thread.triage.draftReplyEnc !== null,
          });
        }
        if (thread.messages.some((message) => message.followUp === true)) followUps += 1;
      }
      const notes: string[] = [];
      if (args.folder !== undefined && args.folder !== "inbox") {
        notes.push(`assumed inbox — folder '${args.folder}' is not tracked separately`);
      }
      if (args.unreadOnly) notes.push("assumed unread-first ordering — read state is not tracked");
      return okDesk(
        `inbox scan: ${threads.length} threads — ${needsReply.length} awaiting reply, ${followUps} flagged follow-up`,
        { threads: threads.length, counts, needsReply, followUps },
        notes
      );
    }),
};

/* ---------------------------------------------------------------- */
/* email_followup_track                                               */
/* ---------------------------------------------------------------- */

const EmailFollowupTrackInput = z
  .object({
    threadId: zId,
    followUp: z.boolean().optional(),
  })
  .passthrough();
type EmailFollowupTrackArgs = z.infer<typeof EmailFollowupTrackInput>;

/**
 * `email_followup_track` — set/clear the follow-up flag on a thread's latest
 * message so the open loop shows up in triage scans. Level `notify`.
 */
const emailFollowupTrack: ToolDef<EmailFollowupTrackArgs> = {
  name: "email_followup_track",
  title: "Email followup track",
  description: "Flag (or unflag) an email thread for follow-up — the open loop the triage scan counts.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: EmailFollowupTrackInput,
  preview: (args) => ({
    headline: `${args.followUp === false ? "Clear" : "Set"} the follow-up flag on thread ${args.threadId}`,
    recipient: null,
    amountOrCount: "1 thread",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("email_followup_track", async () => {
      const emails = tctx.store.table<EmailThread>("emails");
      const thread = await emails.get(args.threadId);
      if (thread === null || thread.space !== "desk") {
        return errDesk("not_found", `email thread '${args.threadId}' not found`, { tool: "email_followup_track" });
      }
      if (thread.messages.length === 0) {
        return errDesk("bad_request", "thread has no messages to flag", { tool: "email_followup_track" });
      }
      const followUp = args.followUp ?? true;
      const messages = thread.messages.map((message, i) =>
        i === thread.messages.length - 1 ? { ...message, followUp } : message
      );
      await emails.put({ ...thread, messages });
      return okDesk(`follow-up ${followUp ? "set" : "cleared"} on thread ${thread.id}`, {
        threadId: thread.id,
        followUp,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* email_send (external — refuses without a connector session)        */
/* ---------------------------------------------------------------- */

const EmailSendInput = z
  .object({
    threadId: zId.optional(),
    to: z.string().min(1).optional(),
    subject: z.string().min(1).optional(),
    body: z.string().optional(),
    draft: z.string().optional(),
  })
  .passthrough();
type EmailSendArgs = z.infer<typeof EmailSendInput>;

/**
 * `email_send` — the external edge of the email cluster. Level `confirm`
 * (seed), irreversible, external side effect. With no live connector
 * session (the default) it REFUSES: nothing leaves the space, and the user
 * sends the sealed draft from their own mail client. A connectors module can
 * install a real session via `setDeskConnectorHook`.
 */
const emailSend: ToolDef<EmailSendArgs> = {
  name: "email_send",
  title: "Email send",
  description:
    "Send an email through the mail connector. Without a connected session it refuses — " +
    "nothing is sent; the user sends the sealed draft from their own mail client.",
  space: "desk",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: EmailSendInput,
  preview: (args) => ({
    headline: `Send an email${args.to !== undefined ? ` to ${args.to}` : ""} (external — one-time confirmation)`,
    recipient: args.to ?? null,
    amountOrCount: "1 email",
    reversible: false,
    dataDestination: "mail connector (outside the desk space)",
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("email_send", async () => {
      const viaConnector = callDeskConnector("email_send", args);
      if (viaConnector !== null) return viaConnector;
      void tctx;
      return deskConnectorRefusal(
        "email_send",
        "mail",
        "awaiting connector: no mail session is connected — nothing was sent; the user sends the sealed draft from their own mail client"
      );
    }),
};

/** The email cluster. */
export const EMAIL_TOOLS: readonly ToolDef[] = [
  emailDraft,
  emailTriageScan,
  emailFollowupTrack,
  emailSend,
];
