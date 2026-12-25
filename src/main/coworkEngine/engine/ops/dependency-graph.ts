// ============================================================================
// Static import graph over a source tree.
// ----------------------------------------------------------------------------
// Source files are read as text and never imported; importing what you are
// describing would execute the platform. A single noise stripper removes
// comments, regex literals and template contents before four statement
// regexes extract specifiers. Anything that looks internal but resolves to no
// scanned file is reported as unresolved rather than guessed.
// ============================================================================

import { Errors } from '../shared/wireErrors';
import type { Result, OpsHost } from './types';
import { err, ok, requireHost } from './types';

/** One directed dependency edge: `from` imports `to`. */
export interface DependencyEdge {
  readonly from: string;
  readonly to: string;
}

/** An internal-looking specifier that matched no scanned file. */
export interface UnresolvedImport {
  readonly from: string;
  readonly specifier: string;
}

/** The module graph produced by a scan. */
export interface DependencyGraph {
  readonly rootDir: string;
  readonly nodes: readonly string[];
  readonly edges: ReadonlyArray<DependencyEdge>;
  readonly barrels: readonly string[];
  readonly unresolved: ReadonlyArray<UnresolvedImport>;
}

export interface GraphStats {
  readonly modules: number;
  readonly edges: number;
  readonly avgFanOut: number;
  readonly maxFanOut: { readonly module: string; readonly count: number };
  readonly topImported: ReadonlyArray<{ readonly module: string; readonly importers: number }>;
  readonly cycles: ReadonlyArray<readonly string[]>;
  readonly orphanModules: readonly string[];
}

/** One topological layer; layer 0 has no internal dependencies. */
export interface DependencyLayer {
  readonly layer: number;
  readonly modules: readonly string[];
}

/** Scan-result cache lifetime. An architecture view tolerates staleness. */
export const SCAN_CACHE_TTL_MS = 60_000;
/** Default and maximum mermaid edge cap. */
export const MERMAID_DEFAULT_MAX_EDGES = 150;
export const MERMAID_MAX_EDGES_LIMIT = 5_000;

interface GraphGlobals {
  cache?: Map<string, { readonly at: number; readonly graph: DependencyGraph }>;
}

const graphGlobal = globalThis as unknown as { __coworkOpsDependencyGraph?: GraphGlobals };

function cacheMap(): Map<string, { at: number; graph: DependencyGraph }> {
  graphGlobal.__coworkOpsDependencyGraph ??= {};
  graphGlobal.__coworkOpsDependencyGraph.cache ??= new Map();
  return graphGlobal.__coworkOpsDependencyGraph.cache;
}

// -- pure path string helpers (forward-slash semantics) ----------------------

function posixNormalize(input: string): string {
  const absolute = input.startsWith('/');
  const parts = input.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!absolute) out.push('..');
      continue;
    }
    out.push(part);
  }
  const joined = out.join('/');
  if (absolute) return `/${joined}`;
  return joined === '' ? '.' : joined;
}

function posixJoin(base: string, input: string): string {
  return posixNormalize(`${base}/${input}`);
}

function posixDirname(value: string): string {
  const index = value.lastIndexOf('/');
  if (index < 0) return '.';
  if (index === 0) return '/';
  return value.slice(0, index);
}

// -- noise stripping ----------------------------------------------------------

const REGEX_PRECEDERS: ReadonlySet<string> = new Set([
  '=', '(', ',', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '^', '~', '<', '>',
]);
const REGEX_KEYWORDS: ReadonlySet<string> = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
]);

/** Find the end of a regex literal, or null when a newline arrives first. */
function scanRegexEnd(source: string, start: number): number | null {
  let inClass = false;
  let i = start;
  while (i < source.length) {
    const c = source[i];
    if (c === '\n') return null;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      i += 1;
      continue;
    }
    if (c === '[') {
      inClass = true;
      i += 1;
      continue;
    }
    if (c === '/') {
      let j = i + 1;
      while (j < source.length && /[a-z]/i.test(source[j] ?? '')) j += 1;
      return j;
    }
    i += 1;
  }
  return null;
}

/**
 * Strip comments, regex literals and template contents. Quoted strings pass
 * through verbatim so a backtick inside a string cannot open a fake template.
 */
