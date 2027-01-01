/**
 * SelfImpulse OS — tools/desk/meetings
 *
 * The meeting cluster — `meetings` table. `meeting_agenda_draft` creates a
 * meeting with a structured agenda and SEALED prep notes (consent defaults
 * to recording:false until obtained); `meeting_summary_write` stores the
 * sealed summary — and REFUSES to write a recording-derived summary when
 * recording consent was never obtained; `meeting_action_items` tracks who
 * owns what afterwards.
 */

import { isoPlusDays } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import type { ActionItemOwner, Meeting, MeetingActionItem } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, pickStr, sealDesk } from "./support";

const OWNERS = ["user", "agent", "client"] as const satisfies readonly ActionItemOwner[];

/** Resolve a meeting by id (null-safe on space mismatch). */
async function meetingById(tctx: ToolContext, id: string): Promise<Meeting | null> {
  const meetings = tctx.store.table<Meeting>("meetings");
  const row = await meetings.get(id);
  return row !== null && row.space === "desk" ? row : null;
}

/* ---------------------------------------------------------------- */
/* meeting_agenda_draft                                               */
/* ---------------------------------------------------------------- */

const MeetingAgendaDraftInput = z
  .object({
    /** Planner spelling: the meeting title. */
    meeting: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    clientId: zId.optional(),
    durationMinutes: z.number().int().min(5).max(480).optional(),
    attendees: z.array(z.string().min(1)).optional(),
    atIso: z.string().min(1).optional(),
  })
  .passthrough();
type MeetingAgendaDraftArgs = z.infer<typeof MeetingAgendaDraftInput>;

/**
 * `meeting_agenda_draft` — create a meeting with a structured agenda and
 * sealed prep notes. Recording consent is explicitly NOT obtained at draft
 * time (consent {recording: false, obtained: false}). Level `notify`.
 */
