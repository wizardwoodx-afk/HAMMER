"use client";

/* ============================================================================
   KIT · CHAT & AGENTS — conversation surfaces (round 28).
   Generic, props-driven versions of the shapes the session module uses:
   bubbles, composer, tool cards, approvals, run tracking. The one piece
   wired to your live engine is AgentStatusIndicator — it reads the same
   live-presence store as the faces (thinking/working/waiting/sleeping
   from real run signals). Markdown + code rendering stay canonical in
   components/markdown and are re-exported here.
   ============================================================================ */

import * as React from "react";
import {AlertTriangle, Bot, Check, ChevronDown, ChevronRight, Copy, File, FileText, Image as ImageIcon, Loader2, Attachment as Paperclip, Pencil, RotateCcw, ShieldAlert, Square, ThumbsDown, ThumbsUp, Trash2, X} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AgentAvatar } from "../modules/agents/agent-avatar";
import { livePhaseWord, useLivePresence } from "../modules/agents/faces/live-presence";
import { SearchInput, SegmentedControl } from "./forms";

export { MarkdownRenderer, IncrementalMarkdown } from "@/components/markdown/markdown-renderer";
export { CodeBlock } from "@/components/markdown/code-block";

/* ————————————————————————————— layout ———————————————————————————————— */

export function ChatContainer({
  header,
  children,
  composer,
  className,
}: {
  header?: React.ReactNode;
  children: React.ReactNode;
  composer?: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex min-h-0 flex-col", className)} aria-label="Conversation">
      {header && <div className="shrink-0 border-b">{header}</div>}
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto w-full max-w-3xl px-4 py-6">{children}</div>
      </ScrollArea>
      {composer && <div className="shrink-0 border-t px-4 py-3"><div className="mx-auto w-full max-w-3xl">{composer}</div></div>}
    </section>
  );
}

export type MessageRole = "user" | "assistant" | "system";

