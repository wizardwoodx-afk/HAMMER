"use client";

/* ============================================================================
   KIT · FORMS — the complete input system (round 28).
   Every control wears the house token language (--shape-control radii,
   secondary-fill inputs, ring focus) and is fully controlled: value +
   onChange in, nothing hidden. Async and mention controls take plain
   loader/list props so they drop into any surface (settings, composer,
   desk forms) without knowing your data layer.
   ============================================================================ */

import * as React from "react";
import {Calendar as CalendarIcon, Check, ChevronDown, ChevronUp, Clock, Eye, EyeOff, Upload as FileUp, Link2, List, List as ListOrdered, Palette as Pipette, Search, X} from "@/components/ui/icons";
import { format } from "date-fns";
import type { DateRange } from "react-day-picker";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";

/* ————————————————————————————— primitives ————————————————————————————— */

/** Label + hint + error wrapper every field in the system shares. */
export function FormField({
  id,
  label,
  hint,
  error,
  required,
  className,
  children,
}: {
  id?: string;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      {label !== undefined && (
        <Label htmlFor={id} className="text-[length:var(--t-13)]">
          {label}
          {required && <span className="text-destructive" aria-hidden> *</span>}
        </Label>
      )}
      {children}
      {error ? (
        <p role="alert" className="text-destructive text-[length:var(--t-12)]">{error}</p>
      ) : hint ? (
        <p className="text-muted-foreground text-[length:var(--t-12)]">{hint}</p>
      ) : null}
    </div>
  );
}

/** Inline validation line (also usable standalone under any control). */
export function FormMessage({
  tone = "error",
  children,
  className,
}: {
  tone?: "error" | "hint" | "success";
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={cn(
        "text-[length:var(--t-12)]",
        tone === "error" && "text-destructive",
        tone === "hint" && "text-muted-foreground",
        tone === "success" && "text-emerald-600 dark:text-emerald-400",
        className,
      )}
    >
      {children}
    </p>
  );
}

/** Search field: icon, clear button, optional shortcut hint. */
export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  shortcut,
  className,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  shortcut?: string;
  className?: string;
  id?: string;
}) {
  return (
    <div className={cn("group relative", className)}>
      <Search aria-hidden className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
      <Input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="pl-9 [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onChange("")}
          className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-1 transition-colors"
        >
          <X className="size-3.5" />
        </button>
      ) : shortcut ? (
        <kbd className="text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium">
          {shortcut}
        </kbd>
      ) : null}
    </div>
  );
}

/** Password field with reveal toggle and an optional strength meter. */
export function PasswordInput({
  value,
  onChange,
  placeholder = "Password",
  showStrength,
  className,
  id,
  autoComplete = "current-password",
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  showStrength?: boolean;
  className?: string;
  id?: string;
  autoComplete?: string;
}) {
  const [shown, setShown] = React.useState(false);
  const strength = React.useMemo(() => {
    let score = 0;
    if (value.length >= 8) score++;
    if (value.length >= 12) score++;
    if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score++;
    if (/\d/.test(value)) score++;
    if (/[^A-Za-z0-9]/.test(value)) score++;
    return score; // 0..5
  }, [value]);
  const words = ["", "Very weak", "Weak", "Okay", "Strong", "Excellent"];
  return (
    <div className={cn("grid gap-1.5", className)}>
      <div className="relative">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          className="pr-10"
        />
        <button
          type="button"
          aria-label={shown ? "Hide password" : "Show password"}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
          className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 rounded-full p-1.5 transition-colors"
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {showStrength && value.length > 0 && (
        <div className="flex items-center gap-2" aria-live="polite">
          <div className="bg-secondary flex h-1.5 flex-1 gap-1 overflow-hidden rounded-full">
            {[1, 2, 3, 4, 5].map((i) => (
              <span
                key={i}
                className={cn(
                  "h-full flex-1 transition-colors",
                  i <= strength
                    ? strength <= 2
                      ? "bg-destructive"
                      : strength === 3
                        ? "bg-amber-500"
                        : "bg-emerald-500"
                    : "bg-transparent",
                )}
              />
            ))}
          </div>
          <span className="text-muted-foreground text-[length:var(--t-11)]">{words[strength]}</span>
        </div>
      )}
    </div>
  );
}

