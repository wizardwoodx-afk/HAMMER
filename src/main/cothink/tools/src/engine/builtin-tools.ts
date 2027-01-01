/**
 * Built-in tool definitions as pure specifications.
 *
 * Executing one of these tools produces a structured intent for the host to
 * carry out; nothing here reads or writes files, sends messages, or reaches
 * the network. A rehearsal returns a preview of the same intent.
 */

import {
  FieldChecks,
  ToolSafetyClass,
  ok,
  type ToolArgs,
  type ToolCatalog,
  type ToolDefinition,
} from "./tool-runner.js";

/** What the host is being asked to do. */
export interface ToolIntent {
  readonly tool: string;
  readonly operation: string;
  readonly target: string;
  readonly effect: "none" | "local-write" | "local-delete" | "notify";
  readonly payload: Readonly<Record<string, unknown>>;
  readonly note: string;
}

function intent(
  tool: string,
  operation: string,
  target: string,
  effect: ToolIntent["effect"],
  payload: Readonly<Record<string, unknown>>,
  note: string,
): ToolIntent {
  return { tool, operation, target, effect, payload, note };
}

function preview(tool: string, payload: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return { tool, wouldExecute: true, preview: payload };
}

export const BUILTIN_TOOL_NAMES: readonly string[] = [
  "notes.create",
  "notes.search",
  "reminders.set",
  "reminders.due",
  "drafts.compose",
  "drafts.list",
  "state.digest",
  "notes.delete",
  "reminders.complete",
  "reminders.upcoming",
];

/**
 * Register the ten local-first tool definitions into a catalog. Returns the
 * names that were accepted.
 */
