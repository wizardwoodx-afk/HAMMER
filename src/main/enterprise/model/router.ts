/**
 * SelfImpulse Enterprise Agent Platform
 * src/model/router.ts
 *
 * Model agnosticism + portable exit.
 *
 * - Multi-model routing: capability + residency + cost aware routing
 *   across vendor APIs, BYO cloud and on-prem endpoints.
 * - Zero-data-retention / no-training guarantees are per-model metadata;
 *   regulated workloads simply cannot be routed to models lacking them.
 * - Portable export: full workflow definitions (plans, templates) and
 *   data (observations, audit records) serialize to an open format, so
 *   enterprises can leave without lock-in.
 */

import type { FourTuple, ModelDescriptor, ResidencyRegion } from '../core/types.js';

export interface RoutingRequest {
  /** Capability the workload needs: chat/code/vision/long-context... */
  capabilities: readonly ModelDescriptor['capabilities'][number][];
  /** Residency the context demands. */
  residency: ResidencyRegion;
  /** Compliance approvals required (e.g. 'hipaa-baa'). */
  complianceApprovals: readonly string[];
  /** Whether zero-data-retention is mandatory. */
  requireZeroRetention: boolean;
  /** Preference: cheap vs fast vs quality. */
  preference: 'cost' | 'latency' | 'quality';
}

export type RoutingResult =
  | { ok: true; model: ModelDescriptor; alternatives: readonly ModelDescriptor[] }
  | { ok: false; code: 'NO_MODEL_MATCHES_RESIDENCY' | 'NO_MODEL_WITH_GUARANTEES' | 'NO_MODEL_WITH_CAPABILITY' | 'EMPTY_REGISTRY'; detail: string };

export class ModelRouter {
  private readonly models: ModelDescriptor[] = [];

  register(model: ModelDescriptor): void {
    this.models.push({ ...model });
  }

  registerAll(models: readonly ModelDescriptor[]): void {
    for (const model of models) this.register(model);
  }

  /** Route a request to the best eligible model. */
  route(req: RoutingRequest): RoutingResult {
    if (this.models.length === 0) {
      return { ok: false, code: 'EMPTY_REGISTRY', detail: 'no models registered' };
    }
    const residencyOk = this.models.filter(
      (m) => m.residency === req.residency || m.residency === 'any' || req.residency === 'any',
    );
    if (residencyOk.length === 0) {
      return { ok: false, code: 'NO_MODEL_MATCHES_RESIDENCY', detail: `no model serves region ${req.residency}` };
    }
    const guaranteed = residencyOk.filter((m) => !req.requireZeroRetention || m.zeroDataRetention);
    if (guaranteed.length === 0) {
      return { ok: false, code: 'NO_MODEL_WITH_GUARANTEES', detail: 'no eligible model offers zero data retention' };
    }
    const complianceOk = guaranteed.filter(
      (m) => req.complianceApprovals.every((approval) => m.complianceApprovals.includes(approval)),
    );
    if (complianceOk.length === 0) {
      return { ok: false, code: 'NO_MODEL_WITH_CAPABILITY', detail: 'no eligible model holds the required compliance approvals' };
    }
    const capable = complianceOk.filter((m) => {
      if (req.capabilities.length === 0) return true;
      if (m.capabilities.includes('reasoning') && req.capabilities.every((c) => c !== 'embedding')) return true;
      return req.capabilities.every((cap) => m.capabilities.includes(cap));
    });
    if (capable.length === 0) {
      return { ok: false, code: 'NO_MODEL_WITH_CAPABILITY', detail: `no model provides ${req.capabilities.join('+')}` };
    }
    const scored = capable
      .map((model) => ({ model, score: this.score(model, req) }))
      .sort((a, b) => b.score - a.score);
    return {
      ok: true,
      model: scored[0].model,
      alternatives: scored.slice(1, 4).map((s) => s.model),
    };
  }

