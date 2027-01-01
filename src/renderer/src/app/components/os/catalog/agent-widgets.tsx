"use client";

/* ============================================================================
   CATALOG · C. AI Agent Specific (71–110)
   Compact, real-data-only primitives for autonomous agent observability,
   costs, latency, tools, approvals, guardrails, and streaming UX.
   ========================================================================= */

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { BarList, CategoryBar } from "./metrics";
import { DonutChart, MultiLineChart, type Series } from "./charts";

export type RunStatus = "idle" | "running" | "error" | "done" | "waiting";

/* 72. AgentStatusDot */
export function AgentStatusDot({ status, className }: { status: RunStatus; className?: string }) {
  const tone = { idle: "bg-muted-foreground/60", running: "bg-primary motion-safe:animate-pulse", error: "bg-destructive", done: "bg-success", waiting: "bg-warning" }[status];
  return <span role="img" aria-label={status} className={cn("inline-block size-2 rounded-full", tone, className)} />;
}

/* 71. AgentCard */
export function AgentCard({ avatar, name, role, status, onClick, className }: { avatar?: ReactNode; name: string; role: string; status: RunStatus; onClick?: () => void; className?: string }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} onClick={onClick} className={cn("flex w-full items-center gap-3 rounded-[12px] border border-border bg-card p-3 text-left transition-colors hover:bg-secondary/40", className)}>
      {avatar}
      <div className="min-w-0 flex-1"><div className="truncate text-[length:var(--t-13)] font-medium text-foreground">{name}</div><div className="truncate text-[length:var(--t-11)] text-muted-foreground">{role}</div></div>
      <AgentStatusDot status={status} />
    </Tag>
  );
}

/* 73. SubAgentTree & 74. AgentTreeCostRollup */
export interface AgentNode { id: string; name: string; status: RunStatus; costUsd?: number; children?: AgentNode[] }
const sumCost = (n: AgentNode): number => (n.costUsd ?? 0) + (n.children ?? []).reduce((s, c) => s + sumCost(c), 0);

export function SubAgentTree({ node, showCost = false, className }: { node: AgentNode; showCost?: boolean; className?: string }) {
  const render = (n: AgentNode) => (
    <li key={n.id} className="border-l border-border pl-3 py-1">
      <div className="flex items-center gap-2 text-[length:var(--t-12)]"><AgentStatusDot status={n.status} /><span className="font-medium text-foreground">{n.name}</span>{showCost && <span className="ml-auto tabular-nums text-muted-foreground">${sumCost(n).toFixed(4)}</span>}</div>
      {n.children?.length ? <ul className="mt-1">{n.children.map(render)}</ul> : null}
    </li>
  );
  return <ul className={className}>{render(node)}</ul>;
}
export function AgentTreeCostRollup({ node, className }: { node: AgentNode; className?: string }) {
  return <SubAgentTree node={node} showCost className={className} />;
}

/* 75. TraceWaterfall */
export function TraceWaterfall({ spans, className }: { spans: { id: string; label: string; startMs: number; durationMs: number; status?: RunStatus }[]; className?: string }) {
  const max = Math.max(1, ...spans.map((s) => s.startMs + s.durationMs));
  return (
    <div className={cn("space-y-1.5", className)}>
      {spans.map((s) => (
        <div key={s.id} className="flex items-center gap-2 text-[length:var(--t-12)]">
          <span className="w-28 truncate text-muted-foreground">{s.label}</span>
          <div className="relative h-5 flex-1 rounded bg-secondary/40">
            <div className={cn("absolute inset-y-0 rounded", s.status === "error" ? "bg-destructive/80" : "bg-primary/80")} style={{ left: `${(s.startMs / max) * 100}%`, width: `${Math.max(2, (s.durationMs / max) * 100)}%` }} />
          </div>
          <span className="w-14 text-right font-mono text-[11px] tabular-nums text-muted-foreground">{s.durationMs}ms</span>
        </div>
      ))}
    </div>
  );
}

/* 76. StepTimeline */
export function StepTimeline({ steps, className }: { steps: { id: string; title: string; status: RunStatus; time?: string }[]; className?: string }) {
  return <ol className={cn("space-y-2 border-l border-border pl-4", className)}>{steps.map((s) => <li key={s.id} className="relative flex items-center justify-between gap-2 text-[length:var(--t-12)]"><span className="absolute -left-[21px]"><AgentStatusDot status={s.status} /></span><span className="text-foreground">{s.title}</span>{s.time && <span className="tabular-nums text-muted-foreground">{s.time}</span>}</li>)}</ol>;
}

