"use client";

/* ============================================================================
   CATALOG · F. Inputs, Controls, Pickers (151–175)
   ========================================================================= */

import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { KbdShortcutHint } from "./layout-nav";

/* 151. ActionButton */
export function ActionButton({ variant = "primary", className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "destructive" | "outline" }) {
  const styles = {
    primary: "bg-primary text-primary-foreground hover:opacity-90",
    ghost: "text-muted-foreground hover:bg-secondary hover:text-foreground",
    destructive: "bg-destructive text-destructive-foreground hover:opacity-90",
    outline: "border border-border bg-card text-foreground hover:bg-secondary/60",
  }[variant];
  return <button type="button" className={cn("inline-flex h-8 items-center justify-center gap-1.5 rounded-[8px] px-3 text-[length:var(--t-12)] font-medium transition-[opacity,background-color] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", styles, className)} {...props} />;
}
/* 152. IconActionButton */
export function IconActionButton({ label, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} className={cn("grid size-8 place-items-center rounded-[8px] text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)} {...props}>{children}</button>;
}
/* 153. ButtonGroup, 154. SplitButton */
export function ButtonGroup({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("inline-flex overflow-hidden rounded-[8px] border border-border divide-x divide-border", className)}>{children}</div>;
}
export function SplitButton({ label, onClick, onMenu, className }: { label: string; onClick: () => void; onMenu: () => void; className?: string }) {
  return <ButtonGroup className={className}><button type="button" onClick={onClick} className="h-8 bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground">{label}</button><button type="button" aria-label="More options" onClick={onMenu} className="h-8 bg-primary px-2 text-primary-foreground">▾</button></ButtonGroup>;
}
/* 155. InputField */
export function InputField({ label, hint, error, className, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  return <label className={cn("block space-y-1 text-[length:var(--t-12)]", className)}><span className="font-medium text-foreground">{label}</span><input className="h-9 w-full rounded-[8px] border border-border bg-card px-3 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" {...props} />{error ? <span className="text-[11px] text-destructive">{error}</span> : hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}</label>;
}
/* 156. SearchInput */
export function SearchInput({ value, onChange, shortcut = "Ctrl K", placeholder = "Search…", className }: { value: string; onChange: (v: string) => void; shortcut?: string; placeholder?: string; className?: string }) {
  return <div className={cn("flex h-9 items-center gap-2 rounded-[9px] border border-border bg-secondary/40 px-2.5", className)}><input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="min-w-0 flex-1 bg-transparent text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:outline-none" />{shortcut && <KbdShortcutHint keys={shortcut} />}</div>;
}
/* 157. AutoGrowTextarea */
export function AutoGrowTextarea({ value, onChange, placeholder, className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return <textarea value={value} onChange={(e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; onChange(e.target.value); }} rows={1} placeholder={placeholder} className={cn("w-full resize-none overflow-hidden rounded-[10px] border border-border bg-card p-2.5 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)} />;
}
/* 158. SelectDropdown */
export function SelectDropdown({ label, options, value, onChange, className }: { label: string; options: { value: string; label: string }[]; value: string; onChange: (v: string) => void; className?: string }) {
  return <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn("h-9 rounded-[8px] border border-border bg-card px-2.5 text-[length:var(--t-12)] text-foreground", className)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
}
/* 159. ComboboxInput */
export function ComboboxInput({ options, value, onChange, placeholder = "Select…", className }: { options: string[]; value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  const [q, setQ] = useState(value);
  const filtered = options.filter((o) => o.toLowerCase().includes(q.toLowerCase()));
  return <div className={cn("space-y-1", className)}><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className="h-9 w-full rounded-[8px] border border-border bg-card px-3 text-[length:var(--t-12)]" /><div className="max-h-36 overflow-y-auto rounded-[8px] border border-border bg-popover p-1">{filtered.map((o) => <button key={o} type="button" onClick={() => { setQ(o); onChange(o); }} className="block w-full rounded-[6px] px-2 py-1 text-left text-[length:var(--t-12)] hover:bg-secondary">{o}</button>)}</div></div>;
}
/* 160. MultiSelectTags & 161. TagInput */
export function MultiSelectTags({ values, onRemove, className }: { values: string[]; onRemove: (v: string) => void; className?: string }) {
  return <div className={cn("flex flex-wrap gap-1.5", className)}>{values.map((v) => <span key={v} className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 text-[11.5px] text-foreground">{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => onRemove(v)} className="text-muted-foreground hover:text-foreground">×</button></span>)}</div>;
}
export function TagInput({ values, onChange, placeholder = "Add tag…", className }: { values: string[]; onChange: (v: string[]) => void; placeholder?: string; className?: string }) {
  const [draft, setDraft] = useState("");
  return <div className={cn("space-y-1.5", className)}><input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} onKeyDown={(e) => { if (e.key === "Enter" && draft.trim()) { e.preventDefault(); onChange([...values, draft.trim()]); setDraft(""); } }} className="h-9 w-full rounded-[8px] border border-border bg-card px-3 text-[length:var(--t-12)]" /><MultiSelectTags values={values} onRemove={(v) => onChange(values.filter((x) => x !== v))} /></div>;
}
/* 162. DatePickerInput, 163. DateRangePickerInput, 164. TimePickerInput */
export function DatePickerInput({ value, onChange, label = "Date", className }: { value: string; onChange: (v: string) => void; label?: string; className?: string }) {
  return <input type="date" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn("h-9 rounded-[8px] border border-border bg-card px-2.5 text-[length:var(--t-12)] text-foreground", className)} />;
}
export function DateRangePickerInput({ start, end, onStart, onEnd, className }: { start: string; end: string; onStart: (v: string) => void; onEnd: (v: string) => void; className?: string }) {
  return <div className={cn("flex items-center gap-2", className)}><DatePickerInput label="Start date" value={start} onChange={onStart} /><span className="text-muted-foreground">–</span><DatePickerInput label="End date" value={end} onChange={onEnd} /></div>;
}
export function TimePickerInput({ value, onChange, label = "Time", className }: { value: string; onChange: (v: string) => void; label?: string; className?: string }) {
  return <input type="time" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn("h-9 rounded-[8px] border border-border bg-card px-2.5 text-[length:var(--t-12)] text-foreground", className)} />;
}
/* 165. SliderControl, 166. RangeSliderControl */
export function SliderControl({ label, value, min = 0, max = 100, onChange, className }: { label: string; value: number; min?: number; max?: number; onChange: (v: number) => void; className?: string }) {
  return <label className={cn("flex items-center gap-3 text-[length:var(--t-12)]", className)}><span className="text-muted-foreground">{label}</span><input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="flex-1 accent-primary" /><span className="w-8 text-right tabular-nums text-foreground">{value}</span></label>;
}
export function RangeSliderControl({ minVal, maxVal, min = 0, max = 100, onMin, onMax, className }: { minVal: number; maxVal: number; min?: number; max?: number; onMin: (v: number) => void; onMax: (v: number) => void; className?: string }) {
  return <div className={cn("flex items-center gap-2", className)}><input type="range" aria-label="Minimum" min={min} max={maxVal} value={minVal} onChange={(e) => onMin(Number(e.target.value))} className="flex-1 accent-primary" /><input type="range" aria-label="Maximum" min={minVal} max={max} value={maxVal} onChange={(e) => onMax(Number(e.target.value))} className="flex-1 accent-primary" /></div>;
}
/* 167. ToggleSwitch, 168. CheckboxControl, 169. RadioGroupControl, 170. ToggleGroupControl */
export function ToggleSwitch({ checked, onChange, label, className }: { checked: boolean; onChange: (v: boolean) => void; label: string; className?: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={cn("relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-primary" : "bg-secondary", className)}><span className={cn("my-0.5 size-4 rounded-full bg-foreground transition-transform", checked ? "translate-x-4.5" : "translate-x-0.5")} /></button>;
}
export function CheckboxControl({ checked, label, onChange, className }: { checked: boolean; label: string; onChange: (v: boolean) => void; className?: string }) {
  return <label className={cn("inline-flex items-center gap-2 text-[length:var(--t-12)] text-foreground", className)}><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-primary" /><span>{label}</span></label>;
}
export function RadioGroupControl({ name, options, value, onChange, className }: { name: string; options: { value: string; label: string }[]; value: string; onChange: (v: string) => void; className?: string }) {
  return <div role="radiogroup" className={cn("space-y-1.5", className)}>{options.map((o) => <label key={o.value} className="flex items-center gap-2 text-[length:var(--t-12)] text-foreground"><input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} className="accent-primary" />{o.label}</label>)}</div>;
}
export function ToggleGroupControl({ options, value, onChange, className }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void; className?: string }) {
  return <div className={cn("inline-flex rounded-[8px] border border-border p-0.5", className)}>{options.map((o) => <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)} className={cn("rounded-[6px] px-2.5 py-1 text-[length:var(--t-12)] font-medium", value === o.value ? "bg-secondary text-foreground" : "text-muted-foreground")}>{o.label}</button>)}</div>;
}
/* 171. ColorPickerControl, 172. UploadDropzone, 173. OtpInputControl, 174. FilterBar, 175. SortGroupDropdown */
export function ColorPickerControl({ swatches, value, onChange, className }: { swatches: string[]; value: string; onChange: (hex: string) => void; className?: string }) {
  return <div className={cn("flex items-center gap-2", className)}>{swatches.map((hex) => <button key={hex} type="button" aria-label={hex} aria-pressed={value === hex} onClick={() => onChange(hex)} className={cn("size-5 rounded-full border border-border", value === hex && "ring-2 ring-ring")} style={{ background: hex }} />)}<input value={value} onChange={(e) => onChange(e.target.value)} aria-label="Hex color" className="h-7 w-20 rounded border border-border bg-card px-1.5 font-mono text-[11px]" /></div>;
}
export function UploadDropzone({ label = "Drop files here or click to browse", onFiles, className }: { label?: string; onFiles: (files: FileList | null) => void; className?: string }) {
  return <label onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }} className={cn("flex cursor-pointer flex-col items-center justify-center rounded-[12px] border border-dashed border-border bg-secondary/20 p-6 text-center text-[length:var(--t-12)] text-muted-foreground hover:bg-secondary/40", className)}><input type="file" multiple className="sr-only" onChange={(e) => onFiles(e.target.files)} /><span>{label}</span></label>;
}
export function OtpInputControl({ length = 6, value, onChange, className }: { length?: number; value: string; onChange: (v: string) => void; className?: string }) {
  return <div className={cn("flex gap-1.5", className)}>{Array.from({ length }, (_, i) => <input key={i} maxLength={1} value={value[i] ?? ""} onChange={(e) => { const chars = value.split(""); chars[i] = e.target.value; onChange(chars.join("").slice(0, length)); }} aria-label={`Digit ${i + 1}`} className="size-9 rounded-[8px] border border-border bg-card text-center font-mono text-[14px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />)}</div>;
}
export function FilterBar({ chips, onRemove, onClear, className }: { chips: string[]; onRemove: (c: string) => void; onClear: () => void; className?: string }) {
  if (!chips.length) return null;
  return <div className={cn("flex flex-wrap items-center gap-1.5", className)}><MultiSelectTags values={chips} onRemove={onRemove} /><button type="button" onClick={onClear} className="text-[11px] text-muted-foreground hover:text-foreground">Clear all</button></div>;
}
export function SortGroupDropdown({ value, options, onChange, className }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; className?: string }) {
  return <SelectDropdown label="Sort and group" value={value} options={options} onChange={onChange} className={className} />;
}
