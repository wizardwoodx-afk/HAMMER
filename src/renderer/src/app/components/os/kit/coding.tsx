"use client";

/* ============================================================================
   KIT · CODING WORKSPACE — files, editor, diffs, terminal, git (round 28).
   Diff views compute a real LCS line diff in the browser; the terminal is
   a genuine xterm surface (input forwarded, output appended) with a plain
   <pre> fallback where a GL canvas cannot run.
   ============================================================================ */

import * as React from "react";
import {AlertCircle, AlertTriangle, Check, ChevronDown, ChevronRight, File, FileCode2, FileImage, FileText, Folder, FolderOpen, GitBranch, CircleDot as GitCommitHorizontal, Info, Play, RefreshCw, Search, TerminalSquare, X, Plus as ZoomIn, Minus as ZoomOut} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "./forms";

/* ————————————————————————————— file tree ——————————————————————————————— */

export interface FileNode {
  id: string;
  name: string;
  kind: "file" | "folder";
  children?: FileNode[];
  gitStatus?: "modified" | "added" | "deleted" | "untracked" | "renamed";
  language?: string;
}

const GIT_TONE: Record<string, string> = {
  modified: "text-amber-600 dark:text-amber-400",
  added: "text-emerald-600 dark:text-emerald-400",
  deleted: "text-destructive",
  untracked: "text-muted-foreground",
  renamed: "text-sky-600 dark:text-sky-400",
};
const GIT_LETTER: Record<string, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  untracked: "?",
  renamed: "R",
};