/* 77. ToolCallCard */
export function ToolCallCard({ name, input, output, durationMs, className }: { name: string; input?: string; output?: string; durationMs?: number; className?: string }) {
  return (
    <div className={cn("rounded-[10px] border border-border bg-card p-3 text-[length:var(--t-12)]", className)}>
      <div className="flex items-center justify-between font-mono"><span className="font-medium text-foreground">{name}</span>{durationMs !== undefined && <span className="tabular-nums text-muted-foreground">{durationMs}ms</span>}</div>
      {input && <pre className="mt-2 max-h-24 overflow-auto rounded bg-secondary/50 p-2 font-mono text-[11px] text-muted-foreground">{input}</pre>}
      {output && <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-secondary/30 p-2 font-mono text-[11px] text-foreground">{output}</pre>}
    </div>
  );
}

/* 78. McpServerCard */
export function McpServerCard({ name, toolCount, connected, className }: { name: string; toolCount: number; connected: boolean; className?: string }) {
  return <div className={cn("flex items-center justify-between rounded-[12px] border border-border bg-card p-3", className)}><div><div className="text-[length:var(--t-13)] font-medium text-foreground">{name}</div><div className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">{toolCount} tools</div></div><span className={cn("inline-flex items-center gap-1.5 text-[11px] font-medium", connected ? "text-success" : "text-muted-foreground")}><AgentStatusDot status={connected ? "done" : "idle"} />{connected ? "Connected" : "Disconnected"}</span></div>;
}

/* 79. ModelPickerCard */
export function ModelPickerCard({ models, selectedId, onSelect, className }: { models: { id: string; label: string; price?: string; speed?: string }[]; selectedId?: string; onSelect: (id: string) => void; className?: string }) {
  return <div className={cn("space-y-1", className)}>{models.map((m) => <button key={m.id} type="button" onClick={() => onSelect(m.id)} aria-pressed={m.id === selectedId} className={cn("flex w-full items-center justify-between rounded-[8px] px-2.5 py-2 text-left text-[length:var(--t-12)]", m.id === selectedId ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:bg-secondary/50")}><span>{m.label}</span><span className="tabular-nums opacity-75">{[m.speed, m.price].filter(Boolean).join(" · ")}</span></button>)}</div>;
}

/* 80. EffortPicker */
export function EffortPicker({ value, onChange, className }: { value: "low" | "medium" | "high"; onChange: (v: "low" | "medium" | "high") => void; className?: string }) {
  return <div className={cn("inline-flex rounded-[8px] bg-secondary p-0.5", className)} role="group" aria-label="Reasoning effort">{(["low", "medium", "high"] as const).map((v) => <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v} className={cn("rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium capitalize", value === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground")}>{v}</button>)}</div>;
}

/* 81. TokenStackedBar */
export function TokenStackedBar({ input, output, cached = 0, reasoning = 0, className }: { input: number; output: number; cached?: number; reasoning?: number; className?: string }) {
  return <CategoryBar className={className} items={[{ label: "Input", value: input, color: "var(--chart-1, var(--primary))" }, { label: "Output", value: output, color: "var(--chart-2, var(--foreground))" }, { label: "Cached", value: cached, color: "var(--chart-3, var(--info))" }, { label: "Reasoning", value: reasoning, color: "var(--chart-4, var(--warning))" }]} />;
}

/* 82. ContextDonut */
export function ContextDonut({ segments, className }: { segments: { label: string; value: number }[]; className?: string }) {
  return <DonutChart items={segments} title="Context breakdown" className={className} />;
}

/* 83. ContextWindowMeter */
export function ContextWindowMeter({ used, limit, className }: { used: number; limit: number; className?: string }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return <div className={cn("space-y-1 text-[length:var(--t-11)] tabular-nums", className)}><div className="flex justify-between text-muted-foreground"><span>Context</span><span>{used.toLocaleString()} / {limit.toLocaleString()} ({pct}%)</span></div><div className="h-1.5 overflow-hidden rounded-full bg-secondary"><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div></div>;
}

/* 84. CostPerRunCard */
export function CostPerRunCard({ runLabel, costUsd, tokens, className }: { runLabel: string; costUsd: number; tokens?: number; className?: string }) {
  return <div className={cn("rounded-[12px] border border-border bg-card p-3.5", className)}><div className="text-[length:var(--t-12)] text-muted-foreground">{runLabel}</div><div className="mt-1 text-[20px] font-semibold tabular-nums text-foreground">${costUsd.toFixed(4)}</div>{tokens !== undefined && <div className="text-[11px] tabular-nums text-muted-foreground">{tokens.toLocaleString()} tokens</div>}</div>;
}

/* 85. CostByModelBarList */
export function CostByModelBarList({ models, className }: { models: { label: string; value: number }[]; className?: string }) {
  return <BarList items={models} className={className} />;
}

/* 86. LatencyChart & 87. TtftChart */
export function LatencyChart({ series, title = "Latency (p50 / p95 / p99)", className }: { series: Series[]; title?: string; className?: string }) {
  return <MultiLineChart series={series} title={title} className={className} />;
}
export function TtftChart({ values, title = "Time to first token (ms)", className }: { values: number[]; title?: string; className?: string }) {
  return <MultiLineChart series={[{ name: "TTFT", values }]} title={title} className={className} />;
}

/* 88. StreamingTextBubble & 89. ChatBubble */
export function StreamingTextBubble({ text, className }: { text: string; className?: string }) {
  return <div className={cn("max-w-[68ch] text-[length:var(--t-15)] leading-relaxed text-foreground", className)}>{text}<span className="ml-0.5 inline-block h-4 w-[2px] align-middle bg-primary motion-safe:animate-pulse" aria-hidden /></div>;
}
export function ChatBubble({ role, children, className }: { role: "user" | "agent"; children: ReactNode; className?: string }) {
  return <div className={cn("max-w-[68ch] rounded-[14px] px-4 py-2.5 text-[length:var(--t-15)] leading-relaxed", role === "user" ? "ml-auto bg-secondary text-foreground" : "text-foreground", className)}>{children}</div>;
}

/* 90. ThinkingCollapsible */
export function ThinkingCollapsible({ summary = "Reasoning", children, className }: { summary?: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return <div className={cn("rounded-[10px] border border-border px-3 py-2 text-[length:var(--t-12)]", className)}><button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between font-medium text-muted-foreground hover:text-foreground"><span>{summary}</span><span>{open ? "Hide" : "Show"}</span></button>{open && <div className="mt-2 whitespace-pre-wrap text-muted-foreground">{children}</div>}</div>;
}

/* 91. FloatingStatusPill, 92. TaskMonitorPanel, 93. LiveWorkingStatus */
export function FloatingStatusPill({ label, status = "running", className }: { label: string; status?: RunStatus; className?: string }) {
  return <div role="status" className={cn("inline-flex items-center gap-2 rounded-full border border-border bg-popover px-3 py-1 text-[length:var(--t-12)] font-medium text-foreground shadow-sm", className)}><AgentStatusDot status={status} /><span>{label}</span></div>;
}
export function TaskMonitorPanel({ title, status, children, className }: { title: string; status: RunStatus; children?: ReactNode; className?: string }) {
  return <section className={cn("rounded-[12px] border border-border bg-card p-4", className)}><div className="mb-3 flex items-center justify-between"><h3 className="text-[length:var(--t-13)] font-semibold text-foreground">{title}</h3><FloatingStatusPill label={status} status={status} /></div>{children}</section>;
}
export function LiveWorkingStatus({ text, className }: { text: string; className?: string }) {
  return <span className={cn("inline-block text-[length:var(--t-12)] font-medium text-muted-foreground motion-safe:animate-pulse", className)}>{text}</span>;
}

/* 94. ComposerShell, 95. SuggestionChips, 96. AttachmentChip */
export function ComposerShell({ children, footer, className }: { children: ReactNode; footer?: ReactNode; className?: string }) {
  return <div className={cn("rounded-[18px] border border-border bg-card p-2", className)}>{children}{footer && <div className="mt-2 flex items-center justify-between gap-2 border-t border-dashed border-border pt-2">{footer}</div>}</div>;
}
export function SuggestionChips({ items, onPick, className }: { items: string[]; onPick: (s: string) => void; className?: string }) {
  return <div className={cn("flex flex-wrap gap-1.5", className)}>{items.map((s) => <button key={s} type="button" onClick={() => onPick(s)} className="rounded-full border border-border bg-card px-3 py-1 text-[length:var(--t-12)] text-muted-foreground hover:bg-secondary hover:text-foreground">{s}</button>)}</div>;
}
export function AttachmentChip({ name, onRemove, className }: { name: string; onRemove?: () => void; className?: string }) {
  return <span className={cn("inline-flex max-w-[200px] items-center gap-1.5 rounded-[7px] border border-border bg-secondary px-2 py-1 text-[11.5px] text-foreground", className)}><span className="truncate">{name}</span>{onRemove && <button type="button" aria-label={`Remove ${name}`} onClick={onRemove} className="text-muted-foreground hover:text-foreground">×</button>}</span>;
}

/* 97. SourceCard, 98. SearchResultCard */
export function SourceCard({ title, domain, url, className }: { title: string; domain: string; url?: string; className?: string }) {
  return <a href={url} target="_blank" rel="noreferrer" className={cn("block rounded-[10px] border border-border bg-card px-3 py-2 hover:bg-secondary/40", className)}><div className="truncate text-[length:var(--t-12)] font-medium text-foreground">{title}</div><div className="truncate text-[11px] text-muted-foreground">{domain}</div></a>;
}
export function SearchResultCard({ title, url, snippet, className }: { title: string; url: string; snippet: string; className?: string }) {
  return <a href={url} target="_blank" rel="noreferrer" className={cn("block space-y-1 border-b border-border py-2.5", className)}><div className="text-[length:var(--t-13)] font-medium text-foreground hover:underline">{title}</div><div className="truncate font-mono text-[11px] text-muted-foreground">{url}</div><p className="line-clamp-2 text-[length:var(--t-12)] text-muted-foreground">{snippet}</p></a>;
}

/* 99. CodeBlockCard, 100. DiffViewer, 101. TerminalLogViewer */
export function CodeBlockCard({ language, code, className }: { language?: string; code: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return <div className={cn("overflow-hidden rounded-[10px] border border-border bg-card", className)}><div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px] text-muted-foreground"><span className="font-mono">{language ?? "text"}</span><button type="button" onClick={() => { void navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>{copied ? "Copied" : "Copy"}</button></div><pre className="overflow-x-auto p-3 font-mono text-[12px] text-foreground">{code}</pre></div>;
}
export function DiffViewer({ lines, className }: { lines: { kind: "add" | "del" | "ctx"; text: string }[]; className?: string }) {
  return <pre className={cn("overflow-x-auto rounded-[10px] border border-border bg-card p-2 font-mono text-[11.5px]", className)}>{lines.map((l, i) => <div key={i} className={cn("px-2", l.kind === "add" && "bg-success/12 text-success", l.kind === "del" && "bg-destructive/12 text-destructive", l.kind === "ctx" && "text-muted-foreground")}>{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} {l.text}</div>)}</pre>;
}
export function TerminalLogViewer({ lines, className }: { lines: string[]; className?: string }) {
  return <pre className={cn("max-h-60 overflow-auto rounded-[10px] border border-border bg-card p-3 font-mono text-[11.5px] leading-relaxed text-foreground", className)}>{lines.join("\n")}</pre>;
}

/* 102. ApprovalCard, 103. PermissionCard */
export function ApprovalCard({ title, detail, onApprove, onReject, className }: { title: string; detail?: string; onApprove: () => void; onReject: () => void; className?: string }) {
  return <div className={cn("rounded-[12px] border border-warning/40 bg-card p-4", className)}><div className="text-[length:var(--t-13)] font-semibold text-foreground">{title}</div>{detail && <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">{detail}</p>}<div className="mt-3 flex gap-2"><button type="button" onClick={onApprove} className="h-8 rounded-[8px] bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground">Approve</button><button type="button" onClick={onReject} className="h-8 rounded-[8px] border border-border px-3 text-[length:var(--t-12)] font-medium text-foreground">Reject</button></div></div>;
}
export function PermissionCard({ resource, reason, onAllow, onDeny, className }: { resource: string; reason: string; onAllow: () => void; onDeny: () => void; className?: string }) {
  return <ApprovalCard title={`Allow access to ${resource}?`} detail={reason} onApprove={onAllow} onReject={onDeny} className={className} />;
}

/* 104. AgentPlanChecklist, 105. ArtifactPreviewCard, 106. MemoryCard, 107. KnowledgeSourceList */
export function AgentPlanChecklist({ steps, className }: { steps: { id: string; label: string; done: boolean }[]; className?: string }) {
  return <ul className={cn("space-y-1.5 text-[length:var(--t-12)]", className)}>{steps.map((s) => <li key={s.id} className="flex items-center gap-2"><span className={cn("grid size-4 place-items-center rounded border text-[10px]", s.done ? "border-primary bg-primary text-primary-foreground" : "border-border")}>{s.done ? "✓" : ""}</span><span className={s.done ? "text-muted-foreground line-through" : "text-foreground"}>{s.label}</span></li>)}</ul>;
}
export function ArtifactPreviewCard({ title, kind, meta, onOpen, className }: { title: string; kind: string; meta?: string; onOpen?: () => void; className?: string }) {
  return <button type="button" onClick={onOpen} className={cn("flex w-full items-center gap-3 rounded-[12px] border border-border bg-card p-3 text-left hover:bg-secondary/40", className)}><span className="grid size-9 place-items-center rounded-[8px] bg-secondary font-mono text-[10px] font-semibold uppercase text-foreground">{kind}</span><span className="min-w-0 flex-1"><span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">{title}</span>{meta && <span className="block truncate text-[11px] text-muted-foreground">{meta}</span>}</span></button>;
}
export function MemoryCard({ text, source, onDelete, className }: { text: string; source?: string; onDelete?: () => void; className?: string }) {
  return <div className={cn("flex items-start justify-between gap-3 rounded-[10px] border border-border bg-card p-3 text-[length:var(--t-12)]", className)}><div><p className="text-foreground">{text}</p>{source && <p className="mt-1 text-[11px] text-muted-foreground">{source}</p>}</div>{onDelete && <button type="button" onClick={onDelete} className="text-muted-foreground hover:text-destructive">Remove</button>}</div>;
}
export function KnowledgeSourceList({ docs, className }: { docs: { id: string; title: string; meta?: string }[]; className?: string }) {
  return <ul className={cn("divide-y divide-border text-[length:var(--t-12)]", className)}>{docs.map((d) => <li key={d.id} className="flex items-center justify-between py-2"><span className="truncate text-foreground">{d.title}</span>{d.meta && <span className="text-muted-foreground">{d.meta}</span>}</li>)}</ul>;
}

/* 108. EvalScoreCard, 109. GuardrailFlagCard, 110. RunHistoryItem */
export function EvalScoreCard({ label, score, max = 100, className }: { label: string; score: number; max?: number; className?: string }) {
  return <div className={cn("rounded-[12px] border border-border bg-card p-3", className)}><div className="text-[length:var(--t-12)] text-muted-foreground">{label}</div><div className="mt-1 text-[20px] font-semibold tabular-nums text-foreground">{score} <span className="text-[12px] font-normal text-muted-foreground">/ {max}</span></div></div>;
}
export function GuardrailFlagCard({ rule, reason, className }: { rule: string; reason: string; className?: string }) {
  return <div role="alert" className={cn("rounded-[10px] border border-destructive/40 bg-destructive/10 p-3 text-[length:var(--t-12)]", className)}><div className="font-semibold text-destructive">Blocked · {rule}</div><p className="mt-0.5 text-foreground">{reason}</p></div>;
}
export function RunHistoryItem({ title, costUsd, duration, status, onClick, className }: { title: string; costUsd?: number; duration: string; status: RunStatus; onClick?: () => void; className?: string }) {
  return <button type="button" onClick={onClick} className={cn("flex w-full items-center gap-3 border-b border-border py-2.5 text-left text-[length:var(--t-12)] hover:bg-foreground/[0.03]", className)}><AgentStatusDot status={status} /><span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>{costUsd !== undefined && <span className="tabular-nums text-muted-foreground">${costUsd.toFixed(4)}</span>}<span className="tabular-nums text-muted-foreground">{duration}</span></button>;
}
