// L3 typed event bus port + event map. L3 publishes its events through any
// bus implementing this interface (the core catalog bus is wrapped by the
// agent assembly layer); tests use the in-memory implementation below.

export interface L3EventMap {
  'l3/team.rollout.start': { teamId: string; taskId: string; topology: string };
  'l3/team.rollout.end': { teamId: string; taskId: string; tokens: number; success: boolean };
  'l3/team.message': { teamId: string; from: string; to: string; tokens: number };
  'l3/workflow.generation': { generation: number; bestScore: number; bestEfficiency: number };
  'l3/workflow.champion': { workflowId: string; score: number; efficiency: number };
  'l3/curation.done': { kept: number; dropped: number; pairs: number };
  'l3/distill.stage': { jobId: string; stage: string; status: string };
  'l3/distill.accept': { jobId: string; accepted: boolean; delta: number };
  'l3/skill.kd': { skillId: string; evidence: number; source: string };
  'l3/budget.warning': { used: number; limit: number };
  'l3/budget.stop': { used: number; limit: number; reason: string };
}

export type L3EventName = keyof L3EventMap;
export type L3Handler<K extends L3EventName> = (payload: L3EventMap[K]) => void;

export interface EventBus {
  emit<K extends L3EventName>(event: K, payload: L3EventMap[K]): void;
  on<K extends L3EventName>(event: K, handler: L3Handler<K>): () => void;
  once<K extends L3EventName>(event: K, handler: L3Handler<K>): () => void;
  clear(event?: L3EventName): void;
  history(): ReadonlyArray<{ event: L3EventName; payload: unknown; at: number }>;
}

/** In-memory typed EventBus used by L3 runners and tests. */
export class TypedEventBus implements EventBus {
  private readonly handlers = new Map<L3EventName, Set<L3Handler<L3EventName>>>();
  private readonly log: Array<{ event: L3EventName; payload: unknown; at: number }> = [];
  private readonly historyLimit: number;

  constructor(historyLimit = 1000) {
    this.historyLimit = historyLimit;
  }

  emit<K extends L3EventName>(event: K, payload: L3EventMap[K]): void {
    this.log.push({ event, payload, at: Date.now() });
    if (this.log.length > this.historyLimit) this.log.shift();
    const set = this.handlers.get(event);
    if (set) for (const h of set) {
      try {
        h(payload as never);
      } catch {
        // handler errors must not break event flow; surfaced by telemetry
      }
    }
  }

  on<K extends L3EventName>(event: K, handler: L3Handler<K>): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler as L3Handler<L3EventName>);
    return () => set!.delete(handler as L3Handler<L3EventName>);
  }

  once<K extends L3EventName>(event: K, handler: L3Handler<K>): () => void {
    const off = this.on(event, (payload) => {
      off();
      handler(payload);
    });
    return off;
  }

  clear(event?: L3EventName): void {
    if (event) this.handlers.delete(event);
    else this.handlers.clear();
  }

  history(): ReadonlyArray<{ event: L3EventName; payload: unknown; at: number }> {
    return this.log;
  }
}
