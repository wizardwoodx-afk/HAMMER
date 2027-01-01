"use client";

/* ============================================================================
   SETTINGS · SECRETS — the credential vault
   ----------------------------------------------------------------------------
   The real inventory: every provider, the connector service, and every
   channel, with whether a credential is sealed. Raw values never cross the
   bridge, so nothing is revealed here; provider and connector keys can be set
   or removed through saveSettings (the main process seals them), and channel
   tokens stay with the channel IPC.
   ========================================================================= */

import { useMemo, useState } from "react";
import { KeyRound, Plus, ShieldCheck, Trash2 } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { PublicSettings } from "@shared/types";
import { EmptyState } from "@/components/os/primitives";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ConfirmDialog,
  FieldLabel,
  GhostButton,
  PrimaryButton,
  SettingsSection,
  SettingRow,
  StatusPill,
  TextInput,
} from "./shared";
import { providerNeedsKey } from "./provider-utils";
import { useSettings } from "./use-settings";
import { useSelfImpulse } from "@/lib/stores/os-store";

type KeyTarget =
  | { kind: "provider"; id: string; name: string }
  | { kind: "connector"; id: "connectors"; name: string };

interface CredentialRow {
  key: string;
  service: string;
  detail: string;
  usedFor: string;
  sealed: boolean;
  /** false for a local provider: a missing key is not a problem */
  required: boolean;
  target: KeyTarget | null;
}