export function MessageBubble({
  role,
  children,
  name,
  time,
  className,
}: {
  role: MessageRole;
  children: React.ReactNode;
  name?: string;
  time?: string;
  className?: string;
}) {
  if (role === "system") {
    return (
      <div className={cn("flex justify-center", className)} role="note">
        <p className="bg-muted text-muted-foreground rounded-full px-3 py-1 text-[length:var(--t-12)]">{children}</p>
      </div>
    );
  }
  const mine = role === "user";
  return (
    <div className={cn("flex", mine ? "justify-end" : "justify-start", className)}>
      <div className="max-w-[85%]">
        {(name || time) && (
          <div className={cn("mb-1 flex items-baseline gap-2 text-[length:var(--t-11)] text-muted-foreground", mine && "justify-end")}>
            {name && <span className="font-medium">{name}</span>}
            {time && <span className="tabular-nums">{time}</span>}
          </div>
        )}
        <div
          className={cn(
            "px-3.5 py-2.5 text-sm leading-relaxed [&_p]:m-0",
            mine
              ? "bg-primary text-primary-foreground rounded-[var(--shape-card)] rounded-br-md"
              : "bg-secondary/60 text-foreground rounded-[var(--shape-card)] rounded-bl-md",
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** Consecutive same-author messages grouped under one avatar/name. */
export function MessageGroup({
  author,
  children,
  className,
}: {
  author?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      {author}
      {children}
    </div>
  );
}

/* ————————————————————————————— composer —————————————————————————————— */

export interface ComposerAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
  url?: string;
}

/** Attachment pill with icon and remove (image kind shows a thumb). */
export function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: ComposerAttachment;
  onRemove?: (id: string) => void;
}) {
  const Icon = attachment.kind === "image" ? ImageIcon : FileText;
  return (
    <span className="bg-secondary inline-flex max-w-56 items-center gap-1.5 rounded-full border py-1 pr-1.5 pl-2.5 text-[length:var(--t-12)]">
      {attachment.url && attachment.kind === "image" ? (
        <img src={attachment.url} alt="" className="size-4 rounded-full object-cover" />
      ) : (
        <Icon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
      )}
      <span className="truncate">{attachment.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${attachment.name}`}
          onClick={() => onRemove(attachment.id)}
          className="text-muted-foreground hover:text-foreground rounded-full p-0.5 transition-colors"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** Queued attachment previews above the composer. */
export function AttachmentPreview({
  attachments,
  onRemove,
  className,
}: {
  attachments: ComposerAttachment[];
  onRemove?: (id: string) => void;
  className?: string;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-1.5", className)} aria-label="Attachments">
      {attachments.map((a) => (
        <AttachmentChip key={a.id} attachment={a} onRemove={onRemove} />
      ))}
    </div>
  );
}

/** Slot row under the composer: attach, tools, model, send/stop. */
export function PromptToolbar({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-1.5 pt-1.5", className)}>
      {children}
    </div>
  );
}

/** Stop-generation button shown while streaming. */
export function StopButton({ onStop, className }: { onStop: () => void; className?: string }) {
  return (
    <Button type="button" variant="outline" size="icon" onClick={onStop} aria-label="Stop generating" className={className}>
      <Square className="size-3.5 fill-current" aria-hidden />
    </Button>
  );
}

export interface MessageComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend?: (text: string) => void;
  attachments?: ComposerAttachment[];
  onRemoveAttachment?: (id: string) => void;
  onStop?: (() => void) | null;
  placeholder?: string;
  minRows?: number;
  maxRows?: number;
  disabled?: boolean;
  toolbarLeft?: React.ReactNode;
  toolbarRight?: React.ReactNode;
  autoFocus?: boolean;
  id?: string;
}

function useAutosize(ref: React.RefObject<HTMLTextAreaElement | null>, value: string, minRows: number, maxRows: number) {
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    const wanted = Math.min(maxRows * line, Math.max(minRows * line, el.scrollHeight));
    el.style.height = `${wanted}px`;
  }, [value, minRows, maxRows, ref]);
}

/** The prompt box: autosizing textarea, Enter-to-send, attachments, stop. */
export function MessageComposer({
  value,
  onChange,
  onSend,
  attachments = [],
  onRemoveAttachment,
  onStop,
  placeholder = "Message…",
  minRows = 1,
  maxRows = 8,
  disabled,
  toolbarLeft,
  toolbarRight,
  autoFocus,
  id,
}: MessageComposerProps) {
  const ref = React.useRef<HTMLTextAreaElement>(null);
  useAutosize(ref, value, minRows, maxRows);
  const canSend = value.trim().length > 0 && !disabled && !onStop;
  const submit = () => {
    if (!canSend || !onSend) return;
    onSend(value.trim());
  };
  return (
    <div className="grid gap-2">
      <AttachmentPreview attachments={attachments} onRemove={onRemoveAttachment} />
      <div className="border-input bg-secondary/40 focus-within:border-ring focus-within:ring-ring/50 rounded-[var(--shape-card)] border px-3 py-2 shadow-xs transition-[border-color,box-shadow] focus-within:ring-[3px] hover:border-foreground/20">
        <textarea
          id={id}
          ref={ref}
          value={value}
          rows={minRows}
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="placeholder:text-muted-foreground max-h-full w-full resize-none bg-transparent text-sm outline-none disabled:opacity-50"
        />
        <PromptToolbar>
          {toolbarLeft}
          <span className="flex-1" />
          {toolbarRight}
          {onStop ? (
            <StopButton onStop={onStop} />
          ) : (
            <>
              <span className="text-muted-foreground hidden text-[length:var(--t-11)] sm:block">Enter to send · Shift+Enter for a new line</span>
              <Button type="button" size="icon" disabled={!canSend} onClick={submit} aria-label="Send message">
                <span aria-hidden className="text-base leading-none">↑</span>
              </Button>
            </>
          )}
        </PromptToolbar>
      </div>
    </div>
  );
}

/** Long-form variant with more starting rows (instructions, briefs). */
export function MultilinePromptInput(props: MessageComposerProps) {
  return <MessageComposer minRows={4} placeholder="Write the long version…" {...props} />;
}

/* ————————————————————————————— pickers ——————————————————————————————— */

export function ModelSelector({
  models,
  value,
  onChange,
  className,
}: {
  models: Array<{ id: string; label: string; hint?: string }>;
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const active = models.find((m) => m.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={`Model: ${active?.label ?? "none"}. Change model`} className={className}>
          <Bot className="size-3.5" aria-hidden />
          <span className="max-w-36 truncate">{active?.label ?? "Model"}</span>
          <ChevronDown className="size-3 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        <ul className="grid gap-0.5" role="listbox" aria-label="Models">
          {models.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                role="option"
                aria-selected={m.id === value}
                onClick={() => { onChange(m.id); setOpen(false); }}
                className={cn(
                  "hover:bg-accent/60 flex w-full items-center gap-2 rounded-[var(--shape-control)] px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                  m.id === value && "bg-accent text-accent-foreground",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{m.label}</span>
                  {m.hint && <span className="text-muted-foreground block truncate text-[length:var(--t-11)]">{m.hint}</span>}
                </span>
                {m.id === value && <Check className="size-4 shrink-0" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export interface AgentOption {
  id: string;
  name: string;
  sublabel?: string;
  colour?: string;
  shape?: string;
  face?: string;
}

export function AgentSelector({
  agents,
  value,
  onChange,
  className,
}: {
  agents: AgentOption[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const active = agents.find((a) => a.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={`Agent: ${active?.name ?? "none"}. Change agent`} className={className}>
          {active && <AgentAvatar size={18} seed={active.id} colour={active.colour} shape={active.shape} face={active.face} />}
          <span className="max-w-28 truncate">{active?.name ?? "Agent"}</span>
          <ChevronDown className="size-3 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        <ScrollArea className="max-h-64">
          <ul className="grid gap-0.5" role="listbox" aria-label="Agents">
            {agents.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={a.id === value}
                  onClick={() => { onChange(a.id); setOpen(false); }}
                  className={cn(
                    "hover:bg-accent/60 flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                    a.id === value && "bg-accent text-accent-foreground",
                  )}
                >
                  <AgentAvatar size={24} seed={a.id} colour={a.colour} shape={a.shape} face={a.face} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{a.name}</span>
                    {a.sublabel && <span className="text-muted-foreground block truncate text-[length:var(--t-11)]">{a.sublabel}</span>}
                  </span>
                  {a.id === value && <Check className="size-4 shrink-0" aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

export function ModeSelector<T extends string>({
  modes,
  value,
  onChange,
  className,
}: {
  modes: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <SegmentedControl
      options={modes.map((m) => ({ value: m.value, label: m.label }))}
      value={value}
      onChange={onChange}
      size="sm"
      className={className}
      ariaLabel="Mode"
    />
  );
}

/** "@" mention picker button-menu (for toolbars; MentionInput covers inline). */
export function MentionSelector({
  mentions,
  onPick,
  trigger,
}: {
  mentions: Array<{ id: string; label: string }>;
  onPick: (mention: { id: string; label: string }) => void;
  trigger?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const filtered = mentions.filter((m) => m.label.toLowerCase().includes(query.toLowerCase()));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button type="button" variant="ghost" size="sm" aria-label="Mention">
            @
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Mention…"
          aria-label="Filter mentions"
          className="mb-1 h-8"
        />
        <ul className="grid gap-0.5">
          {filtered.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                onClick={() => { onPick(m); setOpen(false); }}
                className="hover:bg-accent/60 flex w-full items-center gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              >
                <span className="text-muted-foreground">@</span>
                <span className="truncate">{m.label}</span>
              </button>
            </li>
          ))}
          {filtered.length === 0 && <li className="text-muted-foreground px-2 py-3 text-center text-sm">No matches</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Slash-command menu anchored above the composer. */
export function SlashCommandMenu({
  commands,
  onPick,
  query,
  className,
}: {
  commands: Array<{ id: string; name: string; hint?: string; icon?: React.ReactNode }>;
  onPick: (id: string) => void;
  query?: string;
  className?: string;
}) {
  const filtered = query
    ? commands.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
    : commands;
  if (filtered.length === 0) return null;
  return (
    <div className={cn("bg-popover text-popover-foreground w-full max-w-sm overflow-hidden rounded-[var(--shape-card)] border shadow-md", className)} role="listbox" aria-label="Commands">
      <ScrollArea className="max-h-56">
        <ul className="grid gap-0.5 p-1">
          {filtered.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => onPick(c.id)}
                className="hover:bg-accent/60 flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2.5 py-2 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              >
                {c.icon ?? <span aria-hidden className="text-muted-foreground">/</span>}
                <span className="min-w-0 flex-1 truncate font-medium">/{c.name}</span>
                {c.hint && <span className="text-muted-foreground truncate text-[length:var(--t-11)]">{c.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </div>
  );
}

/* ————————————————————————— conversations ———————————————————————————— */

export interface ConversationItem {
  id: string;
  title: string;
  preview?: string;
  when?: string;
  unread?: number;
  active?: boolean;
}

export function ConversationList({
  conversations,
  onOpen,
  onNew,
  className,
}: {
  conversations: ConversationItem[];
  onOpen?: (id: string) => void;
  onNew?: () => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1", className)}>
      {onNew && (
        <Button type="button" variant="outline" className="w-full justify-start" onClick={onNew}>
          <span aria-hidden className="mr-1.5 text-base leading-none">+</span> New conversation
        </Button>
      )}
      <ScrollArea className="max-h-96">
        <ul className="grid gap-0.5 pr-1" aria-label="Conversations">
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-current={c.active ? "true" : undefined}
                onClick={() => onOpen?.(c.id)}
                className={cn(
                  "flex w-full items-start gap-2 rounded-[var(--shape-control)] px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                  c.active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{c.title}</span>
                  {c.preview && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{c.preview}</span>}
                </span>
                {c.when && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)]">{c.when}</span>}
                {(c.unread ?? 0) > 0 && (
                  <Badge variant="default" className="shrink-0 tabular-nums">{c.unread}</Badge>
                )}
              </button>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </div>
  );
}

/** Search box + matched-message results. */
export function ConversationSearch({
  value,
  onChange,
  results,
  onOpenResult,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  results: Array<{ id: string; snippet: React.ReactNode; where?: string }>;
  onOpenResult?: (id: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-2", className)}>
      <SearchInput value={value} onChange={onChange} placeholder="Search messages…" />
      {value.trim() !== "" && (
        <ul className="divide-y rounded-[var(--shape-card)] border" aria-label="Results">
          {results.length === 0 ? (
            <li className="text-muted-foreground px-3 py-4 text-center text-sm">No messages match “{value}”</li>
          ) : (
            results.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onOpenResult?.(r.id)}
                  className="hover:bg-accent/60 block w-full px-3 py-2 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                >
                  <span className="line-clamp-2">{r.snippet}</span>
                  {r.where && <span className="text-muted-foreground mt-0.5 block text-[length:var(--t-11)]">{r.where}</span>}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

/* ————————————————————————— message actions ———————————————————————————— */

export function MessageActions({
  onCopy,
  onEdit,
  onRetry,
  onDelete,
  copied,
  className,
}: {
  onCopy?: () => void;
  onEdit?: () => void;
  onRetry?: () => void;
  onDelete?: () => void;
  copied?: boolean;
  className?: string;
}) {
  const btn = "text-muted-foreground hover:text-foreground hover:bg-accent flex size-8 items-center justify-center rounded-[var(--shape-control)] transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]";
  return (
    <div className={cn("flex items-center gap-0.5", className)} role="group" aria-label="Message actions">
      {onCopy && (
        <button type="button" className={btn} onClick={onCopy} aria-label={copied ? "Copied" : "Copy message"}>
          {copied ? <Check className="size-4 text-emerald-500" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        </button>
      )}
      {onEdit && (
        <button type="button" className={btn} onClick={onEdit} aria-label="Edit message">
          <Pencil className="size-4" aria-hidden />
        </button>
      )}
      {onRetry && (
        <button type="button" className={btn} onClick={onRetry} aria-label="Retry">
          <RotateCcw className="size-4" aria-hidden />
        </button>
      )}
      {onDelete && (
        <button type="button" className={cn(btn, "hover:text-destructive")} onClick={onDelete} aria-label="Delete message">
          <Trash2 className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}

export function RegenerateButton({
  onRegenerate,
  disabled,
  className,
}: {
  onRegenerate: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onRegenerate} className={className}>
      <RotateCcw className="size-3.5" aria-hidden /> Regenerate
    </Button>
  );
}

/** Reveals text progressively while streaming, with a caret while live. */
export function StreamingText({
  text,
  streaming = false,
  speed = 12,
  className,
}: {
  text: string;
  streaming?: boolean;
  speed?: number;
  className?: string;
}) {
  const [shown, setShown] = React.useState(streaming ? 0 : text.length);
  React.useEffect(() => {
    if (!streaming) {
      setShown(text.length);
      return;
    }
    const id = window.setInterval(() => {
      setShown((n) => {
        if (n >= text.length) {
          window.clearInterval(id);
          return n;
        }
        return Math.min(text.length, n + Math.max(1, Math.round(speed / 4)));
      });
    }, 24);
    return () => window.clearInterval(id);
  }, [streaming, text, speed]);
  const live = streaming && shown < text.length;
  return (
    <span className={className} aria-live={streaming ? "polite" : undefined}>
      {text.slice(0, shown)}
      {live && <span aria-hidden className="bg-foreground/70 ml-0.5 inline-block h-3.5 w-[2px] animate-pulse align-text-bottom" />}
    </span>
  );
}

/** Numbered source citation linking to its preview card. */
export function Citation({
  index,
  title,
  url,
  snippet,
  className,
}: {
  index: number;
  title: string;
  url?: string;
  snippet?: string;
  className?: string;
}) {
  return (
    <HoverCard>
      <HoverCardTrigger asChild>
        <a
          href={url ?? "#"}
          onClick={(e) => { if (!url) e.preventDefault(); }}
          className={cn(
            "bg-primary/10 text-primary hover:bg-primary/20 mx-0.5 inline-flex size-4 items-center justify-center rounded-full align-super text-[10px] font-semibold transition-colors",
            className,
          )}
          aria-label={`Source ${index}: ${title}`}
        >
          {index}
        </a>
      </HoverCardTrigger>
      <HoverCardContent className="w-72">
        <SourcePreview title={title} url={url} snippet={snippet} />
      </HoverCardContent>
    </HoverCard>
  );
}

export function SourcePreview({
  title,
  url,
  snippet,
  className,
}: {
  title: string;
  url?: string;
  snippet?: string;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1", className)}>
      <p className="text-sm font-medium">{title}</p>
      {url && <p className="text-muted-foreground truncate text-[length:var(--t-11)]">{url.replace(/^https?:\/\//, "")}</p>}
      {snippet && <p className="text-muted-foreground line-clamp-3 text-[length:var(--t-12)] leading-relaxed">{snippet}</p>}
    </div>
  );
}

/* ————————————————————————— agent operation ———————————————————————————— */

export type ToolStatus = "running" | "success" | "error" | "waiting";

const TOOL_TONE: Record<ToolStatus, string> = {
  running: "text-primary",
  success: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
  waiting: "text-amber-600 dark:text-amber-400",
};

export function ToolInvocationCard({
  name,
  summary,
  status,
  duration,
  args,
  result,
  className,
}: {
  name: string;
  summary?: string;
  status: ToolStatus;
  duration?: string;
  args?: string;
  result?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const hasDetail = Boolean(args || result);
  return (
    <div className={cn("rounded-[var(--shape-card)] border bg-card", className)} data-tool-status={status}>
      <button
        type="button"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
          hasDetail && "cursor-pointer",
        )}
      >
        <span className={cn("shrink-0", TOOL_TONE[status])} aria-hidden>
          {status === "running" ? <Loader2 className="size-4 animate-spin" /> : status === "error" ? <AlertTriangle className="size-4" /> : status === "waiting" ? <span className="bg-amber-500 block size-2 rounded-full" /> : <Check className="size-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="font-mono text-[length:var(--t-13)] font-medium">{name}</span>
          {summary && <span className="text-muted-foreground ml-2 truncate text-[length:var(--t-12)]">{summary}</span>}
        </span>
        {duration && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{duration}</span>}
        <span className="sr-only">Status: {status}</span>
        {hasDetail && (open ? <ChevronDown className="text-muted-foreground size-4 shrink-0" aria-hidden /> : <ChevronRight className="text-muted-foreground size-4 shrink-0" aria-hidden />)}
      </button>
      {hasDetail && open && (
        <div className="grid gap-2 border-t px-3 py-2.5">
          {args && (
            <div>
              <p className="text-muted-foreground pb-1 text-[length:var(--t-11)] font-medium tracking-wide uppercase">Arguments</p>
              <pre className="bg-muted/50 overflow-x-auto rounded-[var(--shape-control)] p-2 font-mono text-[length:var(--t-12)]">{args}</pre>
            </div>
          )}
          {result && (
            <div>
              <p className="text-muted-foreground pb-1 text-[length:var(--t-11)] font-medium tracking-wide uppercase">Result</p>
              <pre className="bg-muted/50 overflow-x-auto rounded-[var(--shape-control)] p-2 font-mono text-[length:var(--t-12)]">{result}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export interface ActivityEvent {
  id: string;
  kind: "tool" | "think" | "message" | "error" | "done";
  text: string;
  time?: string;
}

export function AgentActivityStream({
  events,
  className,
}: {
  events: ActivityEvent[];
  className?: string;
}) {
  const icon = (kind: ActivityEvent["kind"]) => {
    switch (kind) {
      case "tool": return <span className="text-primary" aria-hidden><Loader2 className="size-3.5" /></span>;
      case "think": return <span className="text-muted-foreground" aria-hidden>…</span>;
      case "error": return <span className="text-destructive" aria-hidden><AlertTriangle className="size-3.5" /></span>;
      case "done": return <span className="text-emerald-600 dark:text-emerald-400" aria-hidden><Check className="size-3.5" /></span>;
      default: return <Bot className="text-muted-foreground size-3.5" aria-hidden />;
    }
  };
  return (
    <ol className={cn("grid gap-1", className)} aria-label="Agent activity" aria-live="polite">
      {events.map((ev) => (
        <li key={ev.id} className="flex items-center gap-2.5 text-sm">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">{icon(ev.kind)}</span>
          <span className="min-w-0 flex-1 truncate">{ev.text}</span>
          {ev.time && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{ev.time}</span>}
        </li>
      ))}
    </ol>
  );
}

export type StepState = "done" | "active" | "pending" | "error";

export function TaskProgressTracker({
  steps,
  className,
}: {
  steps: Array<{ id: string; label: string; state: StepState }>;
  className?: string;
}) {
  const done = steps.filter((s) => s.state === "done").length;
  const pct = steps.length > 0 ? Math.round((done / steps.length) * 100) : 0;
  return (
    <div className={cn("grid gap-2.5", className)}>
      <div className="flex items-center gap-2 text-[length:var(--t-12)]">
        <span className="text-muted-foreground font-medium">Progress</span>
        <span className="tabular-nums" aria-live="polite">{done} of {steps.length} · {pct}%</span>
        <span className="flex-1" />
      </div>
      <div className="bg-secondary h-1.5 overflow-hidden rounded-full" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Task progress">
        <div className="bg-primary h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
      <ol className="grid gap-1.5">
        {steps.map((step) => (
          <li key={step.id} className="flex items-center gap-2.5 text-sm" data-state={step.state}>
            <span aria-hidden className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-full border",
              step.state === "done" && "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500",
              step.state === "active" && "border-primary text-primary",
              step.state === "error" && "border-destructive bg-destructive text-destructive-foreground",
              step.state === "pending" && "border-input text-muted-foreground",
            )}>
              {step.state === "done" ? <Check className="size-3" /> : step.state === "active" ? <Loader2 className="size-3 animate-spin" /> : step.state === "error" ? <AlertTriangle className="size-3" /> : <span className="size-1 rounded-full bg-current" />}
            </span>
            <span className={cn("truncate", step.state === "pending" && "text-muted-foreground", step.state === "error" && "text-destructive")}>
              {step.label}
            </span>
            <span className="sr-only">({step.state})</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Timestamped sequence of execution steps (the run's spine). */
export function ExecutionTimeline({
  steps,
  className,
}: {
  steps: Array<{ id: string; label: string; at: string; state?: StepState }>;
  className?: string;
}) {
  return (
    <ol className={cn("relative grid gap-4", className)}>
      <span aria-hidden className="bg-border absolute top-1 bottom-1 left-[15px] w-px" />
      {steps.map((step) => (
        <li key={step.id} className="relative flex items-start gap-3 pl-0">
          <span aria-hidden className={cn(
            "z-10 flex size-8 shrink-0 items-center justify-center rounded-full border bg-background",
            step.state === "done" && "border-emerald-600 text-emerald-600 dark:border-emerald-500 dark:text-emerald-400",
            step.state === "active" && "border-primary text-primary",
            step.state === "error" && "border-destructive text-destructive",
          )}>
            {step.state === "done" ? <Check className="size-3.5" /> : step.state === "active" ? <Loader2 className="size-3.5 animate-spin" /> : step.state === "error" ? <AlertTriangle className="size-3.5" /> : <span className="bg-muted-foreground size-1.5 rounded-full" />}
          </span>
          <span className="min-w-0 flex-1 pt-1">
            <span className="block truncate text-sm font-medium">{step.label}</span>
            <span className="text-muted-foreground block text-[length:var(--t-11)] tabular-nums">{step.at}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function PlanViewer({
  steps,
  className,
}: {
  steps: Array<{ id: string; title: string; detail?: string; state: StepState }>;
  className?: string;
}) {
  return (
    <div className={cn("rounded-[var(--shape-card)] border bg-card p-3", className)}>
      <p className="text-muted-foreground pb-2 text-[length:var(--t-11)] font-medium tracking-wide uppercase">Plan</p>
      <ol className="grid gap-2">
        {steps.map((step, i) => (
          <li key={step.id} className="flex gap-2.5 text-sm" data-state={step.state}>
            <span aria-hidden className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-full text-[length:var(--t-11)] font-semibold tabular-nums",
              step.state === "done" && "bg-emerald-600 text-white dark:bg-emerald-500",
              step.state === "active" && "bg-primary text-primary-foreground",
              step.state === "error" && "bg-destructive text-destructive-foreground",
              step.state === "pending" && "bg-muted text-muted-foreground",
            )}>
              {step.state === "done" ? <Check className="size-3" /> : i + 1}
            </span>
            <span className="min-w-0">
              <span className={cn("block leading-snug", step.state === "pending" && "text-muted-foreground")}>{step.title}</span>
              {step.detail && <span className="text-muted-foreground block text-[length:var(--t-12)]">{step.detail}</span>}
            </span>
            <span className="sr-only">({step.state})</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Human-approval card: what will happen, why it needs you, decide. */
export function ApprovalRequestCard({
  title,
  detail,
  risk,
  pending = true,
  onApprove,
  onDeny,
  className,
}: {
  title: string;
  detail?: string;
  risk?: "low" | "medium" | "high";
  pending?: boolean;
  onApprove?: () => void;
  onDeny?: () => void;
  className?: string;
}) {
  const riskTone = risk === "high" ? "text-destructive" : risk === "medium" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground";
  return (
    <div className={cn("rounded-[var(--shape-card)] border bg-card p-4", className)} role={pending ? "alertdialog" : undefined} aria-label={`Approval request: ${title}`}>
      <div className="flex items-start gap-3">
        <span className={cn("mt-0.5 shrink-0", riskTone)} aria-hidden>
          <ShieldAlert className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{title}</p>
          {detail && <p className="text-muted-foreground mt-1 text-[length:var(--t-12)] leading-relaxed">{detail}</p>}
          {risk && (
            <p className={cn("mt-1.5 text-[length:var(--t-11)] font-medium tracking-wide uppercase", riskTone)}>
              Risk: {risk}
            </p>
          )}
          {pending ? (
            <div className="mt-3 flex items-center gap-2">
              <Button type="button" size="sm" onClick={onApprove}>Approve</Button>
              <Button type="button" variant="outline" size="sm" onClick={onDeny}>Deny</Button>
              <span className="text-muted-foreground text-[length:var(--t-11)]">Waiting on you</span>
            </div>
          ) : (
            <p className="text-muted-foreground mt-2 text-[length:var(--t-12)]">Decided</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Collapsible reasoning/activity summary above an answer. */
export function ReasoningDisclosure({
  label = "Reasoning",
  duration,
  children,
  defaultOpen = false,
  className,
}: {
  label?: string;
  duration?: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={className}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-[length:var(--t-12)] font-medium transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
        >
          <span aria-hidden className="animate-pulse">✦</span>
          {label}
          {duration && <span className="tabular-nums">· {duration}</span>}
          <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="border-muted-foreground/20 text-muted-foreground mt-1.5 border-l-2 pl-3 text-[length:var(--t-13)] leading-relaxed">
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/* ————————————————————————— agent presence ———————————————————————————— */

/**
 * The LIVE agent status indicator: face + word from the round-27 engine.
 * Reads real run signals (thinking/working/waiting) and your quiet clocks
 * (listening/drowsy/sleeping). Pass `seed` = agent id for per-agent truth;
 * omit for the freshest-run read (island-style).
 */
export function AgentStatusIndicator({
  seed,
  name,
  size = 30,
  showFace = true,
  className,
}: {
  seed?: string;
  name?: string;
  size?: number;
  showFace?: boolean;
  className?: string;
}) {
  const word = useLivePresence((s) => livePhaseWord(s, seed ? [seed] : []));
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      {showFace && <AgentAvatar size={size} seed={seed} label={name ? `${name}: ${word || "idle"}` : undefined} />}
      {(word || name) && (
        <span className="min-w-0 leading-tight">
          {name && <span className="block truncate text-sm font-medium">{name}</span>}
          {word && <span className="text-muted-foreground block text-[length:var(--t-11)]">{word}</span>}
        </span>
      )}
    </span>
  );
}

export interface SubagentNode {
  id: string;
  label: string;
  state: StepState;
  detail?: string;
  children?: SubagentNode[];
}

export function SubagentTree({
  nodes,
  className,
}: {
  nodes: SubagentNode[];
  className?: string;
}) {
  const render = (node: SubagentNode, depth: number): React.ReactNode => (
    <li key={node.id}>
      <div className="flex items-center gap-2 py-1 text-sm" style={{ paddingLeft: depth * 18 }}>
        <span aria-hidden className={cn(
          "flex size-4.5 shrink-0 items-center justify-center rounded-full border",
          node.state === "done" && "border-emerald-600 text-emerald-600 dark:border-emerald-500 dark:text-emerald-400",
          node.state === "active" && "border-primary text-primary",
          node.state === "error" && "border-destructive text-destructive",
          node.state === "pending" && "border-input text-muted-foreground",
        )}>
          {node.state === "active" ? <Loader2 className="size-2.5 animate-spin" /> : <span className="size-1 rounded-full bg-current" />}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{node.label}</span>
        {node.detail && <span className="text-muted-foreground truncate text-[length:var(--t-11)]">{node.detail}</span>}
        <span className="sr-only">({node.state})</span>
      </div>
      {node.children && node.children.length > 0 && (
        <ul className="border-muted-foreground/15 ml-[26px] border-l pl-1">
          {node.children.map((c) => render(c, depth + 1))}
        </ul>
      )}
    </li>
  );
  return (
    <ul className={className} aria-label="Subagents">
      {nodes.map((n) => render(n, 0))}
    </ul>
  );
}

export function SubagentActivityCard({
  name,
  task,
  state,
  progress,
  className,
}: {
  name: string;
  task: string;
  state: StepState;
  progress?: number;
  className?: string;
}) {
  return (
    <div className={cn("rounded-[var(--shape-card)] border bg-card p-3", className)}>
      <div className="flex items-center gap-2">
        <Bot className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
        <Badge variant={state === "active" ? "default" : state === "error" ? "destructive" : "secondary"}>{state}</Badge>
      </div>
      <p className="text-muted-foreground mt-1 truncate text-[length:var(--t-12)]">{task}</p>
      {progress !== undefined && (
        <div className="bg-secondary mt-2 h-1.5 overflow-hidden rounded-full" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${name} progress`}>
          <div className="bg-primary h-full transition-[width] duration-500" style={{ width: `${progress}%` }} />
        </div>
      )}
    </div>
  );
}

