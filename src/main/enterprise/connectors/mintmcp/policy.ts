/**
 * SelfImpulse Enterprise Agent Platform — Connector: MintMCP
 *
 * Baseline RBAC/ABAC policy pack for the MintMCP connector.
 *
 * Category: MCP Gateways
 * MCP server management gateway with per-tool policy enforcement.
 * Governs: identity passthrough (OBO), query-time filtering, masking
 * obligations and audit trails for every tool below.
 */

import type { PolicyRule } from '../../security/authz/policy-engine.js';

/** Role names with access to MintMCP. */
export const MINTMCP_ROLES = ['mintmcp-viewer', 'mintmcp-operator', 'mintmcp-admin'] as const;

/** Baseline rules: read for viewers, masked read for regulated fields, approval-gated writes. */
export function buildMintmcpPolicyPack(): readonly PolicyRule[] {
  return [
    {
      ruleId: 'mintmcp.mcp_server.viewer.read',
      description: 'Viewers may read McpServer records',
      effect: 'allow-with-obligations',
      tools: ['mintmcp.mcp_server.*'],
      actions: ['read'],
      roles: ['mintmcp-viewer', 'mintmcp-operator', 'mintmcp-admin'],
      allowedFields: null,
      dataClasses: ['confidential'],
      obligations: ['log-every-call', 'mask-fields:requiresApproval'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'mintmcp.tool_invocation_policy.viewer.read',
      description: 'Viewers may read ToolInvocationPolicy records',
      effect: 'allow-with-obligations',
      tools: ['mintmcp.tool_invocation_policy.*'],
      actions: ['read'],
      roles: ['mintmcp-viewer', 'mintmcp-operator', 'mintmcp-admin'],
      allowedFields: null,
      dataClasses: ['internal'],
      obligations: ['log-every-call'],
      priority: 100,
      enabled: true,
    },
    {
      ruleId: 'mintmcp.write.approval',
      description: 'Any write into MintMCP requires high-tier approval',
      effect: 'allow-with-obligations',
      tools: ['mintmcp.*'],
      actions: ['write', 'create', 'delete'],
      roles: ['mintmcp-operator', 'mintmcp-admin'],
      allowedFields: null,
      dataClasses: ['internal', 'confidential', 'financial', 'pii', 'phi'],
      obligations: ['require-approval:high', 'log-every-call'],
      priority: 150,
      enabled: true,
    },
    {
      ruleId: 'mintmcp.export.dpo',
      description: 'Export of regulated data is DPO-only',
      effect: 'allow-with-obligations',
      tools: ['mintmcp.*'],
      actions: ['export'],
      roles: ['dpo', 'compliance-officer'],
      allowedFields: null,
      dataClasses: ['pii', 'phi', 'financial', 'regulated-eu'],
      obligations: ['require-approval:critical', 'log-every-call'],
      priority: 300,
      enabled: true,
    },
  ];
}
