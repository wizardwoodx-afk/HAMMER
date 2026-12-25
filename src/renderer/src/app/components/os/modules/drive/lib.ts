/* ============================================================================
   DRIVE module — shared tree utilities
   ----------------------------------------------------------------------------
   Pure helpers over the OsDriveNode forest: icon maps (rail folders by data
   icon name, files by language), path lookups, byte sums, and search. The
   module's components import from here — nothing in this file renders.
   ========================================================================= */

import {
  Braces,
  Database,
  DollarSign,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  LifeBuoy,
  Package,
  Palette,
  PenTool,
  Scale,
  Server,
  TrendingUp,
  Users,
  type LucideIcon,
} from '@/components/ui/icons';
import type { OsDriveNode } from "@/lib/types/selfimpulse";

/* ————————————————————————————————————————————————————————
   Icon maps
   ———————————————————————————————————————————————————————— */

/** Rail folders carry a lucide icon *name* in the data — this map resolves it. */
export const FOLDER_ICONS: Record<string, LucideIcon> = {
  palette: Palette,
  "dollar-sign": DollarSign,
  "trending-up": TrendingUp,
  users: Users,
  scale: Scale,
  package: Package,
  "life-buoy": LifeBuoy,
  server: Server,
  briefcase: Package,
  "file-text": FileText,
  folder: Folder,
};

export function folderIcon(iconName: string): LucideIcon {
  return FOLDER_ICONS[iconName] ?? Folder;
}

/** File rows lead with a language glyph (falls back to a plain File icon). */
export const LANGUAGE_ICONS: Record<string, LucideIcon> = {
  markdown: FileText,
  md: FileText,
  mdx: FileText,
  txt: FileText,
  text: FileText,
  log: FileText,
  csv: FileSpreadsheet,
  tsv: FileSpreadsheet,
  yaml: Braces,
  yml: Braces,
  json: Braces,
  toml: Braces,
  ini: Braces,
  ts: Braces,
  tsx: Braces,
  js: Braces,
  jsx: Braces,
  py: Braces,
  rb: Braces,
  go: Braces,
  rs: Braces,
  java: Braces,
  kt: Braces,
  swift: Braces,
  c: Braces,
  cpp: Braces,
  cs: Braces,
  php: Braces,
  sh: Braces,
  ps1: Braces,
  bat: Braces,
  sql: Database,
  html: Braces,
  css: Palette,
  scss: Palette,
  less: Palette,
  xml: Braces,
  vue: Braces,
  svelte: Braces,
  graphql: Braces,
  png: FileImage,
  jpg: FileImage,
  jpeg: FileImage,
  gif: FileImage,
  webp: FileImage,
  svg: FileImage,
  ico: FileImage,
  bmp: FileImage,
  avif: FileImage,
  pdf: FileText,
  doc: FileText,
  docx: FileText,
  xls: FileSpreadsheet,
  xlsx: FileSpreadsheet,
  ppt: FileText,
  pptx: FileText,
  zip: Package,
  gz: Package,
  tar: Package,
  rar: Package,
  "7z": Package,
  db: Database,
  sqlite: Database,
  fig: PenTool,
  figma: PenTool,
};

export function languageIcon(language?: string): LucideIcon {
  return LANGUAGE_ICONS[language ?? ""] ?? File;
}

/** Languages the viewer renders as code with line numbers. */
export function isCodeLanguage(language?: string): boolean {
  return language === "yaml" || language === "yml" || language === "json";
}

/** Languages with no inline content — the viewer shows the binary state. */
export function isBinaryLanguage(language?: string): boolean {
  return (
    language === "png" ||
    language === "jpg" ||
    language === "jpeg" ||
    language === "fig" ||
    language === "figma" ||
    language === "pdf" ||
    language === "db" ||
    language === "sqlite" ||
    language === "zip"
  );
}

/* ————————————————————————————————————————————————————————
   Tree walking
   ———————————————————————————————————————————————————————— */

/** A node plus the chain of folders from the root down to (and including) it. */
export interface DriveEntry {
  node: OsDriveNode;
  /** [root, ..., node] — node is always the last element. */
  path: OsDriveNode[];
}

