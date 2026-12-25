// The permission gate — the single decision point for every non-read-only tool call.
/**
 * The permission gate (Spec §3.4 F4; CONVENTIONS §1.5 "deny-by-default").
 *
 * ## Decision order (IMPORTANT — read before touching)
 *
 * ```text
 * 1. POLICY evaluates for EVERY call (read-only tools included — a policy
 *    `forbid` must never be bypassable by a readOnly flag; CONVENTIONS §1.5:
 *    "read-only operations may bypass the user prompt but never bypass
 *    policy").
 *      forbid  → DENY (permission.denied, code "policy_denied")
 * 2. readOnly tool (policy did not deny)
 *          → ALLOW, mode "readonly" (permission.auto; no prompt, no
 *            policy.evaluated event for readonly calls)
 * 3. policy allow → ALLOW, mode "policy" (policy.evaluated + permission.auto)
 * 4. policy consult:
 *      a. session rule covers the call → ALLOW, mode "granted" (fast path,
 *         checked BEFORE prompting — one approval per distinct action per run)
 *      b. no user prompt port configured (headless) → DENY, code "user_denied"
 *      c. build a PermissionQuestion (args PREVIEW IS REDACTED — raw secrets
 *         never reach the prompt, the approval store, or the event log),
 *         persist it via ApprovalStore, emit permission.requested, and await
 *         the injected UserPromptPort with a timeout (default 300 s) and the
 *         caller's AbortSignal — timeout/abort auto-DENY.
 *      d. map the answer:
 *           allow_once         → ALLOW, mode "granted"
 *           allow_session      → ALLOW + record a run-scoped session rule
 *           allow_always_rule  → ALLOW + generate & persist a scoped permit
 *                                policy (never a blanket allow) + emit
 *                                policy.evaluated for the generated rule
 *           deny               → DENY, code "user_denied"
 * ```
 *
 * ## Event contract (payload shapes are compile-time pinned to events/schema)
 *
 * - `permission.auto` — every allow that did not involve a human:
 *   readonly allows, policy allows, session-rule grants (mode mirrors
 *   `ToolAuthorization.mode`).
 * - `permission.denied` — every deny: policy, user, timeout, abort, headless.
 * - `permission.requested` / `permission.responded` — the human round trip.
 * - `policy.evaluated` — every policy evaluation EXCEPT read-only calls
 *   (read-only gets `permission.auto` only; the task spec is explicit).
 *
 * ## Generated "allow always" rules
 *
 * `allow_always_rule` materializes a workspace-scoped DSL policy named
 * `auto:<runId>:<tool>` (version-bumped when the user repeats the grant).
 * The template is per tool family and ALWAYS carries a `when` guard — never
 * a global blanket allow (Spec §3.4: "workspace + tool + argument pattern,
 * never a global blanket allow"):
 * - `fs.*`     → `permit (tool == …) when args.path inside workspace;`
 * - `shell.*`  → `permit (tool == …) when command has "<approved binary>";`
 * - `web.*`    → `permit (tool == …) when args.url matches "https?://<host>(/.*)?";`
 * - everything else → `permit (tool == …) when risk != high;` (high-risk
 *   calls still consult even under an "always" grant).
 */

import { opaqueId } from "../shared/ids";
import { stableStringify } from "../shared/json";
import { toEngineError, ValidationError } from "../shared/errors";
import type {
  GateDecision,
  PermissionAnswer,
  PermissionChoice,
  PermissionGate,
  PermissionQuestion,
  ToolDefinition,
} from "../shared/tool";
import type { ApprovalStore } from "../storage/ports";
import type { HostCrypto, HostTime } from "../host/types";
import type { PolicyEngine } from "./policy/engine";
import { policyInputFor } from "./policy/evaluator";
import { escapeDslString, escapeRegexLiteral } from "./policy/lexer";
import type { SessionRules } from "./sessionRules";
import { deriveArgPattern } from "./sessionRules";
import type { RedactionService } from "./redact";
import { consequencePhrase, type ConsequenceDetail } from "./builtins";
import { hostFromUrl } from "./egress";
import type { GovernanceEvents, PrincipalResolver, UserPromptPort } from "./types";
import { noopGovernanceEvents } from "./types";
import type { PrincipalInfo } from "../shared/run";

