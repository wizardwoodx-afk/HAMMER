"use client";

/* ============================================================================
   SETTINGS · PROVIDER DIALOG
   ----------------------------------------------------------------------------
   One dialog for both adding and editing a provider. It writes the whole
   provider array back through saveSettings (the backend replaces the list, so
   every existing record keeps its id and therefore its sealed key).
   The raw API key is never part of this form: keys live in Secrets, and the
   dialog only links there.
   ========================================================================= */

import { useEffect, useMemo, useState } from "react";
import { ChevronRight, KeyRound, RefreshCw, Search } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type {
  ProviderInput,
  ProviderKind,
  ProviderPublic,
  PublicSettings,
  SettingsPatch,
} from "@shared/types";
import {
  BACKBONE,
  PRESET_CATEGORY_LABELS,
  PROVIDER_PRESETS,
  type ProviderPresetCategory,
} from "@shared/providerPresets";
import {
  CATALOG,
  CATALOG_META,
  catalogProvider,
  providerBaseUrl,
  providerKind,
  providerModelIds,
  searchProviders,
} from "@selfimpulse/llm-catalog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { FieldLabel, GhostButton, PrimaryButton, TextInput } from "./shared";
import {
  formatModelIds,
  isLocalEndpoint,
  keyStateLabel,
  parseModelIds,
  providerNeedsKey,
} from "./provider-utils";

const PRESET_ORDER: ProviderPresetCategory[] = ["frontier", "fast", "aggregator", "local"];

const KINDS: { value: ProviderKind; label: string }[] = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "compatible", label: "OpenAI-compatible" },
];

