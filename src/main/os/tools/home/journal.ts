/**
 * SelfImpulse OS — tools/home/journal
 *
 * journal_entry_write (seed row: notify) and journal_read_recent
 * (supplement: free). Journal bodies are ALWAYS sealed (`textEnc`) — the
 * journal is the most private surface in the OS. The write tool accepts an
 * `offRecord` flag: an off-record entry is never written to the journal;
 * it becomes an ephemeral Moment row (kind 'off_record') that the loop drops
 * after the reply, exactly as the Moment schema documents — nothing survives
 * into memory, suggestions or any surfaced surface.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zJournalMood, type JournalEntry, type Moment } from "@/main/os/schemas/home";
import { zIso } from "@/main/os/schemas/zod";
import { trimSummary, type ToolDef } from "@/main/os/tools/types";
import { guarded, journalOf, momentsOf, nowIso, openEnv, previewOf, seal, writeAudit } from "./support";

/** Input accepted by journal_entry_write (sim planner sends mode/topics/at). */
const journalWriteInput = z
  .object({
    text: z.string().max(20_000).optional(),
    title: z.string().min(1).max(300).optional(),
    mood: zJournalMood.nullish(),
    energy: z.number().int().min(1).max(5).nullish(),
    tags: z.array(z.string().min(1)).optional(),
    /** Sim planner shape: 'freeform' | 'guided'. */
    mode: z.enum(["freeform", "guided"]).optional(),
    /** Sim planner shape: topics to fold into the entry when no text is given. */
    topics: z.array(z.string().min(1)).optional(),
    at: zIso.nullish(),
    /** When true: journal nothing; keep the moment ephemeral only. */
    offRecord: z.boolean().optional(),
  })
  .passthrough();

/** Args type for journal_entry_write. */
export type JournalWriteArgs = z.infer<typeof journalWriteInput>;

/** Compose the entry body from explicit text, else topics, else a stub line. */
function entryBody(args: JournalWriteArgs): string {
  const text = args.text?.trim();
  if (text) return text;
  const topics = (args.topics ?? []).filter((topic) => topic.trim().length > 0);
  if (topics.length > 0) return `Freeform entry about ${topics.join(", ")}.`;
  return "Freeform journal entry.";
}

/**
 * journal_entry_write — save a sealed journal entry. With offRecord: true
 * nothing enters the journal; an ephemeral off-record Moment is kept for the
 * reply only and is dropped after it — no journal row, no memory, no audit
 * content beyond the action name.
 */
export const journalEntryWrite: ToolDef<JournalWriteArgs> = {
  name: "journal_entry_write",
  title: "Write a journal entry",
  description:
    "Save a private journal entry (sealed at rest). An offRecord entry is never journaled — it stays " +
    "off the record and is dropped after the reply.",
  space: "home",
  level: "notify",
  reversible: true,
  input: journalWriteInput,
  preview(args) {
    if (args.offRecord) {
      return previewOf("Keep a journal entry off the record (nothing is saved)", {
        dataDestination: "nowhere — off the record",
      });
    }
    const words = (args.text ?? "").trim() ? `${(args.text ?? "").trim().split(/\s+/).length} words` : "a short entry";
    return previewOf(`Write a journal entry (${words})`, {
      dataDestination: "journal (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const body = entryBody(args);

      if (args.offRecord) {
        const moment: Moment = {
          id: newId.momentId(),
          userId: tctx.ctx.userId,
          space: "home",
          at: args.at ?? nowIso(),
          kind: "off_record",
          textEnc: seal(body),
          offRecord: true,
          createdAt: nowIso(),
        };
        await momentsOf(tctx.store).put(moment);
        return {
          ok: true,
          summary: "Kept off the record — nothing was saved to the journal.",
          data: { offRecord: true, persisted: false, momentId: moment.id, dropAfterReply: true },
        };
      }

      const entry: JournalEntry = {
        id: newId.journalId(),
        userId: tctx.ctx.userId,
        space: "home",
        mood: args.mood ?? null,
        energy: args.energy ?? null,
        textEnc: seal(body),
        title: args.title ?? null,
        createdAt: args.at ?? nowIso(),
        tags: args.tags ?? [],
      };
      await journalOf(tctx.store).put(entry);
      await writeAudit(tctx, "journal.write", entry.id);
      return {
        ok: true,
        summary: `Journal entry saved — ${entry.title ?? trimSummary(body, 60)}, mood ${entry.mood ?? "unlogged"}`,
        data: { entryId: entry.id, wordCount: body.split(/\s+/).length, tags: entry.tags },
      };
    });
  },
};

/** Input accepted by journal_read_recent. */
const journalReadInput = z
  .object({
    limit: z.number().int().min(1).max(50).optional(),
    tag: z.string().min(1).optional(),
  })
  .passthrough();

/** Args type for journal_read_recent. */
export type JournalReadArgs = z.infer<typeof journalReadInput>;

/**
 * journal_read_recent — the latest entries, sealed bodies opened in-space,
 * newest first. The summary stays count-only; content surfaces only in the
 * reply channel.
 */
export const journalReadRecent: ToolDef<JournalReadArgs> = {
  name: "journal_read_recent",
  title: "Read recent journal entries",
  description: "Read the latest journal entries (newest first), optionally filtered by tag.",
  space: "home",
  level: "free",
  reversible: true,
  input: journalReadInput,
  preview(args) {
    return previewOf(`Read the last ${args.limit ?? 5} journal entries`, {
      dataDestination: "journal (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const limit = args.limit ?? 5;
      const rows = await journalOf(tctx.store).find({ orderBy: { field: "createdAt", order: "desc" }, limit: 50 });
      const visible = rows
        .filter((row) => (args.tag ? row.tags.includes(args.tag) : true))
        .slice(0, limit)
        .map((row) => {
          const text = openEnv(row.textEnc);
          return {
            id: row.id,
            createdAt: row.createdAt,
            title: row.title,
            mood: row.mood,
            energy: row.energy,
            tags: row.tags,
            preview: trimSummary(text, 200),
          };
        });
      return {
        ok: true,
        summary: `${visible.length} recent journal entr${visible.length === 1 ? "y" : "ies"}`,
        data: { entries: visible, count: visible.length },
      };
    });
  },
};

/** All journal-domain tools (see tools/home/index.ts for the barrel). */
export const JOURNAL_TOOLS: readonly ToolDef[] = [journalEntryWrite, journalReadRecent];
