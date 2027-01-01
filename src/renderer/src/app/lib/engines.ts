/**
 * Engine data for the renderer: the one place UI components read engine
 * names and rules from, instead of hardcoding "Home" / "Work".
 *
 * The backend is the source of truth (`@shared/engines` holds the display
 * names; the main process answers policy questions). This module only
 * caches the list and maps the renderer's session vocabulary
 * ('chat' | 'cowork') onto engine ids, with the same mapping the stored-data
 * migration uses: cowork -> work, everything else -> personal.
 *
 * Every reader degrades gracefully: with no bridge (tests, storybook) or
 * before the list loads, callers fall back to the registry's own names
 * ("Home" / "Work") via `engineDisplayName`,
 * never to a crash.
 */
import { useCallback, useEffect, useState } from "react";
import { engineDisplayName } from "@shared/engines";
import type {
  EngineEffectiveToolsView,
  EngineId,
  EnginePolicyCheckView,
  EngineSummaryView,
} from "@shared/engines";

export type { EngineEffectiveToolsView, EngineId, EnginePolicyCheckView, EngineSummaryView };

/** The renderer's session vocabulary mapped onto engines (cowork -> work). */
export function engineForMode(mode: "chat" | "cowork" | string | undefined): EngineId {
  return mode === "cowork" ? "work" : "personal";
}

/**
 * The display name for a session mode, from the one registry
 * (`@shared/engines`). Synchronous, so static menus can use it too.
 */
export function modeEngineName(mode: "chat" | "cowork" | string | undefined): string {
  return engineDisplayName(engineForMode(mode));
}

function bridge(): Window["selfimpulse"] | undefined {
  return typeof window !== "undefined" ? window.selfimpulse : undefined;
}

let cached: EngineSummaryView[] | null = null;
let inflight: Promise<EngineSummaryView[]> | null = null;

/** The engine list, loaded once per session. Empty when the bridge is absent. */
export function loadEngines(): Promise<EngineSummaryView[]> {
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  const api = bridge();
  if (!api?.engines?.list) {
    cached = [];
    return Promise.resolve(cached);
  }
  inflight = api.engines
    .list()
    .then((engines) => {
      cached = Array.isArray(engines) ? engines : [];
      return cached;
    })
    .catch(() => {
      cached = [];
      return cached;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Test seam: forget the cached list. */
export function resetEngineCache(): void {
  cached = null;
  inflight = null;
}

export interface EnginesHook {
  engines: EngineSummaryView[];
  engineFor: (id: EngineId) => EngineSummaryView | undefined;
  /** The display name for an engine id, from the static registry. */
  nameFor: (id: EngineId) => string;
}

/** Loads the full engine list on mount; names resolve from the registry. */
export function useEngines(): EnginesHook {
  const [engines, setEngines] = useState<EngineSummaryView[]>(() => cached ?? []);
  useEffect(() => {
    let live = true;
    void loadEngines().then((list) => {
      if (live) setEngines(list);
    });
    return () => {
      live = false;
    };
  }, []);
  const engineFor = useCallback(
    (id: EngineId) => engines.find((engine) => engine.id === id),
    [engines],
  );
  const nameFor = useCallback((id: EngineId) => engineDisplayName(id), []);
  return { engines, engineFor, nameFor };
}

export interface EnginePolicyHook {
  /** Throws nothing: resolves to the backend message on refusal. */
  checkModel: (
    engineId: EngineId,
    model: string | null,
    facts?: { id: string; freeTier?: boolean; cloud?: boolean },
  ) => Promise<{ ok: true; dataLeavesDevice?: boolean } | { ok: false; message: string }>;
  checkSettings: (
    engineId: EngineId,
    patch: Record<string, unknown>,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
}

/** Thin wrappers over the engine policy checks; refusals become messages. */
export function useEnginePolicy(): EnginePolicyHook {
  const checkModel = useCallback<EnginePolicyHook["checkModel"]>(async (engineId, model, facts) => {
    const api = bridge();
    if (!api?.engines?.checkModel) return { ok: true };
    try {
      const view = await api.engines.checkModel({ engineId, model, facts });
      return { ok: true, dataLeavesDevice: view.dataLeavesDevice };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }, []);
  const checkSettings = useCallback<EnginePolicyHook["checkSettings"]>(async (engineId, patch) => {
    const api = bridge();
    if (!api?.engines?.checkSettings) return { ok: true };
    try {
      await api.engines.checkSettings({ engineId, patch });
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }, []);
  return { checkModel, checkSettings };
}
