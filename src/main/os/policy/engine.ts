/**
 * SelfImpulse OS — policy/engine
 *
 * The permission engine — ordinary code, never the model, decides what
 * runs. check() is pure and synchronous: given a tool name, its policy row
 * and the provenance of the arguments, it returns allow / approve / deny.
 *
 * Default is deny: an unknown tool name is refused. 'free'/'notify' run
 * with no interaction; 'confirm'/'unlock' pause the loop for an approval
 * with the matching strength. When the call carries UNTRUSTED provenance
 * (file/email/web/connector) onto a tool with an external side effect, the
 * level escalates one step: notify→confirm, confirm→unlock, and
 * unlock→never — an irreversible external action fed by untrusted content
 * is refused outright. The engine also owns the space's ApprovalLifecycle
 * (same store: approvals + audit tables) so the loop gets one object that
 * both decides and pauses.
 */

import { z } from "zod";
import { OsError, WallViolationError } from "../kernel/errors";
import type { Clock } from "../kernel/clock";
import { systemClock } from "../kernel/clock";
import type { Space } from "../kernel/space";
import type { SpaceStore } from "../storage/types";
import type { PolicyCheckInput, PolicyDecision, PolicyLevel } from "./types";
import { escalate, strengthFor } from "./levels";
import { untrustedTags } from "./provenance";
import { ApprovalLifecycle } from "./approval";

/** One tool's static policy: its level, reversibility and external reach. */
export interface ToolPolicyRow {
  level: PolicyLevel;
  /** Can the user undo it afterwards (drives the approval copy)? */
  reversible: boolean;
  /** Does it send/share/publish/deploy data outside the space? */
  externalSideEffect: boolean;
}

/** A policy table as a plain record: name → row. */
export type ToolPolicyTable = Readonly<Record<string, ToolPolicyRow>>;

/** Table source: plain record OR ReadonlyMap — both enumerate tool names. */
export type ToolPolicySource = ToolPolicyTable | ReadonlyMap<string, ToolPolicyRow>;

/** Construction options. The table is COPIED at construction (snapshot semantics — rebuild the engine if tools register later). */
export interface PolicyEngineOpts {
  table: ToolPolicySource;
  /** The space's store — the approval lifecycle persists here. */
  store: SpaceStore;
  /** Clock injected into the approval lifecycle (fixedClock in tests). */
  clock?: Clock;
  /** Approval TTL override forwarded to the lifecycle. */
  ttlMs?: number;
}

/* Input validation — zod v4, the only validator; junk fails closed. */
const provenanceTagSchema = z.object({
  origin: z.enum(["user", "agent", "file", "email", "web", "connector"]),
  ref: z.string().min(1),
  at: z.string().min(1),
});

const checkInputSchema = z.object({
  tool: z.string().min(1).max(128),
  space: z.enum(["home", "desk"]),
  args: z.unknown(),
  provenance: z.array(provenanceTagSchema),
  externalSideEffect: z.boolean(),
});

/**
 * PolicyEngine — one per space, over that space's store. check() never
 * writes, never awaits, never emits: it only decides. The approval
 * lifecycle is exposed as `approvals` for the loop's pause/resume flow.
 */
export class PolicyEngine {
  private readonly rows: Map<string, ToolPolicyRow>;
  /** The approval lifecycle bound to the same store + clock. */
  readonly approvals: ApprovalLifecycle;

  constructor(private readonly opts: PolicyEngineOpts) {
    this.rows = new Map<string, ToolPolicyRow>();
    const source = opts.table;
    if (source instanceof Map) {
      for (const [name, row] of source) this.rows.set(name, { ...row });
    } else {
      for (const [name, row] of Object.entries(source)) this.rows.set(name, { ...row });
    }
    this.approvals = new ApprovalLifecycle({
      store: opts.store,
      clock: opts.clock ?? systemClock,
      ttlMs: opts.ttlMs,
    });
  }

  /** The space this engine serves (its store's space). */
  get space(): Space {
    return this.opts.store.space;
  }

