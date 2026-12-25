"use client";

/* ============================================================================
   SETTINGS · MODELS — the declared model catalog
   ----------------------------------------------------------------------------
   Every model id the configured providers declare, grouped by provider. The
   settings manifest stores ids only: no context window, pricing, speed or
   capability metadata is reported by the backend, so none is shown.
   Editable here:
     · Add / rename / remove a model id   → saveSettings({ providers })
     · Make a model the workspace default → saveSettings({ defaultProviderId,
                                                          defaultModel })
   The default can never be removed by accident: pick another one first.
   ========================================================================= */

import { useMemo, useState } from "react";
import { Boxes, Check, Pencil, Plus, Settings2, Trash2 } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { ProviderInput } from "@shared/types";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { KeyValue, StatusBadge } from "@/components/os/primitives";
import { SiBadge, SiEmpty } from "@/components/selfimpulse-ui-adapter";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { DEFAULT_EFFORT, useModelPreferences } from "@/lib/model-preferences";
import { ConfirmDialog, GhostButton, InfoChip, PanelCard, PrimaryButton, TabIntro } from "./shared";
import { ModelDialog } from "./model-dialog";
import { ProviderDialog } from "./provider-dialog";
import { ModelSettingsPanel } from "./model-settings-dialog";
import { OwnModelSection, ReadyCard } from "./ready-card";
import {
  keyStateLabelFor,
  providerStatusWithBuiltIn,
  providerUsableWithBuiltIn,
} from "./provider-utils";
import { useSettings } from "./use-settings";
import { BACKBONE } from "@shared/providerPresets";

type ModelDialogState =
  | { mode: "add"; providerId: string; providerName: string }
  | { mode: "rename"; providerId: string; providerName: string; model: string }
  | null;

