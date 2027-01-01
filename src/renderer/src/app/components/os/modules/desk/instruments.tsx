"use client";

/* The business at a glance. Each figure is drawn the way it behaves: debt
   grows older, days pass, a shelf empties, a machine loses hours. Five equal
   tiles with a number in each would have hidden all of that. */

import { useMemo, type CSSProperties, type ReactNode } from "react";
import { daysUntil, openRows, type DeskBrief, type DeskKind, type DeskRow, type DeskSettings } from "@shared/desk";
import { money, shortMoney } from "@/lib/stores/desk-store";
import { KindGlyph } from "./kinds";

function Instrument({ kind, title, figure, words, onOpen, children }: {
  kind: DeskKind;
  title: string;
  figure: string;
  words: string;
  onOpen: (kind: DeskKind) => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="si-dial" onClick={() => onOpen(kind)} aria-label={`${title}: ${figure}. ${words}`}>
      <span className="si-dial-head">
        <KindGlyph kind={kind} size={17} />
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <b>{figure}</b>
      </span>
      {children}
      <span className="si-dial-words">{words}</span>
    </button>
  );
}

const pct = (part: number, whole: number): string => `${whole > 0 ? (part / whole) * 100 : 0}%`;

export function Instruments({ brief, rows, settings, onOpen }: {
  brief: DeskBrief;
  rows: readonly DeskRow[];
  settings: DeskSettings;
  onOpen: (kind: DeskKind) => void;
}) {
  const { owed } = brief;
  const orders = useMemo(() => openRows(rows, "order").filter((row) => row.day), [rows]);
  const shelves = useMemo(
    () =>
      openRows(rows, "stock")
        .filter((row) => row.min !== undefined && row.min > 0)
        .map((row) => ({ row, level: (row.qty ?? 0) / row.min! }))
        .sort((a, b) => a.level - b.level)
        .slice(0, 5),
    [rows],
  );
  const lost = useMemo(() => {
    const days = Array.from({ length: 14 }, () => 0);
    for (const row of rows) {
      if (row.kind !== "machine" || !row.day) continue;
      const back = -daysUntil(row.day, brief.today);
      if (back >= 0 && back < 14) days[13 - back]! += row.hours ?? 0;
    }
    return days;
  }, [rows, brief.today]);
  const mostLost = Math.max(1, ...lost);
  const change = brief.machines.hours - brief.machines.before;

  return (
    <div className="si-dials">
      {owed.count > 0 && (
        <Instrument
          kind="money"
          title="Owed to you"
          figure={shortMoney(owed.total, settings.currency)}
          words={owed.late > 0 ? `${money(owed.late, settings.currency)} is past its day` : "Nothing is past its day"}
          onOpen={onOpen}
        >
          <span className="si-ages" aria-hidden>
            <i data-age="0" style={{ width: pct(owed.notDue, owed.total) }} title="Not due yet" />
            <i data-age="1" style={{ width: pct(owed.d30, owed.total) }} title="Up to 30 days late" />
            <i data-age="2" style={{ width: pct(owed.d60, owed.total) }} title="31 to 60 days late" />
            <i data-age="3" style={{ width: pct(owed.older, owed.total) }} title="Over 60 days late" />
          </span>
        </Instrument>
      )}
      {brief.orders.open > 0 && (
        <Instrument
          kind="order"
          title="Orders to deliver"
          figure={String(brief.orders.open)}
          words={[brief.orders.late > 0 ? `${brief.orders.late} late` : "None late", `${brief.orders.thisWeek} due in the next 7 days`].join(", ")}
          onOpen={onOpen}
        >
          {/* two weeks either side of today; every order stands on its day */}
          <span className="si-track" aria-hidden>
            <u />
            {orders.slice(0, 80).map((row) => {
              const left = Math.max(-14, Math.min(14, daysUntil(row.day!, brief.today)));
              return <i key={row.id} data-late={left < 0 || undefined} style={{ left: `${((left + 14) / 28) * 100}%` }} />;
            })}
          </span>
        </Instrument>
      )}
      {brief.quotes.open > 0 && (
        <Instrument
          kind="quote"
          title="Quotes out"
          figure={shortMoney(brief.quotes.value, settings.currency)}
          words={brief.quotes.quiet > 0 ? `${brief.quotes.quiet} of ${brief.quotes.open} have gone quiet` : `${brief.quotes.open} waiting, none quiet yet`}
          onOpen={onOpen}
        >
          <span className="si-pips" aria-hidden>
            {Array.from({ length: Math.min(28, brief.quotes.open) }, (_, index) => (
              <i key={index} data-quiet={index < brief.quotes.quiet || undefined} />
            ))}
          </span>
        </Instrument>
      )}
      {brief.stock.watched > 0 && (
        <Instrument
          kind="stock"
          title="Stock"
          figure={brief.stock.low === 0 ? "Fine" : `${brief.stock.low} low`}
          words={shelves[0] && brief.stock.low > 0 ? `${shelves[0].row.name} is the lowest` : `${brief.stock.watched} items watched`}
          onOpen={onOpen}
        >
          <span className="si-shelves" aria-hidden>
            {shelves.map(({ row, level }) => (
              <span key={row.id} data-low={level <= 1 || undefined}>
                <em>{row.name}</em>
                <i style={{ "--level": Math.min(1, level / 2) } as CSSProperties} />
              </span>
            ))}
          </span>
        </Instrument>
      )}
      {(brief.machines.hours > 0 || brief.machines.before > 0 || brief.machines.stopped > 0) && (
        <Instrument
          kind="machine"
          title="Hours lost this week"
          figure={String(Math.round(brief.machines.hours * 10) / 10)}
          words={[
            change === 0 ? "Same as the week before" : `${Math.abs(Math.round(change * 10) / 10)} ${change > 0 ? "more" : "fewer"} than the week before`,
            brief.machines.worst ? `mostly ${brief.machines.worst}` : null,
          ].filter(Boolean).join(", ")}
          onOpen={onOpen}
        >
          <span className="si-lost" aria-hidden>
            {lost.map((hours, index) => (
              <i key={index} data-week={index >= 7 ? "this" : "last"} style={{ "--h": hours / mostLost } as CSSProperties} data-none={hours === 0 || undefined} />
            ))}
          </span>
        </Instrument>
      )}
    </div>
  );
}