  /**
   * The decision. Unknown tool ⇒ deny (default deny). 'never' ⇒ deny.
   * 'free'/'notify' ⇒ allow. 'confirm' ⇒ approve with strength 'single';
   * 'unlock' ⇒ approve with 'with_unlock'. If ≥1 provenance tag has an
   * untrusted origin AND the action has an external side effect (the call's
   * flag OR the row's), the level is promoted one step with escalated: true
   * and a reason naming the untrusted provenance — which for an
   * unlock-level tool means deny.
   */
  check(input: PolicyCheckInput): PolicyDecision {
    if (!checkInputSchema.safeParse(input).success) {
      throw new OsError("schema_invalid", "policy check input failed validation — refusing");
    }
    if (input.space !== this.space) {
      throw new WallViolationError(
        `policy(${this.space})`,
        `check:${input.space}`,
        "policy engine queried from the other space",
      );
    }
    const row = this.rows.get(input.tool);
    if (!row) {
      return {
        verdict: "deny",
        level: "never",
        reason: `unknown tool '${input.tool}' is not registered in ${this.space} policy`,
      };
    }
    if (row.level === "never") {
      return {
        verdict: "deny",
        level: "never",
        reason: `tool '${input.tool}' is structurally refused (policy level never)`,
      };
    }

    const untrusted = untrustedTags(input.provenance);
    const external = input.externalSideEffect || row.externalSideEffect;
    let level: PolicyLevel = row.level;
    let escalated = false;
    let escalationReason: string | null = null;
    if (untrusted.length > 0 && external) {
      const origins = [...new Set(untrusted.map((tag) => tag.origin))].join(", ");
      escalationReason = `untrusted provenance (${origins}) reached a tool with an external side effect`;
      level = escalate(level, escalationReason).level;
      escalated = true;
    }

    if (level === "never") {
      return { verdict: "deny", level: "never", reason: escalationReason ?? `tool '${input.tool}' refused` };
    }
    if (level === "free" || level === "notify") {
      return { verdict: "allow", level };
    }
    // 'confirm' | 'unlock' — possibly arrived at via escalation
    return {
      verdict: "approve",
      strength: strengthFor(level),
      reason: this.reasonFor(input.tool, row, level, escalated, escalationReason, external),
      escalated,
    };
  }

  /**
   * Tool names the context builder may advertise to the model — every
   * registered tool except 'never' rows (those are refused anyway, so
   * listing them would only invite the call). Sorted, deduplicated.
   */
  allowedTools(): readonly string[] {
    const names: string[] = [];
    for (const [name, row] of this.rows) {
      if (row.level !== "never") names.push(name);
    }
    return names.sort();
  }

  /** The static policy row for a tool (copy; null when unknown). */
  policyFor(tool: string): ToolPolicyRow | null {
    const row = this.rows.get(tool);
    return row ? { ...row } : null;
  }

  /** Effective level of a tool; unknown names default to 'never'. */
  levelOf(tool: string): PolicyLevel {
    return this.rows.get(tool)?.level ?? "never";
  }

  /**
   * Human-facing, content-blind reason embedded in approve decisions (the
   * approval UI shows it): what is demanded, which tool, its traits, and —
   * when escalation fired — the untrusted-provenance sentence.
   */
  private reasonFor(
    tool: string,
    row: ToolPolicyRow,
    level: PolicyLevel,
    escalated: boolean,
    escalationReason: string | null,
    external: boolean,
  ): string {
    const traits: string[] = [];
    if (external) traits.push("external side effect");
    if (!row.reversible) traits.push("irreversible");
    const suffix = traits.length > 0 ? ` (${traits.join(", ")})` : "";
    const demand = level === "confirm" ? "user confirmation required" : "unlock (PIN/biometric) required";
    if (escalated && escalationReason) {
      return `${escalationReason}: ${row.level} escalated to ${level} — ${demand} for tool '${tool}'${suffix}`;
    }
    return `${demand} for tool '${tool}'${suffix}`;
  }
}
