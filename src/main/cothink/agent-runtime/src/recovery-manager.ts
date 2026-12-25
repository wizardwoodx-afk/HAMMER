/**
 * Recovery manager (blueprint §15.2, §15.3, CW-014): the interactive side
 * of reconciliation. Startup marks interrupted actions uncertain and opens
 * cards; THIS module resolves them — retry, reconcile local writes by hash
 * comparison, abandon cleanly, or escalate to the user. It never performs
 * an external write to "finish" an interrupted action.
 */

import * as nodeFs from "node:fs";
import {
  contentHashOfUtf8,
  nowIso,
  type ActionIntentRecord,
} from "@co-think/contracts";
import type {
  ActionIntentRepository,
  InvocationRepository,
  RecoveryCardRepository,
  EventStore,
  RunRepository,
  ArtifactRepository,
} from "@co-think/storage";

export interface RecoveryDeps {
  readonly runs: RunRepository;
  readonly actions: ActionIntentRepository;
  readonly invocations: InvocationRepository;
  readonly cards: RecoveryCardRepository;
  readonly events: EventStore;
  readonly artifacts: ArtifactRepository;
}

export type RecoveryChoice = "retry" | "abandon" | "reconcile" | "ask-user";

export interface ResolutionOutcome {
  readonly cardId: string;
  readonly actionId: string;
  readonly choice: RecoveryChoice;
  readonly result: "resolved" | "escalated" | "rejected";
  readonly detail: string;
  readonly at: string;
}

export interface LocalComparison {
  readonly classification: "intended" | "original" | "conflict" | "missing";
  readonly currentHash: string | null;
  readonly intendedHash: string | null;
}

/** Pure local-write comparison for one interrupted action. */
export function compareLocalWrite(action: ActionIntentRecord): LocalComparison {
  const args = action.args as Record<string, unknown>;
  const path = typeof args.path === "string" ? args.path : typeof args.fromPath === "string" ? args.fromPath : null;
  if (path === null) {
    return { classification: "conflict", currentHash: null, intendedHash: null };
  }
  const intendedContent = typeof args.content === "string" ? args.content : null;
  const intendedHash = intendedContent !== null ? contentHashOfUtf8(intendedContent) : null;

  if (!nodeFs.existsSync(path)) {
    return { classification: "missing", currentHash: null, intendedHash };
  }
  try {
    const stat = nodeFs.statSync(path);
    if (!stat.isFile()) {
      return { classification: "conflict", currentHash: null, intendedHash };
    }
    const currentHash = contentHashOfUtf8(nodeFs.readFileSync(path, "utf8"));
    if (intendedHash !== null && currentHash === intendedHash) {
      return { classification: "intended", currentHash, intendedHash };
    }
    if (action.toolId === "fs.move") {
      const toPath = typeof args.toPath === "string" ? args.toPath : null;
      if (toPath !== null && nodeFs.existsSync(toPath)) {
        return { classification: "intended", currentHash, intendedHash };
      }
    }
    if (action.toolId === "fs.delete") {
      return { classification: "original", currentHash, intendedHash };
    }
    return { classification: "conflict", currentHash, intendedHash };
  } catch {
    return { classification: "conflict", currentHash: null, intendedHash };
  }
}

export class RecoveryManager {
  private readonly deps: RecoveryDeps;

  constructor(deps: RecoveryDeps) {
    this.deps = deps;
  }

  /** All open cards with their action records joined (for the UI). */
  openCards(): readonly {
    readonly id: string;
    readonly cardId: string;
    readonly runId: string;
    readonly runTitle: string;
    readonly actionId: string;
    readonly kind: string;
    readonly detail: string;
    readonly toolId: string;
    readonly targetSummary: string;
    readonly options: readonly string[];
    readonly createdAt: string;
  }[] {
    return this.deps.cards.listOpen().map((card) => ({ ...card, cardId: card.id }));
  }

