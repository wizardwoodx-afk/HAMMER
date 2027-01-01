"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Download,
  GitBranch,
  ICONS,
  Mail,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Quote,
  Reply,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Volume2,
  X,
} from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { emitOsEvent, OS_EVENTS, useSelfImpulse } from "@/lib/stores/os-store";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSessionListStore } from "@/lib/stores/session-list-store";
import {
  refreshMessageReactions,
  useMessageReactionsStore,
} from "@/lib/stores/message-reactions-store";
import { useReactionSetStore } from "@/lib/stores/reaction-set-store";
import { useSessionReplyStore } from "@/lib/stores/session-reply-store";
import { REACTION_EMOJI_MAX_LENGTH } from "@shared/reactionSet";
import { REACTION_QUICK_SLOTS, type MessageVote } from "@shared/types";
import { copyText, downloadTranscript, transcriptFilename } from "./transcript";
import type { LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE - per-message overflow menu
   ----------------------------------------------------------------------------
   One "…" beside a message's existing actions, opening the grouped menu every
   long-lived thread needs: reply / copy / react / read aloud, the session
   verbs (pin, branch, unread), and the destructive delete behind a confirm.

   Every row is wired to the mechanism the app actually has - nothing here
   claims a success it did not get:
     Reply          the reply-context store; the composer shows the chip and
                    quotes the message into the sent text
     Copy message   clipboard (with the legacy fallback) + toast
     React          task:react - reactions persisted on the message; the
                    task the bridge returns is what the chips render from.
                    The main row is the profile's quick five; the rest of
                    the library sits behind the expander, and the tail cell
                    opens the editor that arranges both.
     Read aloud     proceeder:speak; a build without TTS refuses and the
                    refusal is shown, never swallowed
     Pin            the session list store (setTaskPinned for real tasks)
     Branch         task:branch - a real copied task, openable from the toast
     Mark unread    the session list store's persisted unread flag
     Delete         task:deleteMessage, confirmed first, in the danger token

   A row whose mechanism is missing for this thread is disabled and says why
   (screen readers hear the reason inside the row). Radix owns the menu
   keyboard law: roving focus, Escape closes, ArrowRight opens the submenu.
   ========================================================================= */

/** the reveal - the trigger waits for a pointer or a Tab stop, and stays
    visible while its menu is open (focus leaves the row for the portal) */
const REVEAL =
  "opacity-0 transition-opacity duration-200 ease-out group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 motion-reduce:transition-none";

/** one quiet action button - the same 28px disc the row actions wear */
const ACTION_BTN =
  "flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

/** one cell of the reaction grid - emoji only, named for assistive tech */
const REACTION_CELL =
  "size-7 min-h-0 justify-center p-0";

/** the emoji's spoken name - the glyph is the content, the word is the name */
const REACTION_LABELS: Record<string, string> = {
  "👍": "Like",
  "👎": "Dislike",
  "❤️": "Love",
  "😂": "Laugh",
  "🎉": "Celebrate",
  "😮": "Surprised",
  "🔥": "Fire",
  "🙌": "Cheers",
  "🤔": "Thinking",
  "👀": "Looking",
  "✅": "Done",
  "🚀": "Shipped",
  "💯": "Hundred",
};

function reactionLabel(emoji: string): string {
  return REACTION_LABELS[emoji] ?? emoji;
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "The request was refused.";
}

/** the backend id this turn mirrors; local optimistic ids have none yet */
export function backendMessageId(turn: LiveTurn): string | undefined {
  if (turn.backendId) return turn.backendId;
  return /^(lu|la)-/.test(turn.id) ? undefined : turn.id;
}

/** why a row is unavailable, spoken inside the row (never a silent disable) */
function Unavailable({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return <span className="sr-only"> (unavailable: {reason})</span>;
}

/* ============================================================================
   THE REACTION EDITOR
   ----------------------------------------------------------------------------
   The picker's tail cell opens this. Two real things live here:
     · the quick row - exactly the five the main row shows, reorderable and
       demotable; a sixth promotion replaces the last slot (stated in the UI)
     · the library - every reaction the profile knows, addable (one emoji at
       a time, validated), removable, and each one promotable into the quick
       row or demotable back out of it
   Every change goes through the store, which saves the whole document and
   only shows what the backend accepted - a refusal lands here as an alert.
   ========================================================================= */

function ReactionSetDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const reactions = useReactionSetStore((s) => s.reactions);
  const quick = useReactionSetStore((s) => s.quick);
  const canEdit = useReactionSetStore((s) => s.canEdit);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const run = async (
    action: () => Promise<{ ok: boolean; reason?: string }>,
  ): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    const result = await action();
    setBusy(false);
    setProblem(result.ok ? null : result.reason ?? "The change did not persist.");
    return result.ok;
  };

  const addDraft = () => {
    if (!draft.trim()) return;
    void run(() => useReactionSetStore.getState().add(draft)).then((ok) => {
      if (ok) setDraft("");
    });
  };

  const manageBtn =
    "flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40";

  const sectionTitle =
    "text-[length:var(--t-11)] font-medium text-muted-foreground";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setProblem(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Your reactions</DialogTitle>
          <DialogDescription>
            The quick row is the five on every message; the library is everything the
            picker and the agent can use. Saved to this profile.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            addDraft();
          }}
          className="flex items-center gap-1.5"
        >
          <label htmlFor="reaction-set-input" className="sr-only">
            Add an emoji
          </label>
          <input
            id="reaction-set-input"
            ref={inputRef}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setProblem(null);
            }}
            maxLength={REACTION_EMOJI_MAX_LENGTH * 2}
            placeholder="Paste one emoji"
            disabled={!canEdit || busy}
            className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-card px-2 text-[length:var(--t-13)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          />
          <button
            type="submit"
            aria-label="Add emoji"
            disabled={!canEdit || busy || !draft.trim()}
            className="flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] bg-secondary text-foreground transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40"
          >
            <Plus className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>
        </form>

        {problem && (
          <p role="alert" className="text-[length:var(--t-11)] text-destructive">
            {problem}
          </p>
        )}

        <div className="scrollbar-minimal min-h-0 space-y-3 overflow-y-auto">
          <section aria-label="Quick row">
            <h3 className={sectionTitle}>Quick row · {quick.length}/{REACTION_QUICK_SLOTS}</h3>
            <p className="pb-1 text-[length:var(--t-11)] text-muted-foreground">
              A sixth pick replaces the last slot.
            </p>
            <ul aria-label="Quick row reactions">
              {quick.map((emoji, index) => {
                const label = reactionLabel(emoji);
                return (
                  <li key={emoji} className="flex items-center gap-1 py-0.5">
                    <span aria-hidden className="w-6 shrink-0 text-center text-[length:var(--t-14)] leading-none">
                      {emoji}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[length:var(--t-11)] text-muted-foreground">
                      {label}
                    </span>
                    <button
                      type="button"
                      aria-label={`Move ${label} left in the quick row`}
                      disabled={busy || index === 0}
                      onClick={() => void run(() => useReactionSetStore.getState().moveQuick(emoji, -1))}
                      className={manageBtn}
                    >
                      <ArrowLeft className="size-3" strokeWidth={2} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label} right in the quick row`}
                      disabled={busy || index === quick.length - 1}
                      onClick={() => void run(() => useReactionSetStore.getState().moveQuick(emoji, 1))}
                      className={manageBtn}
                    >
                      <ArrowRight className="size-3" strokeWidth={2} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label} from the quick row`}
                      disabled={busy}
                      onClick={() => void run(() => useReactionSetStore.getState().toggleQuick(emoji))}
                      className={cn(manageBtn, "hover:text-destructive")}
                    >
                      <X className="size-3" strokeWidth={2} aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-label="Library">
            <h3 className={sectionTitle}>Library · {reactions.length}</h3>
            <ul aria-label="Reaction library">
              {reactions.map((emoji) => {
                const label = reactionLabel(emoji);
                const inQuick = quick.includes(emoji);
                return (
                  <li key={emoji} className="flex items-center gap-1 py-0.5">
                    <span aria-hidden className="w-6 shrink-0 text-center text-[length:var(--t-14)] leading-none">
                      {emoji}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[length:var(--t-11)] text-muted-foreground">
                      {label}
                    </span>
                    <button
                      type="button"
                      aria-label={`${inQuick ? "Demote" : "Promote"} ${label} ${inQuick ? "out of" : "into"} the quick row`}
                      aria-pressed={inQuick}
                      disabled={busy}
                      onClick={() => void run(() => useReactionSetStore.getState().toggleQuick(emoji))}
                      className={cn(manageBtn, inQuick && "text-foreground")}
                    >
                      {inQuick ? (
                        <Check className="size-3" strokeWidth={2.2} aria-hidden />
                      ) : (
                        <Plus className="size-3" strokeWidth={2} aria-hidden />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${label} from the library`}
                      disabled={busy || reactions.length <= 1}
                      onClick={() => void run(() => useReactionSetStore.getState().removeFromLibrary(emoji))}
                      className={cn(manageBtn, "hover:text-destructive")}
                    >
                      <X className="size-3" strokeWidth={2} aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <DialogFooter className="sm:justify-between">
          <button
            type="button"
            onClick={() => void run(() => useReactionSetStore.getState().reset())}
            disabled={!canEdit || busy}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] border border-border px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40"
          >
            <RotateCcw className="size-3" strokeWidth={2} aria-hidden />
            Reset to defaults
          </button>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="h-8 rounded-[var(--shape-control)] bg-foreground px-3 text-[length:var(--t-12)] font-semibold text-background transition-opacity duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            Done
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface MessageActionsMenuProps {
  /** the message the menu acts on */
  turn: LiveTurn;
  /** whose voice this is - "You" or the agent's name */
  authorName: string;
  /** the backend task this thread reads; absent on an unlinked thread */
  taskId?: string;
  /** which edge the trigger row aligns to (user turns end, agent turns start) */
  align?: "start" | "end";
  /** the message left the backend: the row should leave the log too */
  onDeleted?: () => void;
}

export function MessageActionsMenu({
  turn,
  authorName,
  taskId,
  align = "start",
  onDeleted,
}: MessageActionsMenuProps) {
  const api = bridge();
  const messageId = backendMessageId(turn);
  const hasContent = turn.content.trim().length > 0;

  /* the session the thread belongs to - the session-list store's pin and
     unread flags are keyed by it (the header's own menu uses the same id) */
  const sessionId = useSelfImpulse((s) => s.activeSessionId);
  const pinnedFlag = useSessionListStore((s) =>
    sessionId ? s.pinned[sessionId] : undefined,
  );
  const bootStarred = useOsBoot((s) =>
    sessionId ? s.data.sessions.some((x) => x.id === sessionId && x.starred) : false,
  );
  const unreadFlag = useSessionListStore((s) =>
    sessionId ? s.unread[sessionId] : undefined,
  );
  const isPinned = pinnedFlag ?? bootStarred;

  /* the persisted reaction rows for this message, mirrored from the task
     record (see message-reactions-store): agents and the person react through
     the same field, the author distinguishes them */
  const reactions = useMessageReactionsStore((s) =>
    messageId ? s.reactions[messageId] : undefined,
  ) ?? [];
  const reactionAuthors = useMessageReactionsStore((s) =>
    messageId ? s.authors[messageId] : undefined,
  );

  const [menuOpen, setMenuOpen] = useState(false);
  /* the full library is behind the expander; the main row is the quick five */
  const [pickerExpanded, setPickerExpanded] = useState(false);
  const [vote, setVote] = useState<MessageVote | null>(null);
  const [ratingBusy, setRatingBusy] = useState(false);
  /** opening the menu re-reads the task's reactions and this message's saved
      rating: the row may have been settled for a while */
  const handleMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    if (open && taskId) {
      void refreshMessageReactions(taskId);
      if (messageId && api?.getTask) {
        void api
          .getTask(taskId)
          .then((task) => {
            const message = task?.messages?.find((entry) => entry.id === messageId);
            setVote(message?.feedback?.vote ?? null);
          })
          .catch(() => {
            /* the saved rating is not readable: keep what this row knows */
          });
      }
    }
    if (!open) setPickerExpanded(false);
  };
  const [pinFallback, setPinFallback] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [setDialogOpen, setSetDialogOpen] = useState(false);

  /* the profile's reaction document (shared by every row): read once */
  const library = useReactionSetStore((s) => s.reactions);
  const quick = useReactionSetStore((s) => s.quick);
  useEffect(() => {
    void useReactionSetStore.getState().ensureLoaded();
  }, []);

  /* a settled message row asks for the task's reaction rows once (shared per
     task): that is how an agent's reaction reaches its chip after the run */
  const streaming = !!turn.streaming;
  useEffect(() => {
    if (!taskId || streaming) return;
    void refreshMessageReactions(taskId);
  }, [taskId, streaming]);

  /* capability reasons - one per mechanism this thread may lack */
  const copyReason = hasContent ? null : "this message has no text to copy";
  const reactReason = !taskId
    ? "this thread is not linked to a saved session"
    : !messageId
      ? "this message is not saved to the session yet"
      : typeof api?.reactToMessage !== "function"
        ? "the desktop bridge is unavailable in this window"
        : null;
  const speakReason = !hasContent
    ? "this message has no text to read"
    : typeof api?.proceeder?.speak !== "function"
      ? "speech is unavailable in this window"
      : null;
  const pinReason =
    !sessionId && !(taskId && typeof api?.setTaskPinned === "function")
      ? "this thread is not linked to a session yet"
      : null;
  const branchReason = !taskId
    ? "this thread is not linked to a saved session"
    : !messageId
      ? "this message is not saved to the session yet"
      : typeof api?.branchTask !== "function"
        ? "the desktop bridge is unavailable in this window"
        : null;
  const rateReason = !taskId
    ? "this thread is not linked to a saved session"
    : !messageId
      ? "this message is not saved to the session yet"
      : typeof api?.rateMessage !== "function"
        ? "the desktop bridge is unavailable in this window"
        : null;
  const unreadReason = sessionId ? null : "this thread is not linked to a session yet";
  const deleteReason = streaming
    ? "wait for this turn to settle"
    : !taskId
      ? "this thread is not linked to a saved session"
      : !messageId
        ? "this message is not saved to the session yet"
        : typeof api?.deleteMessage !== "function"
          ? "the desktop bridge is unavailable in this window"
          : null;

  const reply = () => {
    useSessionReplyStore.getState().setReply({
      turnId: turn.id,
      author: authorName,
      content: turn.content,
      ...(taskId ? { taskId } : {}),
    });
    emitOsEvent(OS_EVENTS.focusComposer);
  };

  const copyMessage = () => {
    void copyText(turn.content).then((ok) => {
      if (ok) toast.success("Message copied");
      else
        toast.error("Copy failed", {
          description: "The clipboard is unavailable in this context.",
        });
    });
  };

  const copyAsQuote = () => {
    const quoted = turn.content
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    void copyText(quoted).then((ok) => {
      if (ok) toast.success("Copied as quote", { description: authorName });
      else
        toast.error("Copy failed", {
          description: "The clipboard is unavailable in this context.",
        });
    });
  };

  const downloadMessage = () => {
    downloadTranscript(`${authorName} message`, `## ${authorName}\n\n${turn.content}\n`);
    toast.success("Export started", {
      description: transcriptFilename(`${authorName} message`),
    });
  };

  const react = (emoji: string) => {
    if (!api?.reactToMessage || !taskId || !messageId) return;
    void api
      .reactToMessage({ taskId, messageId, emoji })
      .then((task) => {
        /* the backend owns the list (it toggles): render exactly what it kept */
        if (task) useMessageReactionsStore.getState().hydrate(task);
      })
      .catch((err: unknown) => {
        toast.error("Reaction not saved", { description: errorMessage(err) });
      });
  };

  const readAloud = () => {
    const speak = api?.proceeder?.speak;
    if (!speak) return;
    void speak(turn.content).catch((err: unknown) => {
      toast.error("Read aloud failed", { description: errorMessage(err) });
    });
  };

  /* like / dislike on a reply is quiet metadata (task:feedback): choosing the
     active vote again clears it. The task the bridge returns is the truth. */
  const rate = (next: MessageVote) => {
    if (ratingBusy || rateReason) return;
    if (!api?.rateMessage || !taskId || !messageId) return;
    const target = vote === next ? null : next;
    setRatingBusy(true);
    void api
      .rateMessage({ taskId, messageId, vote: target })
      .then((task) => {
        const message = task?.messages?.find((entry) => entry.id === messageId);
        setVote(message?.feedback?.vote ?? target);
        toast.success(
          target === "up"
            ? "Marked helpful"
            : target === "down"
              ? "Marked not helpful"
              : "Rating cleared",
        );
      })
      .catch((err: unknown) => {
        toast.error("Rating not saved", { description: errorMessage(err) });
      })
      .finally(() => setRatingBusy(false));
  };

  const togglePin = () => {
    if (sessionId) {
      useSessionListStore.getState().togglePin(sessionId, !isPinned);
      toast.success(isPinned ? "Unpinned" : "Pinned", {
        description: "Kept in the session list.",
      });
      return;
    }
    if (!api?.setTaskPinned || !taskId) return;
    const next = !pinFallback;
    setPinFallback(next);
    void api
      .setTaskPinned(taskId, next)
      .then(() => toast.success(next ? "Pinned" : "Unpinned"))
      .catch((err: unknown) => {
        setPinFallback(!next);
        toast.error("Pin failed", { description: errorMessage(err) });
      });
  };

  const branch = () => {
    if (!api?.branchTask || !taskId || !messageId) return;
    void api
      .branchTask({ taskId, fromMessageId: messageId })
      .then((task) => {
        toast.success("Branched from here", {
          description: `“${task.title}” is a new session.`,
          action: {
            label: "Open",
            onClick: () => useSelfImpulse.getState().openSession(task.id),
          },
        });
      })
      .catch((err: unknown) => {
        toast.error("Could not branch", { description: errorMessage(err) });
      });
  };

  const toggleUnread = () => {
    if (!sessionId) return;
    const next = !unreadFlag;
    useSessionListStore.getState().toggleUnread(sessionId, next);
    toast.success(next ? "Marked unread" : "Marked read", {
      description: next ? "Flagged in the sidebar's Unread tab." : undefined,
    });
  };

  const askDelete = () => {
    handleMenuOpenChange(false);
    setConfirmOpen(true);
  };

  const confirmDelete = () => {
    if (!api?.deleteMessage || !taskId || !messageId) return;
    setDeleting(true);
    void api
      .deleteMessage({ taskId, messageId })
      .then(() => {
        setConfirmOpen(false);
        toast.success("Message deleted");
        onDeleted?.();
      })
      .catch((err: unknown) => {
        toast.error("Delete failed", { description: errorMessage(err) });
      })
      .finally(() => setDeleting(false));
  };

  const pinnedNow = sessionId ? isPinned : pinFallback;

  /** one pickable reaction cell - the same in the quick row and the library */
  const reactionCell = (emoji: string) => {
    const chosen = reactions.includes(emoji);
    return (
      <DropdownMenuItem
        key={emoji}
        onSelect={() => react(emoji)}
        aria-label={`React with ${reactionLabel(emoji)}${chosen ? " (already reacted)" : ""}`}
        className={cn(REACTION_CELL, chosen && "bg-secondary")}
      >
        <span aria-hidden className="text-[length:var(--t-14)] leading-none">
          {emoji}
        </span>
      </DropdownMenuItem>
    );
  };

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1",
        align === "end" && "justify-end",
      )}
    >
      {reactions.length > 0 && (
        <div
          role="group"
          aria-label="Reactions to this message"
          className="flex items-center gap-1"
        >
          {reactions.map((emoji) => {
            const fromAgent = reactionAuthors?.[emoji] === "agent";
            const label = reactionLabel(emoji);
            return (
              <button
                key={emoji}
                type="button"
                onClick={() => react(emoji)}
                aria-label={`Remove ${label} reaction${fromAgent ? " from the agent" : ""}`}
                title={fromAgent ? `${label} - from the agent` : label}
                className={cn(
                  "flex h-6 items-center gap-0.5 rounded-full border px-1.5 text-[length:var(--t-11)] leading-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                  fromAgent
                    ? "border-ring/40 bg-ring/10 hover:bg-ring/20"
                    : "border-border/60 bg-secondary/40 hover:border-border hover:bg-secondary",
                )}
              >
                <span aria-hidden>{emoji}</span>
                {fromAgent && (
                  <Bot
                    className="size-2.5 shrink-0 text-ring"
                    strokeWidth={2}
                    aria-hidden
                  />
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className={REVEAL}>
        <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Message actions"
              title="Message actions"
              className={ACTION_BTN}
            >
              <MoreHorizontal className="size-3.5" strokeWidth={1.8} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={align === "end" ? "end" : "start"} sideOffset={6} className="w-56">
            <DropdownMenuItem onSelect={reply} disabled={!hasContent} className="gap-2.5">
              <Reply className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Reply
              <Unavailable reason={hasContent ? null : "this message has no text to quote"} />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={copyMessage} disabled={!hasContent} className="gap-2.5">
              <Copy className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Copy message
              <Unavailable reason={copyReason} />
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={!!reactReason} className="gap-2.5">
                <ICONS.smile className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
                React
                <Unavailable reason={reactReason} />
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                sideOffset={6}
                collisionPadding={12}
                className="w-[16.5rem] max-w-[calc(100vw-24px)] p-1.5"
              >
                {(() => {
                  const quickRow = quick.length > 0 ? quick : ["👍", "❤️", "😂", "🎉", "👀"];
                  return (
                    <>
                      {/* the main row: exactly the quick five, then the
                          expander and the editor's door */}
                      <div className="flex items-center gap-0.5" role="group" aria-label="Quick reactions">
                        {quickRow.map(reactionCell)}
                        <DropdownMenuItem
                          onSelect={(event) => {
                            event.preventDefault();
                            setPickerExpanded((value) => !value);
                          }}
                          aria-label={pickerExpanded ? "Fewer reactions" : "More reactions"}
                          aria-expanded={pickerExpanded}
                          className={cn(REACTION_CELL, "text-muted-foreground")}
                        >
                          <ChevronDown
                            className={cn(
                              "size-3.5 transition-transform duration-150",
                              pickerExpanded && "rotate-180",
                            )}
                            strokeWidth={1.8}
                            aria-hidden
                          />
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={(event) => {
                            event.preventDefault();
                            handleMenuOpenChange(false);
                            setSetDialogOpen(true);
                          }}
                          aria-label="Add or edit reactions"
                          className={cn(REACTION_CELL, "text-muted-foreground")}
                        >
                          <Plus className="size-3.5" strokeWidth={1.8} aria-hidden />
                        </DropdownMenuItem>
                      </div>
                      {pickerExpanded && (
                        <>
                          <DropdownMenuSeparator />
                          {/* the whole library - wraps to whatever the set is */}
                          <div
                            className="flex flex-wrap gap-0.5"
                            role="group"
                            aria-label="All reactions"
                          >
                            {(library.length > 0 ? library : quickRow).map(reactionCell)}
                          </div>
                        </>
                      )}
                    </>
                  );
                })()}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onSelect={readAloud} disabled={!!speakReason} className="gap-2.5">
              <Volume2 className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Read aloud
              <Unavailable reason={speakReason} />
            </DropdownMenuItem>

            {turn.role === "agent" && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => rate("up")}
                  disabled={!!rateReason || ratingBusy}
                  aria-checked={vote === "up"}
                  className="gap-2.5"
                >
                  <ThumbsUp
                    className={cn("size-3.5 shrink-0", vote === "up" && "fill-current text-success")}
                    strokeWidth={1.8}
                    aria-hidden
                  />
                  {vote === "up" ? "Helpful" : "Mark helpful"}
                  <Unavailable reason={rateReason} />
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => rate("down")}
                  disabled={!!rateReason || ratingBusy}
                  aria-checked={vote === "down"}
                  className="gap-2.5"
                >
                  <ThumbsDown
                    className={cn("size-3.5 shrink-0", vote === "down" && "fill-current text-warning")}
                    strokeWidth={1.8}
                    aria-hidden
                  />
                  {vote === "down" ? "Not helpful" : "Mark not helpful"}
                  <Unavailable reason={rateReason} />
                </DropdownMenuItem>
              </>
            )}

            <DropdownMenuSeparator />

            <DropdownMenuItem onSelect={togglePin} disabled={!!pinReason} className="gap-2.5">
              {pinnedNow ? (
                <PinOff className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              ) : (
                <Pin className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              )}
              {pinnedNow ? "Unpin" : "Pin"}
              <DropdownMenuShortcut>session</DropdownMenuShortcut>
              <Unavailable reason={pinReason} />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={branch} disabled={!!branchReason} className="gap-2.5">
              <GitBranch className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Branch from here
              <Unavailable reason={branchReason} />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={toggleUnread} disabled={!!unreadReason} className="gap-2.5">
              <Mail className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              {unreadFlag ? "Mark as read" : "Mark as unread"}
              <Unavailable reason={unreadReason} />
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem onSelect={copyAsQuote} disabled={!hasContent} className="gap-2.5">
              <Quote className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Copy as quote
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={downloadMessage} disabled={!hasContent} className="gap-2.5">
              <Download className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Download as .md
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              variant="destructive"
              onSelect={askDelete}
              disabled={!!deleteReason}
              aria-label="Delete message permanently"
              className="gap-2.5"
            >
              <Trash2 className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
              Delete
              <Unavailable reason={deleteReason} />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this message?</AlertDialogTitle>
            <AlertDialogDescription>
              It is removed from the session on disk
              {turn.role === "user" ? ", together with the reply it started" : ""}. This
              cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                /* keep the dialog mounted until the backend answers */
                event.preventDefault();
                confirmDelete();
              }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReactionSetDialog open={setDialogOpen} onOpenChange={setSetDialogOpen} />
    </div>
  );
}
