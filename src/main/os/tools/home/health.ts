/**
 * SelfImpulse OS — tools/home/health
 *
 * health_record_store (supplement: notify), health_questions_prepare
 * (free) and health_appointment_track (notify). Health payloads are sealed
 * (`dataEnc`); the tool suite is deliberately humble: it stores what the
 * user entered, prepares questions to take to a doctor and tracks
 * appointments — it never interprets values or diagnoses (the system prompt
 * and the persona carry the boundary; code enforces it by simply not
 * having an interpretation path).
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zHealthKind, type HealthRecord } from "@/main/os/schemas/home";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import {
  guarded,
  healthOf,
  nowIso,
  openEnv,
  plusDays,
  previewOf,
  seal,
  toolError,
  writeAudit,
} from "./support";

/** A measured value as the user read it off the report. */
const labValueInput = z
  .object({
    name: z.string().min(1).max(120),
    value: z.union([z.string().max(60), z.number()]),
    unit: z.string().max(40).optional(),
    /** The lab's reference range, verbatim. */
    range: z.string().max(80).optional(),
  })
  .passthrough();

/** Default titles per record kind when the caller gives none. */
const KIND_TITLES: Readonly<Record<HealthRecord["kind"], string>> = {
  lab_report: "Lab report",
  appointment: "Appointment",
  medicine: "Medicine",
  vitals: "Vitals reading",
  note: "Health note",
};

/* ---------------------------------------------------------------- */
/* health_record_store                                               */
/* ---------------------------------------------------------------- */

/** Input accepted by health_record_store (mirrors the sim planner's shape). */
const healthStoreInput = z
  .object({
    kind: zHealthKind.optional(),
    title: z.string().min(1).max(300).optional(),
    /** Sim planner field: what the report was called. */
    testName: z.string().min(1).max(300).optional(),
    values: z.array(labValueInput).optional(),
    /** When the lab/appointment/vitals happened. */
    occurredAt: zIso.nullish(),
    /** Sim planner alias for occurredAt. */
    recordedAt: zIso.nullish(),
    doctorQuestions: z.array(z.string().min(1)).optional(),
    nextSteps: z.array(z.string().min(1)).optional(),
    followUpAt: zIso.nullish(),
  })
  .passthrough();

/** Args type for health_record_store. */
export type HealthStoreArgs = z.infer<typeof healthStoreInput>;

/**
 * health_record_store — store a sealed health record (lab report with
 * values, appointment, medicine, vitals or a plain note). The structured
 * payload is sealed at rest; values are kept exactly as read, never
 * interpreted.
 */