// ---------------------------------------------------------------------------
// Configuration & deps
// ---------------------------------------------------------------------------

/** Gate tuning (all optional). */
export interface GateConfig {
  /** How long to wait for the human before auto-denying (default 300 000 ms). */
  promptTimeoutMs?: number;
}

/** Default prompt timeout: 5 minutes. */
export const DEFAULT_PROMPT_TIMEOUT_MS = 300_000;

/** Dependencies for {@link PermissionGateImpl}. */
export interface PermissionGateImplDeps {
  policyEngine: PolicyEngine;
  sessionRules: SessionRules;
  approvals: ApprovalStore;
  redaction: RedactionService;
  crypto: HostCrypto;
  time: HostTime;
  events?: GovernanceEvents;
  userPrompt?: UserPromptPort;
  principalResolver?: PrincipalResolver;
  config?: GateConfig;
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/** Outcome of awaiting the human: an answer, or one of three deny reasons. */
type AnswerOutcome =
  | { kind: "answered"; answer: PermissionAnswer }
  | { kind: "timeout" }
  | { kind: "aborted" }
  | { kind: "failed"; error: Error };

/**
 * The production permission gate. Implements the shared `PermissionGate`
 * port consumed by the executor; the composition root wires it via
 * `createGovernance`.
 *
 * Instances are stateless apart from the injected ports and the session-rule
 * store, so concurrent `decide` calls are safe.
 */
export class PermissionGateImpl implements PermissionGate {
  private readonly policyEngine: PolicyEngine;
  private readonly sessionRules: SessionRules;
  private readonly approvals: ApprovalStore;
  private readonly redaction: RedactionService;
  private readonly crypto: HostCrypto;
  private readonly time: HostTime;
  private readonly events: GovernanceEvents;
  private readonly userPrompt: UserPromptPort | undefined;
  private readonly principalResolver: PrincipalResolver | undefined;
  private readonly promptTimeoutMs: number;

