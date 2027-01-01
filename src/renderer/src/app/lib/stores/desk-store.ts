/* ============================================================================
   The desk on screen: one copy of the lists, shared by the Desk page, the
   sidebar and Home. Every write answers with the whole new view, so nothing
   here has to guess what the backend did with it.
   ========================================================================= */

import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { DESK_DEFAULTS, localDay, readBrief, type DeskApi, type DeskBrief, type DeskView } from "@shared/desk";

interface DeskState {
  view: DeskView;
  ready: boolean;
  /** Set when the desk could not be read, in words for a person. */
  trouble: string | null;
}

export const useDesk = create<DeskState>(() => ({
  view: { settings: DESK_DEFAULTS, rows: [], signoffs: {} },
  ready: false,
  trouble: null,
}));

export function deskApi(): DeskApi | null {
  return (typeof window === "undefined" ? undefined : window.selfimpulse?.agentSystems?.desk) ?? null;
}

export async function loadDesk(): Promise<void> {
  const api = deskApi();
  if (!api) {
    useDesk.setState({ ready: true, trouble: "The desk opens in the desktop app." });
    return;
  }
  try {
    useDesk.setState({ view: await api.get(), ready: true, trouble: null });
  } catch (error) {
    useDesk.setState({ ready: true, trouble: plain(error) });
  }
}

/** Runs one write and puts what came back on screen. Throws in plain words. */
export async function onDesk(write: (api: DeskApi) => Promise<DeskView>): Promise<void> {
  const api = deskApi();
  if (!api) throw new Error("The desk opens in the desktop app.");
  try {
    useDesk.setState({ view: await write(api), trouble: null });
  } catch (error) {
    throw new Error(plain(error), { cause: error });
  }
}

/** Electron wraps a handler's message; only the message is for the person. */
export function plain(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "");
}

/** Reads the desk now, and again when the window comes back to the front: an
 *  agent may have written on it while the person was away. */
export function useDeskFeed(): DeskState {
  const state = useDesk();
  useEffect(() => {
    void loadDesk();
    const again = () => void loadDesk();
    window.addEventListener("focus", again);
    const off = window.selfimpulse?.onTaskEvent?.((event) => {
      if (event.type === "status") again();
    });
    return () => {
      window.removeEventListener("focus", again);
      off?.();
    };
  }, []);
  return state;
}

export function useDeskBrief(): DeskBrief {
  const view = useDesk((state) => state.view);
  return useMemo(() => readBrief(view, localDay()), [view]);
}

/** Money is grouped the way its own country writes it: lakh and crore in rupees. */
const groupedAs = (currency: string): string | undefined => (currency === "INR" ? "en-IN" : undefined);

export function money(amount: number, currency: string): string {
  const whole = Math.abs(amount) >= 100 || Number.isInteger(amount);
  try {
    return new Intl.NumberFormat(groupedAs(currency), { style: "currency", currency, maximumFractionDigits: whole ? 0 : 2 }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

/** For small places: 1.2M, 840K. */
export function shortMoney(amount: number, currency: string): string {
  if (Math.abs(amount) < 10_000) return money(amount, currency);
  try {
    return new Intl.NumberFormat(groupedAs(currency), { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(amount);
  } catch {
    return money(amount, currency);
  }
}

export function dayWords(day: string): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const at = new Date(year, month - 1, date);
  return at.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(year === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
}
