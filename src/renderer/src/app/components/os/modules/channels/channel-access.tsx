"use client";

/* ============================================================================
   CHANNELS module — access policy panel
   ----------------------------------------------------------------------------
   The per-channel governance surface: the policy this build really enforces
   (stated as facts, not dead switches), the persisted sender allowlist where
   one exists, and the pending pairing queue with explicit Approve/Reject.
   Every approval is a deliberate operator action; nothing pairs itself.
   ========================================================================= */

import { useId, useState } from "react";
import type { ChannelRecord, ChannelState } from "@shared/types";
import {
  Ban,
  Check,
  KeyRound,
  Lock,
  ShieldCheck,
  UserPlus,
  X,
} from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { channelPolicyFacts, isValidChatId, pendingPairingsFor } from "./channel-model";

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

const REASON_TEXT: Record<string, string> = {
  "invalid-code": "That code is not valid for this channel.",
  "unknown-code": "No pending request matches that code.",
  expired: "That pairing code expired. The sender can request a new one.",
  "locked-out": "Too many wrong codes. Wait for the lockout window before trying again.",
};

export function ChannelAccessPanel({
  channel,
  state,
  onReload,
}: {
  channel: ChannelRecord;
  state: ChannelState | null;
  onReload: () => Promise<void>;
}) {
  const baseId = useId();
  const [code, setCode] = useState("");
  const [newSender, setNewSender] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "bad"; text: string } | null>(null);

  const pending = pendingPairingsFor(state, channel.id);
  const facts = channelPolicyFacts(channel.kind);
  const telegram = channel.kind === "telegram";

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      setNotice({
        tone: "bad",
        text: error instanceof Error ? error.message : "The channel service refused that action.",
      });
    } finally {
      setBusy(null);
    }
  };

  const approve = () =>
    run("approve", async () => {
      const api = bridge();
      if (!api?.approveChannelPairing) throw new Error("The desktop bridge is not available here.");
      const result = await api.approveChannelPairing({ channelId: channel.id, code: code.trim() });
      if (result.ok) {
        setCode("");
        setNotice({ tone: "good", text: `Approved ${result.senderKey ?? "the sender"}.` });
      } else {
        setNotice({ tone: "bad", text: REASON_TEXT[result.reason ?? ""] ?? "The code was refused." });
      }
      await onReload();
    });

  const reject = (senderKey: string) =>
    run(`reject:${senderKey}`, async () => {
      const api = bridge();
      if (!api?.rejectChannelPairing) throw new Error("The desktop bridge is not available here.");
      const result = await api.rejectChannelPairing({ channelId: channel.id, senderKey });
      setNotice(
        result.ok
          ? { tone: "good", text: `Rejected the request from ${senderKey}. They can ask again.` }
          : { tone: "bad", text: "That request is already gone." },
      );
      await onReload();
    });

  const saveSenders = (next: string[]) =>
    run("senders", async () => {
      const api = bridge();
      if (!api?.upsertChannel) throw new Error("The desktop bridge is not available here.");
      await api.upsertChannel({
        id: channel.id,
        kind: channel.kind,
        name: channel.name,
        enabled: channel.enabled,
        allowedChatIds: next,
      });
      await onReload();
    });

  const addSender = () => {
    const value = newSender.trim();
    if (!isValidChatId(value)) {
      setNotice({ tone: "bad", text: "Telegram chat ids are numeric (group ids may start with -)." });
      return;
    }
    if (channel.allowedChatIds.includes(value)) {
      setNotice({ tone: "bad", text: `${value} is already allowed.` });
      return;
    }
    setNewSender("");
    void saveSenders([...channel.allowedChatIds, value]);
  };

  return (
    <section aria-label="Access policy" className="space-y-4">
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
        <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">Access policy</h3>
      </div>

      {/* what the build really enforces */}
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-[var(--shape-control)] border border-border bg-secondary/30 p-3 sm:grid-cols-2">
        {facts.map((fact) => (
          <div key={fact.label} className="min-w-0">
            <dt className="text-[length:var(--t-11)] text-muted-foreground">
              {fact.label}
            </dt>
            <dd className="text-[length:var(--t-12)] font-medium text-foreground">{fact.value}</dd>
            <dd className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {fact.note}
            </dd>
          </div>
        ))}
      </dl>

      {/* allowed senders */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[length:var(--t-12)] font-medium text-foreground">Allowed senders</p>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {channel.allowedChatIds.length} allowed
          </span>
        </div>
        {telegram ? (
          <>
            {channel.allowedChatIds.length === 0 ? (
              <p className="rounded-[var(--shape-control)] border border-dashed border-border px-3 py-2 text-[length:var(--t-12)] text-muted-foreground">
                Nobody can talk to this bot yet. Approve a pairing request below, or add a chat id.
              </p>
            ) : (
              <ul className="flex flex-wrap gap-1.5" aria-label="Allowed sender ids">
                {channel.allowedChatIds.map((id) => (
                  <li
                    key={id}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/50 py-0.5 pl-2.5 pr-1 font-mono text-[length:var(--t-11)] text-foreground"
                  >
                    {id}
                    <button
                      type="button"
                      aria-label={`Remove ${id} from allowed senders`}
                      disabled={busy !== null}
                      onClick={() =>
                        void saveSenders(channel.allowedChatIds.filter((entry) => entry !== id))
                      }
                      className="flex size-4 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
                    >
                      <X className="size-2.5" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <Input
                id={`${baseId}-sender`}
                value={newSender}
                onChange={(event) => setNewSender(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addSender();
                  }
                }}
                placeholder="Chat id, e.g. 123456789"
                aria-label="Chat id to allow"
                inputMode="numeric"
                className="h-8 max-w-56 font-mono text-[length:var(--t-12)]"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addSender}
                disabled={busy !== null || !newSender.trim()}
              >
                <UserPlus className="size-3.5" aria-hidden />
                Allow
              </Button>
            </div>
          </>
        ) : (
          <p className="rounded-[var(--shape-control)] border border-dashed border-border px-3 py-2 text-[length:var(--t-12)] text-muted-foreground">
            This transport has no persisted sender allowlist in this build
            {channel.kind === "webhook" ? " — its bearer token is the credential." : "."}
          </p>
        )}
      </div>

      {/* pending pairing queue */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[length:var(--t-12)] font-medium text-foreground">Pending pairing</p>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {pending.length} waiting
          </span>
        </div>
        {pending.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            No sender is waiting for approval.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-[var(--shape-control)] border border-border">
            {pending.map((request) => (
              <li
                key={request.senderKey}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-[length:var(--t-12)] text-foreground">
                    {request.senderKey}
                  </p>
                  <p className="text-[length:var(--t-11)] text-muted-foreground">
                    asked {new Date(request.requestedAt).toLocaleTimeString()} · expires{" "}
                    {new Date(request.expiresAt).toLocaleTimeString()}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void reject(request.senderKey)}
                  className="h-7 px-2 text-[length:var(--t-12)]"
                >
                  <Ban className="size-3.5" aria-hidden />
                  Reject
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <label
              htmlFor={`${baseId}-code`}
              className="mb-1 block text-[length:var(--t-11)] font-medium text-muted-foreground"
            >
              Pairing code the sender relayed
            </label>
            <Input
              id={`${baseId}-code`}
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              onKeyDown={(event) => {
                if (event.key === "Enter" && code.trim()) {
                  event.preventDefault();
                  void approve();
                }
              }}
              placeholder="8 characters"
              autoComplete="off"
              spellCheck={false}
              className="h-8 max-w-56 font-mono text-[length:var(--t-12)] tracking-[0.2em]"
            />
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => void approve()}
            disabled={busy !== null || !code.trim()}
          >
            <Check className="size-3.5" aria-hidden />
            Approve
          </Button>
        </div>
        <p className="flex items-start gap-1.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          <KeyRound className="mt-0.5 size-3 shrink-0" aria-hidden />
          The code is shown once to the sender in their chat. It is never listed here, and message
          text can never approve itself.
        </p>
      </div>

      {notice && (
        <p
          role="status"
          className={cn(
            "rounded-[var(--shape-control)] border px-3 py-2 text-[length:var(--t-12)]",
            notice.tone === "good"
              ? "border-success/25 bg-success/5 text-success"
              : "border-destructive/25 bg-destructive/5 text-destructive",
          )}
        >
          {notice.text}
        </p>
      )}

      <p className="flex items-start gap-1.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
        Approvals are written to the signed runtime ledger (ids and verdicts only, never message
        text).
      </p>
    </section>
  );
}