  private score(model: ModelDescriptor, req: RoutingRequest): number {
    // Base score: cheaper is better, faster is better.
    const price = model.pricePer1kInputUsd + model.pricePer1kOutputUsd;
    let score = 0;
    if (req.preference === 'cost') score -= price * 1000;
    if (req.preference === 'latency') score += model.capabilities.includes('fast') ? 10 : 0;
    if (req.preference === 'quality') score += model.capabilities.includes('reasoning') ? 8 : model.capabilities.includes('long-context') ? 4 : 0;
    // Guarantees are bonus points (regulated prefers guaranteed models).
    if (model.zeroDataRetention) score += 2;
    if (model.noTrainingOnInputs) score += 2;
    if (model.hosting === 'on-premises') score += 1.5;
    return score;
  }

  /** List models a tenant may use (catalog endpoint). */
  catalog(): readonly ModelDescriptor[] {
    return [...this.models];
  }
}

// ---------------------------------------------------------------------------
// Portable exit: workflow + data export
// ---------------------------------------------------------------------------

export interface PortableExportBundle {
  format: 'selfimpulse-export-v1';
  exportedAtMs: number;
  tenantId: string;
  workflows: unknown[];
  auditRecords: unknown[];
  observations: unknown[];
  costLedger: unknown[];
}

/**
 * Build a portable export bundle. Everything a tenant needs to move to
 * another platform: workflow templates (open JSON), audit trail (their
 * own records), run observations and the full cost ledger.
 */
export function buildPortableExport(args: {
  tenantId: string;
  workflows: readonly unknown[];
  auditRecords: readonly unknown[];
  observations: readonly unknown[];
  costLedger: readonly unknown[];
}): PortableExportBundle {
  return {
    format: 'selfimpulse-export-v1',
    exportedAtMs: Date.now(),
    tenantId: args.tenantId,
    workflows: [...args.workflows],
    auditRecords: [...args.auditRecords],
    observations: [...args.observations],
    costLedger: [...args.costLedger],
  };
}

/** Verify a four-tuple's model satisfies its own context guarantees. */
export function fourTupleModelGuaranteesOk(fourTuple: FourTuple): { ok: boolean; reason?: string } {
  const model = fourTuple.model;
  if (fourTuple.context.enforceMasking && !model.noTrainingOnInputs) {
    return { ok: false, reason: 'model may train on inputs while masking demands no-training' };
  }
  if (fourTuple.context.residencyRegion !== 'any' && model.residency !== 'any' && model.residency !== fourTuple.context.residencyRegion) {
    return { ok: false, reason: `residency ${fourTuple.context.residencyRegion} required, model serves ${model.residency}` };
  }
  return { ok: true };
}

/** Reference model catalog (pricing as published list prices, 2026). */
export const REFERENCE_MODEL_CATALOG: readonly ModelDescriptor[] = [
  {
    modelId: 'gpt-4o-class-vendor',
    provider: 'vendor-api',
    hosting: 'vendor-api',
    residency: 'us',
    dataGuaranteeId: 'vendor-zdr-addon',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0025,
    pricePer1kOutputUsd: 0.01,
    contextWindowTokens: 128_000,
    capabilities: ['chat', 'code', 'vision', 'fast'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'claude-class-vendor',
    provider: 'vendor-api',
    hosting: 'vendor-api',
    residency: 'us',
    dataGuaranteeId: 'vendor-zdr-standard',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.003,
    pricePer1kOutputUsd: 0.015,
    contextWindowTokens: 200_000,
    capabilities: ['chat', 'code', 'reasoning', 'long-context'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'eu-sovereign-onprem',
    provider: 'self-hosted',
    hosting: 'on-premises',
    residency: 'eu',
    dataGuaranteeId: 'onprem-full-control',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0004,
    pricePer1kOutputUsd: 0.0008,
    contextWindowTokens: 64_000,
    capabilities: ['chat', 'code', 'reasoning'],
    complianceApprovals: ['soc2', 'iso27001', 'gdpr', 'eu-ai-act'],
  },
  {
    modelId: 'validator-small',
    provider: 'self-hosted',
    hosting: 'selfimpulse-cloud',
    residency: 'any',
    dataGuaranteeId: 'platform-zdr',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0002,
    pricePer1kOutputUsd: 0.0004,
    contextWindowTokens: 16_000,
    capabilities: ['validator', 'fast', 'chat'],
    complianceApprovals: ['soc2', 'iso27001'],
  },
];