/** Number field with steppers and min/max clamping. */
export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  placeholder,
  className,
  id,
  disabled,
  "aria-label": ariaLabel,
}: {
  value: number | "";
  onChange: (value: number | "") => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  className?: string;
  id?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const clamp = (n: number) => {
    let out = n;
    if (min !== undefined) out = Math.max(min, out);
    if (max !== undefined) out = Math.min(max, out);
    return out;
  };
  const bump = (dir: 1 | -1) => {
    const base = typeof value === "number" ? value : (min ?? 0);
    onChange(clamp(Math.round((base + dir * step) * 1e6) / 1e6));
  };
  return (
    <div className={cn("relative", className)}>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") return onChange("");
          const n = Number(raw);
          if (!Number.isNaN(n)) onChange(clamp(n));
        }}
        className="pr-9 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 flex-col">
        <button type="button" aria-label="Increase" disabled={disabled} onClick={() => bump(1)} className="text-muted-foreground hover:text-foreground disabled:opacity-40">
          <ChevronUp className="size-3.5" />
        </button>
        <button type="button" aria-label="Decrease" disabled={disabled} onClick={() => bump(-1)} className="text-muted-foreground hover:text-foreground disabled:opacity-40">
          <ChevronDown className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/** Bordered group that hosts a prefix/suffix around a borderless input. */
export function InputGroup({
  prefix,
  suffix,
  className,
  children,
}: {
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "border-input bg-secondary/40 flex h-9 items-stretch overflow-hidden rounded-[var(--shape-control)] border transition-[border-color,box-shadow] hover:border-foreground/20 focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]",
        className,
      )}
    >
      {prefix !== undefined && (
        <span className="text-muted-foreground flex items-center px-3 text-sm [&_svg]:size-4">{prefix}</span>
      )}
      <div className="flex min-w-0 flex-1 items-center [&>input]:h-full [&>input]:border-0 [&>input]:bg-transparent [&>input]:shadow-none [&>input]:focus-visible:ring-0">
        {children}
      </div>
      {suffix !== undefined && (
        <span className="text-muted-foreground flex items-center px-3 text-sm [&_svg]:size-4">{suffix}</span>
      )}
    </div>
  );
}