export function ProviderDialog({
  open,
  onOpenChange,
  provider,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = adding a new provider */
  provider: ProviderPublic | null;
  onSaved: (settings: PublicSettings) => void;
}) {
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProviderKind>("compatible");
  const [baseUrl, setBaseUrl] = useState("");
  const [modelsText, setModelsText] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [presetId, setPresetId] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);

  /* every open starts from the record being edited (or a clean draft) */
  useEffect(() => {
    if (!open) return;
    setName(provider?.name ?? "");
    setKind(provider?.kind ?? "compatible");
    setBaseUrl(provider?.baseUrl ?? "");
    setModelsText(provider ? formatModelIds(provider.models) : "");
    setEnabled(provider?.enabled ?? true);
    setPresetId("");
    setCatalogQuery("");
    setAdvancedOpen(false);
    setSaving(false);
    setFetching(false);
  }, [open, provider]);

  const catalogMatches = useMemo(
    () => (open && !provider && catalogQuery.trim() ? searchProviders(catalogQuery, 8) : []),
    [open, provider, catalogQuery],
  );

  /* one click on a models.dev connector fills the whole form from real data:
     display name, API shape, base URL, and the provider's model ids */
  const applyCatalog = (id: string) => {
    const entry = catalogProvider(id);
    if (!entry) return;
    setName(entry.name);
    setKind(providerKind(id));
    setBaseUrl(providerBaseUrl(id) ?? "");
    setModelsText(formatModelIds(providerModelIds(id)));
    setPresetId("");
    setCatalogQuery("");
  };

  const presetGroups = useMemo(
    () =>
      PRESET_ORDER.map((category) => ({
        category,
        presets: PROVIDER_PRESETS.filter((preset) => preset.category === category),
      })).filter((group) => group.presets.length > 0),
    [],
  );

  const applyPreset = (nextPresetId: string) => {
    setPresetId(nextPresetId);
    const preset = PROVIDER_PRESETS.find((row) => row.id === nextPresetId);
    if (!preset) return;
    setName(preset.name);
    setKind(preset.kind);
    setBaseUrl(preset.baseUrl ?? "");
    setModelsText(formatModelIds(preset.models));
  };

  const trimmedName = name.trim();
  const trimmedUrl = baseUrl.trim();
  const keyless = !providerNeedsKey({ kind, baseUrl: trimmedUrl });
  const canFetch = provider ? provider.hasKey || keyless : keyless;

  const save = async () => {
    if (!trimmedName) {
      toast.error("Name the provider first", {
        description: "The name is what Providers and Models list.",
      });
      return;
    }
    if (kind === "compatible" && !trimmedUrl) {
      toast.error("This service needs an address", {
        description: "Pick a service above, or open Advanced and enter its web address.",
      });
      return;
    }
    if (trimmedUrl) {
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("scheme");
      } catch {
        toast.error("That address doesn't look right", {
          description: "Use a full address starting with http:// or https://.",
        });
        return;
      }
    }
    const api = window.selfimpulse;
    if (!api?.getSettings || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Providers are stored by the desktop app.",
      });
      return;
    }

    setSaving(true);
    try {
      /* read the live manifest first: the provider list is replaced wholesale,
         and every untouched row must keep its id so its sealed key survives */
      const current = await api.getSettings();
      const models = parseModelIds(modelsText);
      const duplicate = current.providers.find(
        (row) => row.id !== provider?.id && row.name.toLowerCase() === trimmedName.toLowerCase(),
      );
      if (duplicate) {
        toast.error(`${duplicate.name} already exists`, {
          description: "Edit the existing provider instead of adding a second one.",
        });
        return;
      }

      const rows: ProviderInput[] = current.providers.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
        models: row.models,
        enabled: row.enabled,
      }));
      const edited: ProviderInput = {
        ...(provider ? { id: provider.id } : {}),
        name: trimmedName,
        kind,
        ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
        models,
        enabled,
      };
      const index = provider ? rows.findIndex((row) => row.id === provider.id) : -1;
      if (index >= 0) rows[index] = edited;
      else rows.push(edited);

      const patch: SettingsPatch = { providers: rows };

      /* If this edit removed the model the workspace defaults to, move the
         default to the first declared model instead of leaving a dead route. */
      if (
        provider &&
        current.defaultProviderId === provider.id &&
        current.defaultModel &&
        !models.includes(current.defaultModel)
      ) {
        const fallback = rows
          .filter((row) => row.id)
          .flatMap((row) => row.models.map((model) => ({ providerId: row.id as string, model })))
          .find((candidate) => candidate.providerId !== provider.id || candidate.model !== current.defaultModel);
        if (fallback) {
          patch.defaultProviderId = fallback.providerId;
          patch.defaultModel = fallback.model;
        }
      }

      const saved = await api.saveSettings(patch);
      onSaved(saved);
      onOpenChange(false);
      toast.success(provider ? `${trimmedName} updated` : `${trimmedName} added`, {
        description: provider
          ? "Saved on this computer."
          : "Saved on this computer. If the service needs a key, you can add it later under Secrets.",
      });
    } catch (err) {
      toast.error("Could not save the provider", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    } finally {
      setSaving(false);
    }
  };

  const fetchModels = async () => {
    const api = window.selfimpulse;
    if (!api?.fetchModels) {
      toast.error("Desktop bridge unavailable", {
        description: "Model discovery runs in the desktop app.",
      });
      return;
    }
    setFetching(true);
    try {
      const fetched = await api.fetchModels({
        ...(provider ? { id: provider.id } : {}),
        name: trimmedName || "Provider",
        kind,
        ...(trimmedUrl ? { baseUrl: trimmedUrl } : {}),
        models: parseModelIds(modelsText),
        enabled,
      });
      if (fetched.length === 0) {
        toast(`${trimmedName || "The service"} reports no models`, {
          description: "It answered without a model list.",
        });
      } else {
        setModelsText(formatModelIds(fetched));
        toast.success(`${fetched.length} models read`, {
          description: "Review the list, then save.",
        });
      }
    } catch (err) {
      toast.error("Could not fetch models", {
        description: err instanceof Error ? err.message : "the catalog could not be read",
      });
    } finally {
      setFetching(false);
    }
  };

  /* the shipped provider's access is built in: a missing key is not a problem */
  const builtInKeyless = provider?.id === BACKBONE.providerId && !provider.hasKey;
  const keyState: "Built-in" | "Sealed" | "Missing" | "Not required" | null = provider
    ? builtInKeyless
      ? "Built-in"
      : keyStateLabel({ kind, baseUrl: trimmedUrl, hasKey: provider.hasKey })
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-[length:var(--t-15)]">
            {provider ? `Edit ${provider.name}` : "Use your own model"}
          </DialogTitle>
          <DialogDescription className="text-[length:var(--t-13)] leading-relaxed">
            {provider
              ? "Change how this model service is reached. The built-in model keeps working either way."
              : "Already have a model service? Add it here. If you would rather not, close this and keep using the built-in model."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {!provider && (
            <div className="space-y-4">
              <div>
                <FieldLabel
                  htmlFor="provider-catalog-search"
                  hint={`${CATALOG_META.provider_count} available`}
                >
                  Pick a service
                </FieldLabel>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                    strokeWidth={1.8}
                    aria-hidden
                  />
                  <TextInput
                    id="provider-catalog-search"
                    value={catalogQuery}
                    onChange={(e) => setCatalogQuery(e.target.value)}
                    placeholder="Search services or models…"
                    autoComplete="off"
                    className="pl-8"
                  />
                </div>
                {catalogMatches.length > 0 && (
                  <ul
                    aria-label="Matching services"
                    className="mt-1.5 max-h-56 overflow-y-auto rounded-lg border border-border bg-secondary/30 p-1"
                  >
                    {catalogMatches.map((id) => {
                      const entry = CATALOG[id];
                      const modelCount = Object.keys(entry.models).length;
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            onClick={() => applyCatalog(id)}
                            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                          >
                            <span
                              aria-hidden
                              className="flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-chip)] border border-border/60 bg-secondary/60 text-[length:var(--t-11)] font-semibold text-muted-foreground"
                            >
                              {(entry.name.trim()[0] ?? "P").toUpperCase()}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[length:var(--t-12)] font-medium text-foreground">
                                {entry.name}
                              </span>
                            </span>
                            <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                              {modelCount} models
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {catalogQuery.trim() && catalogMatches.length === 0 && (
                  <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
                    No service matches “{catalogQuery.trim()}”. You can fill in the details
                    yourself below.
                  </p>
                )}
              </div>

              <div>
                <FieldLabel hint="fills the fields below">Or start from a common setup</FieldLabel>
                <Select value={presetId || undefined} onValueChange={applyPreset}>
                  <SelectTrigger
                    aria-label="Start from a common setup"
                    className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)]"
                  >
                    <SelectValue placeholder="Choose one, or fill it in yourself" />
                  </SelectTrigger>
                  <SelectContent>
                    {presetGroups.map((group) => (
                      <SelectGroup key={group.category}>
                        <SelectLabel className="text-[length:var(--t-11)] ">
                          {PRESET_CATEGORY_LABELS[group.category]}
                        </SelectLabel>
                        {group.presets.map((preset) => (
                          <SelectItem
                            key={preset.id}
                            value={preset.id}
                            className="text-[length:var(--t-13)]"
                          >
                            {preset.name}
                            <span className="text-muted-foreground"> · {preset.note}</span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <div>
            <FieldLabel htmlFor="provider-name">Name</FieldLabel>
            <TextInput
              id="provider-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="My model service"
              autoComplete="off"
            />
          </div>

          <div className="flex h-9 items-center justify-between rounded-lg border border-border bg-secondary/50 px-3.5">
            <span className="text-[length:var(--t-13)] text-foreground">Enabled</span>
            <Switch
              aria-label="Enable this provider"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>

          <div className="rounded-xl border border-border/70">
            <button
              type="button"
              aria-expanded={advancedOpen}
              aria-controls="provider-advanced"
              onClick={() => setAdvancedOpen((current) => !current)}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left transition-colors duration-150 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
            >
              <ChevronRight
                className={`size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none${advancedOpen ? " rotate-90" : ""}`}
                strokeWidth={1.8}
                aria-hidden
              />
              <span className="min-w-0 flex-1 text-[length:var(--t-12)] font-medium text-foreground">
                Advanced
              </span>
              <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                Web address and connection type
              </span>
            </button>
            <div
              id="provider-advanced"
              hidden={!advancedOpen}
              className="space-y-4 border-t border-border/60 px-3 py-3"
            >
              <div>
                <FieldLabel>API shape</FieldLabel>
                <Select value={kind} onValueChange={(value) => setKind(value as ProviderKind)}>
                  <SelectTrigger
                    aria-label="API shape"
                    className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {KINDS.map((row) => (
                      <SelectItem key={row.value} value={row.value} className="text-[length:var(--t-13)]">
                        {row.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <FieldLabel htmlFor="provider-base-url" hint="optional for some services">
                  Web address
                </FieldLabel>
                <TextInput
                  id="provider-base-url"
                  mono
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="mt-1.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {isLocalEndpoint(trimmedUrl)
                    ? "This service runs on your computer, so it needs no key."
                    : "Only needed when the service is reached over the web. A key, if the service asks for one, is added under Secrets."}
                </p>
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-end justify-between gap-2">
              <FieldLabel htmlFor="provider-models" className="mb-0">
                Models it offers
              </FieldLabel>
              {canFetch && (
                <GhostButton
                  icon={RefreshCw}
                  spinning={fetching}
                  disabled={fetching}
                  onClick={() => void fetchModels()}
                  className="mb-1.5 h-7 px-2 text-[length:var(--t-12)]"
                >
                  {fetching ? "Reading…" : "Find its models"}
                </GhostButton>
              )}
            </div>
            <Textarea
              id="provider-models"
              value={modelsText}
              onChange={(e) => setModelsText(e.target.value)}
              placeholder={"your-model-id\nyour-second-model-id"}
              rows={4}
              spellCheck={false}
              className="mt-1.5 rounded-xl border-border bg-secondary/50 font-mono text-[length:var(--t-12)] focus-visible:border-ring/40 focus-visible:ring-0"
            />
            <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
              One per line. Leave empty to add them later under Models.
            </p>
          </div>

          {provider ? (
            <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-secondary/30 p-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[length:var(--t-12)] font-medium text-foreground">
                  <KeyRound className="size-3.5" strokeWidth={1.8} aria-hidden />
                  Access key · {keyState}
                </p>
                <p className="mt-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {keyState === "Sealed"
                    ? "A key is like a password for the model service. This one is stored securely on this computer and never shown again."
                    : keyState === "Not required"
                      ? "A key is like a password for the model service. This service is on your computer, so it does not need one."
                      : keyState === "Built-in"
                        ? "A key is like a password for the model service. The built-in model is ready to use as it is."
                        : "A key is like a password for the model service. You can add one under Secrets whenever you are ready."}
                </p>
              </div>
              <GhostButton
                icon={KeyRound}
                onClick={() => {
                  onOpenChange(false);
                  setSettingsTab("secrets");
                }}
                className="shrink-0"
              >
                Manage keys
              </GhostButton>
            </div>
          ) : (
            <p className="rounded-xl border border-border bg-secondary/30 p-3 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              A key is like a password for the model service. You do not need one to finish: if
              the service asks for it later, add it under Secrets.
            </p>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <GhostButton onClick={() => onOpenChange(false)} disabled={saving}>
            Set up later
          </GhostButton>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <GhostButton onClick={() => onOpenChange(false)} disabled={saving}>
              Cancel
            </GhostButton>
            <PrimaryButton onClick={() => void save()} spinning={saving} disabled={saving}>
              {provider ? "Save changes" : "Add service"}
            </PrimaryButton>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