function stripNoise(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  let quote: string | null = null;
  let templateDepth = -1;
  let lastSig = '';
  let lastWord = '';

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';

    if (quote !== null) {
      out += ch;
      if (ch === '\\') {
        if (next !== '') {
          out += next;
          i += 2;
          continue;
        }
      } else if (ch === quote) {
        quote = null;
        lastSig = ch;
        lastWord = '';
      }
      i += 1;
      continue;
    }

    if (templateDepth >= 0) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`' && templateDepth === 0) {
        out += '``';
        templateDepth = -1;
        lastSig = '`';
        lastWord = '';
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        templateDepth += 1;
        i += 2;
        continue;
      }
      if (templateDepth > 0) {
        if (ch === "'" || ch === '"') {
          const q = ch;
          i += 1;
          while (i < n && source[i] !== q) {
            if (source[i] === '\\') i += 1;
            i += 1;
          }
          i += 1;
          continue;
        }
        if (ch === '{') templateDepth += 1;
        else if (ch === '}') templateDepth -= 1;
      }
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let keptNewline = false;
      while (i < n) {
        if (source[i] === '\n' && !keptNewline) {
          out += '\n';
          keptNewline = true;
        }
        if (source[i] === '*' && i + 1 < n && source[i + 1] === '/') {
          i += 2;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === '/' && (lastSig === '' || REGEX_PRECEDERS.has(lastSig) || REGEX_KEYWORDS.has(lastWord))) {
      const end = scanRegexEnd(source, i + 1);
      if (end !== null) {
        i = end;
        lastSig = '/';
        lastWord = '';
        continue;
      }
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      lastSig = ch;
      lastWord = '';
      i += 1;
      continue;
    }
    if (ch === '`') {
      templateDepth = 0;
      lastWord = '';
      i += 1;
      continue;
    }

    out += ch;
    if (/[A-Za-z0-9_$]/.test(ch)) {
      lastWord += ch;
      lastSig = ch;
    } else if (!(ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n')) {
      lastSig = ch;
      lastWord = '';
    }
    i += 1;
  }
  return out;
}

// -- file walking and module ids ---------------------------------------------

async function walkTsFiles(host: OpsHost, dir: string, out: string[] = []): Promise<string[]> {
  const names = await host.readdir(dir);
  const dirs: string[] = [];
  const files: string[] = [];
  for (const name of names) {
    const full = host.joinPath(dir, name);
    const stat = await host.stat(full);
    if (!stat.isFile) dirs.push(name);
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) files.push(name);
  }
  dirs.sort();
  files.sort();
  for (const file of files) out.push(host.joinPath(dir, file));
  for (const name of dirs) await walkTsFiles(host, host.joinPath(dir, name), out);
  return out;
}

/** Engine-relative module id for a file path. */
function moduleIdFor(rootDir: string, absPath: string): string {
  const prefix = `${rootDir}/`;
  const rel = absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath;
  const withoutExt = rel.endsWith('.ts') ? rel.slice(0, -'.ts'.length) : rel;
  if (withoutExt === 'index') return 'index';
  if (withoutExt.endsWith('/index')) return withoutExt.slice(0, -'/index'.length);
  return withoutExt;
}

// -- import extraction --------------------------------------------------------

const ENGINE_ALIAS = '@/lib/engine';

interface RawImport {
  readonly specifier: string;
}

function extractImports(code: string): RawImport[] {
  const found: RawImport[] = [];
  const text = stripNoise(code);
  const patterns = [
    /import\s[^;]*?from\s*['"]([^'"]+)['"]/g,
    /import\s*['"]([^'"]+)['"]/g,
    /export\s[^;]*?from\s*['"]([^'"]+)['"]/g,
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) found.push({ specifier });
    }
  }
  return found;
}

// -- specifier resolution -----------------------------------------------------

type Resolution =
  | { readonly kind: 'internal'; readonly moduleId: string }
  | { readonly kind: 'external' }
  | { readonly kind: 'unresolved'; readonly target: string };

function resolveSpecifier(
  importerRelFile: string,
  specifier: string,
  byRelFile: ReadonlyMap<string, string>,
): Resolution {
  let target: string;
  if (specifier.startsWith(`${ENGINE_ALIAS}/`)) {
    target = specifier.slice(`${ENGINE_ALIAS}/`.length);
  } else if (specifier === ENGINE_ALIAS) {
    return { kind: 'external' };
  } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
    target = posixNormalize(posixJoin(posixDirname(importerRelFile), specifier));
  } else {
    return { kind: 'external' };
  }
  const asFile = byRelFile.get(`${target}.ts`);
  if (asFile !== undefined) return { kind: 'internal', moduleId: asFile };
  const asBarrel = byRelFile.get(`${target}/index.ts`);
  if (asBarrel !== undefined) return { kind: 'internal', moduleId: asBarrel };
  return { kind: 'unresolved', target };
}

