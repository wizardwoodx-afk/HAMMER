// runtime/scratchpad.ts — the workspace scratchpad (Spec §5.1 U1, §4.2 C2).
/**
 * Every run owns `<workspaceRoot>/.co-work/runs/<runId>/` with the fixed
 * layout `todo.md`, `notes.md`, `artifacts/`, `results/`. The scratchpad is
 * the human-transparent state channel: the agent externalizes its plan and
 * running facts here, and a human may open todo.md or notes.md MID-RUN and
 * edit them — {@link WorkspaceScratchpad.readTodo} flags user edits via
 * mtime comparison against the last write WE performed, so the runtime can
 * surface a plan review instead of silently clobbering the user's intent.
 *
 * All paths are confined: run-scoped files resolve through the tools
 * module's `resolveWithin` guard (pathGuard-style, CONVENTIONS §6) — a
 * hostile runId can never escape `.co-work/runs/`.
 */

import type { HostFs } from "../host/types";
import type { Plan } from "../shared/plan";
import { planToTodoMd } from "../shared/plan";
import { EngineError } from "../shared/errors";
import { resolveWithin } from "../tools";
import type { EventPayloadMap } from "../events/schema";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Payload shape of the `note.appended` event (exact catalog match). */
export type NoteAppendedPayload = EventPayloadMap["note.appended"];

/** Result of reading todo.md with user-edit detection. */
export interface TodoReadResult {
  /** File content ("" when the file does not exist yet). */
  content: string;
  /** True when the on-disk mtime is newer than our last write — a human
   * (or an external process) edited the file since we wrote it. */
  userEdited: boolean;
  /** Absolute path of the todo file. */
  path: string;
}

/** Outcome of a scratchpad directory bootstrap. */
export interface ScratchpadLayout {
  controlDir: string;
  runDir: string;
  todoPath: string;
  notesPath: string;
  artifactsDir: string;
  resultsDir: string;
}

/** Thrown when a path construction escapes the workspace (programmer/host error). */
export class ScratchpadPathError extends EngineError {
  constructor(path: string, message: string) {
    super("runtime.scratchpad_escape", `Scratchpad path "${path}" is not confined: ${message}`, {
      path,
    }, { operational: false });
  }
}

// ---------------------------------------------------------------------------
// The scratchpad
// ---------------------------------------------------------------------------

/**
 * Owns the `.co-work` control tree of ONE workspace. Construct once per
 * composition (it is run-agnostic; every method takes the runId) and share
 * across runs of the same workspace root.
 */
export class WorkspaceScratchpad {
  private readonly root: string;
  private readonly fs: HostFs;
  private readonly nowIso: () => string;
  /** runId → mtime (epoch ms) of the last todo.md write WE performed. */
  private readonly lastTodoWrite = new Map<string, number>();

  /**
   * @param workspaceRoot - absolute workspace root.
   * @param fs - host filesystem port.
   * @param nowIso - injected clock (CONVENTIONS §5 — never `Date.now` inline).
   */
  constructor(workspaceRoot: string, fs: HostFs, nowIso: () => string) {
    if (!workspaceRoot || typeof workspaceRoot !== "string") {
      throw new EngineError("runtime.scratchpad", "workspaceRoot must be a non-empty string");
    }
    this.root = workspaceRoot;
    this.fs = fs;
    this.nowIso = nowIso;
  }

  // -- paths ---------------------------------------------------------------

  /** The workspace's `.co-work` control directory. */
  controlDir(): string {
    return this.confine(".co-work");
  }

  /** Absolute path of a run's todo.md. */
  todoPath(runId: string): string {
    return this.confine(`.co-work/runs/${encodeURIComponent(runId)}/todo.md`);
  }

  /** Absolute path of a run's notes.md. */
  notesPath(runId: string): string {
    return this.confine(`.co-work/runs/${encodeURIComponent(runId)}/notes.md`);
  }

  /** Absolute path of a run's scratchpad directory. */
  runDir(runId: string): string {
    return this.confine(`.co-work/runs/${encodeURIComponent(runId)}`);
  }

  /**
   * Confine a workspace-relative path: reject `..` traversal and absolute
   * escapes BEFORE it ever reaches the host fs (CONVENTIONS §6).
   */
  private confine(relative: string): string {
    const guard = resolveWithin(this.root, relative);
    if (!guard.ok) {
      throw new ScratchpadPathError(relative, guard.message);
    }
    return guard.abs;
  }

  // -- bootstrap -------------------------------------------------------------

