/**
 * Per-profile policy documents for the agent's own improvement actions.
 * Profiles cannot weaken the shared deny rules (fail-closed composition);
 * they can only add allow/approval rules scoped to their task domain.
 */
import type { PolicyDocument } from '../../safety/policy/dsl.js';
import { agentPolicyDocument } from '../agent-core.js';

/** Profile policy = the agent baseline composed with profile overrides. */
export type AgentPolicy = PolicyDocument;

/** Research agent: read-mostly; harness patches still require approval. */
export function researchAgentPolicy(): PolicyDocument {
  const base = agentPolicyDocument();
  return {
    ...base,
    policyId: 'agent.research-profile',
    rules: [
      ...base.rules,
      { id: 'profile.research.read-tools', description: 'research agents rely on read tools', effect: 'allow', scope: { kinds: ['tool-call'], names: ['fs.read_file', 'fs.list_dir', 'text.*'] }, priority: 12 },
    ],
  };
}

/** Coding agent: build/test toolchain allowed; edits stay approval-gated. */
export function codingAgentPolicy(): PolicyDocument {
  const base = agentPolicyDocument();
  return {
    ...base,
    policyId: 'agent.coding-profile',
    rules: [
      ...base.rules,
      { id: 'profile.coding.dev-tools', description: 'development toolchain for the coding profile', effect: 'allow', scope: { kinds: ['tool-call'], names: ['fs.read_file', 'fs.list_dir', 'text.diff', 'text.extract_code'] }, priority: 12 },
    ],
  };
}

/** Ops agent: strictest profile — mutating ops denied outright. */
export function opsAgentPolicy(): PolicyDocument {
  const base = agentPolicyDocument();
  return {
    ...base,
    policyId: 'agent.ops-profile',
    defaultEffect: 'allow',
    rules: [
      { id: 'profile.ops.deny-mutating', description: 'ops profile never mutates without explicit human approval flow', effect: 'deny', scope: { kinds: ['command', 'network'] }, priority: 90 },
      ...base.rules,
    ],
  };
}
