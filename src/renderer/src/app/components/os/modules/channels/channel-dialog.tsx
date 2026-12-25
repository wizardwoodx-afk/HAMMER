"use client";

/* ============================================================================
   CHANNELS module — add / edit dialog
   ----------------------------------------------------------------------------
   One dialog for creating a channel and governing an existing one. Secrets are
   write-only: a stored credential renders as "sealed", never as a value, and
   replacing it means typing a new one. The access panel below edits real
   policy (allowlist, pairing); everything the backend does not support is
   stated as a fact instead of a switch.
   ========================================================================= */

import { useId, useState } from "react";
import type {
  ChannelInput,
  ChannelRecord,
  ChannelState,
  ChannelTestSendResult,
} from "@shared/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Send } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { ChannelAccessPanel } from "./channel-access";
import {
  CHANNEL_KIND_LABEL,
  CREATABLE_KINDS,
  channelEndpoint,
  channelSetupSteps,
  channelTransportNote,
} from "./channel-model";

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <label
        htmlFor={htmlFor}
        className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
      >
        {label}
      </label>
      {children}
      {hint && (
        <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

function SealedChip() {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border border-border bg-secondary/60 px-2 text-[length:var(--t-11)] text-muted-foreground">
      <span aria-hidden className="size-1.5 rounded-full bg-success" />
      sealed
    </span>
  );
}

export interface ChannelDialogProps {
  /** null creates a new channel; a record edits it. */
  channel: ChannelRecord | null;
  state: ChannelState | null;
  onClose: () => void;
  onSaved: (state: ChannelState) => void;
  onReload: () => Promise<void>;
}

export function ChannelDialog({
  channel,
  state,
  onClose,
  onSaved,
  onReload,
}: ChannelDialogProps) {
  const baseId = useId();
  const [kind, setKind] = useState<ChannelRecord["kind"]>(channel?.kind ?? "telegram");
  const [name, setName] = useState(channel?.name ?? "");
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [token, setToken] = useState("");
  const [waPhoneId, setWaPhoneId] = useState(channel?.whatsappPhoneId ?? "");
  const [waVerifyToken, setWaVerifyToken] = useState(channel?.whatsappVerifyToken ?? "");
  const [waAppSecret, setWaAppSecret] = useState("");
  const [waAccessToken, setWaAccessToken] = useState("");
  const [candidate, setCandidate] = useState("");
  const [candidateResult, setCandidateResult] = useState<"match" | "no-match" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sealed = channel?.hasToken ?? false;
  const endpoint = channel ? channelEndpoint(channel, state) : null;

  const save = async () => {
    const api = bridge();
    if (!api?.upsertChannel) {
      setError("The desktop bridge is not available here.");
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const input: ChannelInput = {
        id: channel?.id,
        kind: channel?.kind ?? kind,
        name: name.trim() || CHANNEL_KIND_LABEL[channel?.kind ?? kind],
        enabled,
      };
      if (token.trim()) input.token = token.trim();
      if ((channel?.kind ?? kind) === "telegram") {
        input.allowedChatIds = channel?.allowedChatIds ?? [];
      }
      if ((channel?.kind ?? kind) === "whatsapp") {
        input.whatsappPhoneId = waPhoneId.trim();
        input.whatsappVerifyToken = waVerifyToken.trim();
        if (waAppSecret.trim() || waAccessToken.trim()) {
          if (!waAppSecret.trim() || !waAccessToken.trim()) {
            throw new Error(
              "Both the WhatsApp app secret and the WhatsApp access token are required to replace the sealed credential.",
            );
          }
          input.token = `${waAppSecret.trim()}\n${waAccessToken.trim()}`;
        }
      }
      const next = await api.upsertChannel(input);
      onSaved(next);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The channel service refused the change.");
    } finally {
      setBusy(null);
    }
  };

  const verifyCandidate = async () => {
    const api = bridge();
    if (!api?.testWebhookToken || !channel) return;
    setBusy("verify");
    setError(null);
    try {
      const ok = await api.testWebhookToken(channel.id, candidate);
      setCandidateResult(ok ? "match" : "no-match");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setBusy(null);
    }
  };

  const rotateToken = async () => {
    const api = bridge();
    if (!api?.upsertChannel || !channel) return;
    setBusy("rotate");
    setError(null);
    try {
      const next = await api.upsertChannel({
        id: channel.id,
        kind: channel.kind,
        name: channel.name,
        enabled: channel.enabled,
        removeToken: true,
      });
      onSaved(next);
      setCandidateResult(null);
      setCandidate("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The channel service refused the rotation.");
    } finally {
      setBusy(null);
    }
  };

  const editingKind = channel?.kind ?? kind;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[min(86vh,760px)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{channel ? `Manage ${channel.name}` : "Add a channel"}</DialogTitle>
          <DialogDescription>
            {channel
              ? channelTransportNote(editingKind)
              : "A messaging channel the agent answers on. Credentials are sealed in the main process."}
          </DialogDescription>
        </DialogHeader>

        {!channel && (
          <Field label="Channel type" htmlFor={`${baseId}-kind`}>
            <Select value={kind} onValueChange={(value) => setKind(value as ChannelRecord["kind"])}>
              <SelectTrigger id={`${baseId}-kind`} className="h-8 w-full max-w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CREATABLE_KINDS.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {CHANNEL_KIND_LABEL[entry]} — {channelTransportNote(entry)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor={`${baseId}-name`}>
            <Input
              id={`${baseId}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={CHANNEL_KIND_LABEL[editingKind]}
              className="h-8"
            />
          </Field>
          <div className="flex items-end justify-between gap-3 rounded-[var(--shape-control)] border border-border px-3 py-2">
            <div>
              <p className="text-[length:var(--t-12)] font-medium text-foreground">Enabled</p>
              <p className="text-[length:var(--t-11)] text-muted-foreground">
                Starts the transport when saved.
              </p>
            </div>
            <Switch
              aria-label={enabled ? "Disable channel" : "Enable channel"}
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
        </div>

        {/* ── credentials ───────────────────────────────────────────────── */}
        <section aria-label="Credentials" className="space-y-3">
          <div className="flex items-center gap-2">
            <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">
              {editingKind === "telegram"
                ? "Telegram bot token"
                : editingKind === "whatsapp"
                  ? "WhatsApp credentials"
                  : editingKind === "webhook"
                    ? "Webhook token"
                    : "Credentials"}
            </h3>
            {sealed && <SealedChip />}
          </div>

          {editingKind === "telegram" && (
            <Field
              label={sealed ? "Replace bot token (optional)" : "Bot token"}
              htmlFor={`${baseId}-token`}
              hint="A bot token is like a password for your Telegram bot. Create the bot with BotFather (/newbot) and paste the token it gives you. It is sealed locally and never shown again."
            >
              <Input
                id={`${baseId}-token`}
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={sealed ? "Leave blank to keep the sealed token" : "123456789:AA…"}
                className="h-8 font-mono text-[length:var(--t-12)]"
              />
            </Field>
          )}

          {editingKind === "webhook" && (
            <div className="space-y-2 rounded-[var(--shape-control)] border border-border bg-secondary/30 p-3">
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                {sealed
                  ? "The webhook token was generated and sealed in the main process. It is never shown, here or anywhere else. You can verify a candidate token or rotate it (the old one stops working)."
                  : "Saving generates and seals a webhook token in the main process. It is never shown."}
              </p>
              {channel && (
                <>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <Field label="Verify a candidate token" htmlFor={`${baseId}-candidate`}>
                        <Input
                          id={`${baseId}-candidate`}
                          type="password"
                          value={candidate}
                          onChange={(event) => {
                            setCandidate(event.target.value);
                            setCandidateResult(null);
                          }}
                          autoComplete="off"
                          spellCheck={false}
                          className="h-8 font-mono text-[length:var(--t-12)]"
                        />
                      </Field>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy !== null || candidate.length === 0}
                      onClick={() => void verifyCandidate()}
                    >
                      Verify
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void rotateToken()}
                    >
                      Rotate
                    </Button>
                  </div>
                  {candidateResult && (
                    <p
                      role="status"
                      className={cn(
                        "text-[length:var(--t-12)]",
                        candidateResult === "match" ? "text-success" : "text-destructive",
                      )}
                    >
                      {candidateResult === "match"
                        ? "That token matches the sealed one."
                        : "That token does not match the sealed one."}
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {editingKind === "whatsapp" && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Phone number ID" htmlFor={`${baseId}-wa-phone`}>
                  <Input
                    id={`${baseId}-wa-phone`}
                    value={waPhoneId}
                    onChange={(event) => setWaPhoneId(event.target.value)}
                    className="h-8 font-mono text-[length:var(--t-12)]"
                  />
                </Field>
                <Field
                  label="Webhook verify token"
                  htmlFor={`${baseId}-wa-verify`}
                  hint="Invent one, then paste the same value into WhatsApp webhook configuration."
                >
                  <Input
                    id={`${baseId}-wa-verify`}
                    value={waVerifyToken}
                    onChange={(event) => setWaVerifyToken(event.target.value)}
                    className="h-8 font-mono text-[length:var(--t-12)]"
                  />
                </Field>
                <Field
                  label={sealed ? "Replace app secret (optional)" : "WhatsApp app secret"}
                  htmlFor={`${baseId}-wa-secret`}
                >
                  <Input
                    id={`${baseId}-wa-secret`}
                    type="password"
                    value={waAppSecret}
                    onChange={(event) => setWaAppSecret(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 font-mono text-[length:var(--t-12)]"
                  />
                </Field>
                <Field
                  label={sealed ? "Replace access token (optional)" : "WhatsApp access token"}
                  htmlFor={`${baseId}-wa-access`}
                >
                  <Input
                    id={`${baseId}-wa-access`}
                    type="password"
                    value={waAccessToken}
                    onChange={(event) => setWaAccessToken(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 font-mono text-[length:var(--t-12)]"
                  />
                </Field>
              </div>
              <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                Both secrets are sealed together. Replacing them requires both fields. WhatsApp needs a
                public HTTPS callback at{" "}
                <span className="font-mono">
                  /inbound/{channel?.id ?? "<channel id>"}
                </span>{" "}
                with the same verify token.
              </p>
            </>
          )}

          {editingKind === "email" && (
            <p className="rounded-[var(--shape-control)] border border-dashed border-border px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              Email has no direct transport in this build. Route it through a gateway that posts to
              a webhook channel instead.
            </p>
          )}
        </section>

        {/* ── how this transport connects, in plain language ───────────── */}
        <section aria-label="Setup steps" className="space-y-1.5">
          <h3 className="text-[length:var(--t-12)] font-medium text-foreground">How it connects</h3>
          <ol className="list-decimal space-y-1 pl-5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {channelSetupSteps(editingKind).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        {/* ── access policy (existing channels only) ───────────────────── */}
        {channel && (
          <ChannelAccessPanel channel={channel} state={state} onReload={onReload} />
        )}

        {/* ── test message (real sends only) ────────────────────────────── */}
        {channel && (channel.kind === "telegram" || channel.kind === "whatsapp") && (
          <ChannelTestPanel channel={channel} />
        )}

        {endpoint && (
          <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">{endpoint}</p>
        )}

        {error && (
          <p role="alert" className="text-[length:var(--t-12)] text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy !== null}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void save()}
            disabled={busy !== null || editingKind === "email"}
          >
            {busy === "save" ? "Saving…" : channel ? "Save changes" : "Add channel"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChannelTestPanel({ channel }: { channel: ChannelRecord }) {
  const baseId = useId();
  const [to, setTo] = useState("");
  const [text, setText] = useState("SelfImpulse test message");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ChannelTestSendResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    const api = bridge();
    if (!api?.sendChannelTest) {
      setError("The desktop bridge is not available here.");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const outcome = await api.sendChannelTest({
        channelId: channel.id,
        text,
        to: to.trim() || undefined,
      });
      setResult(outcome);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The send failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Test message" className="space-y-2">
      <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">Test message</h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
        <Field
          label={channel.kind === "whatsapp" ? "Recipient number" : "Chat id (optional)"}
          htmlFor={`${baseId}-to`}
          hint={
            channel.kind === "telegram"
              ? "Defaults to the first allowed sender."
              : "International format, e.g. 15551234567."
          }
        >
          <Input
            id={`${baseId}-to`}
            value={to}
            onChange={(event) => setTo(event.target.value)}
            inputMode="tel"
            className="h-8 font-mono text-[length:var(--t-12)]"
          />
        </Field>
        <Field label="Message" htmlFor={`${baseId}-text`}>
          <Textarea
            id={`${baseId}-text`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={1}
            className="min-h-8 text-[length:var(--t-12)]"
          />
        </Field>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !text.trim()}
          onClick={() => void send()}
        >
          <Send className="size-3.5" aria-hidden />
          {busy ? "Sending…" : "Send test"}
        </Button>
      </div>
      {result && (
        <p
          role="status"
          className={cn(
            "text-[length:var(--t-12)]",
            result.ok ? "text-success" : "text-destructive",
          )}
        >
          {result.ok
            ? `Sent to ${result.to ?? "the recipient"}.`
            : (result.reason ?? "The message was not sent.")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
