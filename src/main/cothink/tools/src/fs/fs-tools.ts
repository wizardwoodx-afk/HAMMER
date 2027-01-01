/**
 * Built-in filesystem tools: list, read, search, create, edit, move, delete.
 *
 * Every tool is narrow, schema-validated, capability-scoped, and declares
 * its risk and side effects. Writes go through the staged writer; delete is
 * destructive and therefore denied by policy unless the user enables step-up.
 */

import { z } from "zod/v3";
import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  contentHashOfUtf8,
  type AgentTool,
  type ToolDescription,
  type ToolExecutionContext,
  type ToolProvenance,
  type ToolResult,
} from "@co-think/contracts";
import { PAGINATION_DEFAULTS } from "@co-think/contracts";
import { IGNORED_ENTRY_NAMES, isProbablyTextFile, type ScopedFs, type ScopedReadResult } from "./fs-capability.js";
import type { StagedWriter, StagedWrite } from "./staged-writer.js";

const COMMON_PROVENANCE_VERSION = "cowork-tools-1.0.0";

function prov(resource: string, operation: string, at: string, digests: readonly string[]): ToolProvenance {
  return { resource, operation, observedAt: at, toolVersion: COMMON_PROVENANCE_VERSION, contentDigests: [...digests], extra: {} };
}

function fail(errorCode: Parameters<typeof toolError>[0], userSafeMessage: string, detail: string): ToolResult<never> {
  return toolError(errorCode, userSafeMessage, detail);
}

function toolError(errorCode: ToolErrorCodeFor, userSafeMessage: string, detail: string): ToolResult<never> {
  return {
    status: "error",
    errorCode,
    userSafeMessage,
    detail,
  };
}

type ToolErrorCodeFor =
  | "tool/invalid-arguments"
  | "tool/execution-failed"
  | "tool/timeout"
  | "tool/cancelled"
  | "tool/target-missing"
  | "tool/target-changed"
  | "tool/output-limit-exceeded"
  | "tool/reconciliation-needed"
  | "tool/mcp-transport-failed"
  | "policy/no-grant"
  | "policy/path-escapes-root"
  | "policy/network-denied"
  | "policy/ssrf-blocked";

/* ------------------------------------------------------------------ *
 * fs.list
 * ------------------------------------------------------------------ */

const ListInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    depth: z.number().int().min(1).max(4).default(1),
    includeHidden: z.boolean().default(false),
    pageSize: z.number().int().min(1).max(PAGINATION_DEFAULTS.maxPageSize).default(PAGINATION_DEFAULTS.defaultPageSize),
    offset: z.number().int().nonnegative().default(0),
  })
  .strict();

const ListEntrySchema = z
  .object({
    name: z.string().max(1024),
    path: z.string().max(4096),
    kind: z.enum(["file", "directory", "other"]),
    size: z.number().int().nonnegative(),
  })
  .strict();

const ListOutputSchema = z
  .object({
    rootPath: z.string().max(4096),
    entries: z.array(ListEntrySchema).max(PAGINATION_DEFAULTS.maxPageSize),
    totalScanned: z.number().int().nonnegative(),
    truncated: z.boolean(),
    nextOffset: z.number().int().nonnegative().nullable(),
  })
  .strict();

export type FsListInput = z.infer<typeof ListInputSchema>;
export type FsListOutput = z.infer<typeof ListOutputSchema>;

