import { useSyncExternalStore } from "react";
import type { EngineId } from "@shared/engines";

/* ============================================================================
   AGENT SETTINGS — per-agent operating choices the operator owns
   ----------------------------------------------------------------------------
   The agent roster is a manifest: identity, prompt, tools. What the operator
   changes per agent at runtime (today: which engine the agent runs on) is not
   manifest data, so it lives here — ONE localStorage key shared by the whole
   renderer, the same client-side-truth pattern as model-preferences. Policy
   questions (may this model run on this engine?) still go to the main process
   through `api.engines.check*`; this store only remembers the choice.
   ========================================================================= */

export interface AgentSettings {
  /** agent id → the engine the agent runs on */
  engine: Record<string, EngineId>;
}

/** the one persistence key */
const STORAGE_KEY = "selfimpulse:agent-settings:v1";

const EMPTY: AgentSettings = { engine: {} };

function sanitize(raw: unknown): AgentSettings {
  if (typeof raw !== "object" || raw === null) return EMPTY;
  const source = (raw as { engine?: unknown }).engine;
  const engine: Record<string, EngineId> = {};
  if (typeof source === "object" && source !== null) {
    for (const [agentId, value] of Object.entries(source)) {
      if (value === "personal" || value === "work") engine[agentId] = value;
    }
  }
  return { engine };
}

function load(): AgentSettings {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
    return raw ? sanitize(JSON.parse(raw)) : EMPTY;
  } catch {
    return EMPTY;
  }
}

let cache: AgentSettings = load();
const listeners = new Set<() => void>();

function commit(next: AgentSettings): void {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage full or unavailable — the in-memory truth still stands */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readAgentSettings(): AgentSettings {
  return cache;
}

export function useAgentSettings(): AgentSettings {
  return useSyncExternalStore(subscribe, readAgentSettings, readAgentSettings);
}

/** The engine an agent runs on; `fallback` when the operator never chose one. */
export function engineForAgent(
  settings: AgentSettings,
  agentId: string,
  fallback: EngineId,
): EngineId {
  return settings.engine[agentId] ?? fallback;
}

/** Remember an agent's engine, or clear it (null) back to the fallback. */
export function setAgentEngine(agentId: string, engineId: EngineId | null): void {
  const engine = { ...cache.engine };
  if (engineId === null) delete engine[agentId];
  else engine[agentId] = engineId;
  commit({ engine });
}

/** Test seam: forget the in-memory copy and re-read storage. */
export function resetAgentSettingsCache(): void {
  cache = load();
  for (const listener of listeners) listener();
}
