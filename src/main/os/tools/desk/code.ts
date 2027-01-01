/**
 * SelfImpulse OS — tools/desk/code
 *
 * The code cluster — `code_runs` table. The sandbox EXECUTES NOTHING
 * DANGEROUS, by construction: shell input trips a content guard (rm / sudo /
 * `cat /etc` → refused, refusal recorded as a failed run); ts/js/python
 * snippets run through a tiny safe evaluator that computes plain arithmetic
 * and literal echo/log lines — anything richer records 'sim sandbox: no
 * execution'. There is no eval, no Function constructor, no network, no disk.
 * `code_review_notes` computes static review findings (todos, debug prints,
 * risky patterns) — also pure analysis.
 */

import { newId } from "@/main/os/kernel/ids";
import type { CodeLanguage, CodeRun } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, echoPayload, errDesk, evalArithmetic, guardedRun, okDesk, pickStr, shellRefused } from "./support";

const LANGUAGES = ["ts", "js", "python", "shell"] as const satisfies readonly CodeLanguage[];

/* ---------------------------------------------------------------- */
/* code_run_sandbox                                                   */
/* ---------------------------------------------------------------- */

const CodeRunSandboxInput = z
  .object({
    language: z.enum(LANGUAGES),
    /** Canonical code payload. */
    code: z.string().optional(),
    /** Planner spelling for the code payload. */
    snippet: z.string().optional(),
    timeoutMs: z.number().int().min(100).max(60_000).optional(),
    projectId: zId.optional(),
  })
  .passthrough();
type CodeRunSandboxArgs = z.infer<typeof CodeRunSandboxInput>;

/**
 * `code_run_sandbox` — record a sandboxed code run. Shell trips the content
 * guard (refused, recorded as a failed run); arithmetic/echo one-liners are
 * computed for real by the safe evaluator; anything else is recorded as
 * 'sim sandbox: no execution' with status done. Level `free` (seed).
 */
