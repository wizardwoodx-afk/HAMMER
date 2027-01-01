"use client";

/* ============================================================================
   KIT · COLLABORATION — presence, sharing, comments (round 28).
   Presence reads the same live engine as the faces: a member with no
   recent activity drifts to the sleeping dot on its own. Comment and
   discussion trees are controlled data — wire them to your store.
   ============================================================================ */

import * as React from "react";
import {Check, Copy, Link2, Lock, MessageSquare, Send, ShieldCheck, UserPlus, X} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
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
import { AgentAvatar } from "../modules/agents/agent-avatar";
import { SegmentedControl } from "./forms";

export type PresenceState = "online" | "busy" | "away" | "offline";

const PRESENCE_TONE: Record<PresenceState, string> = {
  online: "bg-emerald-500",
  busy: "bg-amber-500",
  away: "bg-amber-500",
  offline: "bg-muted-foreground/50",
};

/** Small presence dot with a live tooltip label. */
export function PresenceIndicator({
  state,
  name,
  className,
}: {
  state: PresenceState;
  name?: string;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={name ? `${name} is ${state}` : state}
      title={name ? `${name} · ${state}` : state}
      className={cn("relative flex size-2.5 shrink-0", className)}
    >
      <span className={cn("absolute inline-flex h-full w-full rounded-full opacity-60", PRESENCE_TONE[state], state === "online" && "animate-ping")} aria-hidden />
      <span className={cn("relative inline-flex size-2.5 rounded-full ring-2 ring-background", PRESENCE_TONE[state])} aria-hidden />
    </span>
  );
}

/** Overlapping live faces with an overflow count. */
export function LiveAvatarStack({
  members,
  max = 4,
  size = 28,
  className,
}: {
  members: Array<{ id: string; name: string; colour?: string; shape?: string; face?: string; presence?: PresenceState }>;
  max?: number;
  size?: number;
  className?: string;
}) {
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;
  return (
    <div className={cn("flex items-center", className)} role="group" aria-label={`${members.length} people here`}>
      {shown.map((m, i) => (
        <span key={m.id} className="relative -ml-1.5 first:ml-0" style={{ zIndex: shown.length - i }} title={m.name}>
          <AgentAvatar size={size} seed={m.id} colour={m.colour} shape={m.shape} face={m.face} label={m.name} />
          {m.presence && (
            <span className="absolute right-0 bottom-0">
              <PresenceIndicator state={m.presence} name={m.name} />
            </span>
          )}
        </span>
      ))}
      {extra > 0 && (
        <span
          className="bg-muted text-muted-foreground -ml-1.5 flex items-center justify-center rounded-full border text-[length:var(--t-11)] font-semibold ring-2 ring-background"
          style={{ width: size, height: size, zIndex: 0 }}
          aria-label={`${extra} more`}
        >
          +{extra}
        </span>
      )}
    </div>
  );
}

export function UserProfileCard({
  member,
  trigger,
}: {
  member: { id: string; name: string; role?: string; colour?: string; shape?: string; face?: string; presence?: PresenceState; detail?: string };
  trigger: React.ReactNode;
}) {
  return (
    <HoverCard>
      <HoverCardTrigger asChild>{trigger}</HoverCardTrigger>
      <HoverCardContent className="w-64">
        <div className="flex items-center gap-3">
          <span className="relative">
            <AgentAvatar size={44} seed={member.id} colour={member.colour} shape={member.shape} face={member.face} />
            {member.presence && (
              <span className="absolute right-0 bottom-0">
                <PresenceIndicator state={member.presence} name={member.name} />
              </span>
            )}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold">{member.name}</span>
            {member.role && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{member.role}</span>}
          </span>
        </div>
        {member.detail && <p className="text-muted-foreground mt-2 text-[length:var(--t-12)] leading-relaxed">{member.detail}</p>}
      </HoverCardContent>
    </HoverCard>
  );
}

export interface TeamMember {
  id: string;
  name: string;
  role?: string;
  colour?: string;
  shape?: string;
  face?: string;
  presence?: PresenceState;
}

