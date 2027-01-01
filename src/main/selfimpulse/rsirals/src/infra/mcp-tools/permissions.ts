/**
 * Tool permission helpers bridging the MCP registry to the safety policy
 * engine: preset permission profiles, a risk-gate PolicyCheck adapter, and
 * an audit-oriented trace sink that appends to the core AuditLog port.
 */
import type { AuditLog } from '../../core/safety/index.js';
import type { PolicyCheck } from '../../core/safety/index.js';
import type { ToolRegistryOptions, ToolPermissions } from './registry.js';

/** Preset profiles. */
export function permissionProfile(
  profile: 'readonly' | 'workspace' | 'trusted',
): ToolPermissions {
  switch (profile) {
    case 'readonly':
      return { allow: new Set(['fs.read_file', 'fs.list_dir', 'http.fetch', 'text.transform', 'text.extract_code', 'text.diff', 'text.tokens']), maxRisk: 'low' };
    case 'workspace':
      return { deny: new Set(['fs.delete', 'exec.run']), maxRisk: 'medium' };
    case 'trusted':
      return { maxRisk: 'critical' };
  }
}

/** PolicyCheck that denies mutating tools outside an explicit allowlist. */
export function mutatingToolGate(allowed: ReadonlySet<string>): PolicyCheck {
  return {
    rule: 'mutating-tool-gate',
    evaluate: (input) => {
      if (input.kind !== 'tool-call') return { applies: false, allowed: false };
      const mutating = input.name.startsWith('fs.') && input.name !== 'fs.read_file' && input.name !== 'fs.list_dir';
      const mutatingExec = input.name === 'exec.run';
      const mutatingHttp = input.name.startsWith('fs.write') || input.name === 'fs.mkdir';
      if (!mutating && !mutatingExec && !mutatingHttp) return { applies: false, allowed: true };
      return { applies: true, allowed: allowed.has(input.name), reason: allowed.has(input.name) ? undefined : 'tool not approved for mutation' };
    },
  };
}

/** Audit-sink adapter: records tool calls into the core AuditLog port. */
export function auditToolTraces(audit: AuditLog): NonNullable<ToolRegistryOptions['onTrace']> {
  return async (record) => {
    await audit.append({
      id: record.callId,
      kind: 'tool-call',
      severity: record.ok ? 'info' : 'notice',
      actor: { type: 'agent', id: 'mcp-registry' },
      action: { name: record.name, params: { deniedReason: record.deniedReason, durationMs: record.durationMs, textLength: record.textLength, callId: record.callId } },
      outcome: record.ok ? 'success' : record.deniedReason === 'denied' || record.deniedReason?.startsWith('policy') ? 'denied' : 'failure',
      traceId: record.traceId,
      timestamp: record.at,
    });
  };
}

/** Combined registry options from a profile + optional audit log. */
export function toolRegistryOptions(opts: {
  profile: 'readonly' | 'workspace' | 'trusted';
  firewall?: ToolRegistryOptions['firewall'];
  audit?: AuditLog;
}): ToolRegistryOptions {
  return {
    permissions: permissionProfile(opts.profile),
    firewall: opts.firewall,
    onTrace: opts.audit ? auditToolTraces(opts.audit) : undefined,
  };
}
