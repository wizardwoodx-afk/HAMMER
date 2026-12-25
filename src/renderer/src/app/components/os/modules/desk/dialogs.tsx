"use client";

import { useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { deskApi, onDesk, plain, useDesk } from "@/lib/stores/desk-store";
import type { DayOrder, DeskClearable, DeskFilePreview, DeskKind, DeskMapping, DeskRow, DeskRowInput } from "@shared/desk";
import { KIND, KIND_ORDER, KindGlyph } from "./kinds";

function KindSelect({ value, onChange }: { value: DeskKind; onChange: (kind: DeskKind) => void }) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as DeskKind)}>
      <SelectTrigger aria-label="Which list" className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {KIND_ORDER.map((kind) => (
          <SelectItem key={kind} value={kind}>
            <KindGlyph kind={kind} size={16} />
            {KIND[kind].title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ------------------------------------------------------------ one line --- */

export function RowDialog({ row, kind: first, onClose }: { row: DeskRow | null; kind: DeskKind; onClose: () => void }) {
  const [kind, setKind] = useState<DeskKind>(row?.kind ?? first);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(KIND[row?.kind ?? first].fields.map(({ key }) => [key, row?.[key] === undefined ? "" : String(row[key])])),
  );
  const [trouble, setTrouble] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const input: DeskRowInput = { kind, name: (values.name ?? "").trim(), ...(row ? { id: row.id } : {}) };
    for (const field of KIND[kind].fields) {
      const typed = (values[field.key] ?? "").trim();
      if (field.key === "name") continue;
      if (!typed) {
        if (row) input.clear = [...(input.clear ?? []), field.key as DeskClearable];
        continue;
      }
      if (field.type === "number") {
        const value = Number(typed.replace(/[,\s]/g, ""));
        if (!Number.isFinite(value)) {
          setTrouble(`${field.label} needs a number.`);
          return;
        }
        Object.assign(input, { [field.key]: value });
      } else Object.assign(input, { [field.key]: typed });
    }
    if (!input.name) {
      setTrouble(`Fill in ${KIND[kind].fields[0]!.label.toLowerCase()}.`);
      return;
    }
    setSaving(true);
    try {
      await onDesk((api) => api.save(input));
      onClose();
    } catch (error) {
      setTrouble(plain(error));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle>{row ? `Change this ${KIND[kind].one}` : "Write one down"}</DialogTitle>
        <DialogDescription>Fill in what you know. Anything can stay empty except the first box.</DialogDescription>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {!row && (
            <label className="block space-y-1.5">
              <span className="si-label">List</span>
              <KindSelect value={kind} onChange={setKind} />
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            {KIND[kind].fields.map((field, index) => (
              <label key={field.key} className={index === 0 || field.key === "note" ? "col-span-2 block space-y-1.5" : "block space-y-1.5"}>
                <span className="si-label">{field.label}</span>
                <Input
                  autoFocus={index === 0}
                  type={field.type === "day" ? "date" : "text"}
                  inputMode={field.type === "number" ? "decimal" : undefined}
                  placeholder={field.hint}
                  value={values[field.key] ?? ""}
                  onChange={(event) => {
                    setTrouble(null);
                    setValues((now) => ({ ...now, [field.key]: event.target.value }));
                  }}
                />
              </label>
            ))}
          </div>
          {trouble && <p role="alert" className="text-[length:var(--t-12)] text-destructive">{trouble}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{row ? "Save" : `Add ${KIND[kind].one}`}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------- a whole file -- */

const NONE = "none";

export function ImportDialog({ file, onClose }: { file: DeskFilePreview; onClose: () => void }) {
  const [kind, setKind] = useState<DeskKind>(file.kind);
  const [mapping, setMapping] = useState<DeskMapping>(file.mapping);
  const [dayOrder, setDayOrder] = useState<DayOrder>(file.dayOrder);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const fields = KIND[kind].fields;
  const shown = fields.filter((field) => mapping[field.key] !== undefined);
  const sample = useMemo(() => file.sample.slice(0, 4), [file]);

  const add = async () => {
    const api = deskApi();
    if (!api) return;
    setSaving(true);
    try {
      const kept: DeskMapping = Object.fromEntries(
        Object.entries(mapping).filter(([key]) => key === "closed" || fields.some((field) => field.key === key)),
      );
      const { view, added, updated, skipped, reasons } = await api.importFile({ token: file.token, kind, mapping: kept, dayOrder });
      useDesk.setState({ view, trouble: null });
      const said = [added > 0 ? `${added} added` : null, updated > 0 ? `${updated} updated` : null, skipped > 0 ? `${skipped} left out` : null].filter(Boolean).join(", ");
      toast.success(`${KIND[kind].title}: ${said || "nothing new"}`, reasons.length > 0 ? { description: reasons.join(" ") } : undefined);
      onClose();
    } catch (error) {
      setTrouble(plain(error));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>Check the columns</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">
          {file.file}
          {file.sheet ? `, sheet ${file.sheet}` : ""}: {file.total} {file.total === 1 ? "row" : "rows"}. Nothing is on your desk until you add it.
        </DialogDescription>
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="si-label">These are</span>
            <KindSelect value={kind} onChange={setKind} />
          </label>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            {fields.map((field) => (
              <label key={field.key} className="block space-y-1.5">
                <span className="si-label">
                  {field.label}
                  {field.key === "name" && <span className="text-muted-foreground"> (needed)</span>}
                </span>
                <Select
                  value={mapping[field.key] === undefined ? NONE : String(mapping[field.key])}
                  onValueChange={(next) =>
                    setMapping((now) => {
                      const { [field.key]: _old, ...rest } = now;
                      return next === NONE ? rest : { ...rest, [field.key]: Number(next) };
                    })
                  }
                >
                  <SelectTrigger aria-label={`Column for ${field.label}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Not in this file</SelectItem>
                    {file.headers.map((header, index) => (
                      <SelectItem key={index} value={String(index)}>
                        {header || `Column ${index + 1}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            ))}
          </div>
          {mapping.day !== undefined && file.dayOrderUnsure && (
            <fieldset className="si-ask-days">
              <legend>In this file, is {file.sample[0]?.[mapping.day] || "03/04"} written day first or month first?</legend>
              {(["dmy", "mdy"] as const).map((order) => (
                <button key={order} type="button" aria-pressed={dayOrder === order} onClick={() => setDayOrder(order)}>
                  {order === "dmy" ? "Day first" : "Month first"}
                </button>
              ))}
            </fieldset>
          )}
          {shown.length > 0 && (
            <div className="si-sample scrollbar-minimal">
              <table>
                <thead>
                  <tr>{shown.map((field) => <th key={field.key}>{field.label}</th>)}</tr>
                </thead>
                <tbody>
                  {sample.map((cells, index) => (
                    <tr key={index}>{shown.map((field) => <td key={field.key}>{cells[mapping[field.key]!] || "-"}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {trouble && <p role="alert" className="text-[length:var(--t-12)] text-destructive">{trouble}</p>}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={saving || mapping.name === undefined} onClick={() => void add()}>
            Add {file.total} {file.total === 1 ? "row" : "rows"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------- settings -- */

const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY", "INR", "AUD", "CAD", "CHF", "SEK", "SGD", "AED", "SAR", "BRL", "MXN", "ZAR", "KRW", "IDR", "TRY", "PLN"];

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const settings = useDesk((state) => state.view.settings);
  const [quiet, setQuiet] = useState(String(settings.quietDays));
  const [currency, setCurrency] = useState(settings.currency);
  const names = useMemo(() => new Intl.DisplayNames(undefined, { type: "currency" }), []);
  const save = async () => {
    const quietDays = Math.round(Number(quiet));
    try {
      await onDesk((api) => api.settings({ currency, ...(quietDays >= 1 && quietDays <= 90 ? { quietDays } : {}) }));
      onClose();
    } catch (error) {
      toast.error(plain(error));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogTitle>Desk settings</DialogTitle>
        <DialogDescription>These change how the desk counts, not what is on it.</DialogDescription>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="block space-y-1.5">
            <span className="si-label">Currency</span>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger aria-label="Currency" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">
                {[...new Set([settings.currency, ...CURRENCIES])].map((code) => (
                  <SelectItem key={code} value={code}>{names.of(code)} ({code})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1.5">
            <span className="si-label">A quote has gone quiet after this many days</span>
            <Input inputMode="numeric" value={quiet} onChange={(event) => setQuiet(event.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit">Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