export function registerBuiltinTools(catalog: ToolCatalog): readonly string[] {
  const tools: readonly ToolDefinition[] = [
    {
      name: "notes.create",
      description: "Prepare a local note with a title, body, and tags.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.25,
      readOnly: false,
      fields: [
        { name: "title", required: true, validate: FieldChecks.string(1, 160), description: "Note title" },
        { name: "body", required: false, validate: FieldChecks.string(0, 8_000), description: "Note body" },
        { name: "tags", required: false, validate: FieldChecks.stringList(12, 32), description: "Tags" },
        { name: "pinned", required: false, validate: FieldChecks.boolean, description: "Pin to top" },
      ],
      dryRun: async (args: ToolArgs) =>
        ok(preview("notes.create", { title: String(args["title"] ?? ""), pinned: args["pinned"] === true })),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "notes.create",
            "note.create",
            "notes",
            "local-write",
            {
              title: String(args["title"] ?? ""),
              body: String(args["body"] ?? ""),
              tags: Array.isArray(args["tags"]) ? args["tags"] : [],
              pinned: args["pinned"] === true,
            },
            "store a note locally",
          ),
        }),
    },
    {
      name: "notes.search",
      description: "Search local notes by substring across title, body, and tags.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.1,
      readOnly: true,
      fields: [
        { name: "query", required: true, validate: FieldChecks.string(1, 200), description: "Search text" },
        { name: "limit", required: false, validate: FieldChecks.number(1, 50), description: "Max hits" },
      ],
      dryRun: async (args: ToolArgs) => ok(preview("notes.search", { query: String(args["query"] ?? "") })),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "notes.search",
            "note.search",
            "notes",
            "none",
            { query: String(args["query"] ?? ""), limit: typeof args["limit"] === "number" ? args["limit"] : 10 },
            "return matching notes to the caller",
          ),
        }),
    },
    {
      name: "reminders.set",
      description: "Prepare a local reminder with a message and due time.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.2,
      readOnly: false,
      fields: [
        { name: "message", required: true, validate: FieldChecks.string(1, 240), description: "What to remind" },
        { name: "dueAt", required: true, validate: FieldChecks.epochMs, description: "Due time (epoch ms)" },
        { name: "severity", required: false, validate: FieldChecks.enumOf(["soft", "normal", "hard"]), description: "Importance" },
      ],
      dryRun: async (args: ToolArgs) => ok(preview("reminders.set", { dueAt: args["dueAt"] })),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "reminders.set",
            "reminder.set",
            "reminders",
            "local-write",
            {
              message: String(args["message"] ?? ""),
              dueAt: Number(args["dueAt"]),
              severity: typeof args["severity"] === "string" ? args["severity"] : "normal",
            },
            "store a reminder locally",
          ),
        }),
    },
    {
      name: "reminders.due",
      description: "List reminders that are due now.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.1,
      readOnly: true,
      fields: [{ name: "markDone", required: false, validate: FieldChecks.boolean, description: "Mark surfaced reminders done" }],
      dryRun: async () => ok(preview("reminders.due", {})),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "reminders.due",
            "reminder.due",
            "reminders",
            "none",
            { markDone: args["markDone"] === true },
            "return the due reminders to the caller",
          ),
        }),
    },
    {
      name: "drafts.compose",
      description: "Prepare a local draft for review before anything is sent.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.3,
      readOnly: false,
      fields: [
        { name: "kind", required: true, validate: FieldChecks.enumOf(["email", "message", "post", "note"]), description: "Draft type" },
        { name: "subject", required: true, validate: FieldChecks.string(1, 200), description: "Subject or headline" },
        { name: "body", required: true, validate: FieldChecks.string(1, 12_000), description: "Draft body" },
      ],
      dryRun: async (args: ToolArgs) => ok(preview("drafts.compose", { kind: args["kind"], subject: args["subject"] })),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "drafts.compose",
            "draft.compose",
            "drafts",
            "local-write",
            {
              kind: String(args["kind"] ?? ""),
              subject: String(args["subject"] ?? ""),
              body: String(args["body"] ?? ""),
            },
            "store a draft locally; nothing is sent",
          ),
        }),
    },
    {
      name: "drafts.list",
      description: "List saved drafts, newest first.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.1,
      readOnly: true,
      fields: [{ name: "limit", required: false, validate: FieldChecks.number(1, 100), description: "Max drafts" }],
      dryRun: async () => ok(preview("drafts.list", {})),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "drafts.list",
            "draft.list",
            "drafts",
            "none",
            { limit: typeof args["limit"] === "number" ? args["limit"] : 20 },
            "return the saved drafts to the caller",
          ),
        }),
    },
    {
      name: "state.digest",
      description: "Summarize local tool state for a briefing.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.1,
      readOnly: true,
      fields: [],
      dryRun: async () => ok(preview("state.digest", {})),
      execute: async () =>
        ok({
          intent: intent(
            "state.digest",
            "state.digest",
            "state",
            "none",
            {},
            "return counts of notes, reminders, and drafts",
          ),
        }),
    },
    {
      name: "notes.delete",
      description: "Prepare deletion of a note by id.",
      safety: ToolSafetyClass.Local,
      blastRadius: "single",
      spoonCost: 0.15,
      readOnly: false,
      fields: [{ name: "id", required: true, validate: FieldChecks.string(1, 64), description: "Note id" }],
      dryRun: async (args: ToolArgs) => ok(preview("notes.delete", { id: String(args["id"] ?? "") })),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "notes.delete",
            "note.delete",
            String(args["id"] ?? ""),
            "local-delete",
            { id: String(args["id"] ?? "") },
            "delete one note locally",
          ),
        }),
    },
    {
      name: "reminders.complete",
      description: "Prepare marking a reminder done by id.",
      safety: ToolSafetyClass.Local,
      blastRadius: "single",
      spoonCost: 0.1,
      readOnly: false,
      fields: [{ name: "id", required: true, validate: FieldChecks.string(1, 64), description: "Reminder id" }],
      dryRun: async (args: ToolArgs) => ok(preview("reminders.complete", { id: String(args["id"] ?? "") })),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "reminders.complete",
            "reminder.complete",
            String(args["id"] ?? ""),
            "local-write",
            { id: String(args["id"] ?? "") },
            "mark one reminder done locally",
          ),
        }),
    },
    {
      name: "reminders.upcoming",
      description: "List reminders due within a lookahead window.",
      safety: ToolSafetyClass.Local,
      blastRadius: "none",
      spoonCost: 0.1,
      readOnly: true,
      fields: [
        {
          name: "horizonMs",
          required: false,
          validate: FieldChecks.number(60_000, 2_592_000_000),
          description: "Lookahead window",
        },
      ],
      dryRun: async () => ok(preview("reminders.upcoming", {})),
      execute: async (args: ToolArgs) =>
        ok({
          intent: intent(
            "reminders.upcoming",
            "reminder.upcoming",
            "reminders",
            "none",
            { horizonMs: typeof args["horizonMs"] === "number" ? args["horizonMs"] : 86_400_000 },
            "return upcoming reminders to the caller",
          ),
        }),
    },
  ];

  const registered: string[] = [];
  for (const tool of tools) {
    if (catalog.register(tool).ok) registered.push(tool.name);
  }
  return registered;
}