export function TeamMemberList({
  members,
  onOpen,
  className,
}: {
  members: TeamMember[];
  onOpen?: (id: string) => void;
  className?: string;
}) {
  return (
    <ul className={cn("divide-y", className)} aria-label="Team members">
      {members.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            onClick={() => onOpen?.(m.id)}
            className="hover:bg-accent/60 flex w-full items-center gap-3 px-2 py-2 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          >
            <span className="relative shrink-0">
              <AgentAvatar size={32} seed={m.id} colour={m.colour} shape={m.shape} face={m.face} />
              {m.presence && (
                <span className="absolute right-0 bottom-0">
                  <PresenceIndicator state={m.presence} name={m.name} />
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{m.name}</span>
              {m.role && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{m.role}</span>}
            </span>
            {m.presence && <Badge variant="secondary" className="shrink-0 capitalize">{m.presence}</Badge>}
          </button>
        </li>
      ))}
    </ul>
  );
}

export type MemberRole = "owner" | "admin" | "editor" | "viewer";

const ROLE_OPTIONS: Array<{ value: MemberRole; label: string }> = [
  { value: "owner", label: "Owner" },
  { value: "admin", label: "Admin" },
  { value: "editor", label: "Editor" },
  { value: "viewer", label: "Viewer" },
];

