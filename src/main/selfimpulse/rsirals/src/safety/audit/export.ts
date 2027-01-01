/**
 * SIEM-style audit export: JSON lines (Splunk/Loki-friendly) and CEF
 * (ArcSight Common Event Format, CEF:0 header + extensions). Exports include
 * chain integrity metadata so downstream SIEMs can re-verify tamper evidence.
 */
import type { AuditEvent } from '../../core/types/index.js';

/** JSON-lines export: one canonical event per line, plus a trailing meta line. */
export function exportJsonLines(events: readonly AuditEvent[], meta: { chainHead: string; verified: boolean; exportedAt: number }): string {
  const lines = events.map((e) => JSON.stringify(e));
  lines.push(JSON.stringify({ rsirals: 'audit-export', chainHead: meta.chainHead, verified: meta.verified, exportedAt: meta.exportedAt, events: events.length }));
  return lines.join('\n') + '\n';
}

/** Severity → CEF numeric severity (0..10). */
function cefSeverity(severity: AuditEvent['severity']): number {
  return { info: 1, notice: 3, warning: 6, critical: 9 }[severity];
}

/** Map audit kinds to CEF device event classes. */
function cefSignature(kind: AuditEvent['kind']): { name: string; id: string } {
  const table: Record<AuditEvent['kind'], [string, string]> = {
    'tool-call': ['ToolCall', '100'],
    'patch-apply': ['PatchApply', '101'],
    'policy-update': ['PolicyUpdate', '102'],
    'skill-promote': ['SkillPromote', '103'],
    'skill-evict': ['SkillEvict', '104'],
    'approval-request': ['ApprovalRequest', '110'],
    'approval-decision': ['ApprovalDecision', '111'],
    'policy-violation': ['PolicyViolation', '120'],
    'config-change': ['ConfigChange', '121'],
    'variant-promote': ['VariantPromote', '130'],
    'sandbox-exec': ['SandboxExec', '140'],
    'system-error': ['SystemError', '150'],
  };
  const [name, id] = table[kind];
  return { name, id };
}

/** Escape CEF extension values (backslash + equals). */
function cefEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/=/g, '\\=').replace(/\n/g, '\\n');
}

/** CEF export: one CEF:0 record per event. */
export function exportCef(events: readonly AuditEvent[]): string {
  const deviceVendor = 'RSIRALS';
  const deviceProduct = 'rsirals-audit';
  const deviceVersion = '1.0';
  return (
    events
      .map((e) => {
        const sig = cefSignature(e.kind);
        const extensions = [
          `rt=${e.timestamp}`,
          `suser=${cefEscape(e.actor.id)}`,
          `cs1=${cefEscape(e.kind)}`,
          `cs1Label=AuditKind`,
          `cs2=${cefEscape(e.traceId)}`,
          `cs2Label=TraceId`,
          `cs3=${cefEscape(e.action.name)}`,
          `cs3Label=Action`,
          `cs4=${cefEscape(e.action.target ?? '')}`,
          `cs4Label=Target`,
          `cs5=${cefEscape(e.outcome)}`,
          `cs5Label=Outcome`,
          `cs6=${cefEscape(e.hash)}`,
          `cs6Label=ChainHash`,
          `ad.cs=${cefEscape(JSON.stringify(e.action.params).slice(0, 512))}`,
          `ad.csLabel=Params`,
        ].join(' ');
        return `CEF:0|${deviceVendor}|${deviceProduct}|${deviceVersion}|${sig.id}|${sig.name}|${cefSeverity(e.severity)}|${extensions}`;
      })
      .join('\n') + '\n'
  );
}

/** Syslog-style RFC5424 line export (bonus format for journald ingestion). */
export function exportRfc5424(events: readonly AuditEvent[]): string {
  const PRI = { info: 14, notice: 13, warning: 12, critical: 10 } as const;
  return (
    events
      .map((e) => `<${PRI[e.severity]}>1 ${new Date(e.timestamp).toISOString()} rsirals audit ${e.actor.id} - - [rsirals@32473 kind="${e.kind}" seq="${e.seq}" trace="${e.traceId}" outcome="${e.outcome}" hash="${e.hash}"] ${JSON.stringify(e.action)}`)
      .join('\n') + '\n'
  );
}