export class FsListTool implements AgentTool<FsListInput, FsListOutput> {
  readonly id = "fs.list";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.list"] as const;
  readonly inputSchema = ListInputSchema;
  readonly outputSchema = ListOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "List folder entries",
      purpose: "List files and folders directly inside a granted folder, with pagination.",
      inputShape: "{ path: absolute path inside a granted folder; depth 1-4; pageSize; offset }",
      outputShape: "{ rootPath, entries[{name, path, kind, size}], totalScanned, truncated, nextOffset }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "outside-granted-folder"],
      examples: ['{"path": "/Users/me/Projects/Notes", "depth": 1}'],
      supportsDryRun: false,
      supportsPagination: true,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsListInput, ctx: ToolExecutionContext): Promise<ToolResult<FsListOutput>> {
    const checked = this.fs.check("list", input.path);
    const collected: z.infer<typeof ListEntrySchema>[] = [];
    let totalScanned = 0;
    let truncated = false;

    const walk = (dir: string, depth: number): void => {
      if (ctx.signal.aborted) {
        return;
      }
      let dirents: nodeFs.Dirent[];
      try {
        dirents = nodeFs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const dirent of dirents) {
        if (!input.includeHidden && dirent.name.startsWith(".")) {
          continue;
        }
        if (IGNORED_ENTRY_NAMES.has(dirent.name)) {
          continue;
        }
        totalScanned += 1;
        const full = nodePath.join(dir, dirent.name);
        const kind = dirent.isFile() ? "file" : dirent.isDirectory() ? "directory" : "other";
        let size = 0;
        if (kind === "file") {
          try {
            size = nodeFs.statSync(full).size;
          } catch {
            size = 0;
          }
        }
        if (totalScanned > input.offset && collected.length < input.pageSize) {
          collected.push({ name: dirent.name, path: full, kind, size });
        }
        if (totalScanned >= input.offset + input.pageSize && collected.length >= input.pageSize) {
          truncated = true;
          return;
        }
        if (kind === "directory" && depth + 1 < input.depth) {
          walk(full, depth + 1);
        }
      }
    };

    walk(checked.path, 0);
    const nextOffset = truncated ? input.offset + input.pageSize : null;
    return {
      status: "ok",
      output: {
        rootPath: checked.path,
        entries: collected,
        totalScanned,
        truncated,
        nextOffset,
      },
      provenance: prov(checked.root, "filesystem.list", ctx.now(), []),
      truncated: false,
      bytes: collected.length * 120,
    };
  }
}

/* ------------------------------------------------------------------ *
 * fs.read
 * ------------------------------------------------------------------ */

const ReadInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    maxBytes: z.number().int().min(1).max(PAGINATION_DEFAULTS.maxFileBytesForRead).default(PAGINATION_DEFAULTS.maxTotalOutputBytes),
    startLine: z.number().int().nonnegative().default(0),
    maxLines: z.number().int().min(1).max(20_000).default(2000),
  })
  .strict();

const ReadOutputSchema = z
  .object({
    path: z.string().max(4096),
    contentHash: z.string().min(1),
    totalBytes: z.number().int().nonnegative(),
    returnedBytes: z.number().int().nonnegative(),
    truncated: z.boolean(),
    lineRange: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).strict(),
    totalLines: z.number().int().nonnegative(),
    text: z.string().max(PAGINATION_DEFAULTS.maxTotalOutputBytes),
  })
  .strict();

export type FsReadInput = z.infer<typeof ReadInputSchema>;
export type FsReadOutput = z.infer<typeof ReadOutputSchema>;

export class FsReadTool implements AgentTool<FsReadInput, FsReadOutput> {
  readonly id = "fs.read";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.read"] as const;
  readonly inputSchema = ReadInputSchema;
  readonly outputSchema = ReadOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Read file content",
      purpose: "Read a bounded slice of a text file inside a granted folder, with content hash for provenance.",
      inputShape: "{ path; maxBytes; startLine; maxLines }",
      outputShape: "{ path, contentHash, totalBytes, returnedBytes, truncated, lineRange, totalLines, text }",
      risk: "read",
      sideEffects: [],
      errorModes: ["target-missing", "not-a-regular-file", "outside-granted-folder"],
      examples: ['{"path": "/Users/me/Projects/Notes/todo.md", "maxLines": 400}'],
      supportsDryRun: false,
      supportsPagination: true,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsReadInput, ctx: ToolExecutionContext): Promise<ToolResult<FsReadOutput>> {
    const checked = this.fs.check("read", input.path);
    const name = checked.path.split("/").pop() ?? "";
    if (!isProbablyTextFile(name)) {
      // Binary-ish files still readable but flagged: we read bytes and
      // decode lossily; the hash is over raw bytes.
      const bytes = this.fs.readBytes("read", checked.path, Math.min(input.maxBytes, 1_048_576));
      const lossy = Buffer.from(bytes.bytes).toString("utf8");
      return {
        status: "partial",
        output: {
          path: checked.path,
          contentHash: bytes.hash,
          totalBytes: bytes.bytes.length,
          returnedBytes: bytes.bytes.length,
          truncated: bytes.truncated,
          lineRange: { start: 0, end: 0 },
          totalLines: 0,
          text: `[[binary/unknown-format file; lossy decode]] ${lossy.slice(0, 2000)}`,
        },
        provenance: prov(checked.path, "filesystem.read", ctx.now(), [bytes.hash]),
        truncated: true,
        bytes: bytes.bytes.length,
        warning: "Non-text file returned as lossy preview",
      };
    }
    const read: ScopedReadResult = this.fs.readText("read", checked.path, Math.min(input.maxBytes, PAGINATION_DEFAULTS.maxFileBytesForRead));
    const allLines = read.text.length === 0 ? [] : splitKeep(read.text);
    const start = Math.min(input.startLine, allLines.length);
    const end = Math.min(start + input.maxLines, allLines.length);
    const slice = allLines.slice(start, end);
    const text = slice.join("\n");
    const returnedBytes = Buffer.byteLength(text, "utf8");
    return {
      status: "ok",
      output: {
        path: checked.path,
        contentHash: read.contentHash,
        totalBytes: read.bytes,
        returnedBytes,
        truncated: read.truncated || end < allLines.length,
        lineRange: { start, end },
        totalLines: allLines.length,
        text,
      },
      provenance: prov(checked.path, "filesystem.read", ctx.now(), [read.contentHash]),
      truncated: read.truncated || end < allLines.length,
      bytes: returnedBytes,
    };
  }
}