function fileIcon(node: FileNode): React.ReactNode {
  if (node.kind === "folder") return <Folder className="size-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden />;
  const ext = node.name.split(".").pop()?.toLowerCase();
  if (ext && ["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return <FileImage className="text-muted-foreground size-4 shrink-0" aria-hidden />;
  if (ext && ["ts", "tsx", "js", "jsx", "py", "go", "rs", "java", "c", "cpp", "css", "html"].includes(ext)) return <FileCode2 className="text-muted-foreground size-4 shrink-0" aria-hidden />;
  if (ext === "md" || ext === "txt") return <FileText className="text-muted-foreground size-4 shrink-0" aria-hidden />;
  return <File className="text-muted-foreground size-4 shrink-0" aria-hidden />;
}

/** Recursive file tree with git-status letters and keyboard expansion. */
export function FileTree({
  nodes,
  selectedId,
  openIds,
  onSelect,
  onToggleOpen,
  className,
}: {
  nodes: FileNode[];
  selectedId?: string;
  openIds?: string[];
  onSelect?: (id: string) => void;
  onToggleOpen?: (id: string, open: boolean) => void;
  className?: string;
}) {
  const [internalOpen, setInternalOpen] = React.useState<Record<string, boolean>>({});
  const isOpen = (id: string) => (openIds ? openIds.includes(id) : internalOpen[id] ?? true);
  const toggle = (id: string) => {
    const next = !isOpen(id);
    if (onToggleOpen) onToggleOpen(id, next);
    else setInternalOpen((s) => ({ ...s, [id]: next }));
  };
  const render = (node: FileNode, depth: number): React.ReactNode => {
    const open = isOpen(node.id);
    const hasChildren = (node.children?.length ?? 0) > 0;
    return (
      <li key={node.id}>
        <div
          role="treeitem"
          aria-selected={selectedId === node.id}
          aria-expanded={node.kind === "folder" ? open : undefined}
          tabIndex={-1}
          onClick={() => onSelect?.(node.id)}
          onDoubleClick={() => node.kind === "folder" && toggle(node.id)}
          className={cn(
            "hover:bg-accent/60 flex cursor-pointer items-center gap-1.5 rounded-[var(--shape-control)] py-1 pr-2 font-mono text-[length:var(--t-12)] transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            selectedId === node.id && "bg-accent text-accent-foreground",
          )}
          style={{ paddingLeft: depth * 16 + 4 }}
        >
          {node.kind === "folder" ? (
            <button
              type="button"
              aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`}
              onClick={(e) => { e.stopPropagation(); toggle(node.id); }}
              className="text-muted-foreground flex size-4 shrink-0 items-center justify-center"
            >
              {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            </button>
          ) : (
            <span className="size-4 shrink-0" aria-hidden />
          )}
          {node.kind === "folder" && open ? <FolderOpen className="size-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden /> : fileIcon(node)}
          <span className={cn("min-w-0 flex-1 truncate", node.gitStatus === "deleted" && "line-through opacity-60")}>{node.name}</span>
          {node.gitStatus && (
            <span aria-label={`Git ${node.gitStatus}`} className={cn("shrink-0 font-semibold", GIT_TONE[node.gitStatus])}>
              {GIT_LETTER[node.gitStatus]}
            </span>
          )}
        </div>
        {node.kind === "folder" && open && hasChildren && (
          <ul role="group">{node.children!.map((c) => render(c, depth + 1))}</ul>
        )}
      </li>
    );
  };
  return (
    <ul role="tree" aria-label="Files" className={cn("grid gap-px", className)}>
      {nodes.map((n) => render(n, 0))}
    </ul>
  );
}

/** Folder-only browser (same tree, files shown as leaves). */
export function FolderTree(props: React.ComponentProps<typeof FileTree>) {
  return <FileTree {...props} />;
}

/** Explorer chrome: path header, actions, tree, status footer. */
export function FileExplorer({
  rootLabel,
  nodes,
  selectedId,
  onSelect,
  onRefresh,
  footer,
  className,
}: {
  rootLabel: string;
  nodes: FileNode[];
  selectedId?: string;
  onSelect?: (id: string) => void;
  onRefresh?: () => void;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="flex items-center gap-2 px-2.5 py-2">
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium tracking-wide uppercase">{rootLabel}</span>
        {onRefresh && (
          <Button type="button" variant="ghost" size="icon" className="size-7" onClick={onRefresh} aria-label="Refresh files">
            <RefreshCw className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>
      <ScrollArea className="min-h-0 flex-1 px-1.5 pb-2">
        <FileTree nodes={nodes} selectedId={selectedId} onSelect={onSelect} />
      </ScrollArea>
      {footer && <div className="border-t px-2.5 py-1.5">{footer}</div>}
    </div>
  );
}

/* ————————————————————————————— editor & tabs ———————————————————————————— */

/** Line-numbered code editor (textarea core, Tab indents). */
export function CodeEditor({
  value,
  onChange,
  readOnly,
  language,
  placeholder = "# start typing…",
  className,
  id,
}: {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  language?: string;
  placeholder?: string;
  className?: string;
  id?: string;
}) {
  const gutterRef = React.useRef<HTMLDivElement>(null);
  const lines = React.useMemo(() => Math.max(1, value.split("\n").length), [value]);
  return (
    <div className={cn("border-input bg-background flex overflow-hidden rounded-[var(--shape-card)] border font-mono text-[length:var(--t-13)]", className)}>
      <div
        ref={gutterRef}
        aria-hidden
        className="text-muted-foreground/70 w-11 shrink-0 overflow-hidden border-r bg-muted/30 py-2 pr-2 text-right leading-6 select-none"
      >
        {Array.from({ length: lines }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        id={id}
        value={value}
        readOnly={readOnly}
        spellCheck={false}
        placeholder={placeholder}
        aria-label={language ? `${language} editor` : "Code editor"}
        onChange={(e) => onChange?.(e.target.value)}
        onScroll={(e) => {
          if (gutterRef.current) gutterRef.current.scrollTop = (e.target as HTMLTextAreaElement).scrollTop;
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab" && !readOnly) {
            e.preventDefault();
            const el = e.target as HTMLTextAreaElement;
            const { selectionStart, selectionEnd } = el;
            const next = `${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`;
            onChange?.(next);
            requestAnimationFrame(() => el.setSelectionRange(selectionStart + 2, selectionStart + 2));
          }
        }}
        className="placeholder:text-muted-foreground/60 min-h-40 flex-1 resize-y bg-transparent px-3 py-2 leading-6 outline-none"
      />
    </div>
  );
}

/** Read-only code with line numbers (previews, snippets). */
export function CodePreview({
  code,
  language,
  highlightLines,
  className,
}: {
  code: string;
  language?: string;
  highlightLines?: number[];
  className?: string;
}) {
  const lines = code.replace(/\n$/, "").split("\n");
  const hl = new Set(highlightLines ?? []);
  return (
    <div className={cn("overflow-auto rounded-[var(--shape-card)] border bg-muted/30 font-mono text-[length:var(--t-12)]", className)}>
      <table className="w-full border-collapse">
        <tbody aria-label={language ? `${language} code preview` : "Code preview"}>
          {lines.map((line, i) => (
            <tr key={i} className={cn(hl.has(i + 1) && "bg-primary/10")}>
              <td aria-hidden className="text-muted-foreground/70 w-10 pr-3 pl-2 text-right leading-6 select-none">{i + 1}</td>
              <td className="pr-3 whitespace-pre leading-6">{line || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Editor tab strip for open files (dirty dots, close buttons). */
export function FileTabs({
  tabs,
  activeId,
  onSelect,
  onClose,
  className,
}: {
  tabs: Array<{ id: string; name: string; dirty?: boolean }>;
  activeId?: string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label="Open files" className={cn("flex items-end gap-1 overflow-x-auto border-b px-2 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}>
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(e) => { if (e.key === "Enter") onSelect(tab.id); }}
            className={cn(
              "group flex h-9 max-w-52 shrink-0 cursor-pointer items-center gap-2 rounded-t-[var(--shape-control)] border border-b-0 px-3 font-mono text-[length:var(--t-12)] outline-none transition-colors focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              active
                ? "bg-background text-foreground border-border font-medium"
                : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <FileCode2 className="size-3.5 shrink-0 opacity-60" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{tab.name}</span>
            {tab.dirty ? (
              <span className="bg-primary size-2 shrink-0 rounded-full" aria-label="Unsaved changes" />
            ) : onClose ? (
              <button
                type="button"
                aria-label={`Close ${tab.name}`}
                onClick={(e) => { e.stopPropagation(); onClose(tab.id); }}
                className="text-muted-foreground hover:text-foreground hover:bg-accent flex size-5 shrink-0 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* ————————————————————————————— diffs ———————————————————————————————————— */

type DiffLine = { type: "context" | "add" | "remove"; text: string; before?: number; after?: number };

function computeDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: "context", text: a[i]!, before: i + 1, after: j + 1 });
      i++; j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: "remove", text: a[i]!, before: i + 1 });
      i++;
    } else {
      out.push({ type: "add", text: b[j]!, after: j + 1 });
      j++;
    }
  }
  while (i < m) { out.push({ type: "remove", text: a[i]!, before: i + 1 }); i++; }
  while (j < n) { out.push({ type: "add", text: b[j]!, after: j + 1 }); j++; }
  return out;
}

function diffStats(before: string, after: string) {
  const lines = computeDiff(before, after);
  return {
    lines,
    added: lines.filter((l) => l.type === "add").length,
    removed: lines.filter((l) => l.type === "remove").length,
  };
}

/** Unified diff viewer with +/- line tinting and hunk gutters. */
export function DiffViewer({
  before,
  after,
  beforeLabel = "Before",
  afterLabel = "After",
  className,
}: {
  before: string;
  after: string;
  beforeLabel?: string;
  afterLabel?: string;
  className?: string;
}) {
  const { lines, added, removed } = React.useMemo(() => diffStats(before, after), [before, after]);
  return (
    <div className={cn("overflow-hidden rounded-[var(--shape-card)] border", className)}>
      <div className="text-muted-foreground flex items-center gap-3 border-b bg-muted/40 px-3 py-1.5 font-mono text-[length:var(--t-11)]">
        <span className="flex-1 truncate">{beforeLabel}</span>
        <span aria-hidden>→</span>
        <span className="flex-1 truncate text-right">{afterLabel}</span>
        <span className="shrink-0 tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">+{added}</span>{" "}
          <span className="text-destructive">−{removed}</span>
        </span>
      </div>
      <div className="max-h-96 overflow-auto font-mono text-[length:var(--t-12)]">
        <table className="w-full border-collapse">
          <tbody>
            {lines.map((line, idx) => (
              <tr
                key={idx}
                className={cn(
                  line.type === "add" && "bg-emerald-500/10",
                  line.type === "remove" && "bg-destructive/10",
                )}
              >
                <td aria-hidden className="text-muted-foreground/60 w-10 pr-2 pl-2 text-right select-none">{line.before ?? ""}</td>
                <td aria-hidden className="text-muted-foreground/60 w-10 pr-2 text-right select-none">{line.after ?? ""}</td>
                <td aria-hidden className={cn("w-5 text-center select-none", line.type === "add" ? "text-emerald-600 dark:text-emerald-400" : line.type === "remove" ? "text-destructive" : "text-transparent")}>
                  {line.type === "add" ? "+" : line.type === "remove" ? "−" : "·"}
                </td>
                <td className="pr-3 whitespace-pre">{line.text || " "}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Single-column inline diff (change markers inline with the new text). */
export function InlineDiff({
  before,
  after,
  className,
}: {
  before: string;
  after: string;
  className?: string;
}) {
  const { lines } = React.useMemo(() => diffStats(before, after), [before, after]);
  return (
    <div className={cn("overflow-auto rounded-[var(--shape-card)] border bg-muted/30 p-3 font-mono text-[length:var(--t-12)] leading-6", className)} aria-label="Inline diff">
      {lines.map((line, idx) => (
        <div
          key={idx}
          className={cn(
            "whitespace-pre",
            line.type === "add" && "text-emerald-700 bg-emerald-500/10 dark:text-emerald-400",
            line.type === "remove" && "text-destructive line-through decoration-destructive/50 opacity-80",
          )}
        >
          <span aria-hidden className="mr-2 inline-block w-3 text-center select-none">
            {line.type === "add" ? "+" : line.type === "remove" ? "−" : " "}
          </span>
          {line.text || " "}
        </div>
      ))}
    </div>
  );
}

/** Side-by-side diff: removed and added lines face each other. */
export function SideBySideDiff({
  before,
  after,
  className,
}: {
  before: string;
  after: string;
  className?: string;
}) {
  const rows = React.useMemo(() => {
    const { lines } = diffStats(before, after);
    const out: Array<{ left?: DiffLine; right?: DiffLine }> = [];
    let i = 0;
    while (i < lines.length) {
      const cur = lines[i]!;
      if (cur.type === "context") {
        out.push({ left: cur, right: cur });
        i++;
      } else {
        const lefts: DiffLine[] = [];
        const rights: DiffLine[] = [];
        while (i < lines.length && lines[i]!.type !== "context") {
          (lines[i]!.type === "remove" ? lefts : rights).push(lines[i]!);
          i++;
        }
        const span = Math.max(lefts.length, rights.length);
        for (let k = 0; k < span; k++) out.push({ left: lefts[k], right: rights[k] });
      }
    }
    return out;
  }, [before, after]);
  const cell = (line: DiffLine | undefined, side: "left" | "right") => (
    <td
      className={cn(
        "w-1/2 px-2 py-0.5 whitespace-pre-wrap break-all align-top",
        line?.type === "remove" && side === "left" && "bg-destructive/10",
        line?.type === "add" && side === "right" && "bg-emerald-500/10",
        !line && "bg-muted/30",
      )}
    >
      <span aria-hidden className="text-muted-foreground/60 mr-2 inline-block w-8 text-right select-none">
        {line ? (side === "left" ? line.before : line.after) ?? "" : ""}
      </span>
      {line?.text || " "}
    </td>
  );
  return (
    <div className={cn("max-h-96 overflow-auto rounded-[var(--shape-card)] border font-mono text-[length:var(--t-12)]", className)}>
      <table className="w-full border-collapse">
        <tbody aria-label="Side by side diff">
          {rows.map((row, idx) => (
            <tr key={idx} className="border-b last:border-b-0">
              {cell(row.left, "left")}
              {cell(row.right, "right")}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ————————————————————————————— terminal ———————————————————————————————— */

/**
 * Real xterm terminal. Feed `lines` (appended on change), read keystrokes
 * via `onData`. Falls back to a plain log view where canvas/WebGL is
 * unavailable (unit tests, remote frames).
 */
export function Terminal({
  lines = [],
  onData,
  className,
  prompt,
}: {
  lines?: string[];
  onData?: (data: string) => void;
  className?: string;
  prompt?: string;
}) {
  const hostRef = React.useRef<HTMLDivElement>(null);
  const termRef = React.useRef<{ write: (s: string) => void; dispose: () => void } | null>(null);
  const writtenRef = React.useRef(0);
  const [fallback, setFallback] = React.useState<string[]>([]);

  React.useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    (async () => {
      try {
        const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ]);
        if (disposed || !hostRef.current) return;
        const term = new XTerm({
          fontSize: 13,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          cursorBlink: true,
          theme: { background: "rgba(0,0,0,0)" },
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(hostRef.current);
        fit.fit();
        const ro = new ResizeObserver(() => fit.fit());
        ro.observe(hostRef.current);
        term.onData((d) => onData?.(d));
        if (prompt) term.write(prompt);
        termRef.current = term;
        cleanup = () => { ro.disconnect(); term.dispose(); };
      } catch {
        if (!disposed) setFallback(lines);
      }
    })();
    return () => {
      disposed = true;
      cleanup?.();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    const fresh = lines.slice(writtenRef.current);
    if (fresh.length === 0) return;
    writtenRef.current = lines.length;
    const text = `${fresh.join("\r\n")}\r\n`;
    if (termRef.current) termRef.current.write(text);
    else setFallback((f) => [...f, ...fresh]);
  }, [lines]);

  if (fallback.length > 0 || writtenRef.current === 0 && lines.length > 0 && !termRef.current) {
    // pre-mount / fallback surface (also the no-canvas path)
    return (
      <div className={cn("bg-muted/40 rounded-[var(--shape-card)] border p-3 font-mono text-[length:var(--t-12)]", className)}>
        <div ref={hostRef} className="min-h-32" aria-hidden />
        <pre className="whitespace-pre-wrap" aria-label="Terminal output">
          {(fallback.length > 0 ? fallback : lines).join("\n")}
        </pre>
      </div>
    );
  }
  return (
    <div className={cn("bg-background overflow-hidden rounded-[var(--shape-card)] border p-1.5 [&_.xterm]:h-full", className)}>
      <div ref={hostRef} className="h-56" role="application" aria-label="Terminal" />
    </div>
  );
}

/** Tabbed terminals (shells). */
export function TerminalTabs({
  tabs,
  activeId,
  onSelect,
  onClose,
  onNew,
  areas,
  className,
}: {
  tabs: Array<{ id: string; label: string }>;
  activeId: string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  onNew?: () => void;
  areas: Record<string, React.ReactNode>;
  className?: string;
}) {
  const active = tabs.find((t) => t.id === activeId);
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div role="tablist" aria-label="Terminals" className="flex items-center gap-1 border-b px-2 pt-1.5">
        <TerminalSquare className="text-muted-foreground mr-1 size-4 shrink-0" aria-hidden />
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeId}
            tabIndex={tab.id === activeId ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            className={cn(
              "group flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-t-[var(--shape-control)] border border-b-0 px-2.5 font-mono text-[length:var(--t-12)] outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              tab.id === activeId
                ? "bg-background border-border text-foreground font-medium"
                : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <span>{tab.label}</span>
            {onClose && (
              <button
                type="button"
                aria-label={`Close terminal ${tab.label}`}
                onClick={(e) => { e.stopPropagation(); onClose(tab.id); }}
                className="hover:bg-accent flex size-4 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        ))}
        {onNew && (
          <Button type="button" variant="ghost" size="icon" className="mb-0.5 size-7" aria-label="New terminal" onClick={onNew}>
            <span className="text-base leading-none">+</span>
          </Button>
        )}
      </div>
      <div role="tabpanel" aria-label={active?.label} className="min-h-0 flex-1 p-2">
        {areas[activeId]}
      </div>
    </div>
  );
}

/* ————————————————————————— outputs & problems —————————————————————————— */

export function OutputPanel({
  title = "Output",
  children,
  actions,
  className,
}: {
  title?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn("flex min-h-0 flex-col rounded-[var(--shape-card)] border bg-card", className)}>
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <span className="text-[length:var(--t-11)] font-medium tracking-wide uppercase">{title}</span>
        <span className="flex-1" />
        {actions}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">{children}</div>
    </section>
  );
}

export interface Diagnostic {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  file?: string;
  line?: number;
  column?: number;
  source?: string;
}

const SEV_ICON = {
  error: <AlertCircle className="size-4 text-destructive" aria-hidden />,
  warning: <AlertTriangle className="size-4 text-amber-500" aria-hidden />,
  info: <Info className="size-4 text-sky-500" aria-hidden />,
};

/** Problems list (errors/warnings/info) with counts by severity. */
export function ProblemsPanel({
  diagnostics,
  onOpen,
  className,
}: {
  diagnostics: Diagnostic[];
  onOpen?: (d: Diagnostic) => void;
  className?: string;
}) {
  const counts = {
    error: diagnostics.filter((d) => d.severity === "error").length,
    warning: diagnostics.filter((d) => d.severity === "warning").length,
    info: diagnostics.filter((d) => d.severity === "info").length,
  };
  return (
    <OutputPanel
      title="Problems"
      className={className}
      actions={
        <span className="flex items-center gap-2">
          {counts.error > 0 && <Badge variant="destructive" className="tabular-nums">{counts.error} errors</Badge>}
          {counts.warning > 0 && <Badge variant="secondary" className="tabular-nums">{counts.warning} warnings</Badge>}
          {counts.info > 0 && <Badge variant="secondary" className="tabular-nums">{counts.info} info</Badge>}
        </span>
      }
    >
      {diagnostics.length === 0 ? (
        <p className="text-muted-foreground flex items-center gap-2 px-1 py-2 text-sm">
          <Check className="size-4 text-emerald-500" aria-hidden /> No problems detected
        </p>
      ) : (
        <ul className="grid gap-0.5">
          {diagnostics.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                onClick={() => onOpen?.(d)}
                className="hover:bg-accent/60 flex w-full items-start gap-2.5 rounded-[var(--shape-control)] px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              >
                <span className="mt-0.5 shrink-0">{SEV_ICON[d.severity]}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{d.message}</span>
                  {(d.file || d.source) && (
                    <span className="text-muted-foreground block truncate font-mono text-[length:var(--t-11)]">
                      {[d.file, d.line !== undefined ? `:${d.line}` : "", d.column !== undefined ? `:${d.column}` : "", d.source ? ` (${d.source})` : ""].join("")}
                    </span>
                  )}
                </span>
                <span className="sr-only">Severity: {d.severity}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </OutputPanel>
  );
}

export function DiagnosticsList(props: React.ComponentProps<typeof ProblemsPanel>) {
  return <ProblemsPanel {...props} />;
}

/* ————————————————————————— search & replace in files ———————————————————— */

export interface SearchMatch {
  id: string;
  file: string;
  line: number;
  text: string;
}

function highlight(text: string, query: string): React.ReactNode {
  if (!query.trim()) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-primary/20 text-inherit rounded-sm px-0.5">{text.slice(idx, idx + query.length)}</mark>
      {text.slice(idx + query.length)}
    </>
  );
}

export function SearchInFiles({
  query,
  onQueryChange,
  matches,
  onOpenMatch,
  className,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  matches: SearchMatch[];
  onOpenMatch?: (m: SearchMatch) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-2", className)}>
      <SearchInput value={query} onChange={onQueryChange} placeholder="Search in files…" />
      <ScrollArea className="max-h-64">
        {query.trim() === "" ? (
          <p className="text-muted-foreground px-1 py-4 text-center text-sm">Type to search the workspace</p>
        ) : matches.length === 0 ? (
          <p className="text-muted-foreground px-1 py-4 text-center text-sm">No matches for “{query}”</p>
        ) : (
          <ul className="grid gap-0.5" aria-label="Search results">
            {matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => onOpenMatch?.(m)}
                  className="hover:bg-accent/60 flex w-full items-baseline gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                >
                  <Search className="text-muted-foreground size-3.5 shrink-0 translate-y-0.5" aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)]">{highlight(m.text, query)}</span>
                  <span className="text-muted-foreground shrink-0 font-mono text-[length:var(--t-11)]">
                    {m.file}:{m.line}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </ScrollArea>
    </div>
  );
}

export function ReplaceInFiles({
  query,
  onQueryChange,
  replacement,
  onReplacementChange,
  matches,
  onReplaceAll,
  className,
}: {
  query: string;
  onQueryChange: (q: string) => void;
  replacement: string;
  onReplacementChange: (value: string) => void;
  matches: SearchMatch[];
  onReplaceAll?: () => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-2", className)}>
      <SearchInput value={query} onChange={onQueryChange} placeholder="Find…" />
      <Input value={replacement} onChange={(e) => onReplacementChange(e.target.value)} placeholder="Replace with…" aria-label="Replace with" />
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground text-[length:var(--t-12)] tabular-nums" aria-live="polite">
          {matches.length} match{matches.length === 1 ? "" : "es"}
        </span>
        <span className="flex-1" />
        <Button type="button" size="sm" disabled={matches.length === 0 || !onReplaceAll} onClick={onReplaceAll}>
          Replace all
        </Button>
      </div>
      {matches.length > 0 && (
        <ScrollArea className="max-h-48">
          <ul className="grid gap-0.5" aria-label="Replace preview">
            {matches.map((m) => (
              <li key={m.id} className="flex items-baseline gap-2 px-2 py-1 font-mono text-[length:var(--t-12)]">
                <span className="min-w-0 flex-1 truncate">{highlight(m.text, query)}</span>
                <span aria-hidden>→</span>
                <span className="min-w-0 flex-1 truncate text-emerald-600 dark:text-emerald-400">{replacement}</span>
                <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)]">{m.file}:{m.line}</span>
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
    </div>
  );
}

/* ————————————————————————— previews ———————————————————————————————————— */

export function ImagePreview({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [scale, setScale] = React.useState(1);
  const [angle, setAngle] = React.useState(0);
  return (
    <figure className={cn("overflow-hidden rounded-[var(--shape-card)] border bg-muted/30", className)}>
      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Zoom out" onClick={() => setScale((s) => Math.max(0.25, s - 0.25))}>
          <ZoomOut className="size-4" aria-hidden />
        </Button>
        <span className="min-w-12 text-center text-[length:var(--t-12)] tabular-nums">{Math.round(scale * 100)}%</span>
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Zoom in" onClick={() => setScale((s) => Math.min(4, s + 0.25))}>
          <ZoomIn className="size-4" aria-hidden />
        </Button>
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm" onClick={() => setAngle((a) => (a + 90) % 360)} aria-label="Rotate image">
          Rotate
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => { setScale(1); setAngle(0); }}>
          Reset
        </Button>
      </div>
      <div className="flex max-h-[28rem] items-center justify-center overflow-auto p-4">
        <img src={src} alt={alt} className="max-w-full transition-transform duration-200" style={{ transform: `scale(${scale}) rotate(${angle}deg)` }} />
      </div>
    </figure>
  );
}

/** PDF embed: the platform viewer does the rendering; we frame + label it. */
export function PDFPreview({
  src,
  title = "Document",
  page,
  className,
}: {
  src: string;
  title?: string;
  page?: number;
  className?: string;
}) {
  const url = page ? `${src}#page=${page}` : src;
  return (
    <figure className={cn("overflow-hidden rounded-[var(--shape-card)] border", className)}>
      <figcaption className="bg-muted/40 flex items-center gap-2 border-b px-3 py-1.5 text-[length:var(--t-12)]">
        <FileText className="text-muted-foreground size-4" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {page && <span className="tabular-nums">Page {page}</span>}
      </figcaption>
      <object data={url} type="application/pdf" className="h-[30rem] w-full bg-white" aria-label={title}>
        <iframe src={url} title={title} className="h-[30rem] w-full bg-white" />
      </object>
    </figure>
  );
}

export type FilePreviewKind = "code" | "text" | "image" | "pdf" | "other";

/** One preview surface for any file path: routes by kind, never blank. */
export function FilePreview({
  name,
  kind,
  code,
  text,
  imageSrc,
  pdfSrc,
  className,
}: {
  name: string;
  kind: FilePreviewKind;
  code?: string;
  text?: string;
  imageSrc?: string;
  pdfSrc?: string;
  className?: string;
}) {
  if (kind === "image" && imageSrc) return <ImagePreview src={imageSrc} alt={name} className={className} />;
  if (kind === "pdf" && pdfSrc) return <PDFPreview src={pdfSrc} title={name} className={className} />;
  if (kind === "code" && code !== undefined) return <CodePreview code={code} className={className} />;
  if ((kind === "text" || kind === "code") && text !== undefined) {
    return (
      <pre className={cn("overflow-auto rounded-[var(--shape-card)] border bg-muted/30 p-3 font-mono text-[length:var(--t-12)] leading-relaxed whitespace-pre-wrap", className)} aria-label={`${name} preview`}>
        {text}
      </pre>
    );
  }
  return (
    <div className={cn("text-muted-foreground flex flex-col items-center gap-2 rounded-[var(--shape-card)] border border-dashed px-4 py-10 text-center", className)}>
      <File className="size-8 opacity-50" aria-hidden />
      <p className="text-sm font-medium text-foreground">{name}</p>
      <p className="text-[length:var(--t-12)]">No inline preview for this file type.</p>
    </div>
  );
}

/* ————————————————————————————— git ————————————————————————————————————— */

export function GitStatusIndicator({
  branch,
  dirty = 0,
  ahead = 0,
  behind = 0,
  className,
}: {
  branch: string;
  dirty?: number;
  ahead?: number;
  behind?: number;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-mono text-[length:var(--t-12)]", className)} aria-label={`Branch ${branch}, ${dirty} uncommitted changes${ahead ? `, ${ahead} ahead` : ""}${behind ? `, ${behind} behind` : ""}`}>
      <GitBranch className="size-3.5" aria-hidden />
      <span className="font-medium">{branch}</span>
      {dirty > 0 && <Badge variant="secondary" className="tabular-nums">{dirty} changed</Badge>}
      {ahead > 0 && <span className="text-emerald-600 dark:text-emerald-400 tabular-nums" aria-hidden>↑{ahead}</span>}
      {behind > 0 && <span className="text-amber-600 dark:text-amber-400 tabular-nums" aria-hidden>↓{behind}</span>}
    </span>
  );
}

export function CommitHistory({
  commits,
  onOpen,
  className,
}: {
  commits: Array<{ id: string; hash: string; message: string; author?: string; when?: string }>;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <ol className={cn("relative grid gap-0", className)} aria-label="Commit history">
      <span aria-hidden className="bg-border absolute top-2 bottom-2 left-[15px] w-px" />
      {commits.map((c) => (
        <li key={c.id}>
          <button
            type="button"
            onClick={() => onOpen?.(c.id)}
            className="hover:bg-accent/60 relative flex w-full items-center gap-3 rounded-[var(--shape-control)] px-2 py-2 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          >
            <span aria-hidden className="bg-primary/20 text-primary z-10 flex size-8 shrink-0 items-center justify-center rounded-full">
              <GitCommitHorizontal className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{c.message}</span>
              <span className="text-muted-foreground block truncate text-[length:var(--t-11)]">
                {[c.author, c.when].filter(Boolean).join(" · ")}
              </span>
            </span>
            <code className="text-muted-foreground shrink-0 font-mono text-[length:var(--t-11)]">{c.hash}</code>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function BranchSelector({
  branches,
  current,
  onSelect,
  onCreate,
  className,
}: {
  branches: string[];
  current: string;
  onSelect: (branch: string) => void;
  onCreate?: (name: string) => void;
  className?: string;
}) {
  const [draft, setDraft] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const create = () => {
    const name = draft.trim();
    if (!name) return;
    onCreate?.(name);
    setDraft("");
    setOpen(false);
  };
  return (
    <div className={cn("relative", className)}>
      <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="font-mono">
        <GitBranch className="size-3.5" aria-hidden />
        <span className="max-w-36 truncate">{current}</span>
        <ChevronDown className="size-3 opacity-60" aria-hidden />
      </Button>
      {open && (
        <div className="bg-popover text-popover-foreground absolute top-full left-0 z-50 mt-1 w-56 rounded-[var(--shape-card)] border p-1 shadow-md">
          <ul className="grid gap-0.5" role="listbox" aria-label="Branches">
            {branches.map((b) => (
              <li key={b}>
                <button
                  type="button"
                  role="option"
                  aria-selected={b === current}
                  onClick={() => { onSelect(b); setOpen(false); }}
                  className={cn(
                    "hover:bg-accent/60 flex w-full items-center gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left font-mono text-[length:var(--t-12)] outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                    b === current && "bg-accent text-accent-foreground",
                  )}
                >
                  <GitBranch className="size-3.5 shrink-0 opacity-60" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{b}</span>
                  {b === current && <Check className="size-3.5 shrink-0" aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
          {onCreate && (
            <div className="flex gap-1.5 border-t p-1.5">
              <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="new-branch" aria-label="New branch name" className="h-8 font-mono text-[length:var(--t-12)]" onKeyDown={(e) => e.key === "Enter" && create()} />
              <Button type="button" size="sm" onClick={create} disabled={!draft.trim()}>Create</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Review surface: changed files with stats + decision actions. */
export function ChangeReviewPanel({
  files,
  onFileOpen,
  onApprove,
  onRequestChanges,
  comment,
  onCommentChange,
  className,
}: {
  files: Array<{ id: string; path: string; added: number; removed: number; status?: FileNode["gitStatus"] }>;
  onFileOpen?: (id: string) => void;
  onApprove?: () => void;
  onRequestChanges?: () => void;
  comment?: string;
  onCommentChange?: (value: string) => void;
  className?: string;
}) {
  const totalAdded = files.reduce((s, f) => s + f.added, 0);
  const totalRemoved = files.reduce((s, f) => s + f.removed, 0);
  return (
    <div className={cn("grid gap-3", className)}>
      <div className="flex items-center gap-2 text-[length:var(--t-12)]">
        <span className="font-medium">{files.length} changed file{files.length === 1 ? "" : "s"}</span>
        <span className="tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">+{totalAdded}</span>{" "}
          <span className="text-destructive">−{totalRemoved}</span>
        </span>
      </div>
      <ul className="divide-y rounded-[var(--shape-card)] border" aria-label="Changed files">
        {files.map((f) => (
          <li key={f.id}>
            <button
              type="button"
              onClick={() => onFileOpen?.(f.id)}
              className="hover:bg-accent/50 flex w-full items-center gap-2.5 px-3 py-2 text-left outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            >
              <FileCode2 className="text-muted-foreground size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-12)]">{f.path}</span>
              {f.status && <span className={cn("font-mono text-[length:var(--t-11)] font-semibold", GIT_TONE[f.status])} aria-label={f.status}>{GIT_LETTER[f.status]}</span>}
              <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums">
                <span className="text-emerald-600 dark:text-emerald-400">+{f.added}</span>{" "}
                <span className="text-destructive">−{f.removed}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {onCommentChange && (
        <textarea
          value={comment ?? ""}
          onChange={(e) => onCommentChange(e.target.value)}
          placeholder="Leave a review comment…"
          aria-label="Review comment"
          rows={3}
          className="border-input bg-secondary/40 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 w-full rounded-[var(--shape-card)] border px-3 py-2 text-sm shadow-xs transition-[border-color,box-shadow] outline-none focus-visible:ring-[3px]"
        />
      )}
      {(onApprove || onRequestChanges) && (
        <div className="flex items-center gap-2">
          {onApprove && <Button type="button" size="sm" onClick={onApprove}>Approve</Button>}
          {onRequestChanges && (
            <Button type="button" variant="outline" size="sm" onClick={onRequestChanges}>
              Request changes
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* ————————————————————————— run & build ———————————————————————————————— */

export interface RunConfig {
  id: string;
  name: string;
  command: string;
  cwd?: string;
  env?: Array<{ key: string; value: string }>;
}

/** Editable launch configuration (name, command, working dir, env). */
export function RunConfiguration({
  value,
  onChange,
  className,
}: {
  value: RunConfig;
  onChange: (value: RunConfig) => void;
  className?: string;
}) {
  const setEnv = (i: number, patch: { key?: string; value?: string }) =>
    onChange({ ...value, env: (value.env ?? []).map((e, idx) => (idx === i ? { ...e, ...patch } : e)) });
  return (
    <div className={cn("grid gap-3", className)}>
      <div className="grid gap-1.5">
        <label htmlFor={`run-name-${value.id}`} className="text-[length:var(--t-13)] font-medium">Name</label>
        <Input id={`run-name-${value.id}`} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} placeholder="Run tests" />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={`run-cmd-${value.id}`} className="text-[length:var(--t-13)] font-medium">Command</label>
        <Input id={`run-cmd-${value.id}`} value={value.command} onChange={(e) => onChange({ ...value, command: e.target.value })} placeholder="pnpm test" className="font-mono" />
      </div>
      <div className="grid gap-1.5">
        <label htmlFor={`run-cwd-${value.id}`} className="text-[length:var(--t-13)] font-medium">Working directory</label>
        <Input id={`run-cwd-${value.id}`} value={value.cwd ?? ""} onChange={(e) => onChange({ ...value, cwd: e.target.value })} placeholder="~/project" className="font-mono" />
      </div>
      <div className="grid gap-1.5">
        <span className="text-[length:var(--t-13)] font-medium">Environment</span>
        {(value.env ?? []).map((entry, i) => (
          <div key={i} className="flex items-center gap-2">
            <Input value={entry.key} onChange={(e) => setEnv(i, { key: e.target.value })} placeholder="KEY" aria-label={`Environment key ${i + 1}`} className="font-mono" />
            <span aria-hidden className="text-muted-foreground">=</span>
            <Input value={entry.value} onChange={(e) => setEnv(i, { value: e.target.value })} placeholder="value" aria-label={`Environment value ${i + 1}`} className="font-mono" />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove environment variable ${entry.key || i + 1}`} onClick={() => onChange({ ...value, env: (value.env ?? []).filter((_, idx) => idx !== i) })}>
              <X className="size-4" />
            </Button>
          </div>
        ))}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange({ ...value, env: [...(value.env ?? []), { key: "", value: "" }] })}
          >
            + Add variable
          </Button>
        </div>
      </div>
    </div>
  );
}

export type LogLevel = "info" | "success" | "warning" | "error" | "raw";

const LOG_TONE: Record<LogLevel, string> = {
  info: "text-foreground",
  success: "text-emerald-600 dark:text-emerald-400",
  warning: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
  raw: "text-muted-foreground",
};

/** Scrollable execution log with level tinting, filter and autoscroll. */
export function ExecutionLogViewer({
  lines,
  title = "Log",
  onRun,
  running,
  className,
}: {
  lines: Array<{ id: string; text: string; level?: LogLevel; time?: string }>;
  title?: string;
  onRun?: () => void;
  running?: boolean;
  className?: string;
}) {
  const [filter, setFilter] = React.useState("");
  const [follow, setFollow] = React.useState(true);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const visible = filter.trim()
    ? lines.filter((l) => l.text.toLowerCase().includes(filter.toLowerCase()))
    : lines;
  React.useEffect(() => {
    if (follow && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [visible.length, follow]);
  return (
    <OutputPanel
      title={title}
      className={className}
      actions={
        <>
          <label className="flex cursor-pointer items-center gap-1.5 text-[length:var(--t-12)]">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-primary" />
            Follow
          </label>
          {onRun && (
            <Button type="button" variant="ghost" size="sm" onClick={onRun} disabled={running}>
              <Play className="size-3.5" aria-hidden /> {running ? "Running…" : "Run"}
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-2">
        <SearchInput value={filter} onChange={setFilter} placeholder="Filter log lines…" />
        <div ref={scrollRef} className="max-h-56 overflow-y-auto rounded-[var(--shape-control)] bg-muted/30 p-2 font-mono text-[length:var(--t-12)]" tabIndex={0} aria-label={`${title} lines`}>
          {visible.length === 0 ? (
            <p className="text-muted-foreground px-1 py-3 text-center">No log lines</p>
          ) : (
            visible.map((line) => (
              <div key={line.id} className={cn("flex items-baseline gap-2 leading-6", LOG_TONE[line.level ?? "raw"])}>
                {line.time && <span className="text-muted-foreground/60 shrink-0 tabular-nums select-none">{line.time}</span>}
                <span className="whitespace-pre-wrap break-all">{line.text}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </OutputPanel>
  );
}

/** Build output = log viewer with a build-flavoured title. */
export function BuildOutput(props: Omit<React.ComponentProps<typeof ExecutionLogViewer>, "title">) {
  return <ExecutionLogViewer title="Build output" {...props} />;
}
