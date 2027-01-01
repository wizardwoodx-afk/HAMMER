"use client";

/* ============================================================================
   SETTINGS · PROVIDERS
   ----------------------------------------------------------------------------
   The provider registry: one card per endpoint, read live from the settings
   manifest and written back through saveSettings({ providers }).
     · Add / Edit  → the provider dialog (name, kind, base URL, model ids)
     · Enabled     → persisted per provider; a hosted provider still needs a key
     · Secrets     → the only surface that writes API keys (main seals them)
     · Test        → testProvider() against the live record
     · Sync models → fetchModels() then saveSettings() with the new list
     · Remove      → saveSettings() with the provider omitted (confirmed first)
   A compatible provider pointed at a local server is usable without a key;
   hosted providers are not.
   ========================================================================= */

import { useState } from "react";
import { Boxes, KeyRound, Link2, Pencil, PlugZap, Plus, RefreshCw, Trash2, Zap } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { ProviderInput, ProviderPublic } from "@shared/types";
import type { OsProvider } from "@/lib/types/selfimpulse";
import { EmptyState, StatusBadge } from "@/components/os/primitives";
import { Switch } from "@/components/ui/switch";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { ConfirmDialog, GhostButton, InfoChip, PrimaryButton, TabIntro } from "./shared";
import { ProviderDialog } from "./provider-dialog";
import { OwnModelSection, ReadyCard } from "./ready-card";
import {
  isBuiltInProvider,
  isLocalEndpoint,
  keyStateLabelFor,
  providerNeedsKey,
  providerStatusWithBuiltIn,
  providerUsableWithBuiltIn,
} from "./provider-utils";
import { useSettings } from "./use-settings";
import { BACKBONE } from "@shared/providerPresets";

/** The settings record as a save input: id kept, key never sent back. */
function toInput(provider: ProviderPublic, patch: Partial<ProviderInput> = {}): ProviderInput {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
    models: provider.models,
    enabled: provider.enabled,
    ...patch,
  };
}

function glyphOf(name: string): string {
  return (name.trim()[0] ?? "P").toUpperCase();
}

