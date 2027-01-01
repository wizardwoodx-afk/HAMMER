/**
 * SelfImpulse OS — tools/home/calendar
 *
 * calendar_event_read (supplement: free) and home_calendar_event_edit (the
 * seed row's name — confirm, reversible). Personal calendar events live in
 * the Home `calendar_events` table (local CalendarEvent shape — see
 * support.ts); once a calendar connector is linked the sync layer merges its
 * rows into the same table with source 'connector'. Edits and cancels are
 * gated at 'confirm' per the plan: changing a calendar event is the one
 * in-space write that can ripple outside (invites, shared calendars).
 */

import { z } from "zod";
import { osId } from "@/main/os/kernel/ids";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolStoreAccess, ToolDef } from "@/main/os/tools/types";
import { calendarOf, guarded, nowIso, previewOf, seal, toolError, writeAudit } from "./support";
import type { CalendarEvent } from "./support";
import type { SpaceStore } from "@/main/os/storage/types";

/** Resolve one future-ish event by id, else by title contains. */
async function resolveEvent(
  store: ToolStoreAccess | SpaceStore,
  args: { eventId?: string | null; title?: string | null },
): Promise<CalendarEvent | null> {
  if (args.eventId) {
    return await calendarOf(store).get(args.eventId);
  }
  const rows = await calendarOf(store).find({ orderBy: { field: "at", order: "asc" }, limit: 500 });
  if (!args.title) return rows[0] ?? null;
  const needle = args.title.toLowerCase();
  return rows.find((row) => row.title.toLowerCase().includes(needle)) ?? null;
}

/* ---------------------------------------------------------------- */
/* calendar_event_read                                               */
/* ---------------------------------------------------------------- */

/** Input accepted by calendar_event_read. */
const calendarReadInput = z
  .object({
    from: zIso.optional(),
    to: zIso.optional(),
    includePast: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .passthrough();

/** Args type for calendar_event_read. */
export type CalendarReadArgs = z.infer<typeof calendarReadInput>;

/**
 * calendar_event_read — list personal calendar events in a window (default:
 * from now on), soonest first; past events only on request.
 */
export const calendarEventRead: ToolDef<CalendarReadArgs> = {
  name: "calendar_event_read",
  title: "Read calendar events",
  description: "List the personal calendar events in a time window (default: from now forward), soonest first.",
  space: "home",
  level: "free",
  reversible: true,
  input: calendarReadInput,
  preview() {
    return previewOf("Read upcoming calendar events", { dataDestination: "calendar events (this space only)" });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const from = args.from ?? nowIso();
      const rows = await calendarOf(tctx.store).find({ orderBy: { field: "at", order: "asc" }, limit: 500 });
      const visible = rows
        .filter((row) => (args.includePast ? true : row.at >= from))
        .filter((row) => (args.to ? row.at <= args.to : true))
        .slice(0, args.limit ?? 25)
        .map((row) => ({
          id: row.id,
          title: row.title,
          at: row.at,
          durationMin: row.durationMin,
          location: row.location,
          source: row.source,
        }));
      return {
        ok: true,
        summary: `${visible.length} calendar event${visible.length === 1 ? "" : "s"} in the window`,
        data: { events: visible, count: visible.length, from, to: args.to ?? null },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* home_calendar_event_edit                                           */
/* ---------------------------------------------------------------- */

/** Input accepted by home_calendar_event_edit (seed name). */
const calendarEditInput = z
  .object({
    eventId: zId.optional(),
    /** Title fragment to FIND the event by (never rewrites the title). */
    title: z.string().min(1).max(300).optional(),
    /** New title when actually renaming. */
    newTitle: z.string().min(1).max(300).optional(),
    at: zIso.optional(),
    durationMin: z.number().int().min(1).max(24 * 60).optional(),
    location: z.string().min(1).max(200).optional(),
    notes: z.string().max(4000).optional(),
    /** Soft-delete the event (reschedules are edits, cancels are deletes). */
    cancel: z.boolean().optional(),
  })
  .passthrough();

/** Args type for home_calendar_event_edit. */
export type CalendarEditArgs = z.infer<typeof calendarEditInput>;

/**
 * home_calendar_event_edit — edit or cancel a personal calendar event.
 * Cancel performs a soft delete (the engine keeps the tombstone), so a
 * mistaken cancel is recoverable. Level 'confirm' per the curated seed —
 * calendar edits are the in-space write most likely to ripple outward.
 */
export const homeCalendarEventEdit: ToolDef<CalendarEditArgs> = {
  name: "home_calendar_event_edit",
  title: "Edit a calendar event",
  description:
    "Edit (reschedule, rename, relocate) or cancel one personal calendar event. Cancelling soft-deletes — " +
    "recoverable, but confirmed each time.",
  space: "home",
  level: "confirm",
  reversible: true,
  input: calendarEditInput,
  preview(args) {
    if (args.cancel) {
      return previewOf("Cancel a calendar event (recoverable soft delete)", { reversible: true });
    }
    return previewOf(`Edit a calendar event${args.title ? `: ${args.title}` : ""}`, {
      amountOrCount: args.at ? `moves to ${args.at}` : null,
      reversible: true,
      dataDestination: "calendar events (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const event = await resolveEvent(tctx.store, { eventId: args.eventId, title: args.title });
      if (event === null) {
        // Creating when nothing matches and a title is given: edit implies create-or-move.
        if (args.title && args.at) {
          const created: CalendarEvent = {
            id: osId("cev"),
            userId: tctx.ctx.userId,
            space: "home",
            title: args.title,
            at: args.at,
            durationMin: args.durationMin ?? 60,
            location: args.location ?? null,
            notesEnc: seal(args.notes ?? "Personal event"),
            source: "home",
            createdAt: nowIso(),
            updatedAt: nowIso(),
          };
          await calendarOf(tctx.store).put(created);
          await writeAudit(tctx, "calendar.event_create", created.id);
          return {
            ok: true,
            summary: `Event "${created.title}" added for ${created.at.slice(0, 10)}`,
            data: { eventId: created.id, created: true, cancelled: false },
          };
        }
        return toolError("not_found", "no calendar event matches — give a title and a time to create one", {
          tool: "home_calendar_event_edit",
        });
      }

      if (args.cancel) {
        await calendarOf(tctx.store).delete(event.id, { soft: true, deletedAt: nowIso() });
        await writeAudit(tctx, "calendar.event_cancel", event.id);
        return {
          ok: true,
          summary: `"${event.title}" cancelled (recoverable).`,
          data: { eventId: event.id, created: false, cancelled: true },
        };
      }

      const updated = await calendarOf(tctx.store).update(event.id, (row) => ({
        ...row,
        title: args.newTitle ?? row.title,
        at: args.at ?? row.at,
        durationMin: args.durationMin ?? row.durationMin,
        location: args.location ?? row.location,
        notesEnc: args.notes ? seal(args.notes) : row.notesEnc,
        updatedAt: nowIso(),
      }));
      await writeAudit(tctx, "calendar.event_edit", event.id);
      return {
        ok: true,
        summary: `"${updated?.title ?? event.title}" updated${args.at ? ` — now ${args.at.slice(0, 16).replace("T", " ")}` : ""}`,
        data: { eventId: event.id, created: false, cancelled: false, updated: updated !== null },
      };
    });
  },
};

/** All calendar-domain tools (see tools/home/index.ts for the barrel). */
export const CALENDAR_TOOLS: readonly ToolDef[] = [calendarEventRead, homeCalendarEventEdit];