// -- the scan -----------------------------------------------------------------

/**
 * Scan a source root and build the module graph. Results are cached for
 * SCAN_CACHE_TTL_MS; an architecture view does not need per-request walks.
 */
export async function scanEngineImports(rootDir: string): Promise<Result<DependencyGraph>> {
  const hostResult = requireHost();
  if (!hostResult.ok) return hostResult;
  const host = hostResult.value;
  const absoluteRoot = host.resolvePath(host.cwd(), rootDir);
  const cached = cacheMap().get(absoluteRoot);
  if (cached !== undefined && host.now() - cached.at < SCAN_CACHE_TTL_MS) {
    return ok(cached.graph);
  }

  try {
    const rootStat = await host.stat(absoluteRoot);
    if (rootStat.isFile) {
      return err(Errors.invalidInput(`Scan root '${absoluteRoot}' is not a directory.`, 'rootDir'));
    }
  } catch {
    return err(Errors.invalidInput(`Scan root '${absoluteRoot}' does not exist.`, 'rootDir'));
  }

  try {
    const files = await walkTsFiles(host, absoluteRoot);
    const byRelFile = new Map<string, string>();
    const barrels = new Set<string>();
    for (const absPath of files) {
      const relFile = absPath.startsWith(`${absoluteRoot}/`) ? absPath.slice(absoluteRoot.length + 1) : absPath;
      const moduleId = moduleIdFor(absoluteRoot, absPath);
      byRelFile.set(relFile, moduleId);
      if (relFile === 'index.ts' || relFile.endsWith('/index.ts')) barrels.add(moduleId);
    }

    const edgeKeys = new Set<string>();
    const edges: DependencyEdge[] = [];
    const unresolved: UnresolvedImport[] = [];

    for (const absPath of files) {
      const relFile = absPath.startsWith(`${absoluteRoot}/`) ? absPath.slice(absoluteRoot.length + 1) : absPath;
      const importerId = byRelFile.get(relFile);
      if (importerId === undefined) continue;
      const code = stripNoise(await host.readFile(absPath));
      for (const raw of extractImports(code)) {
        const resolution = resolveSpecifier(relFile, raw.specifier, byRelFile);
        if (resolution.kind === 'external') continue;
        if (resolution.kind === 'unresolved') {
          unresolved.push({ from: importerId, specifier: raw.specifier });
          continue;
        }
        const key = `${importerId}\u0000${resolution.moduleId}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        edges.push({ from: importerId, to: resolution.moduleId });
      }
    }

    edges.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    const nodes = [...byRelFile.values()].sort((a, b) => a.localeCompare(b));
    const graph: DependencyGraph = {
      rootDir: absoluteRoot,
      nodes,
      edges,
      barrels: [...barrels].sort((a, b) => a.localeCompare(b)),
      unresolved: unresolved.sort((a, b) => a.from.localeCompare(b.from) || a.specifier.localeCompare(b.specifier)),
    };
    cacheMap().set(absoluteRoot, { at: host.now(), graph });
    return ok(graph);
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return err(Errors.internal(`scanEngineImports('${absoluteRoot}') failed: ${message}`));
  }
}

// -- cycle detection ----------------------------------------------------------

function adjacency(graph: DependencyGraph): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) adj.set(node, []);
  for (const edge of graph.edges) {
    const list = adj.get(edge.from);
    if (list !== undefined) list.push(edge.to);
  }
  for (const list of adj.values()) list.sort((a, b) => a.localeCompare(b));
  return adj;
}

/** Find import cycles with colored DFS; each cycle repeats its first node. */
export function findCycles(graph: DependencyGraph): ReadonlyArray<readonly string[]> {
  const adj = adjacency(graph);
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>(graph.nodes.map((node) => [node, WHITE]));
  const stack: string[] = [];
  const cycles: Array<readonly string[]> = [];

  const visit = (node: string): void => {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of adj.get(node) ?? []) {
      const nextColor = color.get(next) ?? WHITE;
      if (nextColor === GRAY) {
        const start = stack.indexOf(next);
        if (start >= 0) cycles.push([...stack.slice(start), next]);
      } else if (nextColor === WHITE) {
        visit(next);
      }
    }
    stack.pop();
    color.set(node, BLACK);
  };

  for (const node of graph.nodes) {
    if ((color.get(node) ?? WHITE) === WHITE) visit(node);
  }
  return cycles;
}

// -- statistics ---------------------------------------------------------------

/** Compute graph statistics with deterministic tie-breaking. */
export function graphStats(graph: DependencyGraph): GraphStats {
  const fanOut = new Map<string, number>();
  const inDegree = new Map<string, number>();
  for (const node of graph.nodes) {
    fanOut.set(node, 0);
    inDegree.set(node, 0);
  }
  for (const edge of graph.edges) {
    fanOut.set(edge.from, (fanOut.get(edge.from) ?? 0) + 1);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  let maxFanOut = { module: graph.nodes[0] ?? '(empty graph)', count: 0 };
  for (const node of graph.nodes) {
    const count = fanOut.get(node) ?? 0;
    if (count > maxFanOut.count || (count === maxFanOut.count && node < maxFanOut.module)) {
      maxFanOut = { module: node, count };
    }
  }

  const topImported = [...graph.nodes]
    .map((node) => ({ module: node, importers: inDegree.get(node) ?? 0 }))
    .sort((a, b) => b.importers - a.importers || a.module.localeCompare(b.module))
    .slice(0, 10);

  const barrels = new Set(graph.barrels);
  const orphanModules = graph.nodes
    .filter((node) => (inDegree.get(node) ?? 0) === 0 && !barrels.has(node))
    .sort((a, b) => a.localeCompare(b));

  return {
    modules: graph.nodes.length,
    edges: graph.edges.length,
    avgFanOut: graph.nodes.length === 0 ? 0 : Math.round((graph.edges.length / graph.nodes.length) * 100) / 100,
    maxFanOut,
    topImported,
    cycles: findCycles(graph),
    orphanModules,
  };
}

// -- mermaid rendering --------------------------------------------------------

/**
 * Render the graph as a mermaid `graph LR` diagram. Edges are capped with an
 * explicit omission note so an uncapped diagram stays readable.
 */
export function renderMermaid(graph: DependencyGraph, opts?: { readonly maxEdges?: number }): string {
  const maxEdges =
    typeof opts?.maxEdges === 'number' &&
    Number.isInteger(opts.maxEdges) &&
    opts.maxEdges >= 1 &&
    opts.maxEdges <= MERMAID_MAX_EDGES_LIMIT
      ? opts.maxEdges
      : MERMAID_DEFAULT_MAX_EDGES;
  const lines: string[] = ['graph LR'];

  if (opts?.maxEdges !== undefined && maxEdges === MERMAID_DEFAULT_MAX_EDGES && opts.maxEdges !== MERMAID_DEFAULT_MAX_EDGES) {
    lines.push(`  %% invalid maxEdges option ignored; using default ${MERMAID_DEFAULT_MAX_EDGES}`);
  }

  const idOf = new Map<string, string>();
  graph.nodes.forEach((node, index) => {
    idOf.set(node, `n${index}`);
    lines.push(`  n${index}["${node}"]`);
  });

  const shown = graph.edges.slice(0, maxEdges);
  for (const edge of shown) {
    const from = idOf.get(edge.from);
    const to = idOf.get(edge.to);
    if (from === undefined || to === undefined) continue;
    lines.push(`  ${from} --> ${to}`);
  }
  if (graph.edges.length > shown.length) {
    lines.push(`  %% ${graph.edges.length - shown.length} more edge(s) omitted (cap ${maxEdges})`);
  }
  if (graph.unresolved.length > 0) {
    lines.push(`  %% ${graph.unresolved.length} unresolved internal-looking import(s); see graph.unresolved`);
  }
  return lines.join('\n');
}

// -- topological layering -----------------------------------------------------

/** Layer modules bottom-up; unlayerable cycles land in a final layer. */
export function layerReport(graph: DependencyGraph): ReadonlyArray<DependencyLayer> {
  const adj = adjacency(graph);
  const remaining = new Set<string>(graph.nodes);
  const layers: DependencyLayer[] = [];

  let layerIndex = 0;
  while (remaining.size > 0) {
    const current: string[] = [];
    for (const node of remaining) {
      const deps = adj.get(node) ?? [];
      if (deps.every((dep) => !remaining.has(dep))) current.push(node);
    }
    if (current.length === 0) {
      layers.push({ layer: layerIndex, modules: [...remaining].sort((a, b) => a.localeCompare(b)) });
      break;
    }
    current.sort((a, b) => a.localeCompare(b));
    layers.push({ layer: layerIndex, modules: current });
    for (const node of current) remaining.delete(node);
    layerIndex += 1;
  }
  return layers;
}