export function ProvidersTab({ providers: _bootProviders }: { providers: OsProvider[] }) {
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const { settings, loading, error, reload, setSettings } = useSettings();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProviderPublic | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);

  const rows = settings?.providers ?? [];
  const connectedCount = rows.filter(
    (provider) => providerStatusWithBuiltIn(provider, BACKBONE.providerId) === "connected",
  ).length;
  /* the workspace default is the zero-config route: when it exists and can
     serve turns, the page leads with "Ready to go" instead of a setup form */
  const defaultProvider = settings?.defaultProviderId
    ? rows.find((provider) => provider.id === settings.defaultProviderId)
    : undefined;
  const defaultReady = defaultProvider
    ? providerUsableWithBuiltIn(defaultProvider, BACKBONE.providerId)
    : false;
  const defaultIsBuiltIn = defaultProvider
    ? isBuiltInProvider(defaultProvider, BACKBONE.providerId)
    : false;

  const openAdd = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (provider: ProviderPublic) => {
    setEditing(provider);
    setDialogOpen(true);
  };

  /** One write path: read live rows, mutate, save, adopt the response. */
  const persist = async (
    mutate: (providers: ProviderPublic[]) => ProviderInput[],
    busyKey: string,
  ): Promise<boolean> => {
    const api = window.selfimpulse;
    if (!api?.getSettings || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Providers are stored by the desktop app.",
      });
      return false;
    }
    setBusy(busyKey);
    try {
      const current = await api.getSettings();
      const saved = await api.saveSettings({ providers: mutate(current.providers) });
      setSettings(saved);
      return true;
    } catch (err) {
      toast.error("Could not save providers", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = async (provider: ProviderPublic, next: boolean) => {
    if (
      next &&
      providerNeedsKey(provider) &&
      !provider.hasKey &&
      !isBuiltInProvider(provider, BACKBONE.providerId)
    ) {
      toast(`${provider.name} needs a key first`, {
        description: "Add it under Secrets, then switch the service back on.",
      });
      return;
    }
    await persist(
      (providers) =>
        providers.map((row) => toInput(row, row.id === provider.id ? { enabled: next } : {})),
      `toggle:${provider.id}`,
    );
  };

  const remove = async (provider: ProviderPublic) => {
    const saved = await persist(
      (providers) => providers.filter((row) => row.id !== provider.id).map((row) => toInput(row)),
      `remove:${provider.id}`,
    );
    if (saved) {
      toast.success(`${provider.name} removed`, {
        description: "Its models leave the fleet with it.",
      });
    }
  };

  const test = async (provider: ProviderPublic) => {
    const api = window.selfimpulse;
    if (!api?.testProvider) {
      toast.error("Desktop bridge unavailable", {
        description: "The provider probe runs in the desktop app.",
      });
      return;
    }
    setTesting(provider.id);
    try {
      const started = performance.now();
      const result = await api.testProvider(toInput(provider));
      const ms = Math.round(performance.now() - started);
      if (result.ok) {
        toast.success(`${provider.name} responded in ${ms} ms`, { description: result.message });
      } else {
        toast.error(`${provider.name} did not answer`, {
          description: `${result.message} (${ms} ms)`,
        });
      }
    } catch (err) {
      toast.error(`${provider.name} test failed`, {
        description: err instanceof Error ? err.message : "the probe could not run",
      });
    } finally {
      setTesting(null);
    }
  };

  const syncModels = async (provider: ProviderPublic) => {
    const api = window.selfimpulse;
    if (!api?.fetchModels || !api?.getSettings || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Model discovery runs in the desktop app.",
      });
      return;
    }
    setSyncing(provider.id);
    try {
      const fetched = await api.fetchModels(toInput(provider));
      const current = await api.getSettings();
      const saved = await api.saveSettings({
        providers: current.providers.map((row) =>
          toInput(row, row.id === provider.id ? { models: fetched } : {}),
        ),
        /* do not leave the workspace default pointing at a model this sync
           just removed */
        ...(current.defaultProviderId === provider.id &&
        current.defaultModel &&
        fetched.length > 0 &&
        !fetched.includes(current.defaultModel)
          ? { defaultProviderId: provider.id, defaultModel: fetched[0] }
          : {}),
      });
      setSettings(saved);
      toast.success(
        fetched.length > 0
          ? `${fetched.length} models saved for ${provider.name}`
          : `${provider.name} reports no models`,
        {
          description:
            fetched.length > 0
              ? fetched.slice(0, 6).join(" · ") + (fetched.length > 6 ? " …" : "")
              : "The provider answered without a model list.",
        },
      );
    } catch (err) {
      toast.error(`${provider.name} model sync failed`, {
        description: err instanceof Error ? err.message : "the catalog could not be read",
      });
    } finally {
      setSyncing(null);
    }
  };

  return (
    <div className="space-y-5">
      <TabIntro
        title="Providers"
        description="Where your assistant's models come from. The built-in model already works, so there is nothing you have to set up here."
      />

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          <span>Could not read settings: {error}</span>
          <GhostButton onClick={() => void reload()} className="h-7 px-2 text-[length:var(--t-12)]">
            Retry
          </GhostButton>
        </div>
      )}

      {settings && defaultReady && defaultProvider && (
        <ReadyCard
          detail={[defaultProvider.name, settings.defaultModel ?? defaultProvider.models[0]]
            .filter(Boolean)
            .join(" · ")}
        >
          {defaultIsBuiltIn
            ? "The built-in model works right now. You can start a conversation without setting anything up."
            : `${defaultProvider.name} is selected and ready. You can start a conversation right now.`}
        </ReadyCard>
      )}

      <OwnModelSection
        id="providers-own-model"
        label="Use your own model"
        hint={
          rows.length > 0
            ? `${rows.length} service${rows.length === 1 ? "" : "s"}`
            : "Optional"
        }
        defaultOpen={!defaultReady}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              {defaultReady
                ? "Only needed if you want a different model."
                : "Add the model service you want to use."}
            </p>
            <div className="flex shrink-0 items-center gap-3">
              <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {loading && !settings
                  ? "reading settings…"
                  : `${connectedCount} of ${rows.length} connected`}
              </span>
              {(!settings || rows.length > 0) && (
                <PrimaryButton icon={Plus} onClick={openAdd}>
                  Add provider
                </PrimaryButton>
              )}
            </div>
          </div>

          {loading && !settings ? (
            <EmptyState
              icon={PlugZap}
              title="Reading providers…"
              description="Loading settings."
            />
          ) : !settings ? (
            <EmptyState
              icon={PlugZap}
              title="Could not read providers"
              description={error ?? "The settings manifest is unavailable."}
              action={<PrimaryButton onClick={() => void reload()}>Retry</PrimaryButton>}
            />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={PlugZap}
              title={defaultReady ? "No extra model services" : "No model services yet"}
              description={
                defaultReady
                  ? "The built-in model already works. Add a service here only if you want different models."
                  : "Add the service your models come from. One running on this computer works without a key."
              }
              action={
                <PrimaryButton icon={Plus} onClick={openAdd}>
                  Add provider
                </PrimaryButton>
              }
            />
          ) : (
            <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70">
              {rows.map((provider) => {
                const status = providerStatusWithBuiltIn(provider, BACKBONE.providerId);
                const keyState = keyStateLabelFor(provider, BACKBONE.providerId);
                const builtIn = isBuiltInProvider(provider, BACKBONE.providerId);
                const local = isLocalEndpoint(provider.baseUrl);
                const keyOk =
                  keyState === "Sealed" || keyState === "Not required" || keyState === "Built-in";
                const isBusy =
                  busy === `toggle:${provider.id}` || busy === `remove:${provider.id}`;
                return (
                  <section
                    key={provider.id}
                    className="flex flex-col gap-3 px-4 py-4 transition-colors duration-200 hover:bg-accent/20 sm:px-5"
                  >
                    {/* identity + the enabled switch */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60 font-mono text-[length:var(--t-12)] font-semibold text-foreground/75">
                          {glyphOf(provider.name)}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <p className="truncate text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
                              {provider.name}
                            </p>
                            <StatusBadge
                              status={status}
                              label={builtIn && !provider.hasKey ? "Ready" : undefined}
                            />
                            <InfoChip className="capitalize">{provider.kind}</InfoChip>
                            {local && <InfoChip>on this computer</InfoChip>}
                          </div>
                          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--t-12)] text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              <Boxes className="size-3" strokeWidth={1.8} aria-hidden />
                              <span className="tabular-nums">
                                {provider.models.length} models
                              </span>
                            </span>
                            <span className="inline-flex min-w-0 items-center gap-1">
                              <Link2 className="size-3 shrink-0" strokeWidth={1.8} aria-hidden />
                              <span
                                className="max-w-[260px] truncate"
                                title={provider.baseUrl || undefined}
                              >
                                {provider.baseUrl || "Provider default"}
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <KeyRound
                                className={
                                  keyOk ? "size-3 text-success" : "size-3 text-muted-foreground/80"
                                }
                                strokeWidth={1.8}
                                aria-hidden
                              />
                              {keyState === "Built-in"
                                ? "Built-in access"
                                : keyState === "Sealed"
                                  ? "Key sealed"
                                  : keyState === "Not required"
                                    ? "No key required"
                                    : "No key on file"}
                            </span>
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-[length:var(--t-11)] text-muted-foreground">
                          Enabled
                        </span>
                        <Switch
                          aria-label={`Enable ${provider.name}`}
                          checked={provider.enabled}
                          disabled={isBusy}
                          onCheckedChange={(next) => void toggleEnabled(provider, next)}
                        />
                      </div>
                    </div>

                    {/* actions */}
                    <div className="flex flex-wrap items-center gap-2">
                      <GhostButton icon={Pencil} onClick={() => openEdit(provider)}>
                        Edit
                      </GhostButton>
                      <GhostButton icon={KeyRound} onClick={() => setSettingsTab("secrets")}>
                        Secrets
                      </GhostButton>
                      <GhostButton
                        icon={Zap}
                        spinning={testing === provider.id}
                        disabled={testing === provider.id}
                        onClick={() => void test(provider)}
                      >
                        {testing === provider.id ? "Testing…" : "Test"}
                      </GhostButton>
                      <GhostButton
                        icon={RefreshCw}
                        spinning={syncing === provider.id}
                        disabled={syncing === provider.id}
                        onClick={() => void syncModels(provider)}
                      >
                        {syncing === provider.id ? "Syncing…" : "Sync models"}
                      </GhostButton>
                      <ConfirmDialog
                        trigger={
                          <GhostButton icon={Trash2} tone="danger" disabled={isBusy}>
                            Remove
                          </GhostButton>
                        }
                        title={`Remove ${provider.name}?`}
                        description="The provider and its model ids are deleted from settings. Its sealed key is deleted with it, and anything routed through it falls back to the remaining providers."
                        confirmLabel="Remove provider"
                        onConfirm={() => void remove(provider)}
                      />
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          <p className="flex items-center justify-center gap-1.5 pt-1 text-center text-[length:var(--t-11)] text-muted-foreground">
            <KeyRound className="size-3.5" strokeWidth={1.6} aria-hidden />
            Saved on this computer. Keys are stored securely and never shown again.
          </p>
        </div>
      </OwnModelSection>

      <ProviderDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        provider={editing}
        onSaved={setSettings}
      />
    </div>
  );
}