/** The settings record as a save input: id kept, key never sent back. */
function toInput(provider: {
  id: string;
  name: string;
  kind: ProviderInput["kind"];
  baseUrl?: string;
  models: string[];
  enabled: boolean;
}, patch: Partial<ProviderInput> = {}): ProviderInput {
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

export function ModelsTab({ models, providers: _providers }: {
  models: OsModel[];
  providers: OsProvider[];
}) {
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);
  const { settings, loading, error, reload, setSettings } = useSettings();
  /* the same per-model store the picker and the settings panel write */
  const prefs = useModelPreferences();
  const favoriteCount = prefs.favorites.length;
  /* the legacy stored middle rung reads as Default, so it is not an override */
  const effortCount = Object.values(prefs.effort).filter(
    (effort) => effort !== DEFAULT_EFFORT,
  ).length;

  const [dialog, setDialog] = useState<ModelDialogState>(null);
  /* The configuration door: adding a MODEL starts with its provider
     (kind, base URL, API key, model ids) — the full dialog, reachable
     right here even when no provider exists yet. */
  const [addProviderOpen, setAddProviderOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const providerRows = useMemo(() => settings?.providers ?? [], [settings]);
  const totalModels = useMemo(
    () => providerRows.reduce((sum, provider) => sum + provider.models.length, 0),
    [providerRows],
  );
  const defaultProviderId = settings?.defaultProviderId ?? "";
  const defaultModel = settings?.defaultModel ?? "";
  const defaultProvider = providerRows.find((provider) => provider.id === defaultProviderId);
  const defaultDeclared = Boolean(
    defaultModel && defaultProvider?.models.includes(defaultModel),
  );
  const defaultReady = defaultProvider
    ? providerUsableWithBuiltIn(defaultProvider, BACKBONE.providerId)
    : false;

  /* ——— one write path for model list edits ——— */
  const saveModels = async (
    providerId: string,
    nextModels: string[],
    extra: { defaultModel?: string } = {},
    busyKey = `models:${providerId}`,
  ): Promise<boolean> => {
    const api = window.selfimpulse;
    if (!api?.getSettings || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "The model catalog is stored by the desktop app.",
      });
      return false;
    }
    setBusy(busyKey);
    try {
      const current = await api.getSettings();
      const saved = await api.saveSettings({
        providers: current.providers.map((provider) =>
          toInput(provider, provider.id === providerId ? { models: nextModels } : {}),
        ),
        ...extra,
      });
      setSettings(saved);
      return true;
    } catch (err) {
      toast.error("Could not save the model list", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const setDefault = async (providerId: string, model: string) => {
    const api = window.selfimpulse;
    if (!api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "The default can only change in the desktop app.",
      });
      return;
    }
    setBusy(`default:${providerId}:${model}`);
    try {
      const saved = await api.saveSettings({ defaultProviderId: providerId, defaultModel: model });
      setSettings(saved);
      toast.success(`${model} is the workspace default`, {
        description: "New sessions open on this model unless a routing rule says otherwise.",
      });
    } catch (err) {
      toast.error("Could not change the default", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    } finally {
      setBusy(null);
    }
  };

  const submitModel = async (value: string): Promise<boolean> => {
    if (!dialog) return false;
    const provider = providerRows.find((row) => row.id === dialog.providerId);
    if (!provider) {
      toast.error("That provider no longer exists", {
        description: "Reload the section and try again.",
      });
      return false;
    }

    if (dialog.mode === "add") {
      if (provider.models.includes(value)) {
        toast.error(`${value} is already declared`, {
          description: `It is already listed under ${provider.name}.`,
        });
        return false;
      }
      const saved = await saveModels(provider.id, [...provider.models, value]);
      if (saved) {
        toast.success(`${value} added`, { description: `Declared under ${provider.name}.` });
      }
      return saved;
    }

    if (value === dialog.model) return true;
    if (provider.models.includes(value)) {
      toast.error(`${value} is already declared`, {
        description: "Model ids must be unique within a provider.",
      });
      return false;
    }
    const isDefault = defaultProviderId === provider.id && defaultModel === dialog.model;
    const saved = await saveModels(
      provider.id,
      provider.models.map((model) => (model === dialog.model ? value : model)),
      isDefault ? { defaultModel: value } : {},
    );
    if (saved) {
      toast.success(`${dialog.model} renamed to ${value}`, {
        description: isDefault ? "The workspace default follows the rename." : undefined,
      });
    }
    return saved;
  };

  const removeModel = async (providerId: string, model: string) => {
    const provider = providerRows.find((row) => row.id === providerId);
    if (!provider) return;
    if (defaultProviderId === providerId && defaultModel === model) {
      toast.error("This model is the workspace default", {
        description: "Make another model the default first, then remove it.",
      });
      return;
    }
    const saved = await saveModels(
      providerId,
      provider.models.filter((row) => row !== model),
      {},
      `remove:${providerId}:${model}`,
    );
    if (saved) {
      toast.success(`${model} removed`, { description: `No longer declared under ${provider.name}.` });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <TabIntro
          title="Models"
          description="The models you can use. The built-in model is already selected; favorites, thinking, effort, visibility and context window are yours to tune per model in the Manage models table. Add your own model service only if you want different models."
        />
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {providerRows.length > 0 && (
            <GhostButton icon={Settings2} onClick={() => setSettingsTab("providers")}>
              Manage providers
            </GhostButton>
          )}
          {defaultReady ? (
            <GhostButton icon={Plus} onClick={() => setAddProviderOpen(true)}>
              Use your own model
            </GhostButton>
          ) : (
            <PrimaryButton icon={Plus} onClick={() => setAddProviderOpen(true)}>
              Add model
            </PrimaryButton>
          )}
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          <span>Could not read settings: {error}</span>
          <GhostButton onClick={() => void reload()} className="h-7 px-2 text-[length:var(--t-12)]">
            Retry
          </GhostButton>
        </div>
      )}

      {settings && defaultReady && defaultProvider && (
        <ReadyCard>
          {defaultProvider.id === BACKBONE.providerId
            ? "The built-in model is selected and works right now."
            : `${defaultProvider.name} is selected and ready.`}{" "}
          Nothing else is needed to start.
        </ReadyCard>
      )}

      {settings && (
        <KeyValue
          columns={3}
          items={[
            { key: "Providers", value: providerRows.length },
            { key: "Model ids", value: totalModels },
            {
              key: "Default route",
              value: defaultModel
                ? `${defaultProvider?.name ?? defaultProviderId} · ${defaultModel}${
                    defaultDeclared ? "" : " (no longer declared)"
                  }`
                : "None set",
            },
          ]}
        />
      )}

      {/* per-model preferences kept on this machine, the same store the
          composer picker reads: counts here, the editable state per row below */}
      {settings && (
        <div className="flex flex-wrap items-center gap-2">
          <SiBadge>
            {favoriteCount} favorite{favoriteCount === 1 ? "" : "s"}
          </SiBadge>
          <SiBadge>
            {effortCount} effort override{effortCount === 1 ? "" : "s"}
          </SiBadge>
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            Editable per model in the table below.
          </span>
        </div>
      )}

      {settings && providerRows.length > 0 && (
        <PanelCard className="p-4 sm:p-5">
          <ModelSettingsPanel
            providers={providerRows}
            catalog={models}
            defaultProviderId={defaultProviderId}
            defaultModel={defaultModel}
            onSaved={setSettings}
          />
        </PanelCard>
      )}

      {loading && !settings ? (
        <SiEmpty
          icon={Boxes}
          title="Reading the model fleet…"
          description="Loading providers."
        />
      ) : !settings ? (
        <SiEmpty
          icon={Boxes}
          title="Could not read models"
          description={error ?? "The settings manifest is unavailable."}
          action={<PrimaryButton onClick={() => void reload()}>Retry</PrimaryButton>}
        />
      ) : providerRows.length === 0 ? (
        <SiEmpty
          icon={Boxes}
          title="No model services yet"
          description="Add the service your models come from to pick a model. One running on this computer works without a key."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <PrimaryButton icon={Plus} onClick={() => setAddProviderOpen(true)}>
                Add model
              </PrimaryButton>
              <GhostButton onClick={() => setSettingsTab("providers")}>Go to Providers</GhostButton>
            </div>
          }
        />
      ) : (
        <OwnModelSection
          id="models-own-model"
          label="Model services"
          hint={`${providerRows.length} service${providerRows.length === 1 ? "" : "s"}`}
          defaultOpen={!defaultReady}
        >
        <div className="space-y-4">
          {providerRows.map((provider) => {
            const status = providerStatusWithBuiltIn(provider, BACKBONE.providerId);
            const keyState = keyStateLabelFor(provider, BACKBONE.providerId);
            return (
              <PanelCard key={provider.id} className="p-0 sm:p-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-3 sm:px-5">
                  <span className="flex size-6 items-center justify-center rounded-full bg-secondary/70 font-mono text-[length:var(--t-11)] font-semibold text-muted-foreground">
                    {(provider.name.trim()[0] ?? "P").toUpperCase()}
                  </span>
                  <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
                    {provider.name}
                  </h3>
                  <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {provider.models.length} declared
                  </span>
                  <StatusBadge
                    status={status}
                    label={
                      provider.id === BACKBONE.providerId && !provider.hasKey
                        ? "Ready"
                        : undefined
                    }
                  />
                  <InfoChip className="capitalize">{provider.kind}</InfoChip>
                  <InfoChip>
                    {keyState === "Built-in"
                      ? "built-in access"
                      : `key: ${keyState.toLowerCase()}`}
                  </InfoChip>
                  <GhostButton
                    icon={Plus}
                    onClick={() =>
                      setDialog({
                        mode: "add",
                        providerId: provider.id,
                        providerName: provider.name,
                      })
                    }
                    className="ml-auto h-7 px-2 text-[length:var(--t-12)]"
                  >
                    Add model
                  </GhostButton>
                </div>

                {provider.models.length === 0 ? (
                  <div className="px-4 py-4">
                    <SiEmpty
                      size="compact"
                      icon={Boxes}
                      title="No model ids declared yet"
                      description="Add one, or sync the provider's catalog from Providers."
                    />
                  </div>
                ) : (
                  <div className="scrollbar-minimal overflow-x-auto">
                    <table className="w-full min-w-[560px] text-left text-[length:var(--t-13)]">
                      <thead>
                        <tr className="text-[length:var(--t-11)] uppercase leading-normal tracking-[0.08em] text-muted-foreground">
                          <th className="px-4 py-2 font-medium sm:px-5">Model id</th>
                          <th className="px-3 py-2 font-medium">Default</th>
                          <th className="py-2 pl-3 pr-4 text-right font-medium sm:pr-5">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {provider.models.map((model) => {
                          const isDefault =
                            defaultProviderId === provider.id && defaultModel === model;
                          const rowBusy =
                            busy === `remove:${provider.id}:${model}` ||
                            busy === `default:${provider.id}:${model}`;
                          return (
                            <tr
                              key={model}
                              className="transition-colors duration-150 hover:bg-accent/40"
                            >
                              <td className="px-4 py-2.5 sm:px-5">
                                <span className="font-mono text-[length:var(--t-12)] text-foreground">
                                  {model}
                                </span>
                              </td>
                              <td className="px-3 py-2.5">
                                {isDefault ? (
                                  <SiBadge tone="accent">default</SiBadge>
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                              </td>
                              <td className="py-2.5 pl-3 pr-4">
                                <div className="flex items-center justify-end gap-1.5">
                                  {!isDefault && (
                                    <GhostButton
                                      icon={Check}
                                      disabled={rowBusy}
                                      onClick={() => void setDefault(provider.id, model)}
                                      className="h-7 px-2 text-[length:var(--t-12)]"
                                    >
                                      Make default
                                    </GhostButton>
                                  )}
                                  <GhostButton
                                    icon={Pencil}
                                    disabled={rowBusy}
                                    onClick={() =>
                                      setDialog({
                                        mode: "rename",
                                        providerId: provider.id,
                                        providerName: provider.name,
                                        model,
                                      })
                                    }
                                    className="h-7 px-2 text-[length:var(--t-12)]"
                                  >
                                    Rename
                                  </GhostButton>
                                  <ConfirmDialog
                                    trigger={
                                      <GhostButton
                                        icon={Trash2}
                                        tone="danger"
                                        disabled={rowBusy}
                                        className="h-7 px-2 text-[length:var(--t-12)]"
                                      >
                                        Remove
                                      </GhostButton>
                                    }
                                    title={`Remove ${model}?`}
                                    description={`The id is deleted from ${provider.name}'s declared list. If anything was routed to it, that route falls back.`}
                                    confirmLabel="Remove model"
                                    onConfirm={() => void removeModel(provider.id, model)}
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </PanelCard>
            );
          })}
        </div>
        </OwnModelSection>
      )}

      {settings && (
        <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
          {totalModels} model id{totalModels === 1 ? "" : "s"} across {providerRows.length}{" "}
          service{providerRows.length === 1 ? "" : "s"} · some details are not available from this
          build, so they are not shown
        </p>
      )}

      <ModelDialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        mode={dialog?.mode ?? "add"}
        providerName={dialog?.providerName ?? ""}
        initialValue={dialog?.mode === "rename" ? dialog.model : ""}
        onSubmit={submitModel}
      />

      <ProviderDialog
        open={addProviderOpen}
        onOpenChange={setAddProviderOpen}
        provider={null}
        onSaved={() => void reload()}
      />
    </div>
  );
}
