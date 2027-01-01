"use client";

/* ============================================================================
   DESK - the lists a person who runs a business looks at every morning
   ----------------------------------------------------------------------------
   The page opens with a sentence, because "three things need you" is the
   answer and a dashboard is only the working. Under it, the things themselves,
   each with one next step. Beside it, the business drawn small. Below, the
   lists, plain as a ledger.
   ========================================================================= */

import { PageTitle } from "@/components/os/primitives/page-title";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  daysUntil,
  isResting,
  localDay,
  openRows,
  type DeskFilePreview,
  type DeskKind,
  type DeskLine,
  type DeskRow,
} from "@shared/desk";
import { Check, Pencil, Plus, RefreshCw, Settings, Trash2, Upload } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PageBody, PageScroll } from "@/components/os/primitives";
import {
  dayWords,
  deskApi,
  money,
  onDesk,
  plain,
  useDeskBrief,
  useDeskFeed,
} from "@/lib/stores/desk-store";
import { SidePanel, useSideHost } from "../../shell/side-panel";
import { openChat } from "../live/open-chat";
import { ImportDialog, RowDialog, SettingsDialog } from "./dialogs";
import { followUp } from "./follow-up";
import { Instruments } from "./instruments";
import { KIND, KIND_ORDER, KindGlyph } from "./kinds";
import "./desk.css";

const COUNT = ["Nothing", "One thing", "Two things", "Three things", "Four things", "Five things", "Six things", "Seven things", "Eight things", "Nine things"];

const ASK: Record<DeskKind, string> = {
  money: "Write the reminder",
  order: "Write the update",
  quote: "Ask how it stands",
  stock: "Write to the supplier",
  machine: "Help me fix it",
  promise: "Remind them",
  renewal: "Prepare it",
};

function report(error: unknown): void {
  toast.error(plain(error));
}

export function DeskModule() {
  const { view, ready, trouble } = useDeskFeed();
  const brief = useDeskBrief();
  const beside = useSideHost((state) => state.host);
  const [list, setList] = useState<DeskKind | null>(null);
  const [file, setFile] = useState<DeskFilePreview | null>(null);
  const [editing, setEditing] = useState<{ row: DeskRow | null; kind: DeskKind } | null>(null);
  const [settings, setSettings] = useState(false);
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const { currency } = view.settings;

  const kinds = KIND_ORDER.filter((kind) => view.rows.some((row) => row.kind === kind));
  const shown = list && kinds.includes(list) ? list : (kinds[0] ?? null);

  const openFile = useCallback(async () => {
    const api = deskApi();
    if (!api) return;
    setOpening(true);
    try {
      setFile(await api.openFile());
    } catch (error) {
      report(error);
    } finally {
      setOpening(false);
    }
  }, []);

  const ask = async (line: DeskLine) => {
    setBusy(line.rows[0]!);
    try {
      const chat = await followUp(line, view.rows, view.settings);
      toast(line.title, {
        description: "It is being written now. Nothing is sent until you send it.",
        action: { label: "Open", onClick: () => openChat(chat) },
      });
    } catch (error) {
      report(error);
    } finally {
      setBusy(null);
    }
  };

  const closeAll = async (rows: readonly string[], closed: boolean) => {
    for (const id of rows) await onDesk((api) => api.close({ id, closed }));
  };

  const finish = (line: DeskLine) => {
    void closeAll(line.rows, true)
      .then(() =>
        toast(`${KIND[line.kind].close}: ${line.title}`, {
          action: {
            label: "Undo",
            onClick: () => void closeAll(line.rows, false).catch(report),
          },
        }),
      )
      .catch(report);
  };

  const count = brief.lines.length;
  const resting = view.rows.filter((row) => !row.closedOn && isResting(row, brief.today)).length;

  return (
    <PageScroll>
      <PageBody className="max-w-4xl pt-8">
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 flex-[1_1_18rem]">
            <PageTitle className="si-headline font-serif text-[2.125rem] leading-[1.12] text-balance">
              {!ready ? "Reading your desk" : brief.empty ? "Put your lists on the desk" : `${COUNT[count] ?? `${count} things`} ${count === 1 ? "needs" : "need"} you today`}
            </PageTitle>
            <p className="mt-2 max-w-[56ch] text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
              {trouble ??
                (brief.empty
                  ? "Bring the spreadsheets you already keep. Each morning the desk tells you what is late, who owes you and what is running out."
                  : [
                      new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }),
                      resting > 0 ? `${resting} already followed up and resting` : null,
                    ].filter(Boolean).join(". ") + ".")}
            </p>
          </div>
          {!brief.empty && (
            <div className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="sm" aria-label="Desk settings" className="size-9 p-0 text-muted-foreground" onClick={() => setSettings(true)}>
                    <Settings className="size-4" strokeWidth={1.7} aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Desk settings</TooltipContent>
              </Tooltip>
              <Button variant="outline" disabled={opening} onClick={() => void openFile()}>
                <Upload className="size-4" strokeWidth={1.7} aria-hidden />
                Bring a file
              </Button>
              <Button onClick={() => setEditing({ row: null, kind: shown ?? "money" })}>
                <Plus className="size-4" strokeWidth={1.9} aria-hidden />
                Write one down
              </Button>
            </div>
          )}
        </header>

        {ready && brief.empty && !trouble && (
          <Beginning opening={opening} onFile={() => void openFile()} onWrite={(kind) => setEditing({ row: null, kind })} />
        )}

        {!brief.empty && (
          <>
            {count === 0 ? (
              <p className="mt-10 max-w-[52ch] text-[length:var(--t-14)] leading-relaxed text-muted-foreground">
                Every order is on its day and nobody is late with a payment. The desk will speak up when that changes.
              </p>
            ) : (
              <ol className="si-calls" aria-label="What needs you">
                {brief.lines.slice(0, 12).map((line) => (
                  <li key={line.rows.join()} data-tone={line.tone}>
                    <span className="si-call-mark"><KindGlyph kind={line.kind} size={19} /></span>
                    <span className="min-w-0 flex-1">
                      <b>{line.title}</b>
                      <span>{line.detail}</span>
                    </span>
                    {line.amount !== undefined && <span className="si-call-sum">{money(line.amount, currency)}</span>}
                    <span className="si-call-do">
                      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void ask(line)}>
                        {busy === line.rows[0] ? "Starting" : ASK[line.kind]}
                      </Button>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button type="button" aria-label={`${KIND[line.kind].close}: ${line.title}`} onClick={() => finish(line)}>
                            <Check className="size-4" strokeWidth={2} aria-hidden />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>{KIND[line.kind].close}</TooltipContent>
                      </Tooltip>
                    </span>
                  </li>
                ))}
              </ol>
            )}

            {!beside && (
              <div className="mt-10">
                <Instruments brief={brief} rows={view.rows} settings={view.settings} onOpen={setList} />
              </div>
            )}

            {shown && (
              <section aria-label="Lists" className="mt-12">
                <div role="tablist" aria-label="Which list" className="si-lists-tabs scrollbar-minimal">
                  {kinds.map((kind) => (
                    <button key={kind} type="button" role="tab" aria-selected={shown === kind} onClick={() => setList(kind)}>
                      {KIND[kind].title}
                      <span>{openRows(view.rows, kind).length}</span>
                    </button>
                  ))}
                </div>
                <Ledger kind={shown} rows={view.rows} currency={currency} onEdit={(row) => setEditing({ row, kind: row.kind })} />
              </section>
            )}
          </>
        )}
      </PageBody>

      {!brief.empty && (
        <SidePanel name="desk" label="The business at a glance" initial={340}>
          <div className="scrollbar-minimal h-full overflow-y-auto overscroll-contain p-3">
            <h2 className="px-2 pb-2 pt-2 font-serif text-[1.25rem] text-foreground">At a glance</h2>
            <Instruments brief={brief} rows={view.rows} settings={view.settings} onOpen={setList} />
            <MorningCall />
          </div>
        </SidePanel>
      )}

      {file && <ImportDialog file={file} onClose={() => setFile(null)} />}
      {editing && <RowDialog row={editing.row} kind={editing.kind} onClose={() => setEditing(null)} />}
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
    </PageScroll>
  );
}