const codeRunSandbox: ToolDef<CodeRunSandboxArgs> = {
  name: "code_run_sandbox",
  title: "Code run sandbox",
  description:
    "Run a snippet in the sim sandbox: safe arithmetic/echo evaluation for ts/js/python, " +
    "echo-simulation for shell; dangerous shell input is refused and recorded.",
  space: "desk",
  level: "free",
  reversible: true,
  input: CodeRunSandboxInput,
  preview: (args) => ({
    headline: `Run ${args.language} code in the sandbox (no network, no disk, no eval)`,
    recipient: null,
    amountOrCount: "1 run",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("code_run_sandbox", async () => {
      const codeRuns = tctx.store.table<CodeRun>("code_runs");
      const code = args.code ?? args.snippet ?? "";
      const now = deskNow();
      const base = {
        id: newId.codeRunId(),
        userId: tctx.ctx.userId,
        space: "desk" as const,
        projectId: args.projectId ?? null,
        language: args.language,
        code,
        at: now,
        createdAt: now,
      };

      // Shell: content guard first — rm/sudo//etc reads never execute.
      if (args.language === "shell") {
        if (shellRefused(code)) {
          const refused: CodeRun = {
            ...base,
            result: { stdout: null, stderr: "sandbox policy: command refused", exitCode: 1, durationMs: 0, sandbox: "sim" },
            status: "failed",
          };
          await codeRuns.put(refused);
          return errDesk("policy_denied", "sandbox policy: command refused", { tool: "code_run_sandbox" });
        }
        // Echo-style simulation: stdout mirrors the echoed text of each line.
        const stdout = code
          .split("\n")
          .map((line) => echoPayload(line) ?? "")
          .filter((line) => line !== "")
          .join("\n");
        const run: CodeRun = {
          ...base,
          result: { stdout: stdout === "" ? null : stdout, stderr: null, exitCode: 0, durationMs: 0, sandbox: "sim" },
          status: "done",
        };
        await codeRuns.put(run);
        return okDesk(`sandbox run (shell, sim echo) exit 0: ${stdout === "" ? "no output" : stdout}`, {
          runId: run.id,
          language: "shell",
          exitCode: 0,
          stdout: run.result.stdout,
          sandbox: "sim",
        });
      }

      // ts/js/python: pure-literal arithmetic is genuinely computed…
      const trimmed = code.trim().replace(/;+$/, "");
      const arithmetic = evalArithmetic(trimmed);
      if (arithmetic !== null) {
        const run: CodeRun = {
          ...base,
          result: { stdout: String(arithmetic), stderr: null, exitCode: 0, durationMs: 0, sandbox: "sim" },
          status: "done",
        };
        await codeRuns.put(run);
        return okDesk(`sandbox run (${args.language}) exit 0: ${arithmetic}`, {
          runId: run.id,
          language: args.language,
          exitCode: 0,
          stdout: run.result.stdout,
          sandbox: "sim",
        });
      }

      // …a single echo/log line is echoed verbatim…
      const echoed = echoPayload(trimmed);
      if (echoed !== null) {
        const run: CodeRun = {
          ...base,
          result: { stdout: echoed, stderr: null, exitCode: 0, durationMs: 0, sandbox: "sim" },
          status: "done",
        };
        await codeRuns.put(run);
        return okDesk(`sandbox run (${args.language}) exit 0: ${echoed}`, {
          runId: run.id,
          language: args.language,
          exitCode: 0,
          stdout: run.result.stdout,
          sandbox: "sim",
        });
      }

      // …anything richer is honestly NOT executed.
      const run: CodeRun = {
        ...base,
        result: { stdout: "sim sandbox: no execution", stderr: null, exitCode: 0, durationMs: 0, sandbox: "sim" },
        status: "done",
      };
      await codeRuns.put(run);
      return okDesk(`sandbox run (${args.language}): sim sandbox: no execution`, {
        runId: run.id,
        language: args.language,
        exitCode: 0,
        stdout: run.result.stdout,
        sandbox: "sim",
      });
    }),
};

/* ---------------------------------------------------------------- */
/* code_review_notes                                                  */
/* ---------------------------------------------------------------- */

const CodeReviewNotesInput = z
  .object({
    code: z.string().optional(),
    runId: zId.optional(),
    projectId: zId.optional(),
  })
  .passthrough();
type CodeReviewNotesArgs = z.infer<typeof CodeReviewNotesInput>;

/**
 * `code_review_notes` — static review findings computed from the code text:
 * TODO/FIXME markers, leftover debug prints, risky constructs (eval, dynamic
 * require, shell rm/sudo), `any` types in ts, very long lines. Pure analysis,
 * no execution. Level `free`.
 */
const codeReviewNotes: ToolDef<CodeReviewNotesArgs> = {
  name: "code_review_notes",
  title: "Code review notes",
  description: "Produce static code-review notes (todos, debug prints, risky patterns) from a snippet or a stored run.",
  space: "desk",
  level: "free",
  reversible: true,
  input: CodeReviewNotesInput,
  preview: (args) => ({
    headline: `Review code${args.runId !== undefined ? ` from run ${args.runId}` : ""} — static notes only`,
    recipient: null,
    amountOrCount: "review notes",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("code_review_notes", async () => {
      let code = args.code ?? null;
      if (code === null && args.runId !== undefined) {
        const codeRuns = tctx.store.table<CodeRun>("code_runs");
        const run = await codeRuns.get(args.runId);
        if (run === null || run.space !== "desk") {
          return errDesk("not_found", `code run '${args.runId}' not found`, { tool: "code_review_notes" });
        }
        code = run.code;
      }
      if (code === null) {
        return errDesk("bad_request", "nothing to review — pass code or a runId", { tool: "code_review_notes" });
      }

      const lines = code.split("\n");
      const notes: string[] = [];
      let todos = 0;
      let debug = 0;
      let risky = 0;

      lines.forEach((line, index) => {
        const lineno = index + 1;
        const todo = /\b(TODO|FIXME|HACK)\b/.exec(line);
        if (todo !== null) {
          todos += 1;
          notes.push(`L${lineno}: ${todo[1]} marker left in the code — resolve or ticket it.`);
        }
        if (/\b(console\.log|print\()\s*"?[^)]*"?/.test(line) && !/^\s*#/.test(line)) {
          debug += 1;
          notes.push(`L${lineno}: debug print present — strip before delivery.`);
        }
        if (/\beval\(|new Function\(|child_process|\.exec\(|dangerouslySetInnerHTML/.test(line)) {
          risky += 1;
          notes.push(`L${lineno}: risky construct (eval/dynamic execution) — untrusted input must never reach it.`);
        }
        if (/\bany\b\s*[;)=,<]/.test(line)) {
          notes.push(`L${lineno}: 'any' weakens the type — replace with a concrete type.`);
        }
        if (/\b(rm|sudo)\b|\/etc\//.test(line)) {
          risky += 1;
          notes.push(`L${lineno}: shell-destructive token — keep it out of delivered code paths.`);
        }
        if (line.length > 120) {
          notes.push(`L${lineno}: line over 120 chars — wrap for reviewability.`);
        }
      });

      if (notes.length === 0) notes.push("No static findings on this snippet — clean pass at the patterns checked.");
      return okDesk(`code review: ${notes.length} findings (todos ${todos}, debug ${debug}, risky ${risky})`, {
        findings: notes.length,
        todos,
        debug,
        risky,
        notes,
      });
    }),
};

/** The code cluster. */
export const CODE_TOOLS: readonly ToolDef[] = [codeRunSandbox, codeReviewNotes];