  /**
   * Resolve one card. Safe by construction:
   *  - retry: marks the action for a fresh proposal (no automatic execute)
   *  - reconcile: local-write hash comparison only; the run resumes paused
   *  - abandon: closes the card, marks the action cancelled
   *  - ask-user: escalates (keeps the card, notes the request)
   */
  resolve(cardId: string, choice: RecoveryChoice, note?: string): ResolutionOutcome {
    const card = this.deps.cards.listOpen().find((entry) => entry.actionId === cardId || entry.id === cardId);
    if (card === undefined) {
      throw new Error(`no open recovery card for ${cardId.slice(0, 12)}`);
    }
    const action = this.deps.actions.get(card.actionId);
    const at = nowIso();

    switch (choice) {
      case "abandon": {
        if (action !== null) {
          this.deps.actions.updateStatus(action.actionId, "cancelled", at);
        }
        this.deps.cards.resolve(card.id, `abandoned${note !== undefined ? `: ${note}` : ""}`, at);
        this.emit(card.runId, "run.reconciled", { results: [{ actionId: card.actionId, outcome: "no-side-effect", detail: note ?? "user abandoned the uncertain action" }] }, at);
        return { cardId: card.id, actionId: card.actionId, choice, result: "resolved", detail: "abandoned; no side effects attempted", at };
      }
      case "reconcile": {
        if (action === null) {
          this.deps.cards.resolve(card.id, "action record missing; closed", at);
          return { cardId: card.id, actionId: card.actionId, choice, result: "resolved", detail: "action record missing; card closed", at };
        }
        const comparison = compareLocalWrite(action);
        this.deps.actions.updateStatus(action.actionId, comparison.classification === "intended" ? "succeeded" : comparison.classification === "conflict" ? "needs-user-review" : "failed", at);
        this.deps.cards.resolve(card.id, `reconciled: ${comparison.classification}`, at);
        this.emit(card.runId, "run.reconciled", {
          results: [
            {
              actionId: action.actionId,
              outcome: comparison.classification === "intended" ? "succeeded" : comparison.classification === "conflict" ? "needs-user-review" : "failed",
              detail: `local hash comparison: ${comparison.classification}${comparison.currentHash !== null ? ` (current ${comparison.currentHash.slice(7, 19)})` : ""}`,
            },
          ],
        }, at);
        if (comparison.classification === "conflict") {
          this.deps.cards.open({
            runId: card.runId,
            runTitle: card.runTitle,
            actionId: action.actionId,
            kind: "conflict-local",
            detail: "Reconciliation found the file in an unexpected state. Manual review required; nothing was modified.",
            toolId: action.toolId,
            targetSummary: card.targetSummary,
            options: ["view-diff", "abandon", "ask-user"],
            at,
          });
          return { cardId: card.id, actionId: card.actionId, choice, result: "escalated", detail: "conflict: new card opened for manual review", at };
        }
        return {
          cardId: card.id,
          actionId: card.actionId,
          choice,
          result: "resolved",
          detail: `classified ${comparison.classification} by hash comparison`,
          at,
        };
      }
      case "retry": {
        if (action !== null) {
          // Mark for re-proposal: the coordinator treats failed→proposed as
          // a retry path with a fresh digest; policy re-authorizes fully.
          this.deps.actions.updateStatus(action.actionId, "failed", at);
          this.deps.actions.bumpAttempt(action.actionId, at);
        }
        this.deps.cards.resolve(card.id, "retry requested; run must be resumed by the user", at);
        return {
          cardId: card.id,
          actionId: card.actionId,
          choice,
          result: "resolved",
          detail: "marked for retry; resume the run to re-propose (policy re-authorizes)",
          at,
        };
      }
      case "ask-user": {
        // Keep the card open; record the escalation note.
        return {
          cardId: card.id,
          actionId: card.actionId,
          choice,
          result: "escalated",
          detail: note ?? "user asked to review manually",
          at,
        };
      }
    }
  }

  /**
   * Bulk reconcile every open card whose action is a LOCAL write and whose
   * comparison is unambiguous (intended/original). Conflicts stay open.
   */
  bulkReconcileLocals(): readonly ResolutionOutcome[] {
    const outcomes: ResolutionOutcome[] = [];
    for (const card of this.openCards()) {
      const action = this.deps.actions.get(card.actionId);
      if (action === null || !action.toolId.startsWith("fs.")) {
        continue;
      }
      const comparison = compareLocalWrite(action);
      if (comparison.classification === "intended" || comparison.classification === "original") {
        outcomes.push(this.resolve(card.id, "reconcile"));
      }
    }
    return outcomes;
  }

  /** Restart-paused runs count for the banner. */
  pausedRunsCount(): number {
    const rows = this.deps.runs.listNonterminal();
    return rows.filter((run) => run.status === "interrupted" || run.status === "ready").length;
  }

  private emit(runId: string, type: string, payload: Record<string, unknown>, at: string): void {
    try {
      this.deps.events.appendUnsafe(runId, type as never, payload, at);
    } catch {
      // Event schemas evolve; recovery must never fail on logging.
    }
  }
}
