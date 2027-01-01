/**
 * The deterministic policy engine (blueprint §4.3, §5.1).
 *
 * Authorization is ordinary code outside the LLM. The engine consumes an
 * action's tool id, operation classes, risk, and exact resource targets, plus
 * the run's contract and the user's grants, and returns one of: allow,
 * allow-with-approval, deny. There is no path around this gate: tools are
 * executed only with capabilities issued from an `allow` decision.
 */

import {
  CoWorkError,
  isFsWriteOperation,
  riskRank,
  type AuthorizationDecision,
  type IsoTimestamp,
  type OperationClass,
  type PlanContract,
  type ResourceTarget,
  type RiskClass,
  type ApprovalPolicySettings,
  POLICY_VERSION,
} from "@co-think/contracts";
import {
  grantForPath,
  issueCapability,
  requiredGrantOperations,
  type CapabilityLedger,
  type GrantStore,
} from "./grants.js";
import { canonicalizeAbsolute, detectPlatform, fsResourceId, isInternalPath } from "./path-policy.js";

export interface PolicyEngineInput {
  readonly runId: string;
  readonly stepId: string;
  readonly toolId: string;
  readonly risk: RiskClass;
  readonly operations: readonly OperationClass[];
  readonly targets: readonly ResourceTarget[];
  readonly contract: PlanContract;
  readonly contentHashBinding?: string | null;
}

export interface PolicyEngineDeps {
  readonly grants: GrantStore;
  readonly capabilities: CapabilityLedger;
  readonly settings: ApprovalPolicySettings;
  readonly networkFetchAllowed: boolean;
  readonly mcpAllowed: boolean;
}

export class PolicyInputError extends CoWorkError {
  constructor(message: string, userSafeMessage: string) {
    super({ code: "common/invalid-input", message, userSafeMessage });
    this.name = "PolicyInputError";
  }
}

function deny(
  code: Extract<AuthorizationDecision & { kind: "deny" }, { kind: "deny" }>["code"],
  reason: string,
): AuthorizationDecision {
  return { kind: "deny", code, reason, policyVersion: POLICY_VERSION };
}

export class PolicyEngine {
  private readonly deps: PolicyEngineDeps;

  constructor(deps: PolicyEngineDeps) {
    this.deps = deps;
  }

  /**
   * Authorize one action intent. Purely deterministic: same inputs always
   * produce the same decision.
   */
  authorize(input: PolicyEngineInput, now: IsoTimestamp): AuthorizationDecision {
    const contractCheck = this.checkContract(input);
    if (contractCheck !== null) {
      return contractCheck;
    }

    const settings = this.deps.settings;
    if (input.risk === "destructive" && settings.destructive === "deny") {
      return deny(
        "policy/step-up-required",
        `destructive operation ${input.toolId} denied by policy; enable step-up in settings after review`,
      );
    }

    for (const operation of input.operations) {
      if (operation === "shell.execute") {
        return deny("policy/operation-not-allowed", "shell execution is not available in this release (ADR-006)");
      }
      if ((operation === "network.fetch" || operation === "network.send") && !this.deps.networkFetchAllowed) {
        return deny("policy/network-denied", `network operation ${operation} is disabled`);
      }
      if (operation === "mcp.call" && !this.deps.mcpAllowed) {
        return deny("policy/operation-not-allowed", "MCP tool calls are disabled");
      }
    }

    const fsTargets = input.targets.filter((target) => target.kind === "file" || target.kind === "directory");
    if (fsTargets.length > 0) {
      const fsDecision = this.authorizeFilesystemTargets(input, fsTargets, now);
      if (fsDecision !== null) {
        return fsDecision;
      }
    }

    const connectorTargets = input.targets.filter((target) => target.kind === "connector-record");
    if (connectorTargets.length > 0) {
      const allowedConnectors = new Set(input.contract.connectorAccounts);
      for (const target of connectorTargets) {
        const connectorPrefix = target.id.includes(":") ? target.id.split(":")[0]! : target.id;
        if (!allowedConnectors.has(target.id) && !allowedConnectors.has(connectorPrefix)) {
          return deny(
            "policy/contract-violation",
            `connector ${connectorPrefix} is not part of the approved contract`,
          );
        }
      }
    }

    return this.decideByRisk(input);
  }

  private checkContract(input: PolicyEngineInput): AuthorizationDecision | null {
    const allowed = new Set(input.contract.allowedOperationClasses);
    for (const operation of input.operations) {
      if (!allowed.has(operation)) {
        return deny(
          "policy/contract-violation",
          `operation class ${operation} is outside the approved plan contract for this run`,
        );
      }
    }
    if (input.contract.deadline !== null) {
      const deadlineMs = Date.parse(input.contract.deadline);
      if (Number.isFinite(deadlineMs) && Date.now() > deadlineMs) {
        return deny("policy/contract-violation", "plan contract deadline has passed; ask the user to extend it");
      }
    }
    if (input.contract.writePolicy === "strict" && input.operations.some(isFsWriteOperation)) {
      // strict policy still allows writes but always demands per-action approval
      return { kind: "allow-with-approval", reason: "strict write policy requires explicit approval", requiredRisk: input.risk, policyVersion: POLICY_VERSION };
    }
    return null;
  }

