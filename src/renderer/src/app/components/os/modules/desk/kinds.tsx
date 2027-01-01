"use client";

/* What each list on the desk is called, and which boxes it has. Written for
   the person who keeps the list, not for the program that reads it. */

import type { ReactNode } from "react";
import type { DeskField, DeskKind } from "@shared/desk";

export interface DeskFieldWords {
  key: Exclude<DeskField, "closed">;
  label: string;
  type: "text" | "number" | "day";
  hint?: string;
}

export interface DeskKindWords {
  /** The tab. */
  title: string;
  /** One line of it. */
  one: string;
  /** What to bring, said on an empty desk. */
  bring: string;
  /** What ends a line. */
  close: string;
  fields: readonly DeskFieldWords[];
}

const contact = (label = "Who to talk to"): DeskFieldWords => ({ key: "contact", label, type: "text", hint: "Email, phone or name" });
const note: DeskFieldWords = { key: "note", label: "Note", type: "text" };

export const KIND: Record<DeskKind, DeskKindWords> = {
  money: {
    title: "Unpaid invoices",
    one: "invoice",
    bring: "Who owes you, how much, and since when",
    close: "Paid",
    fields: [
      { key: "name", label: "Customer", type: "text" },
      { key: "ref", label: "Invoice number", type: "text" },
      { key: "amount", label: "Amount", type: "number" },
      { key: "day", label: "Due on", type: "day" },
      contact(),
      note,
    ],
  },
  order: {
    title: "Orders",
    one: "order",
    bring: "What you promised, to whom, for which day",
    close: "Delivered",
    fields: [
      { key: "name", label: "Customer", type: "text" },
      { key: "ref", label: "Order number", type: "text" },
      { key: "amount", label: "Value", type: "number" },
      { key: "day", label: "Promised for", type: "day" },
      contact(),
      note,
    ],
  },
  quote: {
    title: "Quotes",
    one: "quote",
    bring: "Quotes you sent that nobody has answered",
    close: "Answered",
    fields: [
      { key: "name", label: "Customer", type: "text" },
      { key: "ref", label: "Quote number", type: "text" },
      { key: "amount", label: "Value", type: "number" },
      { key: "day", label: "Sent on", type: "day" },
      contact(),
      note,
    ],
  },
  stock: {
    title: "Stock",
    one: "item",
    bring: "What you have, and the level you reorder at",
    close: "No longer kept",
    fields: [
      { key: "name", label: "Item", type: "text" },
      { key: "ref", label: "Item code", type: "text" },
      { key: "qty", label: "In stock", type: "number" },
      { key: "min", label: "Reorder at", type: "number" },
      contact("Supplier"),
      note,
    ],
  },
  machine: {
    title: "Machine stops",
    one: "stop",
    bring: "Which machine stopped, for how long, and why",
    close: "Running again",
    fields: [
      { key: "name", label: "Machine", type: "text" },
      { key: "day", label: "Stopped on", type: "day" },
      { key: "hours", label: "Hours lost", type: "number" },
      { key: "note", label: "Reason", type: "text" },
      contact("Who is fixing it"),
    ],
  },
  promise: {
    title: "Promises",
    one: "promise",
    bring: "Who said they would do what, by when",
    close: "Kept",
    fields: [
      { key: "name", label: "What was promised", type: "text" },
      { key: "contact", label: "By whom", type: "text" },
      { key: "day", label: "By when", type: "day" },
      note,
    ],
  },
  renewal: {
    title: "Renewals",
    one: "renewal",
    bring: "Contracts, insurance and licences that run out",
    close: "Renewed",
    fields: [
      { key: "name", label: "What renews", type: "text" },
      { key: "amount", label: "Cost", type: "number" },
      { key: "day", label: "Renews on", type: "day" },
      contact("Supplier"),
      note,
    ],
  },
};

export const KIND_ORDER: readonly DeskKind[] = ["money", "order", "quote", "stock", "machine", "promise", "renewal"];

const G: Record<DeskKind, ReactNode> = {
  /* a banknote with its corner folded over */
  money: <><path d="M2.700 5.700h14.600v8.600H2.700z" /><circle cx="10" cy="10" r="2.100" /><path d="M5.200 8.200v3.600M14.800 8.200v3.600" /></>,
  /* a crate on a pallet */
  order: <><path d="M4 3.900h12v9H4z" /><path d="M8.300 3.900v3.400h3.400V3.900M2.800 16.100h14.400M5.200 13v3M14.800 13v3" /></>,
  /* a sheet that is waiting */
  quote: <><path d="M5 2.900h7l3.200 3.200v11H5z" /><path d="M12 2.900v3.300h3.200M7.700 13.700h.01M10.100 13.700h.01M12.500 13.700h.01" /></>,
  /* shelves, one of them short */
  stock: <><path d="M3.300 3v14M16.700 3v14M3.300 9.300h13.400M3.300 15.300h13.400" /><path d="M5.700 9.300V5.600h3v3.700M8.700 9.300V6.700h2.900v2.600M5.700 15.300v-3h3v3" /></>,
  /* a gear with a tooth missing */
  machine: <><circle cx="10" cy="10" r="2.300" /><path d="M10 3.100v2.100M10 14.800v2.100M3.100 10h2.100M5.100 5.100l1.500 1.500M13.400 13.400l1.500 1.500M5.100 14.900l1.500-1.500M13.400 6.600l1.500-1.500" /><path d="M15 9.200a5 5 0 1 0 0 1.700" /></>,
  /* two hands meeting, as two rings */
  promise: <><circle cx="7.500" cy="10" r="4.200" /><path d="M10.300 6.900a4.200 4.200 0 1 1 0 6.200" /></>,
  /* a page of the calendar coming round again */
  renewal: <><path d="M4 5.300h12v11.200H4zM4 8.700h12M7.300 3.500v3M12.700 3.500v3" /><path d="M12.400 12.500a2.400 2.400 0 1 1-.8-1.800M12.500 10v1.100h-1.200" /></>,
};

export function KindGlyph({ kind, size = 18 }: { kind: DeskKind; size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" className="shrink-0" aria-hidden>
      {G[kind]}
    </svg>
  );
}