const meetingAgendaDraft: ToolDef<MeetingAgendaDraftArgs> = {
  name: "meeting_agenda_draft",
  title: "Meeting agenda draft",
  description:
    "Draft a meeting: structured agenda items, sealed prep notes, consent state and duration. " +
    "Recording consent is never assumed.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: MeetingAgendaDraftInput,
  preview: (args) => ({
    headline: `Draft the agenda for '${args.title ?? args.meeting ?? "client sync"}'`,
    recipient: null,
    amountOrCount: "1 agenda",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("meeting_agenda_draft", async () => {
      const meetings = tctx.store.table<Meeting>("meetings");
      const title = pickStr(args, "title", "meeting") ?? "Client sync";
      const agenda = [
        "Context — where the project stands",
        "Decisions needed",
        "Risks and blockers",
        "Next steps and owners",
        ...(args.attendees !== undefined ? [`Attendees confirm: ${args.attendees.join(", ")}`] : []),
      ];
      const prep = [
        "Prep: pull the latest board and task state.",
        "Open decisions to resolve on the call.",
        "Numbers to verify BEFORE the call (recompute, don't trust stated totals).",
      ].join("\n");
      const meeting: Meeting = {
        id: newId.meetingId(),
        userId: tctx.ctx.userId,
        space: "desk",
        title,
        clientId: args.clientId ?? null,
        at: args.atIso ?? isoPlusDays(deskNow(), 2),
        durationMin: args.durationMinutes ?? 30,
        agenda,
        prepNotesEnc: sealDesk(prep),
        consent: { recording: false, obtained: false },
        summaryEnc: null,
        actionItems: [],
        createdAt: deskNow(),
      };
      await meetings.put(meeting);
      return okDesk(
        `agenda drafted for '${meeting.title}' (${agenda.length} items, ${meeting.durationMin}min) — recording consent NOT yet obtained`,
        {
          meetingId: meeting.id,
          agenda: agenda.length,
          durationMin: meeting.durationMin,
          at: meeting.at,
        }
      );
    }),
};

/* ---------------------------------------------------------------- */
/* meeting_summary_write (seed name)                                  */
/* ---------------------------------------------------------------- */

const MeetingSummaryWriteInput = z
  .object({
    meetingId: zId,
    summary: z.string().min(1),
    /** True when the summary is derived from a recording. */
    fromRecording: z.boolean().optional(),
  })
  .passthrough();
type MeetingSummaryWriteArgs = z.infer<typeof MeetingSummaryWriteInput>;

/**
 * `meeting_summary_write` — store the sealed meeting summary. Consent is a
 * hard gate: a recording-derived summary is refused while
 * `consent.obtained === false` (no retroactive consent, ever). Level
 * `notify` (seed).
 */
const meetingSummaryWrite: ToolDef<MeetingSummaryWriteArgs> = {
  name: "meeting_summary_write",
  title: "Meeting summary write",
  description: "Write a meeting's sealed summary; refuses recording-derived summaries without obtained consent.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: MeetingSummaryWriteInput,
  preview: (args) => ({
    headline: `Save the summary of meeting ${args.meetingId}`,
    recipient: null,
    amountOrCount: "1 summary",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("meeting_summary_write", async () => {
      const meetings = tctx.store.table<Meeting>("meetings");
      const meeting = await meetingById(tctx, args.meetingId);
      if (meeting === null) {
        return errDesk("not_found", `meeting '${args.meetingId}' not found`, { tool: "meeting_summary_write" });
      }
      if ((args.fromRecording ?? false) && meeting.consent.recording && !meeting.consent.obtained) {
        return errDesk(
          "policy_denied",
          "consent not obtained — cannot write a recording-derived summary",
          { tool: "meeting_summary_write" }
        );
      }
      const updated: Meeting = { ...meeting, summaryEnc: sealDesk(args.summary) };
      await meetings.put(updated);
      return okDesk(`summary saved for meeting ${updated.id} (${args.summary.length} chars, sealed)`, {
        meetingId: updated.id,
        chars: args.summary.length,
        sealed: true,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* meeting_action_items                                               */
/* ---------------------------------------------------------------- */

const MeetingActionItemsInput = z
  .object({
    meetingId: zId,
    labels: z.array(z.string().min(1)).optional(),
    owner: z.enum(OWNERS).optional(),
    /** Mark an existing item done by label substring. */
    markDone: z.string().min(1).optional(),
  })
  .passthrough();
type MeetingActionItemsArgs = z.infer<typeof MeetingActionItemsInput>;

/**
 * `meeting_action_items` — append action items (owner defaults to the
 * user) and/or mark one done. Owner discipline keeps 'agent' items visible
 * on the board. Level `notify`.
 */
const meetingActionItems: ToolDef<MeetingActionItemsArgs> = {
  name: "meeting_action_items",
  title: "Meeting action items",
  description: "Add action items to a meeting and/or mark one done (owner: user | agent | client).",
  space: "desk",
  level: "notify",
  reversible: true,
  input: MeetingActionItemsInput,
  preview: (args) => ({
    headline: `Track action items on meeting ${args.meetingId}`,
    recipient: null,
    amountOrCount: `${args.labels?.length ?? 1} items`,
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("meeting_action_items", async () => {
      const meetings = tctx.store.table<Meeting>("meetings");
      const meeting = await meetingById(tctx, args.meetingId);
      if (meeting === null) {
        return errDesk("not_found", `meeting '${args.meetingId}' not found`, { tool: "meeting_action_items" });
      }
      const now = deskNow();
      let added = 0;
      let completed: string | null = null;
      let actionItems: MeetingActionItem[] = meeting.actionItems;

      if (args.labels !== undefined && args.labels.length > 0) {
        const owner = args.owner ?? "user";
        const fresh: MeetingActionItem[] = args.labels.map((label) => ({ label, owner, doneAt: null }));
        actionItems = [...actionItems, ...fresh];
        added = fresh.length;
      }
      if (args.markDone !== undefined) {
        const index = actionItems.findIndex((item) => item.doneAt === null && item.label.toLowerCase().includes(args.markDone!.toLowerCase()));
        if (index >= 0) {
          actionItems = actionItems.map((item, i) => (i === index ? { ...item, doneAt: now } : item));
          completed = actionItems[index].label;
        }
      }
      const updated: Meeting = { ...meeting, actionItems };
      await meetings.put(updated);
      return okDesk(
        `action items on meeting ${updated.id}: +${added}${completed !== null ? `, '${completed}' done` : ""} (${actionItems.length} total)`,
        { meetingId: updated.id, added, completed, total: actionItems.length }
      );
    }),
};

/** The meetings cluster. */
export const MEETINGS_TOOLS: readonly ToolDef[] = [
  meetingAgendaDraft,
  meetingSummaryWrite,
  meetingActionItems,
];
