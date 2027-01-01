"use client";

/* ============================================================================
   KIT · SETTINGS — layout, selectors and configuration forms (round 28).
   The section/row primitives stay canonical in modules/settings/shared
   (re-exported here); everything else is a controlled form block you can
   drop into any settings surface. ThemeSelector is wired to the real
   theme store; the rest take plain props.
   ============================================================================ */

import * as React from "react";
import {Check, Eye, EyeOff, Globe, KeyRound, Loader2, Monitor, Moon, Server, Sun} from "@/components/ui/icons";

import { cn } from "@/lib/utils";
import { THEMES } from "@/lib/themes";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { NumberInput, SegmentedControl } from "./forms";
import { NavigationItem, type NavEntry } from "./navigation";

export {
  SettingsSection,
  SettingRow,
  ToggleRow,
  GhostButton,
  PrimaryButton,
  StatusPill,
} from "../modules/settings/shared";

/* ————————————————————————————— layout ———————————————————————————————— */

/** Two-column settings shell: section nav rail + scrolling content. */
export function SettingsLayout({
  nav,
  children,
  navLabel = "Settings sections",
  className,
}: {
  nav: React.ReactNode;
  children: React.ReactNode;
  navLabel?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-0 flex-1", className)}>
      <nav aria-label={navLabel} className="hidden w-52 shrink-0 border-r p-2 md:block">
        <ScrollArea className="h-full">{nav}</ScrollArea>
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-5 py-6">{children}</div>
      </div>
    </div>
  );
}

/** Section list for the settings rail. */
export function SettingsNavigation({
  sections,
  activeId,
  onSelect,
}: {
  sections: NavEntry[];
  activeId?: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="grid gap-0.5 p-1">
      {sections.map((s) => (
        <NavigationItem key={s.id} entry={s} active={s.id === activeId} onSelect={onSelect} />
      ))}
    </div>
  );
}

/* ————————————————————————— themes & appearance ———————————————————————— */