export function RoleSelector({
  value,
  onChange,
  disabled,
  className,
}: {
  value: MemberRole;
  onChange: (role: MemberRole) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as MemberRole)} disabled={disabled}>
      <SelectTrigger className={cn("w-32", className)} aria-label="Role">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ROLE_OPTIONS.map((o) => (
          <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Members roster with inline role editing and an invite action. */
export function WorkspaceMembers({
  members,
  onRoleChange,
  onInvite,
  onRemove,
  className,
}: {
  members: Array<TeamMember & { role: MemberRole }>;
  onRoleChange?: (id: string, role: MemberRole) => void;
  onInvite?: () => void;
  onRemove?: (id: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-2", className)}>
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">Members · {members.length}</p>
        {onInvite && (
          <Button type="button" size="sm" onClick={onInvite}>
            <UserPlus className="size-3.5" aria-hidden /> Invite
          </Button>
        )}
      </div>
      <ul className="divide-y rounded-[var(--shape-card)] border">
        {members.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-3 py-2">
            <span className="relative shrink-0">
              <AgentAvatar size={32} seed={m.id} colour={m.colour} shape={m.shape} face={m.face} />
              {m.presence && (
                <span className="absolute right-0 bottom-0">
                  <PresenceIndicator state={m.presence} name={m.name} />
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{m.name}</span>
              <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{m.role}</span>
            </span>
            {onRoleChange && m.role !== "owner" ? (
              <RoleSelector value={m.role} onChange={(r) => onRoleChange(m.id, r)} />
            ) : (
              <Badge variant="secondary" className="capitalize">{m.role}</Badge>
            )}
            {onRemove && m.role !== "owner" && (
              <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`Remove ${m.name}`} onClick={() => onRemove(m.id)}>
                <X className="size-4" />
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Invite-by-email dialog with role choice. */
export function InvitationDialog({
  onInvite,
  trigger,
}: {
  onInvite: (email: string, role: MemberRole) => void;
  trigger?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<MemberRole>("editor");
  const [error, setError] = React.useState<string | null>(null);
  const submit = () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Enter a valid email address");
      return;
    }
    onInvite(email.trim(), role);
    setEmail("");
    setError(null);
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button type="button" size="sm">
            <UserPlus className="size-3.5" aria-hidden /> Invite
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite to workspace</DialogTitle>
          <DialogDescription>They will join with the role you choose. You can change it later.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 py-1">
          <div className="grid gap-1.5">
            <label htmlFor="invite-email" className="text-[length:var(--t-13)] font-medium">Email</label>
            <Input id="invite-email" type="email" value={email} onChange={(e) => { setEmail(e.target.value); setError(null); }} placeholder="name@example.com" aria-invalid={error ? true : undefined} />
            {error && <p role="alert" className="text-destructive text-[length:var(--t-12)]">{error}</p>}
          </div>
          <div className="grid gap-1.5">
            <span className="text-[length:var(--t-13)] font-medium">Role</span>
            <SegmentedControl options={ROLE_OPTIONS.filter((o) => o.value !== "owner")} value={role} onChange={setRole} ariaLabel="Invite role" />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" onClick={submit} disabled={!email.trim()}>Send invite</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Roles × permissions matrix with toggle cells. */
export function PermissionMatrix({
  permissions,
  roles,
  granted,
  onToggle,
  className,
}: {
  permissions: string[];
  roles: MemberRole[];
  granted: Record<string, boolean>;
  onToggle?: (role: MemberRole, permission: string, granted: boolean) => void;
  className?: string;
}) {
  const key = (role: string, perm: string) => `${role}:${perm}`;
  return (
    <div className={cn("overflow-x-auto rounded-[var(--shape-card)] border", className)}>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/40">
            <th className="px-3 py-2 text-left font-medium">Permission</th>
            {roles.map((r) => (
              <th key={r} className="px-3 py-2 text-center font-medium capitalize">{r}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {permissions.map((perm) => (
            <tr key={perm}>
              <td className="px-3 py-2">{perm}</td>
              {roles.map((r) => {
                const on = granted[key(r, perm)] ?? false;
                const locked = r === "owner";
                return (
                  <td key={r} className="px-3 py-2 text-center">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on || locked}
                      aria-label={`${r} can ${perm.toLowerCase()}`}
                      disabled={locked || !onToggle}
                      onClick={() => onToggle?.(r, perm, !on)}
                      className={cn(
                        "inline-flex size-6 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed",
                        on || locked ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "text-muted-foreground/50 hover:bg-accent",
                      )}
                    >
                      {on || locked ? <Check className="size-3.5" aria-hidden /> : <X className="size-3.5" aria-hidden />}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type ShareAccess = "view" | "comment" | "edit" | "restricted";

/** Share dialog: link access, copy link, per-person rows. */
export function ShareDialog({
  people,
  linkAccess,
  onLinkAccessChange,
  link,
  onCopyLink,
  trigger,
  title = "Share",
}: {
  people: Array<TeamMember & { access: Exclude<ShareAccess, "restricted"> }>;
  linkAccess: ShareAccess;
  onLinkAccessChange?: (access: ShareAccess) => void;
  link?: string;
  onCopyLink?: () => void;
  trigger?: React.ReactNode;
  title?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const copy = () => {
    onCopyLink?.();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? <Button type="button" size="sm">Share</Button>}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Control who can open this and what they can do.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-full" aria-hidden>
              {linkAccess === "restricted" ? <Lock className="size-4" /> : <Link2 className="size-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">Anyone with the link</span>
              <span className="text-muted-foreground block truncate font-mono text-[length:var(--t-11)]">{link ?? "—"}</span>
            </span>
            {onLinkAccessChange && (
              <Select value={linkAccess} onValueChange={(v) => onLinkAccessChange(v as ShareAccess)}>
                <SelectTrigger className="w-36" aria-label="Link access"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="view">Can view</SelectItem>
                  <SelectItem value="comment">Can comment</SelectItem>
                  <SelectItem value="edit">Can edit</SelectItem>
                  <SelectItem value="restricted">Restricted</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
          <ul className="divide-y rounded-[var(--shape-control)] border">
            {people.map((p) => (
              <li key={p.id} className="flex items-center gap-2.5 px-2.5 py-2">
                <AgentAvatar size={28} seed={p.id} colour={p.colour} shape={p.shape} face={p.face} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="text-muted-foreground block truncate text-[length:var(--t-11)] capitalize">{p.access}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>Done</Button>
          <Button type="button" onClick={copy} disabled={!link}>
            {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
            {copied ? "Copied" : "Copy link"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Remote-cursor layer: named pointers drifting over a canvas area. */
export function LiveCursor({
  cursors,
  className,
}: {
  cursors: Array<{ id: string; name: string; x: number; y: number; colour?: string }>;
  className?: string;
}) {
  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      {cursors.map((c) => (
        <span
          key={c.id}
          className="absolute flex items-start gap-0.5 transition-[left,top] duration-300 ease-out"
          style={{ left: `${c.x}%`, top: `${c.y}%` }}
        >
          <svg viewBox="0 0 24 24" className="size-4 drop-shadow-sm" style={{ color: c.colour ?? "var(--primary)" }} fill="currentColor" aria-hidden>
            <path d="M4 2l7.5 16 2.2-7.3L21 8.5z" />
          </svg>
          <span className="text-white rounded-full px-1.5 py-0.5 text-[10px] font-medium shadow-sm" style={{ backgroundColor: c.colour ?? "var(--primary)" }}>
            {c.name}
          </span>
        </span>
      ))}
    </div>
  );
}

export interface CollabComment {
  id: string;
  author: string;
  text: string;
  when?: string;
  resolved?: boolean;
  colour?: string;
  shape?: string;
  face?: string;
}

/** Flat comment thread with resolve toggles and a composer. */
export function CollaborativeComments({
  comments,
  onAdd,
  onResolve,
  className,
}: {
  comments: CollabComment[];
  onAdd?: (text: string) => void;
  onResolve?: (id: string, resolved: boolean) => void;
  className?: string;
}) {
  const [draft, setDraft] = React.useState("");
  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    onAdd?.(text);
    setDraft("");
  };
  return (
    <div className={cn("grid gap-3", className)}>
      <ul className="grid gap-3">
        {comments.map((c) => (
          <li key={c.id} className={cn("flex gap-2.5", c.resolved && "opacity-60")}>
            <AgentAvatar size={28} seed={c.author} colour={c.colour} shape={c.shape} face={c.face} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline gap-2 text-[length:var(--t-12)]">
                <span className="font-semibold">{c.author}</span>
                {c.when && <span className="text-muted-foreground">{c.when}</span>}
                {c.resolved && <Badge variant="secondary">Resolved</Badge>}
              </p>
              <p className="mt-0.5 text-sm leading-relaxed">{c.text}</p>
              {onResolve && (
                <button
                  type="button"
                  onClick={() => onResolve(c.id, !c.resolved)}
                  className="text-muted-foreground hover:text-foreground mt-1 inline-flex items-center gap-1 text-[length:var(--t-11)] font-medium transition-colors"
                >
                  <Check className="size-3" aria-hidden /> {c.resolved ? "Reopen" : "Resolve"}
                </button>
              )}
            </div>
          </li>
        ))}
        {comments.length === 0 && <li className="text-muted-foreground py-4 text-center text-sm">No comments yet</li>}
      </ul>
      {onAdd && (
        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }}
            placeholder="Add a comment…"
            aria-label="Add a comment"
            rows={2}
            className="border-input bg-secondary/40 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 min-w-0 flex-1 resize-none rounded-[var(--shape-control)] border px-3 py-2 text-sm shadow-xs transition-[border-color,box-shadow] outline-none focus-visible:ring-[3px] hover:border-foreground/20"
          />
          <Button type="button" size="icon" onClick={submit} disabled={!draft.trim()} aria-label="Post comment">
            <Send className="size-4" aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );
}

/** Anchored notes on highlighted spans of text. */
export function InlineAnnotations({
  segments,
  className,
}: {
  segments: Array<{ id: string; text: string; note?: string; author?: string }>;
  className?: string;
}) {
  return (
    <p className={cn("text-sm leading-relaxed", className)}>
      {segments.map((seg) =>
        seg.note ? (
          <HoverCard key={seg.id}>
            <HoverCardTrigger asChild>
              <mark className="bg-amber-200/70 dark:bg-amber-400/20 cursor-help rounded-sm px-0.5 underline decoration-amber-500/60 decoration-dotted underline-offset-2 outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]">
                {seg.text}
              </mark>
            </HoverCardTrigger>
            <HoverCardContent className="w-60">
              <p className="text-[length:var(--t-12)] font-medium">{seg.author ?? "Note"}</p>
              <p className="text-muted-foreground mt-1 text-[length:var(--t-12)] leading-relaxed">{seg.note}</p>
            </HoverCardContent>
          </HoverCard>
        ) : (
          <span key={seg.id}>{seg.text}</span>
        ),
      )}
    </p>
  );
}

/** Notification rows (unread-aware) — the collab-flavoured feed. */
export function ActivityNotifications({
  items,
  className,
}: {
  items: Array<{ id: string; text: React.ReactNode; when?: string; unread?: boolean; icon?: React.ReactNode }>;
  className?: string;
}) {
  return (
    <ul className={cn("divide-y", className)} aria-label="Activity notifications">
      {items.map((item) => (
        <li key={item.id} className={cn("flex items-start gap-2.5 px-2 py-2.5", item.unread && "bg-primary/[0.04]")}>
          {item.icon && <span className="text-muted-foreground mt-0.5 shrink-0 [&_svg]:size-4">{item.icon}</span>}
          <span className="min-w-0 flex-1 text-sm leading-snug">{item.text}</span>
          {item.when && <span className="text-muted-foreground shrink-0 text-[length:var(--t-11)] tabular-nums">{item.when}</span>}
          {item.unread && <span className="bg-primary mt-1.5 size-2 shrink-0 rounded-full" aria-label="Unread" />}
        </li>
      ))}
    </ul>
  );
}

/** Shared document frame: owners, live stack, collaboration status line. */
export function SharedFileViewer({
  title,
  editors,
  status,
  children,
  className,
}: {
  title: string;
  editors: TeamMember[];
  status?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={`Shared file ${title}`} className={cn("flex min-h-0 flex-col overflow-hidden rounded-[var(--shape-card)] border bg-card", className)}>
      <header className="flex items-center gap-3 border-b px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <LiveAvatarStack members={editors} size={24} />
        <span className="text-muted-foreground hidden text-[length:var(--t-12)] sm:block" aria-live="polite">{status ?? `${editors.length} here now`}</span>
      </header>
      <div className="relative min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}

/** "N people editing" presence line for collaborative surfaces. */
export function CollaborationStatus({
  members,
  className,
}: {
  members: TeamMember[];
  className?: string;
}) {
  const here = members.filter((m) => m.presence === "online" || m.presence === "busy");
  return (
    <span className={cn("inline-flex items-center gap-2 text-[length:var(--t-12)] text-muted-foreground", className)} aria-live="polite">
      <LiveAvatarStack members={members} size={22} max={5} />
      {here.length > 0 ? `${here.length} editing now` : "No one here right now"}
    </span>
  );
}

export function ParticipantList({
  participants,
  className,
}: {
  participants: Array<TeamMember & { cursor?: string }>;
  className?: string;
}) {
  return (
    <ul className={cn("grid gap-1", className)} aria-label="Participants">
      {participants.map((p) => (
        <li key={p.id} className="flex items-center gap-2.5 px-1 py-1">
          <span className="relative shrink-0">
            <AgentAvatar size={26} seed={p.id} colour={p.colour} shape={p.shape} face={p.face} />
            {p.presence && (
              <span className="absolute right-0 bottom-0">
                <PresenceIndicator state={p.presence} name={p.name} />
              </span>
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
          {p.cursor && <span className="text-muted-foreground truncate text-[length:var(--t-11)]">{p.cursor}</span>}
        </li>
      ))}
    </ul>
  );
}

export interface ThreadedComment extends CollabComment {
  replies?: ThreadedComment[];
}

/** Nested discussion with per-branch reply boxes. */
export function ThreadedDiscussion({
  comments,
  onReply,
  className,
}: {
  comments: ThreadedComment[];
  onReply?: (parentId: string, text: string) => void;
  className?: string;
}) {
  const [replyTo, setReplyTo] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState("");
  const render = (c: ThreadedComment, depth: number): React.ReactNode => (
    <li key={c.id}>
      <div className="flex gap-2.5 py-2">
        <AgentAvatar size={28} seed={c.author} colour={c.colour} shape={c.shape} face={c.face} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline gap-2 text-[length:var(--t-12)]">
            <span className="font-semibold">{c.author}</span>
            {c.when && <span className="text-muted-foreground">{c.when}</span>}
          </p>
          <p className="mt-0.5 text-sm leading-relaxed">{c.text}</p>
          {onReply && (
            <button
              type="button"
              onClick={() => { setReplyTo(replyTo === c.id ? null : c.id); setDraft(""); }}
              className="text-muted-foreground hover:text-foreground mt-1 inline-flex items-center gap-1 text-[length:var(--t-11)] font-medium transition-colors"
              aria-expanded={replyTo === c.id}
            >
              <MessageSquare className="size-3" aria-hidden /> Reply
            </button>
          )}
          {replyTo === c.id && onReply && (
            <div className="mt-2 flex items-end gap-2">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={`Reply to ${c.author}…`}
                aria-label={`Reply to ${c.author}`}
                rows={2}
                autoFocus
                className="border-input bg-secondary/40 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 min-w-0 flex-1 resize-none rounded-[var(--shape-control)] border px-2.5 py-1.5 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
              />
              <Button
                type="button"
                size="sm"
                disabled={!draft.trim()}
                onClick={() => { onReply(c.id, draft.trim()); setDraft(""); setReplyTo(null); }}
              >
                Reply
              </Button>
            </div>
          )}
        </div>
      </div>
      {c.replies && c.replies.length > 0 && (
        <ul className="border-muted-foreground/20 ml-9 border-l pl-3">
          {c.replies.map((r) => render(r, depth + 1))}
        </ul>
      )}
    </li>
  );
  return (
    <ul className={cn("grid", className)} aria-label="Discussion">
      {comments.map((c) => render(c, 0))}
    </ul>
  );
}

/** Toggleable emoji reaction chips. */
export function MessageReactions({
  reactions,
  onToggle,
  className,
}: {
  reactions: Array<{ emoji: string; count: number; active?: boolean }>;
  onToggle?: (emoji: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)} role="group" aria-label="Reactions">
      {reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          aria-pressed={r.active ?? false}
          aria-label={`${r.emoji} reaction, ${r.count}`}
          onClick={() => onToggle?.(r.emoji)}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-sm transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            r.active ? "border-primary bg-primary/10" : "border-input bg-secondary/40 hover:border-foreground/30",
          )}
        >
          <span aria-hidden>{r.emoji}</span>
          <span className="text-[length:var(--t-11)] font-medium tabular-nums">{r.count}</span>
        </button>
      ))}
    </div>
  );
}

/** Popover assignee picker over the team. */
export function UserAssignment({
  members,
  value,
  onChange,
  placeholder = "Assign…",
  className,
}: {
  members: TeamMember[];
  value: string | null;
  onChange: (id: string | null) => void;
  placeholder?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const active = members.find((m) => m.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={cn("gap-2", className)} aria-label={active ? `Assigned to ${active.name}` : placeholder}>
          {active ? <AgentAvatar size={18} seed={active.id} colour={active.colour} shape={active.shape} face={active.face} /> : null}
          <span className="max-w-32 truncate">{active?.name ?? placeholder}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1">
        <ul className="grid gap-0.5">
          {members.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                role="option"
                aria-selected={m.id === value}
                onClick={() => { onChange(m.id); setOpen(false); }}
                className={cn(
                  "hover:bg-accent/60 flex w-full items-center gap-2.5 rounded-[var(--shape-control)] px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                  m.id === value && "bg-accent text-accent-foreground",
                )}
              >
                <AgentAvatar size={22} seed={m.id} colour={m.colour} shape={m.shape} face={m.face} />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                {m.id === value && <Check className="size-4 shrink-0" aria-hidden />}
              </button>
            </li>
          ))}
          {value && (
            <li className="border-t pt-1">
              <button type="button" onClick={() => { onChange(null); setOpen(false); }} className="text-muted-foreground hover:text-foreground flex w-full items-center gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left text-sm">
                <X className="size-3.5" aria-hidden /> Unassign
              </button>
            </li>
          )}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Review panel: reviewer checklist + approve / request-changes. */
export function ReviewApprovalPanel({
  reviewers,
  onDecide,
  className,
}: {
  reviewers: Array<TeamMember & { decision?: "approved" | "changes" | "pending" }>;
  onDecide?: (decision: "approved" | "changes") => void;
  className?: string;
}) {
  const approved = reviewers.filter((r) => r.decision === "approved").length;
  const blocked = reviewers.some((r) => r.decision === "changes");
  return (
    <div className={cn("rounded-[var(--shape-card)] border bg-card p-3", className)}>
      <p className="flex items-center gap-2 text-sm font-medium">
        <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
        Review
        <span className="text-muted-foreground text-[length:var(--t-12)] tabular-nums">
          {approved} of {reviewers.length} approved{blocked ? " · changes requested" : ""}
        </span>
      </p>
      <ul className="mt-2.5 grid gap-1.5">
        {reviewers.map((r) => (
          <li key={r.id} className="flex items-center gap-2.5 text-sm">
            <AgentAvatar size={24} seed={r.id} colour={r.colour} shape={r.shape} face={r.face} />
            <span className="min-w-0 flex-1 truncate">{r.name}</span>
            <Badge
              variant={r.decision === "approved" ? "default" : r.decision === "changes" ? "destructive" : "secondary"}
              className="capitalize"
            >
              {r.decision === "approved" ? "Approved" : r.decision === "changes" ? "Changes requested" : "Pending"}
            </Badge>
          </li>
        ))}
      </ul>
      {onDecide && (
        <div className="mt-3 flex items-center gap-2 border-t pt-3">
          <Button type="button" size="sm" onClick={() => onDecide("approved")}>Approve</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => onDecide("changes")}>Request changes</Button>
        </div>
      )}
    </div>
  );
}

export { Link2 as ShareLinkIcon };
