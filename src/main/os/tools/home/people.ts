/**
 * SelfImpulse OS — tools/home/people
 *
 * The private people graph: people_notes_read (supplement: free),
 * people_notes_write (notify), person_special_date_add (notify),
 * person_do_not_bring_up (notify) and message_send (seed row: confirm,
 * irreversible, external). Notes about people are sealed (`notesEnc`);
 * `doNotBringUp` is a hard wall the agent honors unprompted. message_send
 * only ever runs after the user confirmed the exact send — this module models
 * the delivery as a content-blind audit row; the carrier (SMS/email bridge)
 * belongs to the connector layer, not to the tool suite.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zPersonKind, type Person } from "@/main/os/schemas/home";
import { zDateDay, zId } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import { argsBlindJson, trimSummary } from "@/main/os/tools/types";
import {
  guarded,
  homeRing,
  nowIso,
  openEnv,
  peopleOf,
  previewOf,
  resolvePerson,
  seal,
  toolError,
  writeAudit,
} from "./support";

/* ---------------------------------------------------------------- */
/* people_notes_read                                                 */
/* ---------------------------------------------------------------- */

/** Input accepted by people_notes_read (sim planner sends who/name/relation). */
const peopleReadInput = z
  .object({
    who: z.string().min(1).optional(),
    name: z.string().min(1).nullish(),
    relation: z.string().min(1).nullish(),
    personId: zId.optional(),
  })
  .passthrough();

/** Args type for people_notes_read. */
export type PeopleReadArgs = z.infer<typeof peopleReadInput>;

/**
 * people_notes_read — one person's card: kind, birthday, important dates,
 * gift ideas and the sealed notes opened (in-space only). Unknown person is
 * a graceful miss, not an error — the reply offers to listen instead.
 */