function splitKeep(text: string): string[] {
  const normalized = text.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/* ------------------------------------------------------------------ *
 * fs.search
 * ------------------------------------------------------------------ */

const SearchInputSchema = z
  .object({
    query: z.string().min(1).max(500),
    root: z.string().min(1).max(4096),
    maxResults: z.number().int().min(1).max(200).default(50),
    maxContextChars: z.number().int().min(40).max(1200).default(220),
    regex: z.boolean().default(false),
  })
  .strict();

const SearchHitSchema = z
  .object({
    path: z.string().max(4096),
    lineNo: z.number().int().nonnegative(),
    excerpt: z.string().max(2000),
    score: z.number(),
    matchKind: z.enum(["substring", "regex", "filename"]),
  })
  .strict();

const SearchOutputSchema = z
  .object({
    query: z.string().max(500),
    rootPath: z.string().max(4096),
    hits: z.array(SearchHitSchema).max(200),
    filesScanned: z.number().int().nonnegative(),
    truncated: z.boolean(),
  })
  .strict();

export type FsSearchInput = z.infer<typeof SearchInputSchema>;
export type FsSearchOutput = z.infer<typeof SearchOutputSchema>;

/**
 * Bounded grep-style search: walks granted roots, scans text files with a
 * length guard, and optionally treats the query as a regex (with size caps
 * against pathological patterns).
 */
export class FsSearchTool implements AgentTool<FsSearchInput, FsSearchOutput> {
  readonly id = "fs.search";
  readonly risk = "read" as const;
  readonly operations = ["filesystem.search"] as const;
  readonly inputSchema = SearchInputSchema;
  readonly outputSchema = SearchOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Search in granted folders",
      purpose: "Find text inside files of a granted folder; returns line excerpts with paths.",
      inputShape: "{ query; root; maxResults; maxContextChars; regex }",
      outputShape: "{ query, rootPath, hits[{path, lineNo, excerpt, score, matchKind}], filesScanned, truncated }",
      risk: "read",
      sideEffects: [],
      errorModes: ["outside-granted-folder", "regex-too-complex"],
      examples: ['{"query": "invoice total", "root": "/Users/me/Projects/Notes"}'],
      supportsDryRun: false,
      supportsPagination: false,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsSearchInput, ctx: ToolExecutionContext): Promise<ToolResult<FsSearchOutput>> {
    const checked = this.fs.check("search", input.root);
    const lowerQuery = input.query.toLowerCase();
    let matcher: ((line: string) => boolean) | null = null;
    if (input.regex) {
      if (input.query.length > 120) {
        return fail("tool/invalid-arguments", "That search pattern is too complex.", "regex longer than 120 chars rejected");
      }
      try {
        const regex = new RegExp(input.query, "iu");
        matcher = (line) => regex.test(line);
      } catch {
        return fail("tool/invalid-arguments", "That search pattern is not a valid regular expression.", "regex compile failed");
      }
    }

    const hits: z.infer<typeof SearchHitSchema>[] = [];
    let filesScanned = 0;
    let truncated = false;

    const walk = (dir: string, depth: number): void => {
      if (ctx.signal.aborted || truncated) {
        return;
      }
      if (depth > 12) {
        return;
      }
      let dirents: nodeFs.Dirent[];
      try {
        dirents = nodeFs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of dirents) {
        if (IGNORED_ENTRY_NAMES.has(dirent.name)) {
          continue;
        }
        const full = nodePath.join(dir, dirent.name);
        if (dirent.isDirectory()) {
          walk(full, depth + 1);
          continue;
        }
        if (!dirent.isFile()) {
          continue;
        }
        if (dirent.name.toLowerCase().includes(lowerQuery) && hits.length < input.maxResults) {
          hits.push({
            path: full,
            lineNo: 0,
            excerpt: `filename match: ${dirent.name}`,
            score: 1.5,
            matchKind: "filename",
          });
        }
        if (!isProbablyTextFile(dirent.name)) {
          continue;
        }
        let stat: nodeFs.Stats;
        try {
          stat = nodeFs.statSync(full);
        } catch {
          continue;
        }
        if (stat.size > 5_242_880) {
          continue;
        }
        filesScanned += 1;
        let text: string;
        try {
          text = nodeFs.readFileSync(full, "utf8");
        } catch {
          continue;
        }
        const lines = splitKeep(text);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]!;
          if (line.length > PAGINATION_DEFAULTS.maxLineLength) {
            continue;
          }
          const matched = matcher !== null ? matcher(line) : line.toLowerCase().includes(lowerQuery);
          if (matched) {
            hits.push({
              path: full,
              lineNo: i + 1,
              excerpt: truncateMiddle(line, input.maxContextChars),
              score: 1,
              matchKind: matcher !== null ? "regex" : "substring",
            });
            if (hits.length >= input.maxResults) {
              truncated = true;
              return;
            }
          }
        }
      }
    };

    walk(checked.path, 0);
    return {
      status: "ok",
      output: {
        query: input.query,
        rootPath: checked.path,
        hits,
        filesScanned,
        truncated,
      },
      provenance: prov(checked.root, "filesystem.search", ctx.now(), []),
      truncated,
      bytes: hits.reduce((sum, hit) => sum + hit.excerpt.length, 0),
    };
  }
}