export function SecretsTab() {
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const { settings, loading, error, reload, setSettings } = useSettings();
  const [keyTarget, setKeyTarget] = useState<KeyTarget | null>(null);
  const [keyValue, setKeyValue] = useState("");
  const [savingKey, setSavingKey] = useState(false);

  const rows = useMemo<CredentialRow[]>(() => {
    if (!settings) return [];
    const out: CredentialRow[] = settings.providers.map((provider) => ({
      key: `provider:${provider.id}`,
      service: provider.name,
      detail: provider.baseUrl || provider.kind,
      usedFor: "model turns",
      sealed: provider.hasKey,
      required: providerNeedsKey(provider),
      target: { kind: "provider", id: provider.id, name: provider.name },
    }));
    out.push({
      key: "connectors",
      service: "Connectors",
      detail:
        settings.connectors.toolkits.length > 0
          ? settings.connectors.toolkits.join(", ")
          : "no toolkits enabled",
      usedFor: "connector calls",
      sealed: settings.connectors.hasKey,
      required: true,
      target: { kind: "connector", id: "connectors", name: "Connectors" },
    });
    for (const channel of settings.channels) {
      out.push({
        key: `channel:${channel.id}`,
        service: channel.name,
        detail: `${channel.kind} channel`,
        usedFor: "inbound messages",
        sealed: channel.hasToken,
        required: true,
        target: null,
      });
    }
    return out;
  }, [settings]);

  const sealedCount = rows.filter((row) => row.sealed).length;
  const missingRequired = rows.filter((row) => !row.sealed && row.required).length;

  /* ——— write one key through the settings manifest; main seals it ——— */
  const saveKey = async () => {
    const target = keyTarget;
    const value = keyValue.trim();
    const api = window.selfimpulse;
    if (!target) return;
    if (!value) {
      toast.error("Enter a key first", { description: "The field is empty." });
      return;
    }
    if (!api?.getSettings || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Keys are sealed by the desktop app.",
      });
      return;
    }
    setSavingKey(true);
    try {
      let saved: PublicSettings;
      if (target.kind === "provider") {
        const current = await api.getSettings();
        saved = await api.saveSettings({
          providers: current.providers.map((provider) => ({
            id: provider.id,
            name: provider.name,
            kind: provider.kind,
            baseUrl: provider.baseUrl,
            models: provider.models,
            enabled: provider.enabled,
            ...(provider.id === target.id ? { apiKey: value } : {}),
          })),
        });
      } else {
        saved = await api.saveSettings({ connectors: { apiKey: value } });
      }
      setSettings(saved);
      toast.success(`Key saved for ${target.name}`, {
        description: "Sealed in the main process — the renderer only ever sees the fact that it exists.",
      });
      setKeyTarget(null);
      setKeyValue("");
    } catch (err) {
      toast.error(`Could not save the key for ${target.name}`, {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    } finally {
      setSavingKey(false);
    }
  };

  /* ——— revoke one key; the provider record keeps everything else ——— */
  const removeKey = async (target: KeyTarget) => {
    const api = window.selfimpulse;
    if (!api?.getSettings || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Keys are sealed by the desktop app.",
      });
      return;
    }
    try {
      let saved: PublicSettings;
      if (target.kind === "provider") {
        const current = await api.getSettings();
        saved = await api.saveSettings({
          providers: current.providers.map((provider) => ({
            id: provider.id,
            name: provider.name,
            kind: provider.kind,
            baseUrl: provider.baseUrl,
            models: provider.models,
            enabled: provider.enabled,
            ...(provider.id === target.id ? { removeKey: true } : {}),
          })),
        });
      } else {
        saved = await api.saveSettings({ connectors: { removeKey: true } });
      }
      setSettings(saved);
      toast.success(`Key removed for ${target.name}`, {
        description: "Anything routed through it falls back to the remaining providers.",
      });
    } catch (err) {
      toast.error(`Could not remove the key for ${target.name}`, {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3"
        >
          <p className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">
            Could not read settings. {error}
          </p>
          <GhostButton onClick={() => void reload()} className="h-7 px-2 text-[length:var(--t-12)]">
            Retry
          </GhostButton>
        </div>
      )}

      {/* ——— the vault banner, as the section's own truth ——— */}
      <SettingsSection label="Vault">
        <SettingRow
          icon={ShieldCheck}
          title="Secrets live in the main process"
          description="Agents use these keys without ever seeing them in a message. They are encrypted on this computer."
          control={
            <StatusPill tone={missingRequired > 0 ? "warning" : "success"}>
              {sealedCount} sealed
              {missingRequired > 0 ? ` · ${missingRequired} missing` : ""}
            </StatusPill>
          }
        />
      </SettingsSection>

      {/* ——— the ledger ——— */}
      <SettingsSection label="Credentials" hint={`${rows.length} service${rows.length === 1 ? "" : "s"}`}>
        {rows.length === 0 ? (
          <div className="px-4 py-8">
            <EmptyState
              icon={KeyRound}
              title={loading ? "Reading the vault…" : "No credentials configured"}
              description={
                loading
                  ? undefined
                  : "Add a provider or connector first; its key will appear here once it is sealed."
              }
            />
          </div>
        ) : (
          rows.map((row) => {
            const target = row.target;
            return (
              <SettingRow
                key={row.key}
                icon={KeyRound}
                title={<span className="font-mono text-[length:var(--t-12)]">{row.service}</span>}
                description={
                  <>
                    <span className="block truncate" title={row.detail}>
                      {row.detail}
                    </span>
                    <span className="block">Used for {row.usedFor}.</span>
                  </>
                }
                control={
                  <>
                    <StatusPill
                      tone={row.sealed ? "success" : row.required ? "warning" : "neutral"}
                    >
                      {row.sealed ? "Sealed" : row.required ? "Missing" : "Not required"}
                    </StatusPill>
                    {target ? (
                      <>
                        <GhostButton
                          icon={row.sealed ? KeyRound : Plus}
                          onClick={() => {
                            setKeyTarget(target);
                            setKeyValue("");
                          }}
                          className="h-7 px-2 text-[length:var(--t-12)]"
                        >
                          {row.sealed ? "Replace" : row.required ? "Set key" : "Add key"}
                        </GhostButton>
                        {row.sealed && (
                          <ConfirmDialog
                            trigger={
                              <GhostButton
                                icon={Trash2}
                                tone="danger"
                                className="h-7 px-2 text-[length:var(--t-12)]"
                              >
                                Revoke
                              </GhostButton>
                            }
                            title={`Remove the key for ${row.service}?`}
                            description="The sealed value is deleted. Anything routed through this service falls back to the remaining providers, and running sessions keep the key until they end."
                            confirmLabel="Remove key"
                            onConfirm={() => void removeKey(target)}
                          />
                        )}
                      </>
                    ) : (
                      <GhostButton
                        icon={KeyRound}
                        onClick={() => setSettingsTab("connections")}
                        className="h-7 px-2 text-[length:var(--t-12)]"
                      >
                        Manage in Connections
                      </GhostButton>
                    )}
                  </>
                }
              />
            );
          })
        )}
      </SettingsSection>

      <p className="flex items-center justify-center gap-1.5 pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        <KeyRound className="size-3.5" strokeWidth={1.6} aria-hidden />
        {sealedCount} sealed {sealedCount === 1 ? "credential" : "credentials"}
        {missingRequired > 0 ? ` · ${missingRequired} required but missing` : ""} · values never
        leave the main process
      </p>

      {/* ——— set / replace one key ——— */}
      <Dialog
        open={keyTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setKeyTarget(null);
            setKeyValue("");
          }
        }}
      >
        <DialogContent className="max-w-md rounded-xl">
          <DialogHeader>
            <DialogTitle className="text-[length:var(--t-14)]">{keyTarget?.name} key</DialogTitle>
            <DialogDescription className="text-[length:var(--t-13)] leading-relaxed">
              The value is sent to the main process and sealed there. This window never reads it
              back.
            </DialogDescription>
          </DialogHeader>
          <div>
            <FieldLabel htmlFor="secret-value">API key</FieldLabel>
            <TextInput
              id="secret-value"
              type="password"
              autoComplete="off"
              value={keyValue}
              onChange={(e) => setKeyValue(e.target.value)}
              placeholder="sk-…"
              onKeyDown={(e) => e.key === "Enter" && void saveKey()}
            />
          </div>
          <DialogFooter>
            <PrimaryButton onClick={() => void saveKey()} spinning={savingKey} disabled={savingKey}>
              Save key
            </PrimaryButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
