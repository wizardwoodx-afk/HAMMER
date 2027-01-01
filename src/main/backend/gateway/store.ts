/**
 * The local gateway — the state store.
 *
 * Agents, channels, route bindings, sessions and automations, persisted as
 * JSON next to this app's other data.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentConfig, CronJob, RouteBinding, SessionRecord } from "./types";

export type GatewayState = {
  version: number;
  agents: AgentConfig[];
  bindings: RouteBinding[];
  sessions: SessionRecord[];
  automations: CronJob[];
  /** Per-channel settings the desktop keeps (tokens, enabled flags…). */
  channelConfig: Record<string, Record<string, unknown>>;
  /**
   * Cowork program sessions, keyed by session key. The store owns every
   * persisted shape, so this lives here rather than in the engine: an engine
   * writing to a key the state type does not declare is a session list that
   * silently disappears whenever state is rebuilt from `emptyState()`.
   */
  coworkSessions: Record<string, CoworkSessionRecord>;
};

/** One Cowork program as it survives a restart. */
export type CoworkSessionRecord = {
  sessionKey: string;
  objective: string;
  teamSize: number;
  approvalPolicy: 'strict' | 'lenient';
  checkpointInterval: number;
  status: 'running' | 'completed' | 'failed' | 'parked' | 'cancelled';
  createdAt: number;
  updatedAt: number;
  tasksCompleted: number;
  tasksTotal: number;
  artifacts: { type: string; content: string }[];
};

export function emptyState(): GatewayState {
  return {
    version: 1,
    agents: [],
    bindings: [],
    sessions: [],
    automations: [],
    channelConfig: {},
    coworkSessions: {},
  };
}

export class GatewayStore {
  private state: GatewayState;
  private listeners: (() => void)[] = [];

  constructor(private file: string) {
    this.state = this.read();
  }

  private read(): GatewayState {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      this.quarantine(error);
      return emptyState();
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("gateway state is not a JSON object");
      }
      const record = parsed as Partial<GatewayState> & Record<string, unknown>;
      // A file with the right JSON but the wrong shape is as unusable as a
      // truncated one: a `null` collection would crash every later spread.
      const isArray = (value: unknown): boolean => value === undefined || Array.isArray(value);
      const isRecord = (value: unknown): boolean =>
        value === undefined || (typeof value === "object" && value !== null && !Array.isArray(value));
      if (
        !isArray(record.agents) ||
        !isArray(record.bindings) ||
        !isArray(record.sessions) ||
        !isArray(record.automations) ||
        !isRecord(record.channelConfig) ||
        !isRecord(record.coworkSessions)
      ) {
        throw new Error("gateway state has malformed collections");
      }
      // Backwards-compatible migration: migrate legacy autopilotSessions key if present
      if (record.autopilotSessions && !record.coworkSessions) {
        record.coworkSessions = record.autopilotSessions as GatewayState["coworkSessions"];
        delete record.autopilotSessions;
      }
      return { ...emptyState(), ...record };
    } catch (error) {
      /* Never pretend a corrupt file was an empty profile: the next write
         would overwrite channel tokens, bindings and Cowork sessions. Move
         the bytes aside first, then start from the empty state. */
      this.quarantine(error);
      return emptyState();
    }
  }

  /** Preserve a corrupt state file beside the live one instead of losing it. */
  private quarantine(cause: unknown): void {
    const aside = `${this.file}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    console.error(
      `[gateway-store] unreadable state ${this.file} - quarantined to ${aside}; starting empty. Cause:`,
      cause instanceof Error ? cause.message : String(cause)
    );
    try {
      renameSync(this.file, aside);
    } catch {
      console.error(`[gateway-store] could not quarantine ${this.file}; the next save may overwrite it.`);
    }
  }

  private write() {
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      /* Temp + rename: a crash mid-write used to leave truncated JSON that
       * the next boot silently replaced with the empty state. */
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8");
      renameSync(tmp, this.file);
    } catch {
      /* the store is best-effort; the agent keeps working in memory */
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* a leftover temp file is harmless */
      }
    }
    for (const l of this.listeners) l();
  }

  onChange(fn: () => void) {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((x) => x !== fn);
    };
  }

  get(): GatewayState {
    return this.state;
  }

  patch(next: Partial<GatewayState>) {
    this.state = { ...this.state, ...next };
    this.write();
    return this.state;
  }

  upsertAgent(agent: AgentConfig) {
    const agents = [...this.state.agents];
    const i = agents.findIndex((a) => a.id === agent.id);
    if (i === -1) agents.push(agent);
    else agents[i] = agent;
    return this.patch({ agents });
  }

  removeAgent(id: string) {
    return this.patch({
      agents: this.state.agents.filter((a) => a.id !== id),
      bindings: this.state.bindings.filter((b) => b.agentId !== id),
    });
  }

  upsertBinding(binding: RouteBinding) {
    const bindings = [...this.state.bindings];
    const i = bindings.findIndex((b) => b.id === binding.id);
    if (i === -1) bindings.push(binding);
    else bindings[i] = binding;
    return this.patch({ bindings });
  }

  removeBinding(id: string) {
    return this.patch({ bindings: this.state.bindings.filter((b) => b.id !== id) });
  }

  putSession(session: SessionRecord) {
    const sessions = [...this.state.sessions];
    const i = sessions.findIndex((s) => s.key === session.key);
    if (i === -1) sessions.push(session);
    else sessions[i] = session;
    return this.patch({ sessions });
  }

  session(key: string): SessionRecord | undefined {
    return this.state.sessions.find((s) => s.key === key);
  }

  removeSession(key: string) {
    return this.patch({ sessions: this.state.sessions.filter((s) => s.key !== key) });
  }

  /** Remember one channel's configuration so a restart can bring it up again.
   *  This is the piece that made the channels pane decorative: the settings were
   *  never persisted anywhere the engine reads. */
  setChannelConfig(id: string, config: Record<string, unknown>) {
    return this.patch({ channelConfig: { ...this.state.channelConfig, [id]: config } });
  }

  removeChannelConfig(id: string) {
    const rest = { ...this.state.channelConfig };
    delete rest[id];
    return this.patch({ channelConfig: rest });
  }

  setAutomations(automations: CronJob[]) {
    return this.patch({ automations });
  }
}