function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const half = Math.floor((maxChars - 3) / 2);
  return `${text.slice(0, half)}...${text.slice(text.length - half)}`;
}

/* ------------------------------------------------------------------ *
 * fs.create / fs.edit / fs.move / fs.delete
 * ------------------------------------------------------------------ */

const WriteInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    content: z.string().max(8_388_608),
    overwrite: z.boolean().default(false),
  })
  .strict();

const WritePreviewSchema = z
  .object({
    mode: z.enum(["create", "overwrite"]),
    path: z.string().max(4096),
    diff: z.string().max(400_000),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    newHash: z.string().min(1),
    newBytes: z.number().int().nonnegative(),
    originalHash: z.string().nullable(),
    staged: z.boolean(),
  })
  .strict();

const WriteCommitSchema = WritePreviewSchema.extend({
  committed: z.boolean(),
  backupPath: z.string().max(4096).nullable(),
});

export type FsWriteInput = z.infer<typeof WriteInputSchema>;
export type FsWriteOutput = z.infer<typeof WriteCommitSchema>;

/**
 * fs.create: write a NEW file. Overwriting an existing file through create
 * is refused; use fs.edit for that (different risk story and approval flow).
 */
export class FsCreateTool implements AgentTool<FsWriteInput, FsWriteOutput> {
  readonly id = "fs.create";
  readonly risk = "reversible-write" as const;
  // The staged-commit mechanism performs an atomic rename over the target,
  // which policy models as an edit of the granted tree alongside the create.
  readonly operations = ["filesystem.create", "filesystem.edit"] as const;
  readonly inputSchema = WriteInputSchema;
  readonly outputSchema = WriteCommitSchema;