export function RunHistory({
  runs,
  onOpen,
  className,
}: {
  runs: Array<{ id: string; title: string; when?: string; state: StepState | "done"; tokens?: string }>;
  onOpen?: (id: string) => void;
  className?: string;
}) {
  const tone = (s: string) =>
    s === "done" ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
    : s === "error" ? "bg-destructive/10 text-destructive"
    : s === "active" ? "bg-primary/10 text-primary"
    : "bg-muted text-muted-foreground";
  return (
    <ul className={cn("divide-y rounded-[var(--shape-card)] border", className)} aria-label="Run history">
      {runs.map((run) => (
        <li key={run.id}>
          <button
            type="button"
            onClick={() => onOpen?.(run.id)}
            className="hover:bg-accent/50 flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{run.title}</span>
              <span className="text-muted-foreground block text-[length:var(--t-11)]">
                {[run.when, run.tokens].filter(Boolean).join(" · ")}
              </span>
            </span>
            <Badge variant="secondary" className={cn("shrink-0 capitalize", tone(run.state))}>{run.state}</Badge>
          </button>
        </li>
      ))}
      {runs.length === 0 && <li className="text-muted-foreground px-3 py-6 text-center text-sm">No runs yet</li>}
    </ul>
  );
}

/** Token count with a context-window meter. */
export function TokenUsageIndicator({
  used,
  limit,
  className,
}: {
  used: number;
  limit?: number;
  className?: string;
}) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : null;
  return (
    <div className={cn("flex items-center gap-2 text-[length:var(--t-12)]", className)} aria-label={`Token usage ${used.toLocaleString()}${limit ? ` of ${limit.toLocaleString()}` : ""}`}>
      <span className="font-medium tabular-nums">{used.toLocaleString()}</span>
      <span className="text-muted-foreground">tokens</span>
      {pct !== null && (
        <>
          <span className="bg-secondary h-1.5 w-20 overflow-hidden rounded-full" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Context used">
            <span className={cn("block h-full transition-[width] duration-500", pct > 85 ? "bg-destructive" : pct > 65 ? "bg-amber-500" : "bg-primary")} style={{ width: `${pct}%` }} />
          </span>
          <span className="text-muted-foreground tabular-nums">{pct}%</span>
        </>
      )}
    </div>
  );
}