  constructor(deps: PermissionGateImplDeps) {
    this.policyEngine = deps.policyEngine;
    this.sessionRules = deps.sessionRules;
    this.approvals = deps.approvals;
    this.redaction = deps.redaction;
    this.crypto = deps.crypto;
    this.time = deps.time;
    this.events = deps.events ?? noopGovernanceEvents();
    this.userPrompt = deps.userPrompt;
    this.principalResolver = deps.principalResolver;
    const timeout = deps.config?.promptTimeoutMs;
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout < 1_000)) {
      throw new ValidationError("governance.gate", `promptTimeoutMs must be ≥ 1000, got ${timeout}`, {
        promptTimeoutMs: timeout,
      });
    }
    this.promptTimeoutMs = timeout ?? DEFAULT_PROMPT_TIMEOUT_MS;
  }

  // -- the port ----------------------------------------------------------------

  /**
   * Decide whether a tool call may proceed (see the module header for the
   * exact decision order and its security rationale).
   *
   * @param input - the tool, its validated args, run context, principal, signal
   * @returns the gate decision (`GateDecision` from `shared/tool.ts`)
   */
  async decide(input: {
    tool: ToolDefinition<unknown, unknown>;
    args: unknown;
    runId: string;
    workspaceRoot: string;
    principal: string;
    signal?: AbortSignal;
  }): Promise<GateDecision> {
    const principalInfo = await this.resolvePrincipal(input.runId, input.principal);
    const policyInput = policyInputFor({
      tool: input.tool.name,
      risk: input.tool.riskLevel,
      args: input.args,
      workspaceRoot: input.workspaceRoot,
      principal: principalInfo,
    });
    const policy = await this.policyEngine.evaluate(policyInput);

    // Read-only calls surface permission.auto only (no policy.evaluated) —
    // but they still passed the policy check above; a forbid always stops a
    // readOnly tool.
    if (!input.tool.readOnly) {
      this.emit((e) =>
        e.policyEvaluated({
          decision: policy.decision,
          ruleId: policy.ruleId,
          tool: input.tool.name,
          durationMs: policy.durationMs,
        }),
      );
    }

    if (policy.decision === "deny") {
      const reason = `denied by policy rule ${policy.ruleId ?? "(unknown)"}`;
      this.emit((e) => e.permissionDenied({ tool: input.tool.name, reason, code: "policy_denied" }));
      return { allow: false, reason, code: "policy_denied" };
    }

    if (input.tool.readOnly) {
      this.emit((e) =>
        e.permissionAuto({
          tool: input.tool.name,
          mode: "readonly",
          reason: "read-only tool; policy consulted, no prompt required",
        }),
      );
      return { allow: true, mode: "readonly" };
    }

    if (policy.decision === "allow") {
      this.emit((e) =>
        e.permissionAuto({
          tool: input.tool.name,
          mode: "policy",
          ruleId: policy.ruleId,
          reason: `permitted by policy rule ${policy.ruleId ?? "(unknown)"}`,
        }),
      );
      return { allow: true, mode: "policy", ruleId: policy.ruleId };
    }

    // -- consult --------------------------------------------------------------
    if (input.signal?.aborted) {
      return this.denyForInfrastructure(input.tool.name, "call aborted before the permission prompt");
    }

    if (this.sessionRules.granted(input.runId, input.tool.name, input.args)) {
      this.emit((e) =>
        e.permissionAuto({
          tool: input.tool.name,
          mode: "granted",
          reason: "covered by a session rule granted earlier in this run",
        }),
      );
      return { allow: true, mode: "granted" };
    }

    if (!this.userPrompt) {
      return this.denyForInfrastructure(
        input.tool.name,
        "no user prompt port configured (headless mode) — consult decisions deny",
      );
    }

    return this.askUser(input, this.userPrompt);
  }

  /** Expire all session grants for a run (call when the run ends). */
  expireSession(runId: string): number {
    return this.sessionRules.expireSession(runId);
  }

  // -- principal -----------------------------------------------------------------

  /**
   * Resolve the full principal info. Resolver failures fall back to a
   * zero-role/zero-scope principal — deny-safe (membership rules fail
   * closed) and keeps the run alive instead of bricking the gate on an
   * identity-service hiccup.
   */
  private async resolvePrincipal(runId: string, principal: string): Promise<PrincipalInfo> {
    if (!this.principalResolver) {
      return { id: principal, label: principal, roles: [], scopes: [] };
    }
    try {
      const resolved = await this.principalResolver(runId, principal);
      return {
        id: resolved.id || principal,
        label: resolved.label || principal,
        roles: resolved.roles,
        scopes: resolved.scopes,
      };
    } catch {
      // WHY: policy membership tests then evaluate as false (deny-safe);
      // surfacing an identity outage as a hard error would stop read-only
      // work that policy would otherwise allow.
      return { id: principal, label: principal, roles: [], scopes: [] };
    }
  }

  // -- the human round trip --------------------------------------------------------

  /**
   * Build the question, persist it, emit `permission.requested`, await the
   * answer (timeout + abort aware), and map the choice.
   */
  private async askUser(
    input: {
      tool: ToolDefinition<unknown, unknown>;
      args: unknown;
      runId: string;
      workspaceRoot: string;
      signal?: AbortSignal;
    },
    prompt: UserPromptPort,
  ): Promise<GateDecision> {
    const tool = input.tool.name;
    const questionId = opaqueId("perm", (n) => this.crypto.randomBytes(n));
    const argsPreview = await this.redaction.redactArgsPreview(input.args, input.runId);
    const detail = this.consequenceDetail(input.args);
    const question: PermissionQuestion = {
      questionId,
      runId: input.runId,
      tool,
      argsPreview,
      riskLevel: input.tool.riskLevel,
      consequence: consequencePhrase(tool, input.tool.riskLevel, detail),
      options: ["allow_once", "allow_session", "allow_always_rule", "deny"],
    };

    // Persist the ask FIRST — if the audit write fails, the run fails loudly
    // rather than asking a human whose answer would be unrecorded.
    await this.approvals.create({ ...question, argsJson: stableStringify(argsPreview) });

    this.emit((e) =>
      e.permissionRequested({
        questionId,
        tool,
        riskLevel: input.tool.riskLevel,
        consequence: question.consequence,
        argsDigest: this.crypto.sha256Hex(stableStringify(argsPreview)).slice(0, 16),
        options: question.options,
      }),
    );

    const outcome = await this.awaitAnswer(question, prompt, input.signal);

    switch (outcome.kind) {
      case "timeout": {
        await this.approvals.resolve(questionId, "deny", this.time.nowIso());
        const reason = `permission prompt timed out after ${this.promptTimeoutMs}ms`;
        this.emit((e) => e.permissionDenied({ tool, reason, code: "user_denied" }));
        return { allow: false, reason, code: "user_denied" };
      }
      case "aborted": {
        await this.approvals.resolve(questionId, "deny", this.time.nowIso());
        const reason = "call aborted while awaiting the permission answer";
        this.emit((e) => e.permissionDenied({ tool, reason, code: "user_denied" }));
        return { allow: false, reason, code: "user_denied" };
      }
      case "failed": {
        await this.approvals.resolve(questionId, "deny", this.time.nowIso());
        const reason = `permission prompt failed: ${outcome.error.message}`;
        this.emit((e) => e.permissionDenied({ tool, reason, code: "user_denied" }));
        return { allow: false, reason, code: "user_denied" };
      }
      case "answered": {
        return this.applyAnswer(input, question, outcome.answer);
      }
    }
  }

  /**
   * Await the user prompt with a timeout and an abort signal — first signal
   * wins; the losing races are cleaned up. See {@link AnswerOutcome}.
   */
  private awaitAnswer(question: PermissionQuestion, prompt: UserPromptPort, signal: AbortSignal | undefined): Promise<AnswerOutcome> {
    return new Promise<AnswerOutcome>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => finish({ kind: "timeout" }), this.promptTimeoutMs);
      const onAbort = (): void => finish({ kind: "aborted" });
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const finish = (outcome: AnswerOutcome): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(outcome);
      };
      if (signal?.aborted) {
        finish({ kind: "aborted" });
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      prompt
        .ask(question)
        .then(
          (answer) => finish({ kind: "answered", answer }),
          (error) => finish({ kind: "failed", error: toEngineError(error) }),
        );
    });
  }

  /**
   * Apply the human's answer: record the resolution, emit
   * `permission.responded`, and map the choice to a decision (see module
   * header for the allow_session / allow_always_rule side effects).
   */
  private async applyAnswer(
    input: {
      tool: ToolDefinition<unknown, unknown>;
      args: unknown;
      runId: string;
      workspaceRoot: string;
      signal?: AbortSignal;
    },
    question: PermissionQuestion,
    answer: PermissionAnswer,
  ): Promise<GateDecision> {
    const tool = input.tool.name;
    if (answer.questionId !== question.questionId) {
      // Programmer error in the prompt port — never a silent mismatch.
      throw new ValidationError("governance.gate", "prompt port answered a different question", {
        expected: question.questionId,
        got: answer.questionId,
      });
    }
    const choice = this.validChoice(answer.choice);
    await this.approvals.resolve(question.questionId, choice, answer.at);
    this.emit((e) =>
      e.permissionResponded({ questionId: question.questionId, choice, at: answer.at }),
    );

    switch (choice) {
      case "allow_once":
        return { allow: true, mode: "granted" };

      case "allow_session": {
        this.sessionRules.grant(input.runId, tool, deriveArgPattern(tool, input.args), answer.at);
        return { allow: true, mode: "granted" };
      }

      case "allow_always_rule": {
        const ruleId = await this.persistAlwaysRule(input.runId, tool, input.args, input.workspaceRoot);
        this.emit((e) =>
          e.policyEvaluated({ decision: "allow", ruleId, tool, durationMs: 0 }),
        );
        return { allow: true, mode: "granted", ruleId };
      }

      case "deny": {
        const reason = `user denied ${tool}`;
        this.emit((e) => e.permissionDenied({ tool, reason, code: "user_denied" }));
        return { allow: false, reason, code: "user_denied" };
      }
    }
  }

  /** Narrow the choice with a loud failure on unknown values. */
  private validChoice(choice: PermissionChoice): PermissionChoice {
    const known: readonly PermissionChoice[] = ["allow_once", "allow_session", "allow_always_rule", "deny"];
    if (!known.includes(choice)) {
      throw new ValidationError("governance.gate", `unknown permission choice "${String(choice)}"`, {
        choice: String(choice),
      });
    }
    return choice;
  }

  // -- generated "allow always" rules -----------------------------------------------

  /**
   * Persist the generated workspace-scoped permit rule for an
   * `allow_always_rule` answer and return its rule id.
   *
   * Versioning: the name is `auto:<runId>:<tool>`; a repeat grant bumps the
   * version (latest + 1), so the newest template always wins evaluation.
   */
  private async persistAlwaysRule(runId: string, tool: string, args: unknown, workspaceRoot: string): Promise<string> {
    const name = `auto:${runId}:${tool}`;
    const version = (await this.policyEngine.latestVersionByName(name)) + 1;
    const now = this.time.nowIso();
    const source = alwaysRuleSource(tool, args, workspaceRoot, name, version);
    await this.policyEngine.upsert({
      id: opaqueId("pol", (n) => this.crypto.randomBytes(n)),
      name,
      version,
      scope: "workspace",
      workspaceRoot,
      source,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    return `${name}#0`;
  }

  // -- helpers -------------------------------------------------------------------------

  /** Extract consequence-relevant detail from args (path/command/url). */
  private consequenceDetail(args: unknown): ConsequenceDetail {
    if (args === null || typeof args !== "object" || Array.isArray(args)) return {};
    const rec = args as { path?: unknown; command?: unknown; url?: unknown };
    return {
      path: typeof rec.path === "string" ? rec.path : undefined,
      command: Array.isArray(rec.command) && rec.command.every((c) => typeof c === "string")
        ? (rec.command as string[])
        : undefined,
      url: typeof rec.url === "string" ? rec.url : undefined,
    };
  }

  /** Uniform deny for infrastructure conditions (headless, abort-before-ask). */
  private denyForInfrastructure(tool: string, reason: string): GateDecision {
    this.emit((e) => e.permissionDenied({ tool, reason, code: "user_denied" }));
    return { allow: false, reason, code: "user_denied" };
  }

  /** Emit defensively — a faulty event sink must never change a decision. */
  private emit(fn: (events: GovernanceEvents) => void): void {
    try {
      fn(this.events);
    } catch {
      // WHY: same policy as EventLedger listeners — best-effort delivery.
    }
  }
}

// ---------------------------------------------------------------------------
// Generated rule templates
// ---------------------------------------------------------------------------

/**
 * Build the DSL source for a generated "allow always" rule.
 *
 * Every template carries a `when` guard (never a blanket permit) and a
 * provenance comment naming the run that created it.
 *
 * @param tool - tool name the user approved
 * @param args - the approved call's args (drive the guard)
 * @param workspaceRoot - scope root for the generated policy
 * @param name - generated policy name (`auto:<runId>:<tool>`)
 * @param version - bumped version number
 * @returns full DSL source ready to upsert
 */
export function alwaysRuleSource(
  tool: string,
  args: unknown,
  workspaceRoot: string,
  name: string,
  version: number,
): string {
  const toolLit = escapeDslString(tool);
  const family = tool.split(".")[0] ?? "";
  let rule: string;

  if (family === "fs") {
    rule = `  permit (tool == ${toolLit}) when args.path inside workspace;`;
  } else if (family === "shell") {
    const command = Array.isArray(args) ? undefined : (args as { command?: unknown }).command;
    const binary = Array.isArray(command) && typeof command[0] === "string" ? command[0] : undefined;
    rule =
      binary !== undefined
        ? `  permit (tool == ${toolLit}) when command has ${escapeDslString(binary)};`
        : `  permit (tool == ${toolLit}) when command exists;`;
  } else if (family === "web") {
    const url = args !== null && typeof args === "object" && !Array.isArray(args)
      ? (args as { url?: unknown }).url
      : undefined;
    const host = typeof url === "string" ? hostFromUrl(url) : null;
    rule =
      host !== null
        ? `  permit (tool == ${toolLit}) when args.url matches ${escapeDslString(`https?://${escapeRegexLiteral(host)}(/.*)?`)};`
        : `  permit (tool == ${toolLit}) when risk != high;`;
  } else {
    rule = `  permit (tool == ${toolLit}) when risk != high;`;
  }

  return [
    `// Generated by the permission gate from a user "allow always" answer.`,
    `// Review and narrow or disable via the policy manager at any time.`,
    `policy ${name} version ${version} scope workspace ${escapeDslString(workspaceRoot)}`,
    `{`,
    rule,
    `}`,
  ].join("\n");
}