  constructor(
    private readonly fs: ScopedFs,
    private readonly writer: StagedWriter,
  ) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Create a new file",
      purpose: "Create a new file with the given content inside a granted folder. Existing files are never overwritten.",
      inputShape: "{ path; content; overwrite: false }",
      outputShape: "{ mode, path, diff, additions, deletions, newHash, newBytes, originalHash, staged, committed?, backupPath? }",
      risk: "reversible-write",
      sideEffects: ["creates a new file (backup/undo supported)"],
      errorModes: ["file-already-exists", "outside-granted-folder", "stale-target"],
      examples: ['{"path": "/Users/me/Projects/Notes/draft.md", "content": "# Draft\\n"}'],
      supportsDryRun: true,
      supportsPagination: false,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsWriteInput, ctx: ToolExecutionContext): Promise<ToolResult<FsWriteOutput>> {
    if (input.overwrite) {
      return fail("tool/invalid-arguments", "fs.create never overwrites; use fs.edit to change an existing file.", "overwrite=true refused");
    }
    const stat = this.fs.stat("create", input.path);
    if (stat.exists) {
      return fail("tool/invalid-arguments", "That file already exists. Use the edit tool to change it.", `exists: ${input.path.slice(0, 80)}`);
    }
    const staged: StagedWrite = this.writer.stage({
      actionId: ctx.actionId,
      targetPath: input.path,
      newContent: input.content,
      at: ctx.now(),
    });
    if (ctx.dryRun) {
      return {
        status: "ok",
        output: {
          mode: "create",
          path: staged.targetPath,
          diff: staged.diffText,
          additions: staged.diffStats.additions,
          deletions: staged.diffStats.deletions,
          newHash: staged.newHash,
          newBytes: staged.newBytes,
          originalHash: null,
          staged: true,
          committed: false,
          backupPath: null,
        },
        provenance: prov(staged.targetPath, "filesystem.create.preview", ctx.now(), [staged.newHash]),
        truncated: false,
        bytes: staged.diffText.length,
      };
    }
    const commit = this.writer.commit(ctx.actionId, ctx.now());
    return {
      status: "ok",
      output: {
        mode: "create",
        path: commit.targetPath,
        diff: staged.diffText,
        additions: staged.diffStats.additions,
        deletions: staged.diffStats.deletions,
        newHash: commit.committedHash,
        newBytes: commit.bytes,
        originalHash: null,
        staged: false,
        committed: true,
        backupPath: commit.backupPath,
      },
      provenance: prov(commit.targetPath, "filesystem.create.commit", ctx.now(), [commit.committedHash]),
      truncated: false,
      bytes: commit.bytes,
    };
  }
}

const EditInputSchema = WriteInputSchema.omit({ overwrite: true }).extend({
  expectedOriginalHash: z.string().min(1).max(80).nullable().default(null),
});

export type FsEditInput = z.infer<typeof EditInputSchema>;

/**
 * fs.edit: change an existing file via staged write. The expectedOriginalHash
 * argument, when provided, is checked again at commit time so a file changed
 * after preview forces a fresh approval.
 */
export class FsEditTool implements AgentTool<FsEditInput, FsWriteOutput> {
  readonly id = "fs.edit";
  readonly risk = "reversible-write" as const;
  readonly operations = ["filesystem.edit"] as const;
  readonly inputSchema = EditInputSchema;
  readonly outputSchema = WriteCommitSchema;