export const peopleNotesRead: ToolDef<PeopleReadArgs> = {
  name: "people_notes_read",
  title: "Read notes about a person",
  description: "Read what Home keeps about one person: birthday, important dates, gift ideas and sealed notes.",
  space: "home",
  level: "free",
  reversible: true,
  input: peopleReadInput,
  preview(args) {
    const who = args.name ?? args.who ?? "someone";
    return previewOf(`Read your notes on ${who}`, { dataDestination: "people graph (this space only)" });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const person = await resolvePerson(tctx.store, args);
      if (person === null) {
        return {
          ok: true,
          summary: "I don't have much on them yet.",
          data: { found: false, personId: null, correctedTo: null },
        };
      }
      const notes = openEnv(person.notesEnc);
      const summary =
        `${person.name} (${person.kind}).` +
        (person.birthday ? ` Birthday ${person.birthday}.` : "") +
        (person.importantDates.length > 0 ? ` ${person.importantDates.length} important date(s).` : "") +
        ` Notes: ${trimSummary(notes, 120)}`;
      return {
        ok: true,
        summary,
        data: {
          found: true,
          personId: person.id,
          name: person.name,
          kind: person.kind,
          birthday: person.birthday,
          importantDates: person.importantDates,
          giftIdeas: person.giftIdeas,
          tags: person.tags,
          doNotBringUp: person.doNotBringUp,
          notes,
          correctedTo: null,
        },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* people_notes_write                                                */
/* ---------------------------------------------------------------- */

/** Input accepted by people_notes_write. */
const peopleWriteInput = z
  .object({
    personId: zId.optional(),
    name: z.string().min(1).max(120).optional(),
    kind: zPersonKind.optional(),
    /** The note text to append (or the first note for a new person). */
    notes: z.string().min(1).max(8000),
    birthday: zDateDay.nullish(),
    tags: z.array(z.string().min(1)).optional(),
    giftIdeas: z.array(z.string().min(1)).optional(),
  })
  .passthrough();

/** Args type for people_notes_write. */
export type PeopleWriteArgs = z.infer<typeof peopleWriteInput>;

/**
 * people_notes_write — append a sealed note to a person, or create the
 * person when the name is new. Appends carry a timestamped line so the note
 * history reads like a diary, not a blob.
 */
export const peopleNotesWrite: ToolDef<PeopleWriteArgs> = {
  name: "people_notes_write",
  title: "Add a note about a person",
  description: "Append a private note about someone (sealed), or create their card when they are new here.",
  space: "home",
  level: "notify",
  reversible: true,
  input: peopleWriteInput,
  preview(args) {
    return previewOf(`Add a note about ${args.name ?? "a person"}`, {
      dataDestination: "people graph (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      if (!args.personId && !args.name) {
        return toolError("bad_request", "people_notes_write needs a personId or a name", { tool: "people_notes_write" });
      }
      const existing = await resolvePerson(tctx.store, { personId: args.personId, name: args.name });
      const stamp = nowIso().slice(0, 10);
      if (existing === null) {
        const person: Person = {
          id: newId.personId(),
          userId: tctx.ctx.userId,
          space: "home",
          kind: args.kind ?? "friend",
          name: (args.name ?? "Someone").trim(),
          birthday: args.birthday ?? null,
          notesEnc: seal(`${stamp} — ${args.notes}`),
          importantDates: [],
          giftIdeas: args.giftIdeas ?? [],
          doNotBringUp: false,
          tags: args.tags ?? [],
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        await peopleOf(tctx.store).put(person);
        await writeAudit(tctx, "person.create", person.id);
        return {
          ok: true,
          summary: `Created a card for ${person.name} with your first note`,
          data: { personId: person.id, name: person.name, created: true },
        };
      }
      const mergedNotes = `${openEnv(existing.notesEnc)}\n${stamp} — ${args.notes}`;
      const updated = await peopleOf(tctx.store).update(existing.id, (row) => ({
        ...row,
        notesEnc: seal(mergedNotes),
        birthday: args.birthday ?? row.birthday,
        giftIdeas: [...row.giftIdeas, ...(args.giftIdeas ?? [])],
        tags: [...row.tags, ...(args.tags ?? [])],
        updatedAt: nowIso(),
      }));
      await writeAudit(tctx, "person.notes_append", existing.id);
      return {
        ok: true,
        summary: `Note added to ${existing.name}`,
        data: { personId: existing.id, name: existing.name, created: false, updated: updated !== null },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* person_special_date_add                                           */
/* ---------------------------------------------------------------- */

/** Input accepted by person_special_date_add. */
const specialDateInput = z
  .object({
    personId: zId.optional(),
    name: z.string().min(1).max(120).optional(),
    label: z.string().min(1).max(120),
    date: zDateDay,
  })
  .passthrough();

/** Args type for person_special_date_add. */
export type SpecialDateArgs = z.infer<typeof specialDateInput>;

/**
 * person_special_date_add — attach an ImportantDate ("Anniversary",
 * "Moved to Lisbon") to a person; duplicates (same label + date) are
 * idempotent no-ops.
 */
export const personSpecialDateAdd: ToolDef<SpecialDateArgs> = {
  name: "person_special_date_add",
  title: "Add an important date for a person",
  description: "Remember an important date for someone — anniversaries, moves, milestones — so nothing slips by.",
  space: "home",
  level: "notify",
  reversible: true,
  input: specialDateInput,
  preview(args) {
    return previewOf(`Remember "${args.label}" (${args.date}) for ${args.name ?? "someone"}`, {
      dataDestination: "people graph (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const person = await resolvePerson(tctx.store, { personId: args.personId, name: args.name });
      if (person === null) {
        return toolError("not_found", "no matching person for that date", { tool: "person_special_date_add" });
      }
      const dup = person.importantDates.some((date) => date.label === args.label && date.date === args.date);
      if (dup) {
        return {
          ok: true,
          summary: `I already had ${args.label} (${args.date}) for ${person.name}`,
          data: { personId: person.id, added: false, total: person.importantDates.length },
        };
      }
      await peopleOf(tctx.store).update(person.id, (row) => ({
        ...row,
        importantDates: [...row.importantDates, { label: args.label, date: args.date }],
        updatedAt: nowIso(),
      }));
      await writeAudit(tctx, "person.date_add", person.id);
      return {
        ok: true,
        summary: `Noted ${args.label} (${args.date}) for ${person.name}`,
        data: { personId: person.id, added: true, total: person.importantDates.length + 1 },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* person_do_not_bring_up                                            */
/* ---------------------------------------------------------------- */

/** Input accepted by person_do_not_bring_up. */
const doNotBringUpInput = z
  .object({
    personId: zId.optional(),
    name: z.string().min(1).max(120).optional(),
    /** true sets the guard; false lifts it. */
    on: z.boolean().optional(),
  })
  .passthrough();

/** Args type for person_do_not_bring_up. */
export type DoNotBringUpArgs = z.infer<typeof doNotBringUpInput>;

/**
 * person_do_not_bring_up — set or lift the hard topic wall on a person.
 * With the guard on, the agent never surfaces that person unprompted —
 * enforced in code by surfaces that respect the flag, not by prompts alone.
 */
export const personDoNotBringUp: ToolDef<DoNotBringUpArgs> = {
  name: "person_do_not_bring_up",
  title: "Set a do-not-bring-up guard",
  description: "Ask Home to never raise a person (or their topics) unprompted, or lift that guard again.",
  space: "home",
  level: "notify",
  reversible: true,
  input: doNotBringUpInput,
  preview(args) {
    const on = args.on ?? true;
    const name = args.name ?? "a person";
    return previewOf(
      on ? `Set a do-not-bring-up guard on ${name}` : `Lift the do-not-bring-up guard on ${name}`,
      { dataDestination: "people graph (this space only)" },
    );
  },
  async run(args, tctx) {
    return guarded(async () => {
      const person = await resolvePerson(tctx.store, { personId: args.personId, name: args.name });
      if (person === null) {
        return toolError("not_found", "no matching person for the guard", { tool: "person_do_not_bring_up" });
      }
      const on = args.on ?? true;
      await peopleOf(tctx.store).update(person.id, (row) => ({ ...row, doNotBringUp: on, updatedAt: nowIso() }));
      await writeAudit(tctx, "person.do_not_bring_up", person.id);
      return {
        ok: true,
        summary: on
          ? `Understood — I will not bring up ${person.name} unless you do first.`
          : `Topic guard lifted for ${person.name}.`,
        data: { personId: person.id, doNotBringUp: on },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* message_send                                                      */
/* ---------------------------------------------------------------- */

/** Input accepted by message_send. */
const messageSendInput = z
  .object({
    /** Person name or personId-ish reference. */
    to: z.string().min(1).max(300).optional(),
    personId: zId.optional(),
    text: z.string().min(1).max(4000),
    channel: z.enum(["sms", "email", "chat"]).optional(),
  })
  .passthrough();

/** Args type for message_send. */
export type MessageSendArgs = z.infer<typeof messageSendInput>;

/**
 * message_send — send a personal message to someone in (or beyond) the
 * people graph. The policy ladder gates this at 'confirm' with an external
 * side effect: run() is only reached after the user approved the exact send.
 * The run records the delivery content-blind (recipient id / blind hash,
 * never the text) in the audit log; the actual carrier integration is the
 * connector layer's job.
 */
export const messageSend: ToolDef<MessageSendArgs> = {
  name: "message_send",
  title: "Send a message to someone",
  description:
    "Send a personal message (SMS/email/chat) to someone — only runs after you confirm the exact send. " +
    "The delivery is logged content-blind; the message itself never reaches any other surface.",
  space: "home",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: messageSendInput,
  preview(args) {
    const to = args.to ?? args.personId ?? "someone";
    const channel = args.channel ?? "sms";
    return previewOf(`Send a message to ${to}`, {
      recipient: to,
      amountOrCount: `${(args.text ?? "").length} characters via ${channel}`,
      reversible: false,
      dataDestination: `${channel} — leaves your Home space`,
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const to = args.to ?? args.personId;
      if (!to) {
        return toolError("bad_request", "message_send needs a recipient", { tool: "message_send" });
      }
      const person = await resolvePerson(tctx.store, { personId: args.personId, name: args.to });
      const channel = args.channel ?? "sms";
      // Content-blind recipient reference: id when we know them, blind hash when we don't.
      const objectRef = person?.id ?? `ext:${homeRing().blindHash(to).slice(0, 24)}`;
      await writeAudit(tctx, "message.send", objectRef);
      return {
        ok: true,
        summary: `Message sent to ${person?.name ?? to} via ${channel}.`,
        data: { deliveredTo: person?.name ?? to, channel, at: nowIso(), trace: argsBlindJson({ chars: (args.text ?? "").length }) },
      };
    });
  },
};

/** All people-domain tools (see tools/home/index.ts for the barrel). */
export const PEOPLE_TOOLS: readonly ToolDef[] = [
  peopleNotesRead,
  peopleNotesWrite,
  personSpecialDateAdd,
  personDoNotBringUp,
  messageSend,
];
