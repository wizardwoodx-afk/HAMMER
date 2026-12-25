"use client";

/* ============================================================================
   AUDIT - everything the agents did, on one dial
   ----------------------------------------------------------------------------
   A ring is a day, today on the outside, and the hours run round it from
   midnight at the top. Work done at the same hour every day lines up as a
   spoke; a bad night shows as a red patch. The list beside it is the same
   entries in words, and the two point at each other.

   What is recorded and what is sealed are kept apart: the entries come from
   the chats and are always here, the seal comes from the signed ledger and
   says so when it is missing.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { toast } from "@/lib/orbit-toast";
import type { AuditSummary } from "@shared/audit";
import { CircleAlert, Download, Search } from "@/components/ui/icons";
import { useBootData } from "@/lib/stores/os-boot-store";
import { KIND_COLOR, KIND_LABEL, type WorkKind } from "@/lib/work-record";
import { cn } from "@/lib/utils";
import { Face, useCastRuns } from "../live/cast";
import { spell } from "../live/score";
import { openChat } from "../live/open-chat";
import { arc, dayName, dayStart, entriesFromLedger, entriesFromWork, marksFor, sealReason, type Entry } from "./entries";
import "../live/live.css";
import "./audit.css";

const SPANS = [7, 14, 30] as const;

/* ——— download: the entries on screen, as a file you keep ——— */

function saveTextFile(name: string, body: string, type: string): void {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}
const PAGE = 60;