/* ------------------------------------------------------------- beginning -- */

function Beginning({ opening, onFile, onWrite }: { opening: boolean; onFile: () => void; onWrite: (kind: DeskKind) => void }) {
  return (
    <>
      <div className="mt-7 flex flex-wrap items-center gap-2">
        <Button disabled={opening} onClick={onFile}>
          <Upload className="size-4" strokeWidth={1.8} aria-hidden />
          Bring a spreadsheet
        </Button>
        <p className="px-2 text-[length:var(--t-12)] text-muted-foreground">Excel or CSV, straight from your accounting or order program.</p>
      </div>
      <h2 className="mt-12 text-[length:var(--t-14)] font-medium text-foreground">Or start with one line</h2>
      <ul className="si-start">
        {KIND_ORDER.map((kind) => (
          <li key={kind}>
            <button type="button" onClick={() => onWrite(kind)}>
              <KindGlyph kind={kind} size={22} />
              <span>
                <b>{KIND[kind].title}</b>
                <span>{KIND[kind].bring}</span>
              </span>
              <Plus className="size-4" strokeWidth={1.8} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-6 max-w-[60ch] text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
        The desk is a file on this computer. Your agents can read it when you ask them about your business, and they ask before they write on it.
      </p>
    </>
  );
}

/* ---------------------------------------------------------- morning call -- */

const MORNING = "Morning brief from the desk";

function MorningCall() {
  const [state, setState] = useState<"reading" | "off" | "busy" | "on">("reading");
  useEffect(() => {
    let here = true;
    void Promise.resolve(window.selfimpulse?.listSchedules?.() ?? [])
      .then((all) => here && setState(all.some((one) => one.title === MORNING && one.enabled) ? "on" : "off"))
      .catch(() => here && setState("off"));
    return () => {
      here = false;
    };
  }, []);
  const set = async (on: boolean) => {
    const api = window.selfimpulse;
    if (!api?.createSchedule) return;
    setState("busy");
    try {
      const already = (await api.listSchedules()).find((schedule) => schedule.title === MORNING);
      if (already) await api.updateSchedule(already.id, { enabled: on });
      else if (on) {
        await api.createSchedule({
          title: MORNING,
          prompt:
            "Read my desk with the desk_read tool. In at most eight short lines tell me what is late, who owes money and how much, what is running out, and which machine cost the most hours. Put the most urgent first. End with the one thing you would do first and why. Use only figures from the desk. Do not send or change anything.",
          cron: "0 8 * * 1-6",
          permissionMode: "manual",
        });
      }
      setState(on ? "on" : "off");
    } catch (error) {
      setState(on ? "off" : "on");
      report(error);
    }
  };
  return (
    <div className="si-morning">
      <p>
        <b>Read it to me at 8</b>
        <span>{state === "on" ? "On, Monday to Saturday. Change the time in Automations." : "A short brief every working morning, waiting when you sit down."}</span>
      </p>
      <Button size="sm" variant="outline" disabled={state === "busy" || state === "reading"} onClick={() => void set(state !== "on")}>
        {state === "on" ? "Turn off" : "Turn on"}
      </Button>
    </div>
  );
}

/* ---------------------------------------------------------------- ledger -- */

function Ledger({ kind, rows, currency, onEdit }: { kind: DeskKind; rows: readonly DeskRow[]; currency: string; onEdit: (row: DeskRow) => void }) {
  const [all, setAll] = useState(false);
  const today = localDay();
  const open = useMemo(() => openRows(rows, kind), [rows, kind]);
  const closed = useMemo(() => rows.filter((row) => row.kind === kind && row.closedOn), [rows, kind]);
  const fields = KIND[kind].fields.filter((field) => field.key !== "name" && field.key !== "contact" && field.key !== "note");
  const shown = all ? [...open, ...closed] : open.slice(0, 25);

  const late = (row: DeskRow): boolean => {
    if (row.closedOn) return false;
    if (kind === "stock") return row.min !== undefined && (row.qty ?? 0) <= row.min;
    return kind !== "quote" && kind !== "machine" && row.day !== undefined && daysUntil(row.day, today) < 0;
  };

  return (
    <div className="si-ledger">
      <table>
        <thead>
          <tr>
            <th>{KIND[kind].fields[0]!.label}</th>
            {fields.map((field) => <th key={field.key} data-end={field.type !== "text" || undefined}>{field.label}</th>)}
            <th><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} data-closed={row.closedOn ? true : undefined}>
              <td>
                <b>{row.name}</b>
                {(row.contact || row.note || row.chase) && (
                  <span>
                    {[row.contact, row.note, row.chase && !row.closedOn ? `followed up, back on ${dayWords(row.chase.nextOn)}` : null].filter(Boolean).join(", ")}
                  </span>
                )}
              </td>
              {fields.map((field) => {
                const value = row[field.key];
                return (
                  <td key={field.key} data-end={field.type !== "text" || undefined} data-late={(field.type === "day" || field.key === "qty") && late(row) ? true : undefined}>
                    {value === undefined ? "" : field.key === "amount" ? money(Number(value), currency) : field.type === "day" ? dayWords(String(value)) : String(value)}
                  </td>
                );
              })}
              <td>
                <span className="si-ledger-do">
                  <button type="button" aria-label={row.closedOn ? `Open ${row.name} again` : `${KIND[kind].close}: ${row.name}`} title={row.closedOn ? "Open again" : KIND[kind].close} onClick={() => void onDesk((api) => api.close({ id: row.id, closed: !row.closedOn })).catch(report)}>
                    {row.closedOn ? <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden /> : <Check className="size-3.5" strokeWidth={2} aria-hidden />}
                  </button>
                  <button type="button" aria-label={`Change ${row.name}`} title="Change" onClick={() => onEdit(row)}>
                    <Pencil className="size-3.5" strokeWidth={1.8} aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${row.name}`}
                    title="Remove"
                    onClick={() =>
                      void onDesk((api) => api.remove({ id: row.id }))
                        .then(() =>
                          toast(`${row.name} removed`, {
                            action: {
                              label: "Undo",
                              onClick: () => {
                                const { id: _id, createdAt: _c, updatedAt: _u, chase: _h, by: _b, source: _s, closedOn: _d, ...back } = row;
                                void onDesk((api) => api.save(back)).catch(report);
                              },
                            },
                          }),
                        )
                        .catch(report)
                    }
                  >
                    <Trash2 className="size-3.5" strokeWidth={1.8} aria-hidden />
                  </button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length === 0 && <p className="px-3 py-6 text-[length:var(--t-13)] text-muted-foreground">Nothing open here.</p>}
      {!all && (open.length > 25 || closed.length > 0) && (
        <button type="button" className="si-ledger-more" onClick={() => setAll(true)}>
          Show {open.length > 25 ? `all ${open.length + closed.length}` : `${closed.length} finished`}
        </button>
      )}
    </div>
  );
}

export default DeskModule;
