"use client";

/* ============================================================================
   SETTINGS · shared read/write hook
   ----------------------------------------------------------------------------
   One mount read of the live settings manifest through the desktop bridge,
   plus the pieces every section needs: the loading flag, the honest error
   string, a reload, and the last saved manifest so a section can update
   itself from a save response without a second round trip.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicSettings } from "@shared/types";

export interface SettingsState {
  settings: PublicSettings | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  setSettings: (next: PublicSettings) => void;
  apply: (patch: Partial<PublicSettings>) => void;
}

export function useSettings(): SettingsState {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /* Every write bumps the sequence. A slow read that resolves after a save
     must not overwrite the newer state with the older manifest. */
  const seqRef = useRef(0);

  const apply = useCallback((patch: Partial<PublicSettings>) => {
    seqRef.current += 1;
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const setSettingsGuarded = useCallback((next: PublicSettings) => {
    seqRef.current += 1;
    setSettings(next);
  }, []);

  const reload = useCallback(async () => {
    const seq = ++seqRef.current;
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (!api?.getSettings) {
      setError("Desktop bridge unavailable");
      setLoading(false);
      return;
    }
    try {
      const next = await api.getSettings();
      if (seq !== seqRef.current) return;
      setSettings(next);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : "settings read failed");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { settings, loading, error, reload, setSettings: setSettingsGuarded, apply };
}