export const healthRecordStore: ToolDef<HealthStoreArgs> = {
  name: "health_record_store",
  title: "Store a health record",
  description:
    "Store a health record — lab values, an appointment, a medicine, vitals or a note — sealed at rest. " +
    "Values are stored as given; meaning them is your doctor's job, not mine.",
  space: "home",
  level: "notify",
  reversible: true,
  input: healthStoreInput,
  preview(args) {
    const kind = args.kind ?? "note";
    const title = args.title ?? args.testName ?? KIND_TITLES[kind];
    const count = args.values?.length ?? 0;
    return previewOf(`Store a ${kind.replace("_", " ")}: ${title}`, {
      amountOrCount: count > 0 ? `${count} value(s)` : null,
      dataDestination: "health records (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const kind = args.kind ?? "note";
      const title = args.title ?? args.testName ?? KIND_TITLES[kind];
      const values = args.values ?? [];
      const occurredAt = args.occurredAt ?? args.recordedAt ?? nowIso();
      const record: HealthRecord = {
        id: newId.healthId(),
        userId: tctx.ctx.userId,
        space: "home",
        kind,
        occurredAt,
        title,
        dataEnc: seal(
          JSON.stringify({ testName: args.testName ?? null, values, storedBy: "health_record_store" }),
        ),
        doctorQuestions: args.doctorQuestions ?? [],
        nextSteps: args.nextSteps ?? [],
        followUpAt: args.followUpAt ?? null,
        createdAt: nowIso(),
      };
      await healthOf(tctx.store).put(record);
      await writeAudit(tctx, "health.record_store", record.id);
      return {
        ok: true,
        summary: `${title} stored (${values.length} value${values.length === 1 ? "" : "s"}) — nothing interpreted.`,
        data: { recordId: record.id, kind, title, valuesCount: values.length, followUpAt: record.followUpAt },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* health_questions_prepare                                          */
/* ---------------------------------------------------------------- */

/** Input accepted by health_questions_prepare. */
const healthQuestionsInput = z
  .object({
    /** Draft questions around this stored record when given. */
    recordId: zId.optional(),
    title: z.string().min(1).max(300).optional(),
    /** A theme to focus the questions on ("ferritin trend", "dosage"). */
    focus: z.string().min(1).max(200).optional(),
  })
  .passthrough();

/** Args type for health_questions_prepare. */
export type HealthQuestionsArgs = z.infer<typeof healthQuestionsInput>;

/** A stored value line as the user read it (name, value, unit, range). */
interface StoredValue {
  name: string;
  value: string | number;
  unit?: string;
  range?: string;
}

/**
 * health_questions_prepare — draft the question list for the next doctor
 * visit: the record's stored doctorQuestions plus templates around the
 * measured values. Read-only; no writes, no interpretation.
 */
export const healthQuestionsPrepare: ToolDef<HealthQuestionsArgs> = {
  name: "health_questions_prepare",
  title: "Prepare questions for your doctor",
  description:
    "Draft the questions to bring to your next appointment — around a stored record when given, " +
    "or a fresh list for a topic.",
  space: "home",
  level: "free",
  reversible: true,
  input: healthQuestionsInput,
  preview(args) {
    return previewOf(`Draft doctor-visit questions${args.title ? ` for ${args.title}` : ""}`, {
      dataDestination: "nowhere — the list returns in the reply",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const questions: string[] = [];
      let record: HealthRecord | null = null;
      if (args.recordId) {
        record = await healthOf(tctx.store).get(args.recordId);
        if (record === null) {
          return toolError("not_found", "no health record with that id", { tool: "health_questions_prepare" });
        }
      }
      if (record !== null) {
        questions.push(...record.doctorQuestions);
        let stored: StoredValue[] = [];
        try {
          const parsed = JSON.parse(openEnv(record.dataEnc)) as { values?: StoredValue[] };
          stored = Array.isArray(parsed.values) ? parsed.values : [];
        } catch {
          stored = [];
        }
        for (const value of stored) {
          questions.push(
            `What does the ${value.name} value (${value.value}${value.unit ? ` ${value.unit}` : ""}) mean for me, given my history?`,
          );
          if (value.range) {
            questions.push(`Is the ${value.name} result inside the lab's range (${value.range}) worth acting on?`);
          }
        }
        questions.push(`Do we need to repeat ${record.title.toLowerCase()} before the next check-in?`);
      } else {
        const topic = args.focus ?? args.title ?? "this topic";
        questions.push(
          `What should I watch for with ${topic}, and what would change your mind about it?`,
          `Which of my current habits actually help with ${topic}, and which are noise?`,
          `When should I come back about ${topic} — what signal should trigger that?`,
        );
      }
      if (args.focus && record !== null) {
        questions.push(`Anything specific I should ask about ${args.focus}?`);
      }
      const unique = [...new Set(questions)].filter((question) => question.trim().length > 0);
      return {
        ok: true,
        summary: `${unique.length} questions drafted for your next appointment`,
        data: { questions: unique, recordId: record?.id ?? null, title: record?.title ?? args.title ?? null },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* health_appointment_track                                          */
/* ---------------------------------------------------------------- */

/** Input accepted by health_appointment_track. */
const appointmentInput = z
  .object({
    title: z.string().min(1).max(300).optional(),
    doctor: z.string().min(1).max(200).optional(),
    clinic: z.string().min(1).max(200).optional(),
    at: zIso.optional(),
    /** Questions to bring along. */
    prepQuestions: z.array(z.string().min(1)).optional(),
    /** Days after the appointment for the follow-up. */
    followUpDays: z.number().int().min(1).max(365).optional(),
  })
  .passthrough();

/** Args type for health_appointment_track. */
export type AppointmentArgs = z.infer<typeof appointmentInput>;

/**
 * health_appointment_track — record an upcoming (or past) appointment with
 * its prep questions, and schedule the follow-up reminder date on the record
 * when a window is given.
 */
export const healthAppointmentTrack: ToolDef<AppointmentArgs> = {
  name: "health_appointment_track",
  title: "Track a health appointment",
  description: "Keep an appointment on your health timeline — doctor, clinic, when, what to ask, when to follow up.",
  space: "home",
  level: "notify",
  reversible: true,
  input: appointmentInput,
  preview(args) {
    const title = args.title ?? "Health appointment";
    return previewOf(`Track a health appointment: ${title}`, {
      amountOrCount: args.at ? `at ${args.at}` : null,
      dataDestination: "health records (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const at = args.at ?? nowIso();
      const title = args.title ?? (args.doctor ? `Appointment — ${args.doctor}` : "Health appointment");
      const record: HealthRecord = {
        id: newId.healthId(),
        userId: tctx.ctx.userId,
        space: "home",
        kind: "appointment",
        occurredAt: at,
        title,
        dataEnc: seal(
          JSON.stringify({ doctor: args.doctor ?? null, clinic: args.clinic ?? null, prepQuestions: args.prepQuestions ?? [] }),
        ),
        doctorQuestions: args.prepQuestions ?? [],
        nextSteps: ["Bring the question list", "Book the follow-up when you leave"],
        followUpAt: args.followUpDays ? plusDays(at, args.followUpDays) : null,
        createdAt: nowIso(),
      };
      await healthOf(tctx.store).put(record);
      await writeAudit(tctx, "health.appointment_track", record.id);
      return {
        ok: true,
        summary: `${title} on your health timeline${record.followUpAt ? ` — follow-up ${record.followUpAt.slice(0, 10)}` : ""}`,
        data: { recordId: record.id, title, at, followUpAt: record.followUpAt, questions: record.doctorQuestions.length },
      };
    });
  },
};

/** All health-domain tools (see tools/home/index.ts for the barrel). */
export const HEALTH_TOOLS: readonly ToolDef[] = [
  healthRecordStore,
  healthQuestionsPrepare,
  healthAppointmentTrack,
];