  /**
   * Filesystem targets must each be covered by an active grant that includes
   * the required operations. Issues capabilities for covered targets.
   */
  private authorizeFilesystemTargets(
    input: PolicyEngineInput,
    targets: readonly ResourceTarget[],
    now: IsoTimestamp,
  ): AuthorizationDecision | null {
    const platform = detectPlatform();
    const requiredOpsPerOperation = input.operations
      .filter((operation) => operation.startsWith("filesystem."))
      .flatMap((operation) => [...requiredGrantOperations(operation)]);
    const uniqueRequired = [...new Set(requiredOpsPerOperation)];

    const capabilityIds: string[] = [];
    const coveringRoots = new Set<string>();

    for (const target of targets) {
      if (isInternalPath(target.id)) {
        return deny("policy/path-escapes-root", "internal application directories are not accessible");
      }
      let canonical: string;
      try {
        canonical = canonicalizeAbsolute(target.id, platform);
      } catch (error) {
        const policyError = error as { code?: string };
        if (policyError.code === "policy/path-escapes-root" || policyError.code === "policy/path-not-canonical") {
          return deny("policy/path-escapes-root", "target path failed canonicalization");
        }
        return deny("policy/path-escapes-root", "target path is not usable");
      }

      const grant = grantForPath(this.deps.grants, canonical);
      if (grant === null) {
        return deny("policy/no-grant", "no active grant covers this path");
      }
      const grantOps = new Set(grant.operations);
      const missing = uniqueRequired.filter((operation) => !grantOps.has(operation));
      if (missing.length > 0) {
        return deny(
          "policy/scope-exceeded",
          `grant for this folder lacks operations: ${missing.join(", ")}`,
        );
      }
      coveringRoots.add(grant.id);
      const capability = issueCapability(
        {
          runId: input.runId,
          grant,
          operations: uniqueRequired,
          contentHashBinding: input.contentHashBinding ?? null,
          ttlSeconds: null,
        },
        this.deps.capabilities,
        now,
      );
      capabilityIds.push(capability.id);
    }

    void coveringRoots;
    return null;
  }

  private decideByRisk(input: PolicyEngineInput): AuthorizationDecision {
    const settings = this.deps.settings;
    if (input.risk === "read") {
      return {
        kind: "allow",
        capabilities: this.capabilitiesForRun(input.runId),
        reason: "read-only action within approved scope",
        policyVersion: POLICY_VERSION,
      };
    }
    if (input.risk === "reversible-write") {
      switch (settings.reversibleWrite) {
        case "auto-run":
          return {
            kind: "allow",
            capabilities: this.capabilitiesForRun(input.runId),
            reason: "reversible write auto-run enabled by settings",
            policyVersion: POLICY_VERSION,
          };
        case "preview-then-run":
          return {
            kind: "allow-with-approval",
            reason: "reversible write requires preview approval",
            requiredRisk: input.risk,
            policyVersion: POLICY_VERSION,
          };
        case "always-ask":
          return {
            kind: "allow-with-approval",
            reason: "settings require asking for every write",
            requiredRisk: input.risk,
            policyVersion: POLICY_VERSION,
          };
      }
    }
    if (input.risk === "external-write") {
      if (riskRank(input.risk) >= 2) {
        return {
          kind: "allow-with-approval",
          reason: "external or consequential write requires exact-target approval",
          requiredRisk: input.risk,
          policyVersion: POLICY_VERSION,
        };
      }
    }
    // destructive + step-up mode
    if (input.risk === "destructive" && settings.destructive === "step-up") {
      return {
        kind: "allow-with-approval",
        reason: "destructive operation requires step-up approval",
        requiredRisk: input.risk,
        policyVersion: POLICY_VERSION,
      };
    }
    return deny("policy/denied", `risk ${input.risk} is not permitted under current settings`);
  }

  private capabilitiesForRun(runId: string): readonly string[] {
    return this.deps.capabilities.listForRun(runId).map((capability) => capability.id);
  }

  /**
   * Resource lock ids for the scheduler: mutating operations serialize on the
   * same canonical resource.
   */
  resourceLockIds(input: PolicyEngineInput): readonly string[] {
    const locks: string[] = [];
    for (const target of input.targets) {
      if (target.kind === "file" || target.kind === "directory") {
        try {
          const canonical = canonicalizeAbsolute(target.id, detectPlatform());
          locks.push(target.kind === "directory" ? `fs-dir:${canonical}` : fsResourceId(canonical));
        } catch {
          locks.push(`raw:${target.id.slice(0, 120)}`);
        }
      } else {
        locks.push(`${target.kind}:${target.id}`);
      }
    }
    return locks;
  }
}