/** Live theme picker wired to the app theme store (miniature previews). */
export function ThemeSelector({ className }: { className?: string }) {
  const theme = useSelfImpulse((s) => s.theme);
  const setTheme = useSelfImpulse((s) => s.setTheme);
  return (
    <div role="radiogroup" aria-label="Theme" className={cn("grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4", className)}>
      {THEMES.map((t) => {
        const active = theme === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setTheme(t.id)}
            className={cn(
              "group relative overflow-hidden rounded-2xl border p-2 text-left transition-[border-color,background-color,transform] duration-200 outline-none focus-visible:ring-ring/30 focus-visible:ring-[3px] active:scale-[0.97]",
              active
                ? "border-ring/50 bg-ring/10 ring-2 ring-ring/30"
                : "border-border bg-secondary/30 hover:border-foreground/20 hover:bg-accent/60",
            )}
          >
            {active && (
              <span aria-hidden className="bg-ring text-background absolute right-2 top-2 z-10 flex size-5 items-center justify-center rounded-full shadow-sm">
                <Check className="size-3" strokeWidth={2.6} />
              </span>
            )}
            <span
              aria-hidden
              className="relative flex h-[52px] items-center gap-1.5 overflow-hidden rounded-xl p-2"
              style={{ background: t.swatches.bg }}
            >
              <span className="h-full w-2.5 shrink-0 rounded-md" style={{ background: t.swatches.surface }} />
              <span className="flex h-full min-w-0 flex-1 flex-col justify-center gap-1.5">
                <span className="flex flex-col gap-1">
                  <span className="h-1 w-4/5 rounded-full" style={{ background: t.swatches.fg, opacity: 0.75 }} />
                  <span className="h-1 w-3/5 rounded-full" style={{ background: t.swatches.fg, opacity: 0.4 }} />
                </span>
                <span className="h-2.5 w-9/12 rounded-[var(--shape-control)]" style={{ background: t.swatches.surface }} />
              </span>
              <span className="ml-auto size-2.5 shrink-0 rounded-full transition-transform duration-300 group-hover:scale-125" style={{ background: t.swatches.accent }} />
            </span>
            <span className="mt-2 flex items-center justify-between gap-1 px-0.5 pb-0.5">
              <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">{t.name}</span>
              <span className="bg-secondary text-muted-foreground shrink-0 rounded-full px-1.5 py-px text-[length:var(--t-11)]">
                {t.light ? "Light" : "Dark"}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export type AppearanceMode = "light" | "dark" | "system";

/** Generic appearance block: mode segmented control + reduce-motion toggle. */
export function AppearanceSelector({
  mode,
  onModeChange,
  reduceMotion,
  onReduceMotionChange,
  className,
}: {
  mode: AppearanceMode;
  onModeChange: (mode: AppearanceMode) => void;
  reduceMotion: boolean;
  onReduceMotionChange: (reduced: boolean) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-3", className)}>
      <SegmentedControl
        ariaLabel="Colour mode"
        value={mode}
        onChange={onModeChange}
        options={[
          { value: "light", label: (<><Sun className="size-3.5" aria-hidden /> Light</>) },
          { value: "dark", label: (<><Moon className="size-3.5" aria-hidden /> Dark</>) },
          { value: "system", label: (<><Monitor className="size-3.5" aria-hidden /> System</>) },
        ]}
      />
      <label className="flex cursor-pointer items-center justify-between gap-3">
        <span>
          <span className="block text-sm font-medium">Reduce motion</span>
          <span className="text-muted-foreground block text-[length:var(--t-12)]">Calm animations across the app.</span>
        </span>
        <Switch checked={reduceMotion} onCheckedChange={onReduceMotionChange} aria-label="Reduce motion" />
      </label>
    </div>
  );
}

/** Language choice with native names. */
export function LanguageSelector({
  languages,
  value,
  onChange,
  className,
}: {
  languages: Array<{ code: string; label: string; native?: string }>;
  value: string;
  onChange: (code: string) => void;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={cn("w-56", className)} aria-label="Language">
        <Globe className="text-muted-foreground size-4" aria-hidden />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {languages.map((l) => (
          <SelectItem key={l.code} value={l.code}>
            {l.native ?? l.label}
            {l.native && l.native !== l.label ? <span className="text-muted-foreground"> · {l.label}</span> : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ————————————————————————— shortcut editor ———————————————————————————— */

function formatCombo(e: React.KeyboardEvent): string | null {
  const key = e.key;
  if (["Control", "Shift", "Alt", "Meta", "Dead"].includes(key)) return null;
  const parts: string[] = [];
  if (e.metaKey) parts.push("⌘");
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(key.length === 1 ? key.toUpperCase() : key);
  return parts.join("+");
}

/** Click, press a chord, done. Esc cancels; Backspace clears. */
export function ShortcutEditor({
  value,
  onChange,
  label = "Shortcut",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  className?: string;
}) {
  const [capturing, setCapturing] = React.useState(false);
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <button
        type="button"
        aria-label={`${label}: ${value || "none"}. Activate to rebind`}
        aria-pressed={capturing}
        onClick={() => setCapturing(true)}
        onBlur={() => setCapturing(false)}
        onKeyDown={(e) => {
          if (!capturing) return;
          e.preventDefault();
          setCapturing(false);
          if (e.key === "Backspace" || e.key === "Delete") return onChange("");
          if (e.key === "Escape") return;
          const combo = formatCombo(e);
          if (combo) onChange(combo);
        }}
        className={cn(
          "min-w-32 rounded-[var(--shape-control)] border px-3 py-1.5 font-mono text-sm shadow-xs transition-[border-color,box-shadow] outline-none focus-visible:ring-[3px]",
          capturing
            ? "border-ring ring-ring/50 bg-background ring-[3px]"
            : "border-input bg-secondary/40 hover:border-foreground/25 focus-visible:border-ring focus-visible:ring-ring/50",
        )}
      >
        {capturing ? <span className="text-muted-foreground animate-pulse">press keys…</span> : value || <span className="text-muted-foreground">Not set</span>}
      </button>
      {value && !capturing && (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>
          Clear
        </Button>
      )}
    </div>
  );
}

/* ————————————————————————— API & provider config ———————————————————————— */

/** API-key field: masked input, reveal, and a test-connection action. */
export function ApiKeyField({
  value,
  onChange,
  onTest,
  testing,
  testResult,
  placeholder = "sk-…",
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onTest?: () => void;
  testing?: boolean;
  testResult?: { ok: boolean; message: string } | null;
  placeholder?: string;
  className?: string;
}) {
  const [shown, setShown] = React.useState(false);
  return (
    <div className={cn("grid gap-1.5", className)}>
      <div className="flex items-center gap-2">
        <KeyRound className="text-muted-foreground size-4 shrink-0" aria-hidden />
        <Input
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-label="API key"
          autoComplete="off"
          className="font-mono"
        />
        <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label={shown ? "Hide API key" : "Show API key"} aria-pressed={shown} onClick={() => setShown((s) => !s)}>
          {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </Button>
        {onTest && (
          <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={testing || !value.trim()} onClick={onTest}>
            {testing ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            Test
          </Button>
        )}
      </div>
      {testResult && (
        <p role="status" className={cn("text-[length:var(--t-12)]", testResult.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive")}>
          {testResult.message}
        </p>
      )}
    </div>
  );
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
}

/** One LLM provider endpoint form. */
export function ProviderConfiguration({
  value,
  onChange,
  onTest,
  testing,
  testResult,
  className,
}: {
  value: ProviderConfig;
  onChange: (value: ProviderConfig) => void;
  onTest?: () => void;
  testing?: boolean;
  testResult?: { ok: boolean; message: string } | null;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-3 rounded-[var(--shape-card)] border bg-card p-4", className)}>
      <div className="flex items-center gap-2">
        <Server className="text-muted-foreground size-4" aria-hidden />
        <Input value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} placeholder="Provider name" aria-label="Provider name" className="flex-1 font-medium" />
        <Switch checked={value.enabled} onCheckedChange={(v) => onChange({ ...value, enabled: v })} aria-label={`${value.name || "Provider"} enabled`} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`provider-url-${value.id}`}>Base URL</Label>
        <Input id={`provider-url-${value.id}`} value={value.baseUrl} onChange={(e) => onChange({ ...value, baseUrl: e.target.value })} placeholder="https://api.example.com/v1" className="font-mono" />
      </div>
      <ApiKeyField value={value.apiKey} onChange={(v) => onChange({ ...value, apiKey: v })} onTest={onTest} testing={testing} testResult={testResult} />
    </div>
  );
}

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args?: string;
  enabled: boolean;
  status?: "connected" | "disconnected" | "error";
}

/** One MCP server row (command-launched tool server). */
export function McpServerConfiguration({
  server,
  onChange,
  className,
}: {
  server: McpServerConfig;
  onChange: (server: McpServerConfig) => void;
  className?: string;
}) {
  const dot = server.status === "connected" ? "bg-emerald-500" : server.status === "error" ? "bg-destructive" : "bg-muted-foreground/50";
  return (
    <div className={cn("grid gap-2.5 rounded-[var(--shape-card)] border bg-card p-3.5", className)}>
      <div className="flex items-center gap-2.5">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
        <Input value={server.name} onChange={(e) => onChange({ ...server, name: e.target.value })} aria-label="Server name" placeholder="Server name" className="flex-1 font-medium" />
        {server.status && <Badge variant="secondary" className="capitalize">{server.status}</Badge>}
        <Switch checked={server.enabled} onCheckedChange={(v) => onChange({ ...server, enabled: v })} aria-label={`${server.name || "Server"} enabled`} />
      </div>
      <div className="grid grid-cols-[1fr_1fr] gap-2">
        <Input value={server.command} onChange={(e) => onChange({ ...server, command: e.target.value })} aria-label="Launch command" placeholder="npx -y server" className="font-mono" />
        <Input value={server.args ?? ""} onChange={(e) => onChange({ ...server, args: e.target.value })} aria-label="Arguments" placeholder="--stdio" className="font-mono" />
      </div>
    </div>
  );
}

export interface ConnectorConfig {
  id: string;
  name: string;
  description?: string;
  connected: boolean;
  account?: string;
}

/** Integration connector row with connect/disconnect. */
export function ConnectorConfiguration({
  connector,
  onToggle,
  className,
}: {
  connector: ConnectorConfig;
  onToggle?: (connected: boolean) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-3 rounded-[var(--shape-card)] border bg-card px-3.5 py-3", className)}>
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-[var(--shape-control)] bg-muted font-semibold">
        {connector.name.slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{connector.name}</span>
        <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">
          {connector.connected ? connector.account ?? "Connected" : connector.description ?? "Not connected"}
        </span>
      </span>
      <Badge variant={connector.connected ? "default" : "secondary"}>{connector.connected ? "Connected" : "Off"}</Badge>
      {onToggle && (
        <Button type="button" variant={connector.connected ? "outline" : "default"} size="sm" onClick={() => onToggle(!connector.connected)}>
          {connector.connected ? "Disconnect" : "Connect"}
        </Button>
      )}
    </div>
  );
}

/* ————————————————————————— model & behaviour ———————————————————————————— */

export interface ModelSettings {
  model: string;
  temperature: number;
  maxTokens: number | "";
}

/** Default-model behaviour form (temperature + budget). */
export function ModelConfiguration({
  models,
  value,
  onChange,
  className,
}: {
  models: Array<{ id: string; label: string }>;
  value: ModelSettings;
  onChange: (value: ModelSettings) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-4", className)}>
      <div className="grid gap-1.5">
        <Label htmlFor="model-default">Default model</Label>
        <Select value={value.model} onValueChange={(v) => onChange({ ...value, model: v })}>
          <SelectTrigger id="model-default" className="w-full sm:w-72"><SelectValue placeholder="Choose a model" /></SelectTrigger>
          <SelectContent>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <span className="flex items-baseline justify-between">
          <Label htmlFor="model-temp">Temperature</Label>
          <span className="text-muted-foreground text-[length:var(--t-12)] tabular-nums">{value.temperature.toFixed(1)}</span>
        </span>
        <Slider id="model-temp" value={[value.temperature]} min={0} max={2} step={0.1} onValueChange={(v) => onChange({ ...value, temperature: v[0] ?? 0.7 })} aria-label="Temperature" />
        <span className="text-muted-foreground text-[length:var(--t-12)]">Lower is steadier; higher is more exploratory.</span>
      </div>
      <div className="grid max-w-56 gap-1.5">
        <Label htmlFor="model-max">Max response tokens</Label>
        <NumberInput id="model-max" value={value.maxTokens} min={1} step={256} onChange={(n) => onChange({ ...value, maxTokens: n })} placeholder="Unlimited" />
      </div>
    </div>
  );
}

export type PermissionMode = "manual" | "supervised" | "autonomous";

const PERMISSION_MODES: Array<{ value: PermissionMode; label: string; detail: string }> = [
  { value: "manual", label: "Manual", detail: "Ask before every action. You approve each step." },
  { value: "supervised", label: "Supervised", detail: "Ask before anything risky; routine work proceeds." },
  { value: "autonomous", label: "Autonomous", detail: "Proceed without asking. House rules still apply." },
];

/** Autonomy mode picker (radio cards). */
export function PermissionConfiguration({
  value,
  onChange,
  className,
}: {
  value: PermissionMode;
  onChange: (value: PermissionMode) => void;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label="Permission mode" className={cn("grid gap-2 sm:grid-cols-3", className)}>
      {PERMISSION_MODES.map((mode) => {
        const active = mode.value === value;
        return (
          <button
            key={mode.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(mode.value)}
            className={cn(
              "rounded-[var(--shape-card)] border p-3 text-left transition-colors outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              active ? "border-ring bg-ring/10 ring-2 ring-ring/30" : "border-border bg-secondary/30 hover:border-foreground/25",
            )}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <span aria-hidden className={cn("flex size-4 items-center justify-center rounded-full border", active ? "border-primary bg-primary text-primary-foreground" : "border-input")}>
                {active && <Check className="size-2.5" strokeWidth={3} />}
              </span>
              {mode.label}
            </span>
            <span className="text-muted-foreground mt-1 block text-[length:var(--t-12)] leading-relaxed">{mode.detail}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface MemorySettings {
  rememberAcrossChats: boolean;
  learnFromFeedback: boolean;
  budgetMb: number;
}

/** Memory behaviour (scope toggles + budget). */
export function MemoryConfiguration({
  value,
  onChange,
  className,
}: {
  value: MemorySettings;
  onChange: (value: MemorySettings) => void;
  className?: string;
}) {
  const row = (
    checked: boolean,
    set: (v: boolean) => void,
    title: string,
    detail: string,
    label: string,
  ) => (
    <label className="flex cursor-pointer items-center justify-between gap-3">
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="text-muted-foreground block text-[length:var(--t-12)]">{detail}</span>
      </span>
      <Switch checked={checked} onCheckedChange={set} aria-label={label} />
    </label>
  );
  return (
    <div className={cn("grid gap-4", className)}>
      {row(value.rememberAcrossChats, (v) => onChange({ ...value, rememberAcrossChats: v }), "Remember across chats", "Carry what the agent learns into new conversations.", "Remember across chats")}
      {row(value.learnFromFeedback, (v) => onChange({ ...value, learnFromFeedback: v }), "Learn from feedback", "Use thumbs up/down and corrections to tune behaviour.", "Learn from feedback")}
      <div className="grid gap-1.5">
        <span className="flex items-baseline justify-between">
          <Label htmlFor="memory-budget">Memory budget</Label>
          <span className="text-muted-foreground text-[length:var(--t-12)] tabular-nums">{value.budgetMb} MB</span>
        </span>
        <Slider id="memory-budget" value={[value.budgetMb]} min={16} max={1024} step={16} onValueChange={(v) => onChange({ ...value, budgetMb: v[0] ?? 256 })} aria-label="Memory budget megabytes" />
        <span className="text-muted-foreground text-[length:var(--t-12)]">Oldest memories retire first when the budget fills.</span>
      </div>
    </div>
  );
}

export type NotificationPrefs = Record<string, boolean>;

/** Toggle list for notification categories. */
export function NotificationPreferences({
  categories,
  value,
  onChange,
  className,
}: {
  categories: Array<{ key: string; label: string; detail?: string }>;
  value: NotificationPrefs;
  onChange: (value: NotificationPrefs) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-3", className)}>
      {categories.map((cat) => (
        <label key={cat.key} className="flex cursor-pointer items-center justify-between gap-3">
          <span>
            <span className="block text-sm font-medium">{cat.label}</span>
            {cat.detail && <span className="text-muted-foreground block text-[length:var(--t-12)]">{cat.detail}</span>}
          </span>
          <Switch
            checked={value[cat.key] ?? false}
            onCheckedChange={(v) => onChange({ ...value, [cat.key]: v })}
            aria-label={cat.label}
          />
        </label>
      ))}
    </div>
  );
}

/* ————————————————————————— integrations & extensions ———————————————————— */

/** Marketplace-style integration card. */
export function IntegrationCard({
  name,
  description,
  connected,
  onToggle,
  className,
}: {
  name: string;
  description?: string;
  connected: boolean;
  onToggle?: (connected: boolean) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-3 rounded-[var(--shape-card)] border bg-card p-4", className)}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-[var(--shape-control)] bg-muted font-semibold">
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{name}</span>
          {description && <span className="text-muted-foreground block text-[length:var(--t-12)] leading-relaxed">{description}</span>}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <Badge variant={connected ? "default" : "secondary"}>{connected ? "Connected" : "Not connected"}</Badge>
        <span className="flex-1" />
        {onToggle && (
          <Button type="button" variant={connected ? "outline" : "default"} size="sm" onClick={() => onToggle(!connected)}>
            {connected ? "Disconnect" : "Connect"}
          </Button>
        )}
      </div>
    </div>
  );
}

export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  description?: string;
  enabled: boolean;
}

/** Installed extensions with enable switches. */
export function ExtensionManager({
  extensions,
  onToggle,
  className,
}: {
  extensions: ExtensionInfo[];
  onToggle?: (id: string, enabled: boolean) => void;
  className?: string;
}) {
  return (
    <ul className={cn("divide-y rounded-[var(--shape-card)] border", className)}>
      {extensions.map((ext) => (
        <li key={ext.id} className="flex items-center gap-3 px-3.5 py-2.5">
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="truncate text-sm font-medium">{ext.name}</span>
              <span className="text-muted-foreground shrink-0 font-mono text-[length:var(--t-11)]">v{ext.version}</span>
            </span>
            {ext.description && <span className="text-muted-foreground block truncate text-[length:var(--t-12)]">{ext.description}</span>}
          </span>
          <Switch
            checked={ext.enabled}
            disabled={!onToggle}
            onCheckedChange={(v) => onToggle?.(ext.id, v)}
            aria-label={`${ext.name} enabled`}
          />
        </li>
      ))}
      {extensions.length === 0 && (
        <li className="text-muted-foreground px-3.5 py-6 text-center text-sm">No extensions installed</li>
      )}
    </ul>
  );
}

/* ————————————————————————— update manager ——————————————————————————————— */

export type UpdateChannel = "stable" | "beta" | "nightly";
export type UpdateCheckState = "idle" | "checking" | "available" | "current" | "error";

/** Version + channel + check-for-updates flow. */
export function UpdateManager({
  currentVersion,
  channel,
  onChannelChange,
  state,
  latestVersion,
  error,
  onCheck,
  onInstall,
  className,
}: {
  currentVersion: string;
  channel: UpdateChannel;
  onChannelChange: (channel: UpdateChannel) => void;
  state: UpdateCheckState;
  latestVersion?: string;
  error?: string;
  onCheck?: () => void;
  onInstall?: () => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-3 rounded-[var(--shape-card)] border bg-card p-4", className)}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">Current version {currentVersion}</span>
          <span className="text-muted-foreground block text-[length:var(--t-12)]" role="status" aria-live="polite">
            {state === "checking" && "Checking for updates…"}
            {state === "current" && "You’re up to date."}
            {state === "available" && `Version ${latestVersion ?? ""} is available.`}
            {state === "error" && (error ?? "Couldn’t check for updates.")}
            {state === "idle" && "Last checked just now."}
          </span>
        </span>
        <SegmentedControl
          ariaLabel="Update channel"
          size="sm"
          value={channel}
          onChange={onChannelChange}
          options={[
            { value: "stable", label: "Stable" },
            { value: "beta", label: "Beta" },
            { value: "nightly", label: "Nightly" },
          ]}
        />
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCheck} disabled={state === "checking"}>
          {state === "checking" ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
          Check now
        </Button>
        {state === "available" && onInstall && (
          <Button type="button" size="sm" onClick={onInstall}>
            Install {latestVersion}
          </Button>
        )}
      </div>
    </div>
  );
}
