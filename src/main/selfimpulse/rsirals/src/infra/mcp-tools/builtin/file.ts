/**
 * Built-in filesystem-scoped tools: read/write/list/mkdir/delete restricted
 * to allowed root directories (path traversal guarded), plus stat info.
 *
 * Containment is judged on RESOLVED paths, not spellings: the lexical check
 * folds `..` away, and the real-path check follows links so a symlink or
 * junction planted inside a root cannot hand out (or write) a file that lives
 * outside it. A path that does not exist yet is judged by its deepest
 * existing ancestor plus the remainder, so creating a file cannot create its
 * way out either.
 */
import { promises as fs } from 'node:fs';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { defineTool, type Tool } from '../tool.js';

/**
 * The real path of `p`, or the real path of its deepest existing ancestor
 * with the not-yet-created remainder re-appended.
 */
function realpathOfDeepestExisting(p: string): string {
  let existing = p;
  const suffix: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(existing);
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse());
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return p;
      suffix.push(path.basename(existing));
      existing = parent;
    }
  }
}

/** True when `child` is `root` or below it (resolved, case-correct per OS). */
function within(root: string, child: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolve and verify a path stays under one of the allowed roots. */
export function resolveScoped(roots: string[], target: string): string {
  const resolved = path.resolve(target);
  const inside = roots.some((root) => {
    const r = path.resolve(root);
    if (!within(r, resolved)) return false;
    // The lexical pass agreed; now both sides must agree again after links.
    return within(realpathOfDeepestExisting(r), realpathOfDeepestExisting(resolved));
  });
  if (!inside) {
    throw new Error(`path '${target}' is outside allowed roots`);
  }
  return resolved;
}

export interface FsToolOptions {
  allowedRoots: string[];
  /** Max bytes readable in one call. */
  maxReadBytes?: number;
  /** Max bytes writable in one call. */
  maxWriteBytes?: number;
}

/** Filesystem tools: fs.read_file, fs.write_file, fs.list_dir, fs.mkdir, fs.delete. */
export function fileTools(opts: FsToolOptions): Tool[] {
  const maxRead = opts.maxReadBytes ?? 512 * 1024;
  const maxWrite = opts.maxWriteBytes ?? 2 * 1024 * 1024;

  const readFile = defineTool({
    name: 'fs.read_file',
    description: 'Read a UTF-8 text file inside the workspace roots.',
    input: z.object({ path: z.string().min(1) }),
    risk: 'low',
    mutating: false,
    run: async (args) => {
      const a = args as { path: string };
      const p = resolveScoped(opts.allowedRoots, a.path);
      const st = await fs.stat(p).catch(() => null);
      if (!st || st.isDirectory()) return { text: `not a file: ${a.path}`, isError: true, errorKind: 'execution' };
      if (st.size > maxRead) return { text: `file exceeds max read size (${st.size} > ${maxRead})`, isError: true, errorKind: 'execution' };
      const content = await fs.readFile(p, 'utf8');
      return { text: content, data: { bytes: st.size, path: p } };
    },
  });

  const writeFile = defineTool({
    name: 'fs.write_file',
    description: 'Write (or overwrite) a UTF-8 text file inside the workspace roots.',
    input: z.object({ path: z.string().min(1), content: z.string() }),
    risk: 'high',
    mutating: true,
    run: async (args) => {
      const a = args as { path: string; content: string };
      const bytes = Buffer.byteLength(a.content, 'utf8');
      if (bytes > maxWrite) return { text: `content exceeds max write size (${bytes} > ${maxWrite})`, isError: true, errorKind: 'execution' };
      const p = resolveScoped(opts.allowedRoots, a.path);
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, a.content, 'utf8');
      return { text: `wrote ${bytes} bytes to ${a.path}`, data: { bytes, path: p } };
    },
  });

  const listDir = defineTool({
    name: 'fs.list_dir',
    description: 'List entries of a directory inside the workspace roots.',
    input: z.object({ path: z.string().min(1) }),
    risk: 'low',
    mutating: false,
    run: async (args) => {
      const a = args as { path: string };
      const p = resolveScoped(opts.allowedRoots, a.path);
      const entries = await fs.readdir(p, { withFileTypes: true });
      const lines = entries.map((e) => `${e.isDirectory() ? 'd' : 'f'} ${e.name}`);
      return { text: lines.join('\n') || '(empty)', data: { count: entries.length } };
    },
  });

  const mkdir = defineTool({
    name: 'fs.mkdir',
    description: 'Create a directory (recursive) inside the workspace roots.',
    input: z.object({ path: z.string().min(1) }),
    risk: 'medium',
    mutating: true,
    run: async (args) => {
      const a = args as { path: string };
      const p = resolveScoped(opts.allowedRoots, a.path);
      await fs.mkdir(p, { recursive: true });
      return { text: `created ${a.path}` };
    },
  });

  const deletePath = defineTool({
    name: 'fs.delete',
    description: 'Delete a file (not directories) inside the workspace roots.',
    input: z.object({ path: z.string().min(1) }),
    risk: 'high',
    mutating: true,
    run: async (args) => {
      const a = args as { path: string };
      const p = resolveScoped(opts.allowedRoots, a.path);
      const st = await fs.stat(p).catch(() => null);
      if (!st) return { text: `not found: ${a.path}`, isError: true, errorKind: 'execution' };
      if (st.isDirectory()) return { text: 'refusing to delete a directory', isError: true, errorKind: 'execution' };
      await fs.unlink(p);
      return { text: `deleted ${a.path}` };
    },
  });

  return [readFile, writeFile, listDir, mkdir, deletePath];
}