export function findEntry(roots: OsDriveNode[], id: string): DriveEntry | null {
  const walk = (nodes: OsDriveNode[], trail: OsDriveNode[]): DriveEntry | null => {
    for (const node of nodes) {
      const next = [...trail, node];
      if (node.id === id) return { node, path: next };
      if (node.children) {
        const hit = walk(node.children, next);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(roots, []);
}

/** Every file under `nodes`, in tree order, each with its folder path. */
export function collectFiles(
  nodes: OsDriveNode[],
  trail: OsDriveNode[] = [],
  out: DriveEntry[] = [],
): DriveEntry[] {
  for (const node of nodes) {
    if (node.kind === "folder") {
      collectFiles(node.children ?? [], [...trail, node], out);
    } else {
      out.push({ node, path: [...trail, node] });
    }
  }
  return out;
}

/** Files immediately anywhere beneath `node` (recursive), folders skipped. */
export function filesUnder(roots: OsDriveNode[], nodeId: string): DriveEntry[] {
  const entry = findEntry(roots, nodeId);
  if (!entry) return [];
  if (entry.node.kind === "file") return [entry];
  return collectFiles(entry.node.children ?? [], entry.path.slice(0, -1));
}

/** Total file count in a subtree (used for rail row counts vs the data's nodeCount). */
export function countFiles(node: OsDriveNode): number {
  if (node.kind === "file") return 1;
  return (node.children ?? []).reduce((sum, child) => sum + countFiles(child), 0);
}

/** Recursive byte total of a subtree. */
export function sumBytes(node: OsDriveNode): number {
  if (node.kind === "file") return node.sizeBytes ?? 0;
  return (node.children ?? []).reduce((sum, child) => sum + sumBytes(child), 0);
}

/** Bytes stored across the whole drive. */
export function driveBytes(roots: OsDriveNode[]): number {
  return roots.reduce((sum, root) => sum + sumBytes(root), 0);
}

/* ————————————————————————————————————————————————————————
   Paths
   ———————————————————————————————————————————————————————— */

/** "Brand / logos / logo-primary.png" — for breadcrumbs and row hints. */
export function formatPath(entry: DriveEntry): string {
  return entry.path.map((n) => n.name).join(" / ");
}

/** "Brand/logos/logo-primary.png" — the mono form used by Copy path. */
export function slashPath(entry: DriveEntry): string {
  return entry.path.map((n) => n.name).join("/");
}

/** Folder ids from root to the node's parent — used to auto-expand on open. */
export function ancestorIds(entry: DriveEntry): string[] {
  return entry.path.slice(0, -1).map((n) => n.id);
}

/* ————————————————————————————————————————————————————————
   Search — names + content, case-insensitive
   ———————————————————————————————————————————————————————— */

export interface SearchHit {
  entry: DriveEntry;
  /** where the query matched — file name, folder name, or file body */
  field: "name" | "content";
  /** character offset into the content, when field === "content" */
  index: number;
}

export function searchDrive(roots: OsDriveNode[], query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const entry of collectFiles(roots)) {
    const { node } = entry;
    if (node.name.toLowerCase().includes(q)) {
      hits.push({ entry, field: "name", index: -1 });
      continue;
    }
    const content = node.content ?? "";
    const at = content.toLowerCase().indexOf(q);
    if (at >= 0) hits.push({ entry, field: "content", index: at });
  }
  /* freshest first — the file you just heard about is the one you want */
  return hits.sort(
    (a, b) =>
      new Date(b.entry.node.updatedAt ?? 0).getTime() -
      new Date(a.entry.node.updatedAt ?? 0).getTime(),
  );
}

/** ~90 characters of context around a content match, for the results row. */
export function snippetAround(content: string, index: number, query: string): string {
  const start = Math.max(0, index - 32);
  const end = Math.min(content.length, index + query.length + 58);
  let text = content.slice(start, end).replace(/\s+/g, " ").trim();
  if (start > 0) text = "…" + text;
  if (end < content.length) text = text + "…";
  return text;
}

/* ————————————————————————————————————————————————————————
   Local file names → a language tag for icons and renderers
   The extension is the only evidence available before the bytes
   are read, so an unknown extension is honestly "text".
   ———————————————————————————————————————————————————————— */

/** The extension of a file name, lowercased, without the dot ("png"). */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

const EXTENSION_LANGUAGES: Record<string, string> = {
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  txt: "text",
  text: "text",
  log: "text",
  csv: "csv",
  tsv: "tsv",
  json: "json",
  jsonc: "json",
  jsonl: "json",
  yaml: "yaml",
  yml: "yaml",
  ts: "ts",
  tsx: "tsx",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  py: "py",
  rb: "rb",
  go: "go",
  rs: "rs",
  java: "java",
  kt: "kt",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  hpp: "cpp",
  cs: "cs",
  php: "php",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  ps1: "ps1",
  bat: "bat",
  cmd: "bat",
  sql: "sql",
  html: "html",
  css: "css",
  scss: "scss",
  less: "less",
  xml: "xml",
  toml: "toml",
  ini: "ini",
  env: "env",
  graphql: "graphql",
  gql: "graphql",
  vue: "vue",
  svelte: "svelte",
  png: "png",
  jpg: "jpg",
  jpeg: "jpeg",
  gif: "gif",
  webp: "webp",
  svg: "svg",
  ico: "ico",
  bmp: "bmp",
  avif: "avif",
  pdf: "pdf",
  doc: "doc",
  docx: "docx",
  xls: "xls",
  xlsx: "xlsx",
  ppt: "ppt",
  pptx: "pptx",
  zip: "zip",
  gz: "gz",
  tar: "tar",
  rar: "rar",
  "7z": "7z",
  db: "db",
  sqlite: "sqlite",
  sqlite3: "sqlite",
  mp3: "mp3",
  wav: "wav",
  ogg: "ogg",
  m4a: "m4a",
  mp4: "mp4",
  mov: "mov",
  webm: "webm",
  mkv: "mkv",
  exe: "exe",
  dll: "dll",
  so: "so",
  dylib: "dylib",
  dmg: "dmg",
  iso: "iso",
  fig: "fig",
  figma: "figma",
};

/** Best-effort language tag from a file name. Unknown extensions are "text". */
export function languageForName(name: string): string {
  return EXTENSION_LANGUAGES[extensionOf(name)] ?? "text";
}