export function ArtifactPreview({
  name,
  kind = "file",
  detail,
  onOpen,
  className,
}: {
  name: string;
  kind?: "file" | "image" | "document" | "code";
  detail?: string;
  onOpen?: () => void;
  className?: string;
}) {
  const Icon = kind === "image" ? ImageIcon : kind === "code" ? File : FileText;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "hover:bg-accent/60 flex w-full items-center gap-3 rounded-[var(--shape-card)] border bg-card px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        className,
      )}
      aria-label={`Open artifact ${name}`}
    >
      <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-[var(--shape-control)]">
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{name}</span>
        {detail && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{detail}</span>}
      </span>
      <Badge variant="secondary" className="shrink-0 capitalize">{kind}</Badge>
    </button>
  );
}

export function FeedbackControls({
  value,
  onChange,
  className,
}: {
  value: "up" | "down" | null;
  onChange: (value: "up" | "down" | null) => void;
  className?: string;
}) {
  const btn = (active: boolean) =>
    cn(
      "flex size-8 items-center justify-center rounded-[var(--shape-control)] border transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
      active ? "border-primary bg-primary/10 text-primary" : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
    );
  return (
    <div className={cn("flex items-center gap-1", className)} role="group" aria-label="Rate this response">
      <button type="button" aria-label="Good response" aria-pressed={value === "up"} className={btn(value === "up")} onClick={() => onChange(value === "up" ? null : "up")}>
        <ThumbsUp className="size-4" aria-hidden />
      </button>
      <button type="button" aria-label="Bad response" aria-pressed={value === "down"} className={btn(value === "down")} onClick={() => onChange(value === "down" ? null : "down")}>
        <ThumbsDown className="size-4" aria-hidden />
      </button>
    </div>
  );
}

export { Paperclip as AttachIcon };