export function AuditRecord() {
  const ledger = useBootData().auditEvents;
  const { runs, ready, people, who } = useCastRuns();
  const [now] = useState(() => Date.now());
  const [source, setSource] = useState<"work" | "ledger">("work");
  const [days, setDays] = useState<(typeof SPANS)[number]>(14);
  const [kind, setKind] = useState<WorkKind | null>(null);
  const [agent, setAgent] = useState<string | null>(null);
  const [troubled, setTroubled] = useState(false);
  const [words, setWords] = useState("");
  const [over, setOver] = useState<string | null>(null);
  const [room, setRoom] = useState(PAGE);
  const list = useRef<HTMLDivElement>(null);

  const all = useMemo(
    () => (source === "ledger" ? entriesFromLedger(ledger) : entriesFromWork(runs)),
    [source, ledger, runs],
  );
  const recent = useMemo(() => {
    const floor = dayStart(now) - (days - 1) * 86_400_000;
    return all.filter((entry) => entry.at >= floor);
  }, [all, days, now]);
  const query = words.trim().toLowerCase();
  const shown = recent.filter(
    (entry) =>
      (!kind || entry.kind === kind) &&
      (!agent || entry.agentId === agent) &&
      (!troubled || entry.failed) &&
      (!query || `${entry.title} ${entry.context} ${entry.actor ?? who(entry.agentId).name}`.toLowerCase().includes(query)),
  );
  const problems = recent.filter((entry) => entry.failed).length;
  const kinds = [...new Set(recent.map((entry) => entry.kind))];
  const present = people.filter((person) => recent.some((entry) => entry.agentId === person.id));

  /* a mark that is pressed brings its line into view */
  const show = useCallback(
    (entry: Entry) => {
      const index = shown.findIndex((row) => row.id === entry.id);
      if (index >= room) setRoom(index + 20);
      setOver(entry.id);
      requestAnimationFrame(() =>
        list.current?.querySelector(`[data-entry="${CSS.escape(entry.id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }),
      );
    },
    [shown, room],
  );

  /* download exactly what is on screen — filters included — so the file
     and the page can never disagree about what was recorded */
  const saveEntries = (format: "json" | "csv") => {
    const stamp = new Date(now).toISOString().slice(0, 10);
    const rows = shown.map((entry) => ({
      time: new Date(entry.at).toISOString(),
      kind: KIND_LABEL[entry.kind],
      title: entry.title,
      context: entry.context,
      who: entry.actor ?? who(entry.agentId).name,
      failed: entry.failed,
      ...(entry.why ? { why: entry.why } : {}),
      ...(entry.took !== null ? { tookMs: entry.took } : {}),
    }));
    if (format === "json") {
      saveTextFile(`selfimpulse-audit-${stamp}.json`, JSON.stringify(rows, null, 2), "application/json");
    } else {
      const head = ["time", "kind", "title", "context", "who", "failed", "why", "tookMs"];
      const lines = rows.map((row) =>
        [row.time, row.kind, row.title, row.context, row.who, String(row.failed), row.why ?? "", row.tookMs !== undefined ? String(row.tookMs) : ""]
          .map(csvCell)
          .join(","),
      );
      saveTextFile(`selfimpulse-audit-${stamp}.csv`, [head.join(","), ...lines].join("\n"), "text/csv");
    }
    toast.success(`Audit entries downloaded (${format.toUpperCase()})`, {
      description: `${rows.length.toLocaleString()} ${rows.length === 1 ? "entry" : "entries"}`,
    });
  };

  if (!ready && all.length === 0) {
    return (
      <div role="status" aria-label="Loading" className="si-audit">
        <span className="si-wait mx-auto aspect-square w-full max-w-[420px] rounded-full" />
        <div className="space-y-3">
          {Array.from({ length: 7 }, (_, index) => (
            <span key={index} className="si-wait block h-11 rounded-xl" style={{ "--at": index } as CSSProperties} />
          ))}
        </div>
      </div>
    );
  }

  let heading = "";
  return (
    <div className="si-audit">
      <div className="si-audit-left">
        <Dial entries={recent} shown={shown} now={now} days={days} over={over} onOver={setOver} onPick={show}>
          <b>{shown.length.toLocaleString()}</b>
          <span>{shown.length === 1 ? "entry" : "entries"}</span>
        </Dial>
        <div role="group" aria-label="How far back" className="flex justify-center">
          {SPANS.map((span) => (
            <button key={span} type="button" aria-pressed={span === days} onClick={() => setDays(span)} className="si-audit-tab">
              {span} days
            </button>
          ))}
        </div>
        <Seal />
      </div>

      <div className="min-w-0">
        <div className="si-audit-tools">
          <label className="si-field flex h-9 min-w-0 flex-1 items-center gap-2 px-3">
            <Search className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
            <input
              value={words}
              onChange={(event) => setWords(event.target.value)}
              placeholder="Find an entry"
              aria-label="Find an entry"
              className="composer-quiet min-w-0 flex-1 bg-transparent text-[length:var(--t-13)] outline-none placeholder:text-muted-foreground"
            />
          </label>
          <span className="flex shrink-0 items-center gap-1" role="group" aria-label="Download entries">
            <button
              type="button"
              disabled={shown.length === 0}
              onClick={() => saveEntries("json")}
              className="si-audit-tab inline-flex items-center gap-1.5 disabled:opacity-40"
              title="Download the entries on screen as JSON"
            >
              <Download className="size-3.5" strokeWidth={1.8} aria-hidden />
              JSON
            </button>
            <button
              type="button"
              disabled={shown.length === 0}
              onClick={() => saveEntries("csv")}
              className="si-audit-tab disabled:opacity-40"
              title="Download the entries on screen as CSV"
            >
              CSV
            </button>
          </span>
          {ledger.length > 0 && (
            <div role="group" aria-label="Record" className="flex shrink-0">
              {(["work", "ledger"] as const).map((id) => (
                <button key={id} type="button" aria-pressed={source === id} onClick={() => setSource(id)} className="si-audit-tab">
                  {id === "work" ? "Agent work" : "Signed ledger"}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="si-audit-picks">
          {problems > 0 && (
            <button type="button" aria-pressed={troubled} onClick={() => setTroubled((value) => !value)} style={{ "--k": "var(--destructive)" } as CSSProperties}>
              <i aria-hidden />
              {problems} {problems === 1 ? "problem" : "problems"}
            </button>
          )}
          {kinds.length > 1 &&
            kinds.map((id) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(kind === id ? null : id)} style={{ "--k": KIND_COLOR[id] } as CSSProperties}>
                <i aria-hidden />
                {KIND_LABEL[id]}
              </button>
            ))}
          {present.length > 1 && (
            <span role="group" aria-label="Agent" className="ml-auto flex gap-0.5">
              {present.slice(0, 7).map((person) => (
                <button key={person.id} type="button" className="si-audit-face" aria-label={person.name} title={person.name} aria-pressed={agent === person.id} data-dim={(agent !== null && agent !== person.id) || undefined} onClick={() => setAgent(agent === person.id ? null : person.id)}>
                  <Face person={person} size={24} />
                </button>
              ))}
            </span>
          )}
        </div>

        <div ref={list} className="si-audit-list" onPointerLeave={() => setOver(null)}>
          {shown.length === 0 && (
            <p className="py-14 text-center text-[length:var(--t-13)] text-muted-foreground">
              {recent.length === 0 ? `Nothing was recorded in the last ${days} days.` : "No entry matches that."}
            </p>
          )}
          {shown.slice(0, room).map((entry) => {
            const day = dayName(entry.at, now);
            const first = day !== heading;
            heading = day;
            const person = who(entry.agentId);
            return (
              <div key={entry.id}>
                {first && <h2>{day}</h2>}
                <button
                  type="button"
                  data-entry={entry.id}
                  data-over={over === entry.id || undefined}
                  data-failed={entry.failed || undefined}
                  disabled={!entry.run}
                  onPointerEnter={() => setOver(entry.id)}
                  onFocus={() => setOver(entry.id)}
                  onClick={() => entry.run && openChat(entry.run)}
                  style={{ "--k": entry.failed ? "var(--destructive)" : KIND_COLOR[entry.kind] } as CSSProperties}
                  className="si-entry"
                >
                  <time>{new Date(entry.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}</time>
                  <i aria-hidden />
                  <span className="min-w-0 flex-1">
                    <b>{entry.title}</b>
                    <span>
                      {entry.actor ?? person.name}
                      {entry.context && ` in ${entry.context}`}
                    </span>
                    {entry.why && <span className="text-destructive">{entry.why}</span>}
                  </span>
                  {entry.failed ? (
                    <CircleAlert className="size-4 shrink-0 text-destructive" strokeWidth={1.9} aria-label="Problem" />
                  ) : (
                    entry.took !== null && entry.took >= 1000 && <span className="si-entry-took">{spell(entry.took)}</span>
                  )}
                </button>
              </div>
            );
          })}
          {shown.length > room && (
            <button type="button" onClick={() => setRoom((value) => value + PAGE)} className="si-key mx-auto my-4 block h-8 px-4 text-[length:var(--t-12)] font-medium">
              Show {Math.min(PAGE, shown.length - room)} more
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ——— the dial ——— */

function Dial({
  entries,
  shown,
  now,
  days,
  over,
  onOver,
  onPick,
  children,
}: {
  entries: Entry[];
  shown: Entry[];
  now: number;
  days: number;
  over: string | null;
  onOver: (id: string | null) => void;
  onPick: (entry: Entry) => void;
  children: React.ReactNode;
}) {
  const inner = 62;
  const outer = 172;
  const gap = (outer - inner) / days;
  const marks = useMemo(() => marksFor(entries, now, days), [entries, now, days]);
  const kept = useMemo(() => new Set(shown.map((entry) => entry.id)), [shown]);
  const radius = (ring: number) => outer - gap * (ring + 0.5);
  const turn = (now - dayStart(now)) / 86_400_000;
  const held = marks.find((mark) => mark.entry.id === over);
  return (
    <div className="si-dial" onPointerLeave={() => onOver(null)}>
      <svg viewBox="-200 -200 400 400" role="img" aria-label={`${shown.length} entries across ${days} days`}>
        {Array.from({ length: days }, (_, ring) => (
          <circle key={ring} r={radius(ring)} className="si-dial-ring" data-held={held?.ring === ring || undefined} />
        ))}
        {[0, 6, 12, 18].map((hour) => {
          const angle = (hour / 24) * Math.PI * 2 - Math.PI / 2;
          return (
            <text key={hour} x={Math.cos(angle) * 187} y={Math.sin(angle) * 187 + 3.5} textAnchor="middle" className="si-dial-hour">
              {hour === 0 ? "midnight" : hour === 12 ? "noon" : hour}
            </text>
          );
        })}
        <g transform={`rotate(${turn * 360})`} className="si-dial-now">
          <line y1={-inner + 4} y2={-outer - 3} />
          <circle cy={-outer - 3} r="2.6" />
        </g>
        {marks.map((mark, index) => (
          <path
            key={mark.entry.id}
            d={arc(radius(mark.ring), mark.from, mark.sweep)}
            className="si-dial-mark"
            data-off={!kept.has(mark.entry.id) || undefined}
            data-held={over === mark.entry.id || undefined}
            style={
              {
                "--k": mark.entry.failed ? "var(--destructive)" : KIND_COLOR[mark.entry.kind],
                "--at": Math.min(index, 60),
                strokeWidth: Math.max(2.6, gap * 0.62),
              } as CSSProperties
            }
            onPointerEnter={() => onOver(mark.entry.id)}
            onClick={() => onPick(mark.entry)}
          />
        ))}
      </svg>
      <div className="si-dial-heart">
        {held ? (
          <>
            <b className="text-[1.25rem]!">
              {new Date(held.entry.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}
            </b>
            <span>{dayName(held.entry.at, now)}</span>
          </>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

/* ——— the seal ——— */

function Seal() {
  const [summary, setSummary] = useState<AuditSummary | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const read = useCallback(async () => {
    try {
      setSummary((await window.selfimpulse?.auditSummary?.()) ?? null);
    } catch {
      setSummary(null);
    }
  }, []);
  useEffect(() => void read(), [read]);

  if (summary === undefined) return <span className="si-wait block h-[76px] rounded-[18px]" />;
  const seal = summary?.runtimeIntegrity;
  const sealed = Boolean(seal?.ok && seal.entries > 0);
  const waiting = Boolean(seal?.ok && seal.entries === 0);

  const check = async () => {
    setChecking(true);
    try {
      await window.selfimpulse?.auditVerify?.();
      await read();
    } catch (error) {
      toast.error("The seal could not be checked", { description: error instanceof Error ? error.message : undefined });
    } finally {
      setChecking(false);
    }
  };
  const save = async () => {
    try {
      const result = await window.selfimpulse?.auditExport?.();
      if (result?.path) toast.success("Signed copy saved", { description: result.path });
    } catch (error) {
      toast.error("The signed copy could not be saved", { description: error instanceof Error ? error.message : undefined });
    }
  };

  return (
    <section aria-label="Seal" className="si-seal" data-sealed={sealed || undefined}>
      <svg viewBox="0 0 44 44" className="size-11 shrink-0" aria-hidden>
        <path className="si-seal-wax" d="M22.00 4.60Q27.85 0.17 30.70 6.93Q37.98 6.02 37.07 13.30Q43.83 16.15 39.40 22.00Q43.83 27.85 37.07 30.70Q37.98 37.98 30.70 37.07Q27.85 43.83 22.00 39.40Q16.15 43.83 13.30 37.07Q6.02 37.98 6.93 30.70Q0.17 27.85 4.60 22.00Q0.17 16.15 6.93 13.30Q6.02 6.02 13.30 6.93Q16.15 0.17 22.00 4.60Z" />
        {sealed ? <path className="si-seal-press" d="m15 22.500 4.8 4.8 9.400-10" /> : <path className="si-seal-press" d="M22 14.500v9M22 28.700v.1" />}
      </svg>
      <div className="min-w-0 flex-1">
        <p className="text-[length:var(--t-13)] font-medium text-foreground">
          {sealed ? "Recorded and sealed" : waiting ? "Recorded, first seal pending" : "Recorded, not sealed"}
        </p>
        <p className="mt-0.5 text-[length:var(--t-12)] leading-snug text-muted-foreground">
          {sealed
            ? `${seal!.entries.toLocaleString()} signed entries, unchanged since they were written.`
            : waiting
              ? "Signing starts with the next action an agent takes."
              : sealReason(seal?.reason)}
        </p>
        <div className="mt-2 flex gap-3 text-[length:var(--t-12)] font-medium">
          <button type="button" onClick={() => void check()} disabled={checking} className="si-seal-do">
            {checking ? "Checking" : "Check again"}
          </button>
          {sealed && (
            <button type="button" onClick={() => void save()} className={cn("si-seal-do inline-flex items-center gap-1")}>
              <Download className="size-3.5" strokeWidth={1.8} aria-hidden />
              Save a signed copy
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
