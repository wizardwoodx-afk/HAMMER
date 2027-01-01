"use client";

/* ============================================================================
   KIT · DATA DISPLAY — tables, grids, trees, timelines, filters (round 28).
   DataTables sort/filter/paginate/select out of the box; the virtualized
   table windows long lists; grids edit inline. All render through the ui/
   table primitives so they inherit the house row language.
   ============================================================================ */

import * as React from "react";
import {ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, Minus, Plus, Search, Settings2, TrendingDown, TrendingUp, X} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SearchInput } from "./forms";

/* ————————————————————————————— data table ————————————————————————————— */

export interface DataColumn<T> {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
  sortable?: boolean;
  width?: string;
  render?: (row: T) => React.ReactNode;
  value?: (row: T) => string | number;
}

export interface DataTableProps<T extends { id: string }> {
  columns: DataColumn<T>[];
  rows: T[];
  onRowClick?: (row: T) => void;
  selectable?: boolean;
  selectedIds?: string[];
  onSelectionChange?: (ids: string[]) => void;
  pageSize?: number;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
}

export function DataTable<T extends { id: string }>({
  columns,
  rows,
  onRowClick,
  selectable,
  selectedIds,
  onSelectionChange,
  pageSize = 10,
  searchable,
  searchPlaceholder = "Filter rows…",
  emptyText = "No rows",
  className,
}: DataTableProps<T>) {
  const [sortKey, setSortKey] = React.useState<string | null>(null);
  const [sortDir, setSortDir] = React.useState<1 | -1>(1);
  const [query, setQuery] = React.useState("");
  const [page, setPage] = React.useState(0);
  const [internalSelected, setInternalSelected] = React.useState<string[]>([]);
  const selected = selectedIds ?? internalSelected;
  const setSelected = (ids: string[]) => {
    if (onSelectionChange) onSelectionChange(ids);
    else setInternalSelected(ids);
  };

  const valueOf = (row: T, col: DataColumn<T>): string | number => {
    if (col.value) return col.value(row);
    const raw = (row as Record<string, unknown>)[col.key];
    return typeof raw === "string" || typeof raw === "number" ? raw : String(raw ?? "");
  };

  const filtered = React.useMemo(() => {
    let out = rows;
    if (query.trim()) {
      const q = query.toLowerCase();
      out = out.filter((row) => columns.some((c) => String(valueOf(row, c)).toLowerCase().includes(q)));
    }
    if (sortKey) {
      const col = columns.find((c) => c.key === sortKey);
      if (col) {
        out = [...out].sort((a, b) => {
          const av = valueOf(a, col);
          const bv = valueOf(b, col);
          const cmp = typeof av === "number" && typeof bv === "number"
            ? av - bv
            : String(av).localeCompare(String(bv));
          return cmp * sortDir;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, sortKey, sortDir, columns]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pages - 1);
  const visible = filtered.slice(safePage * pageSize, safePage * pageSize + pageSize);

  const toggleSort = (key: string) => {
    if (sortKey === key) {
      if (sortDir === 1) setSortDir(-1);
      else { setSortKey(null); setSortDir(1); }
    } else {
      setSortKey(key);
      setSortDir(1);
    }
  };

  const allVisibleSelected = visible.length > 0 && visible.every((r) => selected.includes(r.id));

  return (
    <div className={cn("grid gap-2", className)}>
      {searchable && (
        <SearchInput value={query} onChange={(v) => { setQuery(v); setPage(0); }} placeholder={searchPlaceholder} className="max-w-xs" />
      )}
      <div className="rounded-[var(--shape-card)] border">
        <Table>
          <TableHeader>
            <TableRow>
              {selectable && (
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="Select all rows on this page"
                    checked={allVisibleSelected}
                    onCheckedChange={(c) =>
                      setSelected(
                        c === true
                          ? [...new Set([...selected, ...visible.map((r) => r.id)])]
                          : selected.filter((id) => !visible.some((r) => r.id === id)),
                      )
                    }
                  />
                </TableHead>
              )}
              {columns.map((col) => (
                <TableHead
                  key={col.key}
                  style={col.width ? { width: col.width } : undefined}
                  className={cn(col.align === "right" && "text-right", col.align === "center" && "text-center")}
                >
                  {col.sortable ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      aria-label={`Sort by ${col.label}`}
                      className="hover:text-foreground inline-flex items-center gap-1 font-medium transition-colors outline-none focus-visible:ring-ring/50 focus-visible:rounded focus-visible:ring-[3px]"
                    >
                      {col.label}
                      {sortKey === col.key ? (
                        sortDir === 1 ? <ArrowUp className="size-3.5" aria-hidden /> : <ArrowDown className="size-3.5" aria-hidden />
                      ) : (
                        <ArrowUpDown className="size-3.5 opacity-50" aria-hidden />
                      )}
                    </button>
                  ) : (
                    col.label
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length + (selectable ? 1 : 0)} className="text-muted-foreground py-8 text-center">
                  {emptyText}
                </TableCell>
              </TableRow>
            ) : (
              visible.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={selected.includes(row.id) ? "selected" : undefined}
                  className={onRowClick ? "cursor-pointer" : undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                >
                  {selectable && (
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        aria-label={`Select row ${row.id}`}
                        checked={selected.includes(row.id)}
                        onCheckedChange={(c) =>
                          setSelected(c === true ? [...selected, row.id] : selected.filter((id) => id !== row.id))
                        }
                      />
                    </TableCell>
                  )}
                  {columns.map((col) => (
                    <TableCell
                      key={col.key}
                      className={cn(col.align === "right" && "text-right", col.align === "center" && "text-center")}
                    >
                      {col.render ? col.render(row) : String(valueOf(row, col))}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center gap-3 text-[length:var(--t-12)] text-muted-foreground">
        <span aria-live="polite">
          {filtered.length} rows{selectable && selected.length > 0 ? ` · ${selected.length} selected` : ""}
        </span>
        <span className="flex-1" />
        <Button type="button" variant="outline" size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
          Previous
        </Button>
        <span className="tabular-nums">Page {safePage + 1} of {pages}</span>
        <Button type="button" variant="outline" size="sm" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

/* ————————————————————————— advanced data grid ——————————————————————————— */

/** Editable grid: double-click (or Enter) a cell to edit it inline. */
export function AdvancedDataGrid<T extends { id: string }>({
  columns,
  rows,
  onCellEdit,
  className,
}: {
  columns: DataColumn<T>[];
  rows: T[];
  onCellEdit?: (rowId: string, key: string, value: string) => void;
  className?: string;
}) {
  const [editing, setEditing] = React.useState<{ rowId: string; key: string } | null>(null);
  const [draft, setDraft] = React.useState("");
  const display = (row: T, col: DataColumn<T>) => {
    if (col.render) return col.render(row);
    const raw = col.value ? col.value(row) : (row as Record<string, unknown>)[col.key];
    return raw === undefined || raw === null ? "" : String(raw);
  };
  const commit = () => {
    if (editing && onCellEdit) onCellEdit(editing.rowId, editing.key, draft);
    setEditing(null);
  };
  return (
    <div className={cn("rounded-[var(--shape-card)] border", className)}>
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((col) => (
              <TableHead key={col.key} className={cn(col.align === "right" && "text-right", col.align === "center" && "text-center")}>
                {col.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              {columns.map((col) => {
                const isEditing = editing?.rowId === row.id && editing.key === col.key;
                return (
                  <TableCell
                    key={col.key}
                    className={cn("p-1", col.align === "right" && "text-right", col.align === "center" && "text-center")}
                    onDoubleClick={() => {
                      if (!onCellEdit) return;
                      setEditing({ rowId: row.id, key: col.key });
                      setDraft(String(display(row, col) ?? ""));
                    }}
                  >
                    {isEditing ? (
                      <Input
                        autoFocus
                        value={draft}
                        aria-label={`Edit ${col.label}`}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={commit}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commit();
                          if (e.key === "Escape") setEditing(null);
                        }}
                        className="h-8"
                      />
                    ) : (
                      <span className={cn(onCellEdit && "cursor-text rounded-[var(--shape-control)] px-1.5 py-1 -mx-1.5")}>
                        {display(row, col)}
                      </span>
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/* ————————————————————————— virtualized table ———————————————————————————— */

/** Windowed table for long lists: only visible rows mount. */
export function VirtualizedTable<T extends { id: string }>({
  columns,
  rows,
  rowHeight = 36,
  height = 320,
  onRowClick,
  className,
}: {
  columns: DataColumn<T>[];
  rows: T[];
  rowHeight?: number;
  height?: number;
  onRowClick?: (row: T) => void;
  className?: string;
}) {
  const [scrollTop, setScrollTop] = React.useState(0);
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - 4);
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / rowHeight) + 4);
  const slice = rows.slice(start, end);
  return (
    <div className={cn("rounded-[var(--shape-card)] border", className)}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b">
            {columns.map((col) => (
              <th key={col.key} className={cn("text-foreground h-10 px-2 text-left font-medium", col.align === "right" && "text-right", col.align === "center" && "text-center")}>
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
      </table>
      <div className="relative overflow-y-auto" style={{ height }} onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)} tabIndex={0} aria-label="Scrollable rows">
        <div style={{ height: rows.length * rowHeight }} className="relative">
          {slice.map((row, i) => (
            <div
              key={row.id}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={cn("hover:bg-muted/50 absolute inset-x-0 grid items-center border-b", onRowClick && "cursor-pointer")}
              style={{
                top: (start + i) * rowHeight,
                height: rowHeight,
                gridTemplateColumns: columns.map((c) => c.width ?? "1fr").join(" "),
              }}
            >
              {columns.map((col) => (
                <span key={col.key} className={cn("truncate px-2", col.align === "right" && "text-right", col.align === "center" && "text-center")}>
                  {col.render ? col.render(row) : String(col.value ? col.value(row) : ((row as Record<string, unknown>)[col.key] ?? ""))}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ————————————————————————————— tree & lists ————————————————————————————— */

export interface TreeNode {
  id: string;
  label: string;
  icon?: React.ReactNode;
  children?: TreeNode[];
  badge?: string | number;
}

export function TreeView({
  nodes,
  selectedId,
  onSelect,
  defaultExpanded = true,
  className,
}: {
  nodes: TreeNode[];
  selectedId?: string;
  onSelect?: (id: string) => void;
  defaultExpanded?: boolean;
  className?: string;
}) {
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const isCollapsed = collapsed[node.id] ?? !defaultExpanded;
    const hasChildren = (node.children?.length ?? 0) > 0;
    return (
      <li key={node.id}>
        <div
          role="treeitem"
          aria-selected={selectedId === node.id}
          aria-expanded={hasChildren ? !isCollapsed : undefined}
          tabIndex={-1}
          onClick={() => onSelect?.(node.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect?.(node.id); }
            if (hasChildren && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
              e.preventDefault();
              setCollapsed((c) => ({ ...c, [node.id]: e.key === "ArrowLeft" }));
            }
          }}
          className={cn(
            "hover:bg-accent/60 flex cursor-pointer items-center gap-1.5 rounded-[var(--shape-control)] py-1 pr-2 text-sm transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            selectedId === node.id && "bg-accent text-accent-foreground font-medium",
          )}
          style={{ paddingLeft: depth * 18 + 6 }}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-label={isCollapsed ? `Expand ${node.label}` : `Collapse ${node.label}`}
              onClick={(e) => { e.stopPropagation(); setCollapsed((c) => ({ ...c, [node.id]: !isCollapsed })); }}
              className="text-muted-foreground flex size-5 shrink-0 items-center justify-center"
            >
              {isCollapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </button>
          ) : (
            <span className="size-5 shrink-0" aria-hidden />
          )}
          {node.icon && <span className="text-muted-foreground shrink-0 [&_svg]:size-4">{node.icon}</span>}
          <span className="min-w-0 flex-1 truncate">{node.label}</span>
          {node.badge !== undefined && <Badge variant="secondary" className="shrink-0 tabular-nums">{node.badge}</Badge>}
        </div>
        {hasChildren && !isCollapsed && (
          <ul role="group">{node.children!.map((child) => renderNode(child, depth + 1))}</ul>
        )}
      </li>
    );
  };
  return (
    <ul role="tree" aria-label="Tree" className={cn("grid gap-0.5", className)}>
      {nodes.map((n) => renderNode(n, 0))}
    </ul>
  );
}

/** Indented nested list with guide lines (no expansion needed). */
export function NestedList({
  items,
  className,
}: {
  items: Array<{ id: string; label: string; depth?: number; icon?: React.ReactNode }>;
  className?: string;
}) {
  return (
    <ul className={cn("grid gap-0.5", className)}>
      {items.map((item) => (
        <li
          key={item.id}
          className="hover:bg-accent/60 flex items-center gap-2 rounded-[var(--shape-control)] py-1.5 pr-2 text-sm transition-colors"
          style={{ paddingLeft: (item.depth ?? 0) * 20 + 8 }}
        >
          {item.icon && <span className="text-muted-foreground shrink-0 [&_svg]:size-4">{item.icon}</span>}
          <span className="truncate">{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

/** Standard list row: leading slot, title/subtitle, trailing content. */
export function ListItem({
  leading,
  title,
  subtitle,
  trailing,
  onClick,
  className,
}: {
  leading?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  trailing?: React.ReactNode;
  onClick?: () => void;
  className?: string;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 rounded-[var(--shape-control)] px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        onClick && "hover:bg-accent/60 cursor-pointer",
        className,
      )}
    >
      {leading && <span className="shrink-0 [&_svg]:size-4">{leading}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        {subtitle && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{subtitle}</span>}
      </span>
      {trailing && <span className="flex shrink-0 items-center gap-2">{trailing}</span>}
    </Comp>
  );
}

/** Term/detail definition rows. */
export function DescriptionList({
  items,
  layout = "stacked",
  className,
}: {
  items: Array<{ term: string; detail: React.ReactNode }>;
  layout?: "stacked" | "inline";
  className?: string;
}) {
  return (
    <dl className={cn(layout === "inline" ? "flex flex-wrap gap-x-8 gap-y-3" : "grid gap-2.5", className)}>
      {items.map((item) => (
        <div key={item.term} className={cn(layout === "stacked" && "grid gap-0.5")}>
          <dt className="text-muted-foreground text-[length:var(--t-11)] font-medium tracking-wide uppercase">{item.term}</dt>
          <dd className="text-sm">{item.detail}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ————————————————————————————— metrics ———————————————————————————————— */

export function DeltaChip({
  value,
  invert = false,
  className,
}: {
  value: number;
  invert?: boolean;
  className?: string;
}) {
  const positive = value > 0;
  const good = invert ? !positive : positive;
  const Icon = value > 0 ? TrendingUp : value < 0 ? TrendingDown : Minus;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[length:var(--t-11)] font-medium tabular-nums",
        value === 0 ? "bg-muted text-muted-foreground" : good ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-destructive/10 text-destructive",
        className,
      )}
    >
      <Icon className="size-3" aria-hidden />
      {positive ? "+" : ""}
      {value}%
    </span>
  );
}

function Sparkline({ data, className }: { data: number[]; className?: string }) {
  if (data.length < 2) return null;
  const w = 96;
  const h = 28;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 3 - ((v - min) / span) * (h - 6)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cn("h-7 w-24", className)} aria-hidden preserveAspectRatio="none">
      <polyline points={`${pts} ${w},${h} 0,${h}`} fill="currentColor" opacity="0.12" stroke="none" />
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Big-number card with optional delta and sparkline. */
export function StatisticCard({
  label,
  value,
  delta,
  invertDelta,
  spark,
  hint,
  className,
}: {
  label: string;
  value: React.ReactNode;
  delta?: number;
  invertDelta?: boolean;
  spark?: number[];
  hint?: string;
  className?: string;
}) {
  return (
    <div className={cn("bg-card rounded-[var(--shape-card)] border p-4", className)}>
      <p className="text-muted-foreground text-[length:var(--t-11)] font-medium tracking-wide uppercase">{label}</p>
      <div className="mt-1.5 flex items-end justify-between gap-3">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
        {spark && <span className="text-primary shrink-0"><Sparkline data={spark} /></span>}
      </div>
      <div className="mt-1 flex items-center gap-2">
        {delta !== undefined && <DeltaChip value={delta} invert={invertDelta} />}
        {hint && <span className="text-muted-foreground text-[length:var(--t-12)]">{hint}</span>}
      </div>
    </div>
  );
}

/** KPI card with a target progress bar. */
export function KpiCard({
  label,
  value,
  target,
  unit,
  className,
}: {
  label: string;
  value: number;
  target: number;
  unit?: string;
  className?: string;
}) {
  const pct = Math.min(100, Math.max(0, target > 0 ? (value / target) * 100 : 0));
  return (
    <div className={cn("bg-card rounded-[var(--shape-card)] border p-4", className)}>
      <p className="text-muted-foreground text-[length:var(--t-11)] font-medium tracking-wide uppercase">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
        {value.toLocaleString()}{unit && <span className="text-muted-foreground ml-1 text-sm font-normal">{unit}</span>}
      </p>
      <div className="bg-secondary mt-2.5 h-1.5 overflow-hidden rounded-full" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${label} progress`}>
        <div className="bg-primary h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-muted-foreground mt-1.5 text-[length:var(--t-12)] tabular-nums">
        {pct.toFixed(0)}% of {target.toLocaleString()}{unit ?? ""}
      </p>
    </div>
  );
}

/** Two-metric comparison row with vs deltas. */
export function MetricComparison({
  metrics,
  className,
}: {
  metrics: Array<{ label: string; current: string; previous?: string; delta?: number }>;
  className?: string;
}) {
  return (
    <div className={cn("divide-y rounded-[var(--shape-card)] border", className)}>
      {metrics.map((m) => (
        <div key={m.label} className="flex items-center gap-3 px-4 py-3">
          <span className="text-muted-foreground min-w-0 flex-1 truncate text-sm">{m.label}</span>
          {m.previous && <span className="text-muted-foreground text-sm tabular-nums line-through decoration-muted-foreground/40">{m.previous}</span>}
          <span className="text-sm font-semibold tabular-nums">{m.current}</span>
          {m.delta !== undefined && <DeltaChip value={m.delta} />}
        </div>
      ))}
    </div>
  );
}

/* ————————————————————————— timelines & feeds ———————————————————————————— */

/** Vertical milestone timeline. */
export function Timeline({
  events,
  className,
}: {
  events: Array<{ id: string; title: string; detail?: string; time?: string; tone?: "default" | "success" | "warning" | "danger" }>;
  className?: string;
}) {
  const toneCls = {
    default: "bg-primary",
    success: "bg-emerald-500",
    warning: "bg-amber-500",
    danger: "bg-destructive",
  };
  return (
    <ol className={cn("relative grid gap-5", className)}>
      <span aria-hidden className="bg-border absolute top-1 bottom-1 left-[5px] w-px" />
      {events.map((ev) => (
        <li key={ev.id} className="relative pl-6">
          <span aria-hidden className={cn("absolute top-1.5 left-0 size-[11px] rounded-full ring-4 ring-background", toneCls[ev.tone ?? "default"])} />
          <div className="flex items-baseline gap-2">
            <p className="min-w-0 flex-1 truncate text-sm font-medium">{ev.title}</p>
            {ev.time && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{ev.time}</span>}
          </div>
          {ev.detail && <p className="text-muted-foreground mt-0.5 text-[length:var(--t-12)]">{ev.detail}</p>}
        </li>
      ))}
    </ol>
  );
}

/** Actor–action activity feed rows. */
export function ActivityFeed({
  items,
  className,
}: {
  items: Array<{ id: string; icon?: React.ReactNode; actor?: string; action: string; detail?: string; time?: string }>;
  className?: string;
}) {
  return (
    <ul className={cn("divide-y", className)}>
      {items.map((item) => (
        <li key={item.id} className="flex items-start gap-3 py-2.5">
          <span className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full [&_svg]:size-4">{item.icon ?? <span aria-hidden>·</span>}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-snug">
              {item.actor && <span className="font-medium">{item.actor} </span>}
              <span className="text-muted-foreground">{item.action}</span>
            </p>
            {item.detail && <p className="text-muted-foreground mt-0.5 text-[length:var(--t-12)]">{item.detail}</p>}
          </div>
          {item.time && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{item.time}</span>}
        </li>
      ))}
    </ul>
  );
}

/* ————————————————————————— filters & sorting ———————————————————————————— */

export function SortingControls({
  fields,
  field,
  onFieldChange,
  direction,
  onDirectionChange,
  className,
}: {
  fields: Array<{ value: string; label: string }>;
  field: string;
  onFieldChange: (field: string) => void;
  direction: "asc" | "desc";
  onDirectionChange: (dir: "asc" | "desc") => void;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span className="text-muted-foreground text-[length:var(--t-12)] font-medium">Sort by</span>
      <Select value={field} onValueChange={onFieldChange}>
        <SelectTrigger className="w-40" aria-label="Sort field">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {fields.map((f) => (
            <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={direction === "asc" ? "Ascending" : "Descending"}
        aria-pressed={direction === "desc"}
        onClick={() => onDirectionChange(direction === "asc" ? "desc" : "asc")}
      >
        {direction === "asc" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
      </Button>
    </div>
  );
}

/** Chip-style multi filter over a fixed option set. */
export function TableFilter({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string[];
  onChange: (value: string[]) => void;
  className?: string;
}) {
  const toggle = (v: string) =>
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)} role="group" aria-label={label}>
      <span className="text-muted-foreground text-[length:var(--t-12)] font-medium">{label}</span>
      {options.map((opt) => {
        const active = value.includes(opt.value);
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => toggle(opt.value)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[length:var(--t-12)] font-medium transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              active
                ? "border-primary bg-primary text-primary-foreground"
                : "border-input bg-secondary/40 text-muted-foreground hover:text-foreground hover:border-foreground/30",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export interface FilterRule {
  id: string;
  field: string;
  operator: "is" | "is not" | "contains" | "gt" | "lt";
  value: string;
}

const FILTER_OPS: Array<{ value: FilterRule["operator"]; label: string }> = [
  { value: "is", label: "is" },
  { value: "is not", label: "is not" },
  { value: "contains", label: "contains" },
  { value: "gt", label: "greater than" },
  { value: "lt", label: "less than" },
];

/** Row-based query builder producing structured rules. */
export function FilterBuilder({
  fields,
  rules,
  onChange,
  className,
}: {
  fields: Array<{ value: string; label: string }>;
  rules: FilterRule[];
  onChange: (rules: FilterRule[]) => void;
  className?: string;
}) {
  const update = (id: string, patch: Partial<FilterRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const add = () =>
    onChange([...rules, { id: Math.random().toString(36).slice(2), field: fields[0]?.value ?? "", operator: "is", value: "" }]);
  return (
    <div className={cn("grid gap-2", className)}>
      {rules.map((rule) => (
        <div key={rule.id} className="flex flex-wrap items-center gap-2">
          <Select value={rule.field} onValueChange={(v) => update(rule.id, { field: v })}>
            <SelectTrigger className="w-36" aria-label="Filter field"><SelectValue /></SelectTrigger>
            <SelectContent>
              {fields.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={rule.operator} onValueChange={(v) => update(rule.id, { operator: v as FilterRule["operator"] })}>
            <SelectTrigger className="w-32" aria-label="Filter operator"><SelectValue /></SelectTrigger>
            <SelectContent>
              {FILTER_OPS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input
            value={rule.value}
            onChange={(e) => update(rule.id, { value: e.target.value })}
            placeholder="Value"
            aria-label="Filter value"
            className="w-40"
          />
          <Button type="button" variant="ghost" size="icon" aria-label="Remove filter" onClick={() => onChange(rules.filter((r) => r.id !== rule.id))}>
            <X className="size-4" />
          </Button>
        </div>
      ))}
      <div>
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus className="size-3.5" aria-hidden /> Add filter
        </Button>
      </div>
    </div>
  );
}

/** Toggle which table columns are visible. */
export function ColumnSelector({
  columns,
  hidden,
  onChange,
}: {
  columns: Array<{ key: string; label: string }>;
  hidden: string[];
  onChange: (hidden: string[]) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label="Choose columns">
          <Settings2 className="size-4" aria-hidden /> Columns
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-52 p-2">
        <p className="text-muted-foreground px-1 pb-1.5 text-[length:var(--t-12)] font-medium">Show columns</p>
        <div className="grid gap-1">
          {columns.map((col) => (
            <label key={col.key} className="hover:bg-accent/60 flex cursor-pointer items-center gap-2 rounded-[var(--shape-control)] px-1.5 py-1.5 text-sm">
              <Checkbox
                checked={!hidden.includes(col.key)}
                onCheckedChange={(c) =>
                  onChange(c === true ? hidden.filter((h) => h !== col.key) : [...hidden, col.key])
                }
              />
              {col.label}
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** One-line aggregate strip (count, sum, average…) over your numbers. */
export function DataSummary({
  items,
  className,
}: {
  items: Array<{ label: string; value: React.ReactNode }>;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-6 gap-y-1", className)} aria-label="Summary">
      {items.map((item) => (
        <span key={item.label} className="flex items-baseline gap-1.5 text-sm">
          <span className="text-muted-foreground text-[length:var(--t-12)]">{item.label}</span>
          <span className="font-semibold tabular-nums">{item.value}</span>
        </span>
      ))}
    </div>
  );
}

/* ————————————————————————— heatmap & calendar ——————————————————————————— */

const HEAT_LEVELS = ["bg-muted/60", "bg-primary/25", "bg-primary/50", "bg-primary/75", "bg-primary"];

/** Contribution-style heat grid over dated values. */
export function HeatmapGrid({
  values,
  weeks = 26,
  className,
}: {
  values: Array<{ date: string; count: number }>;
  weeks?: number;
  className?: string;
}) {
  const byDate = new Map(values.map((v) => [v.date, v.count]));
  const max = Math.max(1, ...values.map((v) => v.count));
  const today = new Date();
  const start = new Date(today);
  start.setDate(today.getDate() - (weeks * 7 - 1) - today.getDay());
  const keyOf = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const cells: Array<{ key: string; count: number; future: boolean }> = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    cells.push({ key: keyOf(d), count: byDate.get(keyOf(d)) ?? 0, future: d > today });
  }
  const level = (c: number) => (c === 0 ? 0 : Math.min(4, 1 + Math.floor((c / max) * 3.5)));
  return (
    <div className={cn("grid gap-2", className)}>
      <div className="flex gap-[3px] overflow-x-auto" role="img" aria-label={`Activity over ${weeks} weeks`}>
        {Array.from({ length: weeks }, (_, w) => (
          <div key={w} className="grid shrink-0 grid-rows-7 gap-[3px]">
            {cells.slice(w * 7, w * 7 + 7).map((cell) => (
              <span
                key={cell.key}
                title={`${cell.key}: ${cell.count}`}
                className={cn("size-2.5 rounded-[3px]", cell.future ? "bg-transparent" : HEAT_LEVELS[level(cell.count)])}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="text-muted-foreground flex items-center gap-1.5 text-[length:var(--t-11)]">
        Less
        {HEAT_LEVELS.map((cls, i) => (
          <span key={i} aria-hidden className={cn("size-2.5 rounded-[3px]", cls)} />
        ))}
        More
      </div>
    </div>
  );
}

/** Month calendar with event dots and month navigation. */
export function CalendarView({
  events = [],
  onDayClick,
  className,
}: {
  events?: Array<{ date: string; label?: string }>;
  onDayClick?: (isoDate: string) => void;
  className?: string;
}) {
  const [cursor, setCursor] = React.useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const eventDays = new Set(events.map((e) => e.date));
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // Monday-first
  const today = new Date();
  const iso = (d: number) =>
    `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const cells: Array<number | null> = [...Array<null>(lead).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  while (cells.length % 7 !== 0) cells.push(null);
  return (
    <div className={cn("w-full max-w-sm", className)}>
      <div className="flex items-center justify-between px-1 pb-2">
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Previous month" onClick={() => setCursor(new Date(year, month - 1, 1))}>
          <ChevronRight className="size-4 rotate-180" aria-hidden />
        </Button>
        <p className="text-sm font-semibold" aria-live="polite">
          {cursor.toLocaleString("default", { month: "long", year: "numeric" })}
        </p>
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Next month" onClick={() => setCursor(new Date(year, month + 1, 1))}>
          <ChevronRight className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center" role="grid" aria-label="Calendar">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d} className="text-muted-foreground py-1 text-[length:var(--t-11)] font-medium">{d.slice(0, 2)}</span>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <span key={`x-${i}`} aria-hidden />;
          const k = iso(day);
          const isToday = day === today.getDate() && month === today.getMonth() && year === today.getFullYear();
          return (
            <button
              key={k}
              type="button"
              onClick={() => onDayClick?.(k)}
              aria-label={k}
              className={cn(
                "relative flex aspect-square items-center justify-center rounded-[var(--shape-control)] text-sm transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                isToday ? "bg-primary text-primary-foreground font-semibold" : "hover:bg-accent",
              )}
            >
              {day}
              {eventDays.has(k) && (
                <span aria-hidden className={cn("absolute bottom-1 size-1 rounded-full", isToday ? "bg-primary-foreground" : "bg-primary")} />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export { Search };