  constructor(
    private readonly fs: ScopedFs,
    private readonly writer: StagedWriter,
  ) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Edit an existing file",
      purpose: "Replace the content of an existing file inside a granted folder. Shows a diff preview; keeps a backup; supports undo.",
      inputShape: "{ path; content; expectedOriginalHash?: hash-from-read }",
      outputShape: "{ mode: 'overwrite', path, diff, additions, deletions, newHash, newBytes, originalHash, staged, committed?, backupPath? }",
      risk: "reversible-write",
      sideEffects: ["overwrites an existing local file (backup kept, undo supported)"],
      errorModes: ["target-missing", "stale-target", "outside-granted-folder"],
      examples: ['{"path": "/Users/me/Projects/Notes/todo.md", "content": "# Updated list\\n"}'],
      supportsDryRun: true,
      supportsPagination: false,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsEditInput, ctx: ToolExecutionContext): Promise<ToolResult<FsWriteOutput>> {
    const stat = this.fs.stat("edit", input.path);
    if (!stat.exists || !stat.isFile) {
      return fail("tool/target-missing", "That file does not exist (or is not a regular file). Use fs.create for new files.", `missing: ${input.path.slice(0, 80)}`);
    }
    if (input.expectedOriginalHash !== null) {
      const current = contentHashOfUtf8(nodeFs.readFileSync(stat.realPath, "utf8"));
      if (current !== input.expectedOriginalHash) {
        return fail(
          "tool/target-changed",
          "The file changed since it was read. Re-read it and try again.",
          `hash mismatch at stage time: expected ${input.expectedOriginalHash.slice(0, 12)} got ${current.slice(0, 12)}`,
        );
      }
    }
    const staged = this.writer.stage({
      actionId: ctx.actionId,
      targetPath: input.path,
      newContent: input.content,
      at: ctx.now(),
    });
    if (ctx.dryRun) {
      return {
        status: "ok",
        output: {
          mode: "overwrite",
          path: staged.targetPath,
          diff: staged.diffText,
          additions: staged.diffStats.additions,
          deletions: staged.diffStats.deletions,
          newHash: staged.newHash,
          newBytes: staged.newBytes,
          originalHash: staged.originalHash,
          staged: true,
          committed: false,
          backupPath: null,
        },
        provenance: prov(staged.targetPath, "filesystem.edit.preview", ctx.now(), [staged.originalHash ?? "", staged.newHash]),
        truncated: false,
        bytes: staged.diffText.length,
      };
    }
    const commit = this.writer.commit(ctx.actionId, ctx.now(), {
      expectedOriginalHash: input.expectedOriginalHash ?? staged.originalHash,
    });
    return {
      status: "ok",
      output: {
        mode: "overwrite",
        path: commit.targetPath,
        diff: staged.diffText,
        additions: staged.diffStats.additions,
        deletions: staged.diffStats.deletions,
        newHash: commit.committedHash,
        newBytes: commit.bytes,
        originalHash: staged.originalHash,
        staged: false,
        committed: true,
        backupPath: commit.backupPath,
      },
      provenance: prov(commit.targetPath, "filesystem.edit.commit", ctx.now(), [staged.originalHash ?? "", commit.committedHash]),
      truncated: false,
      bytes: commit.bytes,
    };
  }
}

const MoveInputSchema = z
  .object({
    fromPath: z.string().min(1).max(4096),
    toPath: z.string().min(1).max(4096),
  })
  .strict();

const MoveOutputSchema = z
  .object({
    fromPath: z.string().max(4096),
    toPath: z.string().max(4096),
    moved: z.boolean(),
    backupPath: z.string().max(4096).nullable(),
    bytes: z.number().int().nonnegative(),
  })
  .strict();

export type FsMoveInput = z.infer<typeof MoveInputSchema>;
export type FsMoveOutput = z.infer<typeof MoveOutputSchema>;

export class FsMoveTool implements AgentTool<FsMoveInput, FsMoveOutput> {
  readonly id = "fs.move";
  readonly risk = "reversible-write" as const;
  readonly operations = ["filesystem.move", "filesystem.edit"] as const;
  readonly inputSchema = MoveInputSchema;
  readonly outputSchema = MoveOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Move or rename a file",
      purpose: "Move or rename a file within granted folders. Same-filesystem rename; cross-root moves are copied then removed.",
      inputShape: "{ fromPath; toPath }",
      outputShape: "{ fromPath, toPath, moved, backupPath, bytes }",
      risk: "reversible-write",
      sideEffects: ["moves a local file (destination may be restored from backup on undo)"],
      errorModes: ["source-missing", "destination-exists", "outside-granted-folder"],
      examples: ['{"fromPath": "/root/a.md", "toPath": "/root/b/a.md"}'],
      supportsDryRun: true,
      supportsPagination: false,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsMoveInput, ctx: ToolExecutionContext): Promise<ToolResult<FsMoveOutput>> {
    const from = this.fs.stat("edit", input.fromPath);
    if (!from.exists || !from.isFile) {
      return fail("tool/target-missing", "The source file does not exist.", `missing source`);
    }
    const to = this.fs.stat("create", input.toPath);
    if (to.exists) {
      return fail("tool/invalid-arguments", "The destination already exists. Choose a different name.", "destination exists");
    }
    if (ctx.dryRun) {
      return {
        status: "ok",
        output: {
          fromPath: from.realPath,
          toPath: to.realPath,
          moved: false,
          backupPath: null,
          bytes: from.size,
        },
        provenance: prov(from.realPath, "filesystem.move.preview", ctx.now(), []),
        truncated: false,
        bytes: from.size,
      };
    }
    // Cross-root moves fall back to copy+unlink; same-root uses atomic rename.
    nodeFs.mkdirSync(to.realPath.replace(/[/\\][^/\\]+$/u, ""), { recursive: true });
    let backupPath: string | null = null;
    try {
      nodeFs.renameSync(from.realPath, to.realPath);
    } catch {
      const buffer = nodeFs.readFileSync(from.realPath);
      const name = to.realPath.split("/").pop() ?? "file";
      backupPath = `${from.realPath.replace(/[/\\][^/\\]+$/u, "")}/.cowork-backups/moved-${Date.now()}-${name}`;
      nodeFs.mkdirSync(backupPath.replace(/[/\\][^/\\]+$/u, ""), { recursive: true });
      nodeFs.writeFileSync(to.realPath, buffer);
      nodeFs.rmSync(from.realPath, { force: true });
    }
    return {
      status: "ok",
      output: {
        fromPath: from.realPath,
        toPath: to.realPath,
        moved: true,
        backupPath,
        bytes: from.size,
      },
      provenance: prov(from.realPath, "filesystem.move.commit", ctx.now(), [contentHashOfUtf8(`moved:${from.realPath}:${to.realPath}`)]),
      truncated: false,
      bytes: from.size,
    };
  }
}

