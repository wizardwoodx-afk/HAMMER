/**
 * SelfImpulse Enterprise Agent Platform
 * src/model/catalog.ts
 *
 * Reference model catalog: list prices (USD per 1K tokens, 2026 public
 * list), hosting, residency, data guarantees and compliance approvals.
 * The router enforces these entries; deployments extend or replace via
 * their own catalog file.
 */

import type { ModelDescriptor } from '../core/types.js';

/** The full reference catalog. */
export const MODEL_CATALOG: readonly ModelDescriptor[] = [
  {
    modelId: 'gpt-4o',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:gpt-4o',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0025,
    pricePer1kOutputUsd: 0.01,
    contextWindowTokens: 128000,
    capabilities: ['chat', 'code', 'vision', 'fast'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'gpt-4o-mini',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:gpt-4o-mini',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.00015,
    pricePer1kOutputUsd: 0.0006,
    contextWindowTokens: 128000,
    capabilities: ['chat', 'fast'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'o3-reasoning',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:o3-reasoning',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.01,
    pricePer1kOutputUsd: 0.04,
    contextWindowTokens: 200000,
    capabilities: ['chat', 'reasoning', 'long-context'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'claude-sonnet-class',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:claude-sonnet-class',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.003,
    pricePer1kOutputUsd: 0.015,
    contextWindowTokens: 200000,
    capabilities: ['chat', 'code', 'reasoning', 'long-context'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'claude-haiku-class',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:claude-haiku-class',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0008,
    pricePer1kOutputUsd: 0.004,
    contextWindowTokens: 200000,
    capabilities: ['chat', 'fast', 'validator'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'claude-opus-class',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:claude-opus-class',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.015,
    pricePer1kOutputUsd: 0.075,
    contextWindowTokens: 200000,
    capabilities: ['chat', 'code', 'reasoning', 'long-context'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'gemini-pro-class',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:gemini-pro-class',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.00125,
    pricePer1kOutputUsd: 0.005,
    contextWindowTokens: 1000000,
    capabilities: ['chat', 'code', 'vision', 'long-context'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'gemini-flash-class',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'us' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:gemini-flash-class',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0001,
    pricePer1kOutputUsd: 0.0004,
    contextWindowTokens: 1000000,
    capabilities: ['chat', 'fast', 'vision', 'validator'],
    complianceApprovals: ['soc2', 'iso27001', 'hipaa-baa'],
  },
  {
    modelId: 'mistral-large-eu',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'eu' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:mistral-large-eu',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.002,
    pricePer1kOutputUsd: 0.006,
    contextWindowTokens: 128000,
    capabilities: ['chat', 'code', 'reasoning'],
    complianceApprovals: ['soc2', 'iso27001', 'gdpr', 'eu-ai-act'],
  },
  {
    modelId: 'mistral-small-eu',
    provider: 'vendor-api',
    hosting: 'vendor-api' as ModelDescriptor['hosting'],
    residency: 'eu' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:mistral-small-eu',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0002,
    pricePer1kOutputUsd: 0.0006,
    contextWindowTokens: 128000,
    capabilities: ['chat', 'fast'],
    complianceApprovals: ['soc2', 'iso27001', 'gdpr', 'eu-ai-act'],
  },
  {
    modelId: 'llama-70b-onprem',
    provider: 'self-hosted',
    hosting: 'self-hosted' as ModelDescriptor['hosting'],
    residency: 'onprem' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:llama-70b-onprem',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0004,
    pricePer1kOutputUsd: 0.0008,
    contextWindowTokens: 128000,
    capabilities: ['chat', 'code'],
    complianceApprovals: ['iso27001', 'gdpr', 'eu-ai-act'],
  },
  {
    modelId: 'qwen-coder-32b-onprem',
    provider: 'self-hosted',
    hosting: 'self-hosted' as ModelDescriptor['hosting'],
    residency: 'onprem' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:qwen-coder-32b-onprem',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0002,
    pricePer1kOutputUsd: 0.0005,
    contextWindowTokens: 32000,
    capabilities: ['chat', 'code'],
    complianceApprovals: ['iso27001'],
  },
  {
    modelId: 'deepseek-coder-onprem',
    provider: 'self-hosted',
    hosting: 'self-hosted' as ModelDescriptor['hosting'],
    residency: 'onprem' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:deepseek-coder-onprem',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0003,
    pricePer1kOutputUsd: 0.0007,
    contextWindowTokens: 64000,
    capabilities: ['chat', 'code'],
    complianceApprovals: ['iso27001'],
  },
  {
    modelId: 'command-r-plus-onprem',
    provider: 'self-hosted',
    hosting: 'self-hosted' as ModelDescriptor['hosting'],
    residency: 'onprem' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:command-r-plus-onprem',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0005,
    pricePer1kOutputUsd: 0.0015,
    contextWindowTokens: 128000,
    capabilities: ['chat', 'code', 'reasoning'],
    complianceApprovals: ['iso27001'],
  },
  {
    modelId: 'embedding-small-onprem',
    provider: 'self-hosted',
    hosting: 'self-hosted' as ModelDescriptor['hosting'],
    residency: 'onprem' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:embedding-small-onprem',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.00002,
    pricePer1kOutputUsd: 0,
    contextWindowTokens: 8000,
    capabilities: ['embedding'],
    complianceApprovals: ['soc2'],
  },
  {
    modelId: 'validator-small',
    provider: 'selfimpulse-cloud',
    hosting: 'selfimpulse-cloud' as ModelDescriptor['hosting'],
    residency: 'any' as ModelDescriptor['residency'],
    dataGuaranteeId: 'guarantee:validator-small',
    zeroDataRetention: true,
    noTrainingOnInputs: true,
    pricePer1kInputUsd: 0.0002,
    pricePer1kOutputUsd: 0.0004,
    contextWindowTokens: 16000,
    capabilities: ['validator', 'fast', 'chat'],
    complianceApprovals: ['soc2', 'iso27001'],
  },
];

/** Fast lookup by id. */
export function modelById(modelId: string): ModelDescriptor | undefined {
  return MODEL_CATALOG.find((m) => m.modelId === modelId);
}

/** Models usable for regulated (HIPAA) workloads. */
export function hipaaEligibleModels(): readonly ModelDescriptor[] {
  return MODEL_CATALOG.filter((m) => m.complianceApprovals.includes('hipaa-baa'));
}

/** Models serving EU residency. */
export function euResidencyModels(): readonly ModelDescriptor[] {
  return MODEL_CATALOG.filter((m) => m.residency === 'eu' || m.hosting === 'on-premises');
}

/** Cheapest model meeting a capability set. */
export function cheapestModelFor(capabilities: readonly ModelDescriptor['capabilities'][number][]): ModelDescriptor | undefined {
  const eligible = MODEL_CATALOG.filter((m) => capabilities.every((cap) => m.capabilities.includes(cap)));
  return eligible.sort((a, b) => (a.pricePer1kInputUsd + a.pricePer1kOutputUsd) - (b.pricePer1kInputUsd + b.pricePer1kOutputUsd))[0];
}
