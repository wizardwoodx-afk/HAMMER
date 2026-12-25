/**
 * Policy barrel: nomos-style DSL, engine with explanations + governance,
 * versioning ledger.
 */
export { parsePolicyDocument, scopeApplies, globMatch, riskExceeds, RISK_ORDER } from './dsl.js';
export type { PolicyDocument, PolicyRule, ScopeSelector, Effect } from './dsl.js';
export { parseYaml, parsePolicyDocument as parseDocumentText, YamlSyntaxError } from './yaml.js';
export { PolicyEngine } from './engine.js';
export type { PolicyDecision, PolicyEvaluationInput, PolicyExplanationEntry, PolicyActionKind } from './engine.js';
export { PolicyVersionLedger, policyContentHash } from './versions.js';
export type { PolicyVersionRecord } from './versions.js';
export { policyPreset, presetNames, composePolicy, denyFingerprints, deniesAtLeast } from './presets.js';
export type { PresetName, CompositionOptions } from './presets.js';