  /**
   * Ensure the full scratchpad layout for a run: `.co-work/`, the run dir,
   * `artifacts/`, `results/`, plus empty `todo.md`/`notes.md` seeds.
   *
   * Idempotent and failure-tolerant: a host fs error surfaces as a thrown
   * EngineError (a run without its scratchpad cannot follow the Spec §3.3
   * protocol — better to fail loudly at start than mid-execution).
   *
   * @param runId - the run being bootstrapped.
   * @returns the created layout (paths resolved and confined).
   */
  async ensure(runId: string): Promise<ScratchpadLayout> {
    const layout: ScratchpadLayout = {
      controlDir: this.controlDir(),
      runDir: this.runDir(runId),
      todoPath: this.todoPath(runId),
      notesPath: this.notesPath(runId),
      artifactsDir: this.confine(`.co-work/runs/${encodeURIComponent(runId)}/artifacts`),
      resultsDir: this.confine(`.co-work/runs/${encodeURIComponent(runId)}/results`),
    };
    for (const dir of [layout.controlDir, layout.runDir, layout.artifactsDir, layout.resultsDir]) {
      const made = await this.fs.mkdir(dir, { recursive: true });
      if (!made.ok) {
        throw new EngineError(
          "runtime.scratchpad",
          `Could not create scratchpad directory ${dir}: ${made.message}`,
          { dir, code: made.code },
        );
      }
    }
    // Seed empty note/todo files only when absent — never clobber a resumed
    // run's surviving checklist (the resume path keeps user edits).
    for (const file of [layout.todoPath, layout.notesPath]) {
      if (!(await this.fs.exists(file))) {
        const wrote = await this.fs.writeFile(file, "", { createDirs: true });
        if (!wrote.ok) {
          throw new EngineError(
            "runtime.scratchpad",
            `Could not seed scratchpad file ${file}: ${wrote.message}`,
            { file, code: wrote.code },
          );
        }
      }
    }
    return layout;
  }

  // -- todo.md ----------------------------------------------------------------

  /**
   * Render the initial todo.md from a freshly approved plan and record the
   * write time (the user-edit baseline).
   *
   * @param runId - the run.
   * @param plan - the plan revision to render.
   */
  async initTodo(runId: string, plan: Plan): Promise<void> {
    await this.writeTodo(runId, planToTodoMd(plan), "planner");
  }

  /**
   * Write todo.md content and refresh the user-edit baseline.
   *
   * @param runId - the run.
   * @param content - the full todo.md text.
   * @param _trigger - which component wrote (audit context only).
   */
  async writeTodo(runId: string, content: string, _trigger: "planner" | "executor" | "user" | "restore"): Promise<void> {
    const path = this.todoPath(runId);
    const wrote = await this.fs.writeFile(path, content, { createDirs: true });
    if (!wrote.ok) {
      // WHY throw: the todo protocol is load-bearing for the plan review
      // gate; a silent skip would desync the UI from the run.
      throw new EngineError(
        "runtime.scratchpad",
        `Could not write todo.md at ${path}: ${wrote.message}`,
        { path, code: wrote.code },
      );
    }
    const stat = await this.fs.stat(path);
    this.lastTodoWrite.set(runId, stat ? Date.parse(stat.modifiedAt) || 0 : 0);
  }

  /**
   * Read todo.md with user-edit detection: when the on-disk mtime is newer
   * than the last write WE recorded, a human edited the checklist mid-run
   * (Spec §4.2 — the ultimate human-in-the-loop channel).
   *
   * @param runId - the run.
   * @returns content + `userEdited` flag (false when the file is missing).
   */
  async readTodo(runId: string): Promise<TodoReadResult> {
    const path = this.todoPath(runId);
    if (!(await this.fs.exists(path))) {
      return { content: "", userEdited: false, path };
    }
    const read = await this.fs.readFile(path);
    if (!read.ok) {
      return { content: "", userEdited: false, path };
    }
    const stat = await this.fs.stat(path);
    const mtime = stat ? Date.parse(stat.modifiedAt) || 0 : 0;
    const baseline = this.lastTodoWrite.get(runId) ?? 0;
    return { content: read.content, userEdited: mtime > baseline, path };
  }

  /** Forget the user-edit baseline for a run (terminal cleanup). */
  forgetTodoBaseline(runId: string): void {
    this.lastTodoWrite.delete(runId);
  }

  // -- notes.md -----------------------------------------------------------------

  /**
   * Append a note line to notes.md and produce the `note.appended` payload
   * for the ledger. The note text rides in the payload (`note` field) so
   * replays and the history projection can show it; the digest is the
   * tamper-evident reference.
   *
   * @param runId - the run.
   * @param source - who wrote the note.
   * @param text - the note body (clipped to NOTE_PAYLOAD_MAX_CHARS).
   * @param digest - content digest fn (the ledger's `payloadDigest`).
   * @returns the exact `note.appended` payload (caller appends it).
   */
  async appendNote(
    runId: string,
    source: NoteAppendedPayload["source"],
    text: string,
    digest: (value: unknown) => string,
  ): Promise<NoteAppendedPayload> {
    const path = this.notesPath(runId);
    const line = `[${this.nowIso()}] ${source}: ${text.trim()}\n`;
    const appended = await this.fs.appendFile(path, line);
    if (!appended.ok) {
      // Notes are advisory: record the failure in the payload itself rather
      // than throwing — the run continues, the note is visibly absent.
      // SAFETY: textDigest is provided by the caller's digest fn (≥8 chars).
      return { source, textDigest: digest(text) };
    }
    return {
      source,
      textDigest: digest(text),
      note: text.length > NOTE_PAYLOAD_MAX_CHARS ? `${text.slice(0, NOTE_PAYLOAD_MAX_CHARS - 1)}…` : text,
    };
  }

  /** Read notes.md ("" when missing) — the notes.read tool's backing store. */
  async readNotes(runId: string): Promise<string> {
    const path = this.notesPath(runId);
    if (!(await this.fs.exists(path))) return "";
    const read = await this.fs.readFile(path);
    return read.ok ? read.content : "";
  }
}

/** Max characters of a note carried inside the `note.appended` payload. */
export const NOTE_PAYLOAD_MAX_CHARS = 2000;