export function InputPrefix({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
export function InputSuffix({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

/** A checked set of checkboxes with a shared label and values array. */
export function CheckboxGroup({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label?: string;
  options: Array<{ value: string; label: string; hint?: string }>;
  value: string[];
  onChange: (value: string[]) => void;
  className?: string;
}) {
  const toggle = (v: string, checked: boolean) =>
    onChange(checked ? [...value, v] : value.filter((x) => x !== v));
  return (
    <fieldset className={cn("grid gap-2", className)}>
      {label && <legend className="text-[length:var(--t-13)] font-medium">{label}</legend>}
      {options.map((opt) => (
        <label key={opt.value} className="flex cursor-pointer items-start gap-2.5">
          <Checkbox
            checked={value.includes(opt.value)}
            onCheckedChange={(c) => toggle(opt.value, c === true)}
            className="mt-0.5"
          />
          <span className="grid">
            <span className="text-sm leading-tight">{opt.label}</span>
            {opt.hint && <span className="text-muted-foreground text-[length:var(--t-12)]">{opt.hint}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Pill radio row — the house segmented control. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "default",
  className,
  ariaLabel,
}: {
  options: Array<{ value: T; label: React.ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "default";
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn("bg-muted inline-flex items-center gap-0.5 rounded-[var(--shape-control)] p-0.5", className)}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 rounded-[calc(var(--shape-control)-1px)] font-medium whitespace-nowrap transition-[background-color,color,box-shadow] outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              size === "sm" ? "h-7 px-2.5 text-[length:var(--t-12)]" : "h-8 px-3 text-sm",
              active
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Two-thumb range with paired number fields. */
export function RangeSlider({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  labels,
  className,
}: {
  value: [number, number];
  onChange: (value: [number, number]) => void;
  min?: number;
  max?: number;
  step?: number;
  labels?: [string, string];
  className?: string;
}) {
  return (
    <div className={cn("grid gap-2", className)}>
      <Slider
        value={value}
        onValueChange={(v) => onChange([v[0] ?? min, v[1] ?? max])}
        min={min}
        max={max}
        step={step}
      />
      <div className="flex items-center gap-2">
        <NumberInput aria-label={labels?.[0] ?? "Minimum"} value={value[0]} min={min} max={value[1]} step={step} onChange={(n) => onChange([typeof n === "number" ? n : min, value[1]])} className="w-24" />
        <span className="text-muted-foreground text-sm">–</span>
        <NumberInput aria-label={labels?.[1] ?? "Maximum"} value={value[1]} min={value[0]} max={max} step={step} onChange={(n) => onChange([value[0], typeof n === "number" ? n : max])} className="w-24" />
      </div>
    </div>
  );
}

/* ————————————————————————————— pickers —————————————————————————————— */

export interface SelectOption {
  value: string;
  label: string;
  hint?: string;
}

/** Single-choice combobox: searchable list in a popover. */
export function Combobox({
  options,
  value,
  onValueChange,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "Nothing found.",
  className,
}: {
  options: SelectOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const selected = options.find((o) => o.value === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("w-full justify-between font-normal", !selected && "text-muted-foreground", className)}
        >
          <span className="truncate">{selected?.label ?? placeholder}</span>
          <ChevronDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={`${option.label} ${option.hint ?? ""}`}
                  onSelect={() => {
                    onValueChange(option.value);
                    setOpen(false);
                  }}
                >
                  <Check className={cn("mr-2 size-4", value === option.value ? "opacity-100" : "opacity-0")} />
                  <span className="flex-1 truncate">{option.label}</span>
                  {option.hint && <span className="text-muted-foreground text-[length:var(--t-11)]">{option.hint}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Multi-choice combobox with removable chips. */
export function MultiSelect({
  options,
  value,
  onChange,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "Nothing found.",
  className,
}: {
  options: SelectOption[];
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const toggle = (v: string) =>
    onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  return (
    <div className={cn("grid gap-1.5", className)}>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <Badge key={v} variant="secondary" className="gap-1 pr-1.5">
              {labelOf(v)}
              <button type="button" aria-label={`Remove ${labelOf(v)}`} onClick={() => toggle(v)} className="hover:text-foreground">
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-normal">
            <span className="text-muted-foreground truncate">{placeholder}</span>
            <ChevronDown className="ml-2 size-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
          <Command>
            <CommandInput placeholder={searchPlaceholder} />
            <CommandList>
              <CommandEmpty>{emptyText}</CommandEmpty>
              <CommandGroup>
                {options.map((option) => {
                  const active = value.includes(option.value);
                  return (
                    <CommandItem key={option.value} value={`${option.label} ${option.hint ?? ""}`} onSelect={() => toggle(option.value)}>
                      <span className={cn("mr-2 flex size-4 items-center justify-center rounded border", active ? "border-primary bg-primary text-primary-foreground" : "border-input")}>
                        {active && <Check className="size-3" />}
                      </span>
                      <span className="flex-1 truncate">{option.label}</span>
                      {option.hint && <span className="text-muted-foreground text-[length:var(--t-11)]">{option.hint}</span>}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** Free-text autocomplete: type anything, suggestions filter as you go. */
export function Autocomplete({
  value,
  onChange,
  suggestions,
  onPick,
  placeholder = "Type to search…",
  className,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
  onPick?: (value: string) => void;
  placeholder?: string;
  className?: string;
  id?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const filtered = suggestions.filter((s) => s.toLowerCase().includes(value.toLowerCase()) && s !== value);
  return (
    <Popover open={open && filtered.length > 0} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <div className={cn("relative", className)}>
          <Input
            id={id}
            value={value}
            placeholder={placeholder}
            autoComplete="off"
            onChange={(e) => {
              onChange(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
          />
        </div>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command>
          <CommandList>
            <CommandGroup>
              {filtered.map((s) => (
                <CommandItem
                  key={s}
                  value={s}
                  onSelect={() => {
                    onChange(s);
                    onPick?.(s);
                    setOpen(false);
                  }}
                >
                  <Search className="mr-2 size-4 opacity-50" />
                  {s}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Combobox whose options come from your loader (debounced search). */
export function AsyncSelect({
  load,
  value,
  onValueChange,
  placeholder = "Search…",
  loadingText = "Loading…",
  emptyText = "Nothing found.",
  className,
  debounceMs = 250,
}: {
  load: (query: string) => Promise<SelectOption[]>;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  loadingText?: string;
  emptyText?: string;
  className?: string;
  debounceMs?: number;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [options, setOptions] = React.useState<SelectOption[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [selectedLabel, setSelectedLabel] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setLoading(true);
    const t = window.setTimeout(() => {
      load(query)
        .then(setOptions)
        .catch(() => setOptions([]))
        .finally(() => setLoading(false));
    }, debounceMs);
    return () => window.clearTimeout(t);
  }, [open, query, load, debounceMs]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" aria-expanded={open} className={cn("w-full justify-between font-normal", !selectedLabel && !value && "text-muted-foreground", className)}>
          <span className="truncate">{selectedLabel ?? (value || placeholder)}</span>
          <ChevronDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder={placeholder} value={query} onValueChange={setQuery} />
          <CommandList>
            {loading ? (
              <div className="text-muted-foreground px-3 py-4 text-center text-sm" aria-live="polite">{loadingText}</div>
            ) : options.length === 0 ? (
              <CommandEmpty>{emptyText}</CommandEmpty>
            ) : (
              <CommandGroup>
                {options.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={option.label}
                    onSelect={() => {
                      onValueChange(option.value);
                      setSelectedLabel(option.label);
                      setOpen(false);
                    }}
                  >
                    <Check className={cn("mr-2 size-4", value === option.value ? "opacity-100" : "opacity-0")} />
                    <span className="flex-1 truncate">{option.label}</span>
                    {option.hint && <span className="text-muted-foreground text-[length:var(--t-11)]">{option.hint}</span>}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Tag entry: chips + input, Enter/comma commits, paste splits. */
export function TagInput({
  value,
  onChange,
  placeholder = "Add a tag, press Enter…",
  maxTags,
  className,
  id,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  maxTags?: number;
  className?: string;
  id?: string;
}) {
  const [draft, setDraft] = React.useState("");
  const commit = (raw: string) => {
    const parts = raw.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return;
    const next = [...value];
    for (const part of parts) {
      if (!next.includes(part) && (maxTags === undefined || next.length < maxTags)) next.push(part);
    }
    onChange(next);
    setDraft("");
  };
  return (
    <div
      className={cn(
        "border-input bg-secondary/40 flex min-h-9 flex-wrap items-center gap-1.5 rounded-[var(--shape-control)] border px-2 py-1.5 transition-[border-color,box-shadow] hover:border-foreground/20 focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]",
        className,
      )}
      onClick={() => document.getElementById(id ?? "tag-input")?.focus()}
    >
      {value.map((tag) => (
        <Badge key={tag} variant="secondary" className="gap-1 pr-1.5">
          {tag}
          <button
            type="button"
            aria-label={`Remove ${tag}`}
            onClick={(e) => {
              e.stopPropagation();
              onChange(value.filter((t) => t !== tag));
            }}
            className="hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      <input
        id={id ?? "tag-input"}
        value={draft}
        aria-label={placeholder}
        placeholder={value.length === 0 ? placeholder : ""}
        className="min-w-24 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        onPaste={(e) => {
          const text = e.clipboardData.getData("text");
          if (/[,\n]/.test(text)) {
            e.preventDefault();
            commit(text);
          }
        }}
        onBlur={() => draft.trim() && commit(draft)}
      />
    </div>
  );
}

/** Textarea that suggests people/agents after "@". */
export function MentionInput({
  value,
  onChange,
  mentions,
  placeholder = "Write, @ to mention…",
  rows = 3,
  className,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  mentions: Array<{ id: string; label: string }>;
  placeholder?: string;
  rows?: number;
  className?: string;
  id?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [index, setIndex] = React.useState(0);
  const filtered = mentions.filter((m) => m.label.toLowerCase().includes(query.toLowerCase()));

  const detect = (text: string, caret: number) => {
    const before = text.slice(0, caret);
    const match = before.match(/@([\p{L}\p{N}_-]*)$/u);
    if (match) {
      setQuery(match[1] ?? "");
      setIndex(0);
      setOpen(true);
    } else {
      setOpen(false);
    }
  };

  const pick = (label: string) => {
    const el = document.getElementById(id ?? "mention-input") as HTMLTextAreaElement | null;
    const caret = el?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const replaced = before.replace(/@([\p{L}\p{N}_-]*)$/u, `@${label} `);
    const next = replaced + value.slice(caret);
    onChange(next);
    setOpen(false);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(replaced.length, replaced.length);
    });
  };

  return (
    <div className={cn("relative", className)}>
      <textarea
        id={id ?? "mention-input"}
        value={value}
        rows={rows}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          detect(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onClick={(e) => detect(value, (e.target as HTMLTextAreaElement).selectionStart ?? value.length)}
        onKeyDown={(e) => {
          if (!open || filtered.length === 0) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => (i + 1) % filtered.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => (i - 1 + filtered.length) % filtered.length); }
          else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); const m = filtered[index]; if (m) pick(m.label); }
          else if (e.key === "Escape") setOpen(false);
        }}
        className="border-input bg-secondary/40 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 w-full rounded-[var(--shape-control)] border px-3 py-2 text-sm shadow-xs transition-[color,box-shadow,border-color] outline-none focus-visible:ring-[3px] hover:border-foreground/20 disabled:cursor-not-allowed disabled:opacity-50"
      />
      {open && filtered.length > 0 && (
        <div role="listbox" aria-label="Mentions" className="bg-popover text-popover-foreground absolute top-full left-0 z-50 mt-1 min-w-44 overflow-hidden rounded-[var(--shape-control)] border p-1 shadow-md">
          {filtered.map((m, i) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={i === index}
              onMouseEnter={() => setIndex(i)}
              onClick={() => pick(m.label)}
              className={cn("flex w-full items-center rounded-[var(--shape-control)] px-2 py-1.5 text-left text-sm", i === index && "bg-accent text-accent-foreground")}
            >
              <span className="text-muted-foreground mr-1.5">@</span>{m.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Colour field: swatch popover (presets + native picker) + hex text. */
export function ColorPicker({
  value,
  onChange,
  presets = ["#a57f52", "#5b8def", "#48a26a", "#d0604e", "#8b6fd6", "#d9a03c", "#3aa6a0", "#222222"],
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  presets?: string[];
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [hex, setHex] = React.useState(value);
  React.useEffect(() => setHex(value), [value]);
  const commitHex = (raw: string) => {
    const clean = raw.startsWith("#") ? raw : `#${raw}`;
    if (/^#[0-9a-fA-F]{6}$/.test(clean)) onChange(clean);
  };
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Colour ${value}. Open colour picker`}
            className="border-input size-9 shrink-0 rounded-[var(--shape-control)] border shadow-xs transition-transform hover:scale-105 focus-visible:ring-ring/50 focus-visible:ring-[3px] focus-visible:outline-none"
            style={{ backgroundColor: value }}
          />
        </PopoverTrigger>
        <PopoverContent className="w-56 p-3" align="start">
          <div className="grid gap-3">
            <div className="grid grid-cols-8 gap-1.5">
              {presets.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={c}
                  aria-pressed={value.toLowerCase() === c.toLowerCase()}
                  onClick={() => { onChange(c); setHex(c); }}
                  className={cn("size-6 rounded-full border transition-transform hover:scale-110", value.toLowerCase() === c.toLowerCase() && "ring-ring ring-2 ring-offset-2 ring-offset-background")}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <span className="relative inline-flex size-8 items-center justify-center overflow-hidden rounded-[var(--shape-control)] border">
                <Pipette className="size-4" aria-hidden />
                <input type="color" value={value} onChange={(e) => { onChange(e.target.value); setHex(e.target.value); }} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick any colour" />
              </span>
              Custom…
            </label>
            <Input value={hex} onChange={(e) => { setHex(e.target.value); commitHex(e.target.value); }} placeholder="#a57f52" aria-label="Hex colour" className="font-mono" />
          </div>
        </PopoverContent>
      </Popover>
      <span className="text-muted-foreground font-mono text-sm uppercase">{value}</span>
    </div>
  );
}

/** Single-date field with calendar popover. */
export function DatePicker({
  value,
  onChange,
  placeholder = "Pick a date",
  className,
  id,
}: {
  value: Date | undefined;
  onChange: (value: Date | undefined) => void;
  placeholder?: string;
  className?: string;
  id?: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          className={cn("w-full justify-start font-normal", !value && "text-muted-foreground", className)}
        >
          <CalendarIcon className="mr-2 size-4" />
          {value ? format(value, "PPP") : placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={value}
          onSelect={(d) => { onChange(d); setOpen(false); }}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  );
}

/** Date-range field (from–to) with calendar popover. */
export function DateRangePicker({
  value,
  onChange,
  placeholder = "Pick a range",
  className,
}: {
  value: DateRange | undefined;
  onChange: (value: DateRange | undefined) => void;
  placeholder?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const label = value?.from
    ? value.to
      ? `${format(value.from, "LLL dd, y")} – ${format(value.to, "LLL dd, y")}`
      : format(value.from, "LLL dd, y")
    : placeholder;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn("w-full justify-start font-normal", !value?.from && "text-muted-foreground", className)}>
          <CalendarIcon className="mr-2 size-4" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="range"
          selected={value}
          onSelect={(r) => { onChange(r); if (r?.from && r?.to) setOpen(false); }}
          numberOfMonths={2}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  );
}

/** Time field (HH:MM) with quick presets. */
export function TimePicker({
  value,
  onChange,
  className,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  id?: string;
}) {
  const preset = (minsFromNow: number) => {
    const d = new Date(Date.now() + minsFromNow * 60000);
    onChange(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
  };
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <div className="relative flex-1">
        <Clock aria-hidden className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input id={id} type="time" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Time" className="pl-9" />
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={() => preset(0)}>Now</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => preset(60)}>+1h</Button>
    </div>
  );
}

/* ————————————————————————————— files ———————————————————————————————— */

export interface QueuedFile {
  file: File;
  url: string;
}

/** Drag-and-drop / browse file queue with previews and removal. */
export function FileUploadDropzone({
  onFiles,
  accept,
  multiple = true,
  label = "Drop files here, or browse",
  hint,
  className,
}: {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  label?: string;
  hint?: string;
  className?: string;
}) {
  const [dragging, setDragging] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    onFiles(multiple ? [...list] : [list[0]!]);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); } }}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); take(e.dataTransfer.files); }}
      className={cn(
        "border-input bg-secondary/30 hover:border-foreground/30 hover:bg-secondary/50 focus-visible:border-ring focus-visible:ring-ring/50 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[var(--shape-card)] border border-dashed px-6 py-8 text-center transition-[border-color,background-color] outline-none focus-visible:ring-[3px]",
        dragging && "border-primary bg-primary/5",
        className,
      )}
    >
      <span className="bg-background flex size-10 items-center justify-center rounded-full border shadow-xs">
        <FileUp className="size-5" aria-hidden />
      </span>
      <span className="text-sm font-medium">{label}</span>
      {hint && <span className="text-muted-foreground text-[length:var(--t-12)]">{hint}</span>}
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        aria-label="Choose files"
        onChange={(e) => take(e.target.files)}
      />
    </div>
  );
}

/** Simple styled file input (single file by default). */
export function FileInput({
  onFiles,
  accept,
  multiple = false,
  buttonLabel = "Choose file",
  className,
}: {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  buttonLabel?: string;
  className?: string;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [names, setNames] = React.useState<string[]>([]);
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Button type="button" variant="outline" onClick={() => inputRef.current?.click()}>
        <FileUp className="size-4" aria-hidden />
        {buttonLabel}
      </Button>
      <span className="text-muted-foreground min-w-0 truncate text-sm">
        {names.length > 0 ? names.join(", ") : "No file chosen"}
      </span>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        aria-label={buttonLabel}
        onChange={(e) => {
          const files = e.target.files ? [...e.target.files] : [];
          setNames(files.map((f) => f.name));
          onFiles(files);
        }}
      />
    </div>
  );
}

/* ————————————————————————— rich text (markdown-flavoured) ————————————————————————— */

const RICH_COMMANDS = [
  { command: "bold", label: "Bold", icon: <span className="font-bold">B</span> },
  { command: "italic", label: "Italic", icon: <span className="italic">I</span> },
  { command: "underline", label: "Underline", icon: <span className="underline">U</span> },
  { command: "strikeThrough", label: "Strikethrough", icon: <span className="line-through">S</span> },
  { command: "insertUnorderedList", label: "Bulleted list", icon: <List className="size-4" /> },
  { command: "insertOrderedList", label: "Numbered list", icon: <ListOrdered className="size-4" /> },
] as const;

/** Small rich-text editor: formatting toolbar over a contentEditable surface,
    with an HTML source toggle. Value is HTML. */
export function RichTextEditor({
  value,
  onChange,
  placeholder = "Write…",
  minHeight = 140,
  className,
  id,
}: {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number;
  className?: string;
  id?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [source, setSource] = React.useState(false);
  const [empty, setEmpty] = React.useState(value.trim() === "");

  React.useEffect(() => {
    if (ref.current && document.activeElement !== ref.current && ref.current.innerHTML !== value) {
      ref.current.innerHTML = value;
    }
    setEmpty(value.trim() === "");
  }, [value]);

  const run = (command: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(command, false, arg);
    if (ref.current) {
      onChange(ref.current.innerHTML);
      setEmpty(ref.current.innerHTML.trim() === "");
    }
  };

  return (
    <div className={cn("border-input rounded-[var(--shape-control)] border bg-secondary/40 overflow-hidden transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]", className)}>
      <div className="flex items-center gap-0.5 border-b px-1.5 py-1" role="toolbar" aria-label="Formatting">
        {RICH_COMMANDS.map((c) => (
          <button
            key={c.command}
            type="button"
            aria-label={c.label}
            title={c.label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => run(c.command)}
            className="text-muted-foreground hover:text-foreground hover:bg-accent flex size-8 items-center justify-center rounded-[var(--shape-control)] text-sm transition-colors"
          >
            {c.icon}
          </button>
        ))}
        <button
          type="button"
          aria-label="Insert link"
          title="Insert link"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const url = window.prompt("Link URL");
            if (url) run("createLink", url);
          }}
          className="text-muted-foreground hover:text-foreground hover:bg-accent flex size-8 items-center justify-center rounded-[var(--shape-control)] transition-colors"
        >
          <Link2 className="size-4" />
        </button>
        <span className="flex-1" />
        <button
          type="button"
          aria-pressed={source}
          onClick={() => setSource((s) => !s)}
          className={cn(
            "rounded-[var(--shape-control)] px-2 py-1 text-[length:var(--t-11)] font-medium transition-colors",
            source ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          HTML
        </button>
      </div>
      {source ? (
        <textarea
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label="HTML source"
          className="placeholder:text-muted-foreground min-h-[140px] w-full resize-y bg-transparent px-3 py-2 font-mono text-sm outline-none"
          style={{ minHeight }}
        />
      ) : (
        <div className="relative">
          {empty && (
            <span aria-hidden className="text-muted-foreground pointer-events-none absolute top-2 left-3 text-sm">{placeholder}</span>
          )}
          <div
            id={id}
            ref={ref}
            contentEditable
            role="textbox"
            aria-multiline
            aria-label={placeholder}
            suppressContentEditableWarning
            onInput={() => {
              if (ref.current) {
                onChange(ref.current.innerHTML);
                setEmpty(ref.current.innerHTML.trim() === "");
              }
            }}
            className="prose-sm px-3 py-2 text-sm outline-none [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
            style={{ minHeight }}
          />
        </div>
      )}
    </div>
  );
}