const DeleteInputSchema = z
  .object({
    path: z.string().min(1).max(4096),
    reason: z.string().min(1).max(1000),
  })
  .strict();

const DeleteOutputSchema = z
  .object({
    path: z.string().max(4096),
    deleted: z.boolean(),
    bytes: z.number().int().nonnegative(),
    backupPath: z.string().max(4096).nullable(),
  })
  .strict();

export type FsDeleteInput = z.infer<typeof DeleteInputSchema>;
export type FsDeleteOutput = z.infer<typeof DeleteOutputSchema>;

/**
 * fs.delete: destructive. Policy denies it by default; when step-up is
 * enabled, the exact target and reason are shown on the approval card and a
 * backup copy is kept in the internal backups dir (not counted as "safe").
 */
export class FsDeleteTool implements AgentTool<FsDeleteInput, FsDeleteOutput> {
  readonly id = "fs.delete";
  readonly risk = "destructive" as const;
  readonly operations = ["filesystem.delete"] as const;
  readonly inputSchema = DeleteInputSchema;
  readonly outputSchema = DeleteOutputSchema;

  constructor(private readonly fs: ScopedFs) {}

  describe(): ToolDescription {
    return {
      id: this.id,
      title: "Delete a file",
      purpose: "Delete a single file inside a granted folder. Requires step-up approval and keeps a backup copy.",
      inputShape: "{ path; reason }",
      outputShape: "{ path, deleted, bytes, backupPath }",
      risk: "destructive",
      sideEffects: ["removes a local file (backup kept in internal folder)"],
      errorModes: ["target-missing", "outside-granted-folder"],
      examples: ['{"path": "/root/old.md", "reason": "user-approved cleanup of duplicate file"}'],
      supportsDryRun: true,
      supportsPagination: false,
      version: COMMON_PROVENANCE_VERSION,
    };
  }

  async execute(input: FsDeleteInput, ctx: ToolExecutionContext): Promise<ToolResult<FsDeleteOutput>> {
    const stat = this.fs.stat("delete", input.path);
    if (!stat.exists) {
      return fail("tool/target-missing", "That file does not exist.", "missing target");
    }
    if (stat.isDirectory) {
      return fail("tool/invalid-arguments", "Folder deletion is not supported; delete files individually.", "directory delete refused");
    }
    if (ctx.dryRun) {
      return {
        status: "ok",
        output: {
          path: stat.realPath,
          deleted: false,
          bytes: stat.size,
          backupPath: null,
        },
        provenance: prov(stat.realPath, "filesystem.delete.preview", ctx.now(), []),
        truncated: false,
        bytes: 0,
      };
    }
    const backupDir = `${stat.realPath.replace(/[/\\][^/\\]+$/u, "")}/.cowork-backups`;
    nodeFs.mkdirSync(backupDir, { recursive: true });
    const name = stat.realPath.split("/").pop() ?? "file";
    const backupPath = nodePath.join(backupDir, `deleted-${Date.now()}-${name}`);
    nodeFs.copyFileSync(stat.realPath, backupPath);
    nodeFs.rmSync(stat.realPath, { force: true });
    return {
      status: "ok",
      output: {
        path: stat.realPath,
        deleted: true,
        bytes: stat.size,
        backupPath,
      },
      provenance: prov(stat.realPath, "filesystem.delete.commit", ctx.now(), []),
      truncated: false,
      bytes: 0,
    };
  }
}

type ToolErrorCode = Parameters<typeof toolError>[0];
