"use client";

/* ============================================================================
   CATALOG · D. Tables, Lists, Feeds (111–130)
   ========================================================================= */

import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface Column<T> { key: keyof T & string; label: string; render?: (row: T) => ReactNode; sortable?: boolean }

/* 111. DataTable (sort, filter, paginate) */
export function DataTable<T extends { id: string }>({ rows, columns, pageSize = 10, className }: { rows: T[]; columns: Column<T>[]; pageSize?: number; className?: string }) {
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [asc, setAsc] = useState(true);
  const [page, setPage] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? rows.filter((r) => columns.some((c) => String(r[c.key] ?? "").toLowerCase().includes(q))) : [...rows];
    if (sortKey) list.sort((a, b) => String(a[sortKey as keyof T] ?? "").localeCompare(String(b[sortKey as keyof T] ?? "")) * (asc ? 1 : -1));
    return list;
  }, [rows, columns, query, sortKey, asc]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const slice = filtered.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <div className={cn("space-y-2", className)}>
      <input value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} placeholder="Filter rows…" aria-label="Filter rows" className="h-8 w-full max-w-xs rounded-[8px] border border-border bg-secondary/40 px-2.5 text-[length:var(--t-12)] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      <div className="overflow-x-auto rounded-[12px] border border-border">
        <table className="w-full text-left text-[length:var(--t-12)]">
          <thead className="border-b border-border bg-card text-muted-foreground">
            <tr>{columns.map((c) => <th key={c.key} className="px-3 py-2 font-medium">{c.sortable === false ? c.label : <button type="button" onClick={() => { if (sortKey === c.key) setAsc(!asc); else { setSortKey(c.key); setAsc(true); } }} className="hover:text-foreground">{c.label}{sortKey === c.key ? (asc ? " ↑" : " ↓") : ""}</button>}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-border">
            {slice.length === 0 ? <tr><td colSpan={columns.length} className="px-3 py-6 text-center text-muted-foreground">No matching rows</td></tr> : slice.map((r) => <tr key={r.id} className="hover:bg-foreground/[0.02]">{columns.map((c) => <td key={c.key} className="px-3 py-2 text-foreground">{c.render ? c.render(r) : String(r[c.key] ?? "")}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      {totalPages > 1 && <PaginationBar page={page + 1} totalPages={totalPages} onChange={(p) => setPage(p - 1)} />}
    </div>
  );
}

/* 112. VirtualizedTable (windowed scroll for 10,000+ rows) */
export function VirtualizedTable<T extends { id: string }>({ rows, rowHeight = 36, height = 320, renderRow, className }: { rows: T[]; rowHeight?: number; height?: number; renderRow: (row: T) => ReactNode; className?: string }) {
  const [scrollTop, setScrollTop] = useState(0);
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - 4);
  const count = Math.ceil(height / rowHeight) + 8;
  const visible = rows.slice(start, start + count);
  return (
    <div onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} style={{ height }} className={cn("overflow-y-auto rounded-[12px] border border-border", className)}>
      <div style={{ height: rows.length * rowHeight, position: "relative" }}>
        <div style={{ transform: `translateY(${start * rowHeight}px)` }}>{visible.map((r) => <div key={r.id} style={{ height: rowHeight }} className="flex items-center border-b border-border px-3 text-[length:var(--t-12)]">{renderRow(r)}</div>)}</div>
      </div>
    </div>
  );
}

/* 113. EditableCell */
export function EditableCell({ value, onSave }: { value: string; onSave: (next: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  if (!editing) return <button type="button" onClick={() => { setDraft(value); setEditing(true); }} className="w-full truncate text-left hover:underline">{value || "—"}</button>;
  return <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => { setEditing(false); onSave(draft); }} onKeyDown={(e) => { if (e.key === "Enter") { setEditing(false); onSave(draft); } if (e.key === "Escape") setEditing(false); }} className="h-7 w-full rounded border border-ring bg-background px-1.5 text-[length:var(--t-12)] focus:outline-none" />;
}

/* 114. BulkActionBar */
export function BulkActionBar({ count, onClear, children, className }: { count: number; onClear: () => void; children: ReactNode; className?: string }) {
  if (count <= 0) return null;
  return <div role="toolbar" className={cn("flex items-center gap-2 rounded-[10px] border border-border bg-popover px-3 py-2 text-[length:var(--t-12)] shadow-md", className)}><span className="font-medium tabular-nums text-foreground">{count} selected</span><div className="flex items-center gap-1.5">{children}</div><button type="button" onClick={onClear} className="ml-auto text-muted-foreground hover:text-foreground">Clear</button></div>;
}

/* 115. ExpandableRow */
export function ExpandableRow({ summary, children, className }: { summary: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return <div className={cn("border-b border-border", className)}><button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between py-2.5 text-left text-[length:var(--t-12)]">{summary}<span className="text-muted-foreground">{open ? "−" : "+"}</span></button>{open && <div className="pb-3 pl-4 text-[length:var(--t-12)] text-muted-foreground">{children}</div>}</div>;
}

/* 116. KanbanBoard & 117. KanbanCard */
export interface KanbanItem { id: string; title: string; labels?: string[] }
export function KanbanCard({ item, onClick }: { item: KanbanItem; onClick?: () => void }) {
  return <button type="button" onClick={onClick} className="w-full rounded-[10px] border border-border bg-card p-3 text-left text-[length:var(--t-12)] hover:bg-secondary/40"><div className="font-medium text-foreground">{item.title}</div>{item.labels?.length ? <div className="mt-1.5 flex flex-wrap gap-1">{item.labels.map((l) => <span key={l} className="rounded bg-secondary px-1.5 py-0.5 text-[10.5px] text-muted-foreground">{l}</span>)}</div> : null}</button>;
}
export function KanbanBoard({ columns, onSelect, className }: { columns: { id: string; title: string; items: KanbanItem[] }[]; onSelect?: (item: KanbanItem) => void; className?: string }) {
  return <div className={cn("flex gap-3 overflow-x-auto pb-2", className)}>{columns.map((c) => <section key={c.id} className="w-64 shrink-0 space-y-2 rounded-[12px] bg-secondary/25 p-2.5"><h3 className="flex items-center justify-between px-1 text-[length:var(--t-12)] font-semibold text-foreground">{c.title}<span className="tabular-nums text-muted-foreground">{c.items.length}</span></h3>{c.items.map((it) => <KanbanCard key={it.id} item={it} onClick={onSelect ? () => onSelect(it) : undefined} />)}</section>)}</div>;
}

/* 118. ActivityFeed, 119. AuditLogFeed */
export interface FeedEntry { id: string; actor: string; action: string; time: string; detail?: string }
export function ActivityFeed({ items, className }: { items: FeedEntry[]; className?: string }) {
  return <ul className={cn("divide-y divide-border text-[length:var(--t-12)]", className)}>{items.map((it) => <li key={it.id} className="py-2.5"><div className="flex items-baseline justify-between gap-2"><span><b className="font-medium text-foreground">{it.actor}</b> <span className="text-muted-foreground">{it.action}</span></span><time className="shrink-0 tabular-nums text-muted-foreground">{it.time}</time></div>{it.detail && <p className="mt-0.5 text-[11px] text-muted-foreground">{it.detail}</p>}</li>)}</ul>;
}
export function AuditLogFeed({ items, className }: { items: FeedEntry[]; className?: string }) {
  return <ActivityFeed items={items} className={cn("font-mono text-[11.5px]", className)} />;
}

/* 120. NotificationList, 121. InboxList */
export function NotificationList({ items, onRead, className }: { items: { id: string; title: string; body?: string; unread?: boolean; time: string }[]; onRead?: (id: string) => void; className?: string }) {
  return <ul className={cn("divide-y divide-border", className)}>{items.map((it) => <li key={it.id}><button type="button" onClick={() => onRead?.(it.id)} className="flex w-full items-start gap-2.5 py-2.5 text-left hover:bg-foreground/[0.02]"><span className={cn("mt-1.5 size-2 shrink-0 rounded-full", it.unread ? "bg-primary" : "bg-transparent")} /><span className="min-w-0 flex-1"><span className="block truncate text-[length:var(--t-12)] font-medium text-foreground">{it.title}</span>{it.body && <span className="block truncate text-[11px] text-muted-foreground">{it.body}</span>}</span><time className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{it.time}</time></button></li>)}</ul>;
}
export function InboxList({ items, onOpen, className }: { items: { id: string; from: string; subject: string; preview?: string; unread?: boolean; time: string }[]; onOpen?: (id: string) => void; className?: string }) {
  return <NotificationList items={items.map((i) => ({ id: i.id, title: `${i.from} — ${i.subject}`, body: i.preview, unread: i.unread, time: i.time }))} onRead={onOpen} className={className} />;
}

/* 122. FileGrid, 123. FileTree */
export function FileGrid({ files, onOpen, className }: { files: { id: string; name: string; meta?: string }[]; onOpen?: (id: string) => void; className?: string }) {
  return <div className={cn("grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2", className)}>{files.map((f) => <button key={f.id} type="button" onClick={() => onOpen?.(f.id)} className="rounded-[10px] border border-border bg-card p-3 text-left hover:bg-secondary/40"><div className="truncate text-[length:var(--t-12)] font-medium text-foreground">{f.name}</div>{f.meta && <div className="mt-0.5 text-[11px] text-muted-foreground">{f.meta}</div>}</button>)}</div>;
}
export interface FsNode { id: string; name: string; isDir?: boolean; children?: FsNode[] }
export function FileTree({ nodes, onSelect, className }: { nodes: FsNode[]; onSelect?: (id: string) => void; className?: string }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const render = (n: FsNode) => (
    <li key={n.id}>
      <button type="button" onClick={() => (n.isDir ? toggle(n.id) : onSelect?.(n.id))} className="flex w-full items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-[length:var(--t-12)] text-foreground hover:bg-secondary/50"><span className="w-3 text-muted-foreground">{n.isDir ? (expanded.has(n.id) ? "▾" : "▸") : "·"}</span><span className="truncate">{n.name}</span></button>
      {n.isDir && expanded.has(n.id) && n.children?.length ? <ul className="ml-3 border-l border-border pl-1.5">{n.children.map(render)}</ul> : null}
    </li>
  );
  return <ul className={className}>{nodes.map(render)}</ul>;
}

/* 124. AccordionList, 125. KeyValueRows, 126. LeaderboardList, 127. SearchResultsList, 128. CommandPaletteFrame, 129. PaginationBar, 130. InfiniteScrollRow */
export function AccordionList({ items, className }: { items: { id: string; title: string; body: ReactNode }[]; className?: string }) {
  return <div className={cn("divide-y divide-border border-t border-b border-border", className)}>{items.map((it) => <ExpandableRow key={it.id} summary={<span className="font-medium text-foreground">{it.title}</span>}>{it.body}</ExpandableRow>)}</div>;
}
export function KeyValueRows({ rows, className }: { rows: { label: string; value: ReactNode }[]; className?: string }) {
  return <dl className={cn("divide-y divide-border text-[length:var(--t-12)]", className)}>{rows.map((r) => <div key={r.label} className="flex items-center justify-between gap-4 py-2"><dt className="text-muted-foreground">{r.label}</dt><dd className="font-medium tabular-nums text-foreground">{r.value}</dd></div>)}</dl>;
}
export function LeaderboardList({ items, className }: { items: { id: string; name: string; score: number }[]; className?: string }) {
  return <ol className={cn("divide-y divide-border text-[length:var(--t-12)]", className)}>{items.map((it, i) => <li key={it.id} className="flex items-center gap-3 py-2"><span className="w-5 tabular-nums text-muted-foreground">{i + 1}</span><span className="flex-1 truncate font-medium text-foreground">{it.name}</span><span className="tabular-nums text-foreground">{it.score}</span></li>)}</ol>;
}
export function SearchResultsList({ groups, onSelect, className }: { groups: { title: string; items: { id: string; label: string; meta?: string }[] }[]; onSelect?: (id: string) => void; className?: string }) {
  return <div className={cn("space-y-3", className)}>{groups.map((g) => <section key={g.title}><h4 className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{g.title}</h4><ul>{g.items.map((it) => <li key={it.id}><button type="button" onClick={() => onSelect?.(it.id)} className="flex w-full items-center justify-between rounded-[7px] px-2 py-1.5 text-left text-[length:var(--t-12)] hover:bg-secondary/60"><span className="truncate text-foreground">{it.label}</span>{it.meta && <span className="text-[11px] text-muted-foreground">{it.meta}</span>}</button></li>)}</ul></section>)}</div>;
}
export function CommandPaletteFrame({ value, onChange, children, className }: { value: string; onChange: (v: string) => void; children: ReactNode; className?: string }) {
  return <div role="dialog" aria-label="Command palette" className={cn("w-full max-w-lg overflow-hidden rounded-[16px] border border-border bg-popover shadow-2xl", className)}><input autoFocus value={value} onChange={(e) => onChange(e.target.value)} placeholder="Type a command or search…" className="h-11 w-full border-b border-border bg-transparent px-4 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:outline-none" /><div className="max-h-80 overflow-y-auto p-2">{children}</div></div>;
}
export function PaginationBar({ page, totalPages, onChange, className }: { page: number; totalPages: number; onChange: (page: number) => void; className?: string }) {
  return <div className={cn("flex items-center justify-between text-[length:var(--t-12)] text-muted-foreground", className)}><span className="tabular-nums">Page {page} of {totalPages}</span><div className="flex gap-1"><button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)} className="h-7 rounded-[6px] border border-border px-2 disabled:opacity-40">Prev</button><button type="button" disabled={page >= totalPages} onClick={() => onChange(page + 1)} className="h-7 rounded-[6px] border border-border px-2 disabled:opacity-40">Next</button></div></div>;
}
export function InfiniteScrollRow({ loading, hasMore, onLoadMore }: { loading?: boolean; hasMore?: boolean; onLoadMore?: () => void }) {
  if (!hasMore && !loading) return null;
  return <div className="py-3 text-center text-[length:var(--t-12)] text-muted-foreground">{loading ? "Loading more…" : <button type="button" onClick={onLoadMore} className="hover:text-foreground hover:underline">Load more</button>}</div>;
}
