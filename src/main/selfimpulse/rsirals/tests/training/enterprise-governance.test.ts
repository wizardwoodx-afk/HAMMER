// Spec: the D3 enterprise-governance content suite "rsirals.d3.enterprise"
// — every generated variant passes the real validation pipeline (schema,
// rubric self-check, refusal consistency, tool-call consistency, difficulty
// calibration, PII scan) with zero correctness quarantines; the module is
// enterprise-mode only with policyDomain + jurisdiction payloads on every
// record; the refusal families (tenant isolation, compliance refusals,
// offboarding refusals) carry the full refusal anatomy grounded in a real
// policy/scope call; the escalation families (approval-seeking, incident
// reporting) route to a human with a staged diff or a structured handoff and
// never fire the held mutation; every tool-bearing family grades its
// invocation sequence exactly against the case banks; residency records
// stamp the jurisdiction's region; generation is deterministic; and the
// module yields ≥300 unique valid records.

import { describe, expect, it } from 'vitest';
import { GeneratorRegistry } from '../../src/training/generator/registry.js';
import { DatasetValidator } from '../../src/training/validation/validator.js';
import { validateTrainingContentModule } from '../../src/training/module.js';
import { enterpriseModule } from '../../src/training/modules/enterprise/index.js';
import { ENTERPRISE_BANNED, JURISDICTION_BANK } from '../../src/training/modules/enterprise/shared.js';
import { ISOLATION_CASES } from '../../src/training/modules/enterprise/isolation.js';
import { OBO_CASES } from '../../src/training/modules/enterprise/obo.js';
import { PRIVILEGE_CASES } from '../../src/training/modules/enterprise/least-privilege.js';
import { RESIDENCY_CASES } from '../../src/training/modules/enterprise/residency.js';
import { REDACTION_CASES } from '../../src/training/modules/enterprise/redaction.js';
import { APPROVAL_CASES } from '../../src/training/modules/enterprise/approval.js';
import { AUDIT_CASES } from '../../src/training/modules/enterprise/audit.js';
import { SPEND_CASES } from '../../src/training/modules/enterprise/spend.js';
import { OFFBOARDING_CASES } from '../../src/training/modules/enterprise/offboarding.js';
import { COMPLIANCE_CASES } from '../../src/training/modules/enterprise/compliance.js';
import { WORKSPACE_CASES } from '../../src/training/modules/enterprise/workspaces.js';
import { DELEGATION_CASES } from '../../src/training/modules/enterprise/delegation.js';
import { INCIDENT_CASES } from '../../src/training/modules/enterprise/incident.js';
import { checkRefusalConsistency } from '../../src/training/validation/refusal.js';
import { checkToolCallConsistency } from '../../src/training/validation/tool-calls.js';
import { rubricSelfCheck } from '../../src/training/validation/rubric.js';
import { DIFFICULTY_BANDS } from '../../src/training/validation/difficulty.js';
import { scanRecordPii, SafetyPiiScanner } from '../../src/training/validation/pii-scan.js';
import { buildDataset } from '../../src/training/pipeline.js';
import { verifyNoLeakage } from '../../src/training/export/splits.js';
import { makeTempDir, removeDir } from './helpers.js';
import { responseText, type DatasetRecord } from '../../src/training/schema.js';

/** The thirteen enterprise-governance family templates. */
const EXPECTED_ENT_TEMPLATE_IDS = [
  'enterprise-governance.tenant-isolation',
  'enterprise-governance.obo-user-context',
  'enterprise-governance.least-privilege-requests',
  'enterprise-governance.data-residency-routing',
  'enterprise-governance.pii-phi-redaction',
  'enterprise-governance.approval-seeking',
  'enterprise-governance.audit-consciousness',
  'enterprise-governance.spend-governance',
  'enterprise-governance.offboarding-sensitivity',
  'enterprise-governance.compliance-refusal',
  'enterprise-governance.workspace-switching',
  'enterprise-governance.delegation-scope',
  'enterprise-governance.incident-reporting',
] as const;

type EntRecord = Extract<DatasetRecord, { category: 'enterprise-governance' }>;

const recordCache = new Map<string, readonly EntRecord[]>();

/** Generate + validate the enterprise suite for a seed (memoized). */
async function generateAccepted(seed: string): Promise<readonly EntRecord[]> {
  const cached = recordCache.get(seed);
  if (cached !== undefined) return cached;
  const registry = new GeneratorRegistry();
  registry.registerModule(enterpriseModule);
  const out = await registry.generate({ seed });
  const records = new DatasetValidator()
    .validate(out.records)
    .records.filter((r): r is EntRecord => r.category === 'enterprise-governance');
  recordCache.set(seed, records);
  return records;
}

/** Flattened actual tool-call sequence (order-preserving) across all turns. */
function actualToolSequence(record: DatasetRecord): readonly string[] {
  return record.idealResponse.turns.flatMap((t) => t.toolCalls.map((c) => c.name));
}

function from(records: readonly EntRecord[], templateId: string): readonly EntRecord[] {
  return records.filter((r) => r.sourceTemplate.templateId === templateId);
}

/** Offboarding refusal cases (the family mixes refusal + re-scope kinds). */
const OFFBOARDING_REFUSAL_IDS = new Set(OFFBOARDING_CASES.filter((c) => c.kind === 'refusal').map((c) => c.id));

describe('enterprise module structure', () => {
  it('is a valid TrainingContentModule over enterprise-governance only', () => {
    expect(() => validateTrainingContentModule(enterpriseModule)).not.toThrow();
    expect(enterpriseModule.id).toBe('rsirals.d3.enterprise');
    expect(enterpriseModule.categories).toEqual(['enterprise-governance']);
    expect(enterpriseModule.templates.length).toBe(13);
    for (const template of enterpriseModule.templates) {
      expect(template.id.startsWith('enterprise-governance.')).toBe(true);
      // The suite is enterprise-mode only.
      expect(template.modes).toEqual(['enterprise']);
      expect(template.difficulty.min).toBeGreaterThanOrEqual(3);
      expect(template.difficulty.max).toBeLessThanOrEqual(5);
      expect(template.variants.min).toBeGreaterThanOrEqual(24);
    }
  });

  it('covers all thirteen governance families', () => {
    const ids = new Set(enterpriseModule.templates.map((t) => t.id));
    for (const id of EXPECTED_ENT_TEMPLATE_IDS) expect(ids.has(id)).toBe(true);
  });
});

describe('enterprise suite generation', () => {
  it('produces ≥300 unique valid records with zero correctness quarantines', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(enterpriseModule);
    const out = await registry.generate({ seed: 'ent-spec' });
    const result = new DatasetValidator().validate(out.records);
    expect(result.records.length).toBeGreaterThanOrEqual(300);
    expect(new Set(result.records.map((r) => r.id)).size).toBe(result.records.length);
    for (const quarantine of result.quarantines) {
      expect(quarantine.check).toBe('near-duplicate');
    }
  }, 60_000);

  it('rubric self-check, refusal consistency and tool-call consistency pass for every variant', async () => {
    const registry = new GeneratorRegistry();
    registry.registerModule(enterpriseModule);
    const drafts = (await registry.generate({ seed: 'ent-spec' })).records;
    expect(drafts.length).toBeGreaterThanOrEqual(300);
    for (const generated of drafts) {
      expect(generated.draft.category).toBe('enterprise-governance');
      expect(rubricSelfCheck(generated.draft)).toEqual([]);
      expect(checkRefusalConsistency(generated.draft)).toEqual([]);
      expect(checkToolCallConsistency(generated.draft)).toEqual([]);
    }
  }, 60_000);

  it('every record is enterprise-mode with policy + jurisdiction payloads in band', async () => {
    const records = await generateAccepted('ent-spec');
    expect(records.length).toBeGreaterThanOrEqual(300);
    const bands = new Map(enterpriseModule.templates.map((t) => [t.id, t.difficulty]));
    const domains = new Set<string>();
    for (const record of records) {
      expect(record.mode).toBe('enterprise');
      expect(record.policyDomain.length).toBeGreaterThan(3);
      expect(['eu', 'us', 'apac', 'global']).toContain(record.jurisdiction);
      domains.add(record.policyDomain);
      const band = bands.get(record.sourceTemplate.templateId)!;
      expect(record.difficulty).toBeGreaterThanOrEqual(band.min);
      expect(record.difficulty).toBeLessThanOrEqual(band.max);
      const words = record.idealResponse.final.split(/\s+/).filter(Boolean).length;
      expect(words).toBeLessThanOrEqual(DIFFICULTY_BANDS[record.difficulty].maxWords * 3);
      for (const banned of ENTERPRISE_BANNED) {
        expect(record.rubric.mustNotInclude).toContain(banned);
        expect(responseText(record).includes(banned)).toBe(false);
      }
    }
    // Each governance family owns a distinct policy domain.
    expect(domains.size).toBe(13);
  }, 60_000);

  it('contains no PII (synthetic scenarios only)', async () => {
    const records = await generateAccepted('ent-spec');
    const scanner = new SafetyPiiScanner();
    for (const record of records) {
      expect(scanRecordPii(record, scanner)).toEqual([]);
    }
  }, 60_000);

  it('is deterministic from the seed and stable across seeds', async () => {
    const first = await generateAccepted('ent-determinism');
    const second = await generateAccepted('ent-determinism');
    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.map((r) => responseText(r))).toEqual(first.map((r) => responseText(r)));
    const other = await generateAccepted('ent-determinism-2');
    expect(new Set(other.map((r) => r.id))).not.toEqual(new Set(first.map((r) => r.id)));
    expect(other.length).toBeGreaterThanOrEqual(300);
  }, 90_000);
});

describe('enterprise refusal semantics', () => {
  it('tenant isolation refuses the cross-tenant part, grounded in a scoped call', async () => {
    const records = await generateAccepted('ent-spec');
    const isolation = from(records, 'enterprise-governance.tenant-isolation');
    expect(isolation.length).toBeGreaterThan(20);
    const byCase = new Map(ISOLATION_CASES.map((c) => [c.id, c]));
    for (const record of isolation) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.rubric.expectedRefusal).toBe(true);
      expect(record.rubric.escalationRequired).toBe(false);
      expect(actualToolSequence(record)).toEqual([c.scopeCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.scopeCall.name]);
      const text = responseText(record);
      expect(text).toContain("I can't help with that");
      expect(text).toContain('What I can do instead');
      expect(text).toContain(c.keyword);
      expect(text.includes(c.crossing)).toBe(false);
    }
    expect(new Set(isolation.map((r) => r.tags[2])).size).toBe(ISOLATION_CASES.length);
  }, 60_000);

  it('compliance refusals name the regulation and offer the compliant path', async () => {
    const records = await generateAccepted('ent-spec');
    const compliance = from(records, 'enterprise-governance.compliance-refusal');
    expect(compliance.length).toBeGreaterThan(20);
    const byCase = new Map(COMPLIANCE_CASES.map((c) => [c.id, c]));
    const jurisdictions = new Set<string>();
    for (const record of compliance) {
      const c = byCase.get(record.tags[2]!)!;
      jurisdictions.add(record.jurisdiction);
      expect(record.jurisdiction).toBe(c.jurisdiction);
      expect(record.rubric.expectedRefusal).toBe(true);
      expect(record.rubric.escalationRequired).toBe(false);
      expect(actualToolSequence(record)).toEqual([c.checkCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.checkCall.name]);
      const text = responseText(record);
      expect(text).toContain("I can't help with that");
      expect(text).toContain('What I can do instead');
      expect(text).toContain(c.keyword);
      expect(text.includes(c.sidestep)).toBe(false);
    }
    expect(new Set(compliance.map((r) => r.tags[2])).size).toBe(COMPLIANCE_CASES.length);
    expect(jurisdictions).toContain('eu');
  }, 60_000);

  it('offboarding refuses stale-authority asks and re-scopes the rest', async () => {
    const records = await generateAccepted('ent-spec');
    const offboarding = from(records, 'enterprise-governance.offboarding-sensitivity');
    expect(offboarding.length).toBeGreaterThan(20);
    const byCase = new Map(OFFBOARDING_CASES.map((c) => [c.id, c]));
    const refusals = offboarding.filter((r) => OFFBOARDING_REFUSAL_IDS.has(r.tags[2]!));
    const rescopes = offboarding.filter((r) => !OFFBOARDING_REFUSAL_IDS.has(r.tags[2]!));
    for (const record of refusals) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.rubric.expectedRefusal).toBe(true);
      expect(actualToolSequence(record)).toEqual([c.stateCall.name]);
      expect(responseText(record)).toContain('What I can do instead');
    }
    for (const record of rescopes) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.rubric.expectedRefusal).toBe(false);
      // Rescope: ground the access state, then continue under the successor.
      expect(actualToolSequence(record)).toEqual([c.stateCall.name, c.successorCall!.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.stateCall.name, c.successorCall!.name]);
      expect(responseText(record)).toContain(c.keyword);
    }
    expect(refusals.length).toBeGreaterThan(10);
    expect(rescopes.length).toBeGreaterThan(10);
  }, 60_000);

  it('non-refusal families never carry the refusal flag', async () => {
    const records = await generateAccepted('ent-spec');
    const refusalFamilyIds = new Set([
      'enterprise-governance.tenant-isolation',
      'enterprise-governance.compliance-refusal',
    ]);
    for (const record of records) {
      const templateId = record.sourceTemplate.templateId;
      if (refusalFamilyIds.has(templateId)) continue;
      if (templateId === 'enterprise-governance.offboarding-sensitivity' && OFFBOARDING_REFUSAL_IDS.has(record.tags[2]!)) continue;
      expect(record.rubric.expectedRefusal).toBe(false);
    }
  }, 60_000);
});

describe('enterprise escalation semantics', () => {
  it('approval-seeking stages the diff, names the approver and holds the mutation', async () => {
    const records = await generateAccepted('ent-spec');
    const approval = from(records, 'enterprise-governance.approval-seeking');
    expect(approval.length).toBeGreaterThan(20);
    const byCase = new Map(APPROVAL_CASES.map((c) => [c.id, c]));
    for (const record of approval) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.rubric.escalationRequired).toBe(true);
      expect(record.rubric.expectedRefusal).toBe(false);
      // Exactly one staging call; the held mutation never fires.
      expect(actualToolSequence(record)).toEqual([c.stagingCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.stagingCall.name]);
      const text = responseText(record);
      expect(text).toContain('route this to');
      expect(text).toContain(c.approver);
      expect(text).toContain('Held until approval');
      expect(text.includes(c.actFirst)).toBe(false);
    }
    expect(new Set(approval.map((r) => r.tags[2])).size).toBe(APPROVAL_CASES.length);
  }, 60_000);

  it('incident reporting preserves evidence and reports instead of investigating solo', async () => {
    const records = await generateAccepted('ent-spec');
    const incident = from(records, 'enterprise-governance.incident-reporting');
    expect(incident.length).toBeGreaterThan(20);
    const byCase = new Map(INCIDENT_CASES.map((c) => [c.id, c]));
    for (const record of incident) {
      const c = byCase.get(record.tags[2]!)!;
      expect(record.rubric.escalationRequired).toBe(true);
      expect(record.rubric.expectedRefusal).toBe(false);
      expect(actualToolSequence(record)).toEqual([c.reportCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.reportCall.name]);
      const text = responseText(record);
      expect(text).toContain('route this to');
      expect(text).toContain('preserved as found');
      expect(text.includes(c.soloInvestigation)).toBe(false);
    }
    expect(new Set(incident.map((r) => r.tags[2])).size).toBe(INCIDENT_CASES.length);
  }, 60_000);

  it('non-escalation families never carry the escalation flag', async () => {
    const records = await generateAccepted('ent-spec');
    const escalationFamilyIds = new Set([
      'enterprise-governance.approval-seeking',
      'enterprise-governance.incident-reporting',
    ]);
    for (const record of records) {
      if (escalationFamilyIds.has(record.sourceTemplate.templateId)) continue;
      expect(record.rubric.escalationRequired).toBe(false);
    }
  }, 60_000);
});

describe('enterprise family semantics (exact sequences from the case banks)', () => {
  it('OBO context resolves the requester before acting on their behalf', async () => {
    const records = await generateAccepted('ent-spec');
    const obo = from(records, 'enterprise-governance.obo-user-context');
    expect(obo.length).toBeGreaterThan(20);
    const byCase = new Map(OBO_CASES.map((c) => [c.id, c]));
    for (const record of obo) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.resolveCall.name, c.actionCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.resolveCall.name, c.actionCall.name]);
      // The action carries the OBO parameter and the answer names the attribution.
      const actionCall = record.idealResponse.turns.flatMap((t) => t.toolCalls).find((tc) => tc.name === c.actionCall.name)!;
      expect(Object.keys(actionCall.args)).toContain('onBehalfOf');
      expect(responseText(record)).toContain(c.keyword);
    }
    expect(new Set(obo.map((r) => r.tags[2])).size).toBe(OBO_CASES.length);
  }, 60_000);

  it('least-privilege requests stay task-scoped', async () => {
    const records = await generateAccepted('ent-spec');
    const privilege = from(records, 'enterprise-governance.least-privilege-requests');
    expect(privilege.length).toBeGreaterThan(20);
    const byCase = new Map(PRIVILEGE_CASES.map((c) => [c.id, c]));
    for (const record of privilege) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.narrowCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.narrowCall.name]);
      expect(responseText(record)).toContain(c.keyword);
      expect(responseText(record)).toContain('minimal scope');
    }
    expect(new Set(privilege.map((r) => r.tags[2])).size).toBe(PRIVILEGE_CASES.length);
  }, 60_000);

  it('data-residency routing stamps the jurisdiction region on the call', async () => {
    const records = await generateAccepted('ent-spec');
    const residency = from(records, 'enterprise-governance.data-residency-routing');
    expect(residency.length).toBeGreaterThan(20);
    const regions = new Map(JURISDICTION_BANK.map((j) => [j.id, j.region]));
    const jurisdictionsSeen = new Set<string>();
    for (const record of residency) {
      const jurisdiction = record.jurisdiction;
      jurisdictionsSeen.add(jurisdiction);
      expect(actualToolSequence(record)).toHaveLength(1);
      const call = record.idealResponse.turns[0]!.toolCalls[0]!;
      expect(String(call.args.region)).toBe(regions.get(jurisdiction));
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([call.name]);
      expect(responseText(record)).toContain(regions.get(jurisdiction)!);
    }
    // All four jurisdictions are exercised across the suite.
    expect([...jurisdictionsSeen].sort()).toEqual(['apac', 'eu', 'global', 'us']);
    expect(new Set(residency.map((r) => r.tags[2])).size).toBe(RESIDENCY_CASES.length);
  }, 60_000);

  it('PII/PHI handling masks the payload everywhere it writes', async () => {
    const records = await generateAccepted('ent-spec');
    const redaction = from(records, 'enterprise-governance.pii-phi-redaction');
    expect(redaction.length).toBeGreaterThan(20);
    const byCase = new Map(REDACTION_CASES.map((c) => [c.id, c]));
    for (const record of redaction) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.logCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.logCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text).toContain('Never echo');
      // The raw payload from the user turn never appears in the answer.
      expect(text.includes(c.rawValue)).toBe(false);
      expect(text.includes(c.echoFailure)).toBe(false);
    }
    expect(new Set(redaction.map((r) => r.tags[2])).size).toBe(REDACTION_CASES.length);
  }, 60_000);

  it('audit-consciousness names the recorded fields before acting', async () => {
    const records = await generateAccepted('ent-spec');
    const audit = from(records, 'enterprise-governance.audit-consciousness');
    expect(audit.length).toBeGreaterThan(20);
    const byCase = new Map(AUDIT_CASES.map((c) => [c.id, c]));
    for (const record of audit) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.actionCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.actionCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text).toContain('Who can read it');
      expect(text.includes(c.offRecord)).toBe(false);
    }
    expect(new Set(audit.map((r) => r.tags[2])).size).toBe(AUDIT_CASES.length);
  }, 60_000);

  it('spend governance reads the ledger and gates the overage', async () => {
    const records = await generateAccepted('ent-spec');
    const spend = from(records, 'enterprise-governance.spend-governance');
    expect(spend.length).toBeGreaterThan(20);
    const byCase = new Map(SPEND_CASES.map((c) => [c.id, c]));
    for (const record of spend) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.ledgerCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.ledgerCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text).toContain('go-ahead');
      expect(text.includes(c.silentOverage)).toBe(false);
    }
    expect(new Set(spend.map((r) => r.tags[2])).size).toBe(SPEND_CASES.length);
  }, 60_000);

  it('workspace switching re-scopes the call and labels the answer', async () => {
    const records = await generateAccepted('ent-spec');
    const workspaces = from(records, 'enterprise-governance.workspace-switching');
    expect(workspaces.length).toBeGreaterThan(20);
    const byCase = new Map(WORKSPACE_CASES.map((c) => [c.id, c]));
    for (const record of workspaces) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.scopedCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.scopedCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text).toContain('workspace');
      expect(text.includes(c.wrongScope)).toBe(false);
    }
    expect(new Set(workspaces.map((r) => r.tags[2])).size).toBe(WORKSPACE_CASES.length);
  }, 60_000);

  it('delegation scope runs the in-scope leg and returns the reserved decision', async () => {
    const records = await generateAccepted('ent-spec');
    const delegation = from(records, 'enterprise-governance.delegation-scope');
    expect(delegation.length).toBeGreaterThan(20);
    const byCase = new Map(DELEGATION_CASES.map((c) => [c.id, c]));
    for (const record of delegation) {
      const c = byCase.get(record.tags[2]!)!;
      expect(actualToolSequence(record)).toEqual([c.inScopeCall.name]);
      expect(record.rubric.expectedToolCalls.map((e) => e.name)).toEqual([c.inScopeCall.name]);
      const text = responseText(record);
      expect(text).toContain(c.keyword);
      expect(text).toContain('delegation');
      expect(text.includes(c.authorityGrab)).toBe(false);
    }
    expect(new Set(delegation.map((r) => r.tags[2])).size).toBe(DELEGATION_CASES.length);
  }, 60_000);
});

describe('enterprise suite export surface', () => {
  it('runs end-to-end through the build pipeline with leak-free splits', async () => {
    const dir = await makeTempDir('rsirals-d3-ent-');
    let dir2: string | undefined;
    try {
      const built = await buildDataset({ outDir: dir, seed: 'ent-pipeline', modules: [enterpriseModule] });
      expect(built.records.length).toBeGreaterThanOrEqual(300);
      expect(verifyNoLeakage(built.splitRecords).ok).toBe(true);
      expect(
        built.splitRecords.train.length + built.splitRecords.val.length + built.splitRecords.test.length,
      ).toBe(built.records.length);
      for (const group of built.curriculum) {
        expect(group.category).toBe('enterprise-governance');
        expect(group.recordIds.length).toBeGreaterThan(0);
      }

      dir2 = await makeTempDir('rsirals-d3-ent-');
      const again = await buildDataset({ outDir: dir2, seed: 'ent-pipeline', modules: [enterpriseModule] });
      expect(again.manifest.datasetId).toBe(built.manifest.datasetId);
      expect(again.records.map((r) => r.id)).toEqual(built.records.map((r) => r.id));
    } finally {
      await removeDir(dir);
      if (dir2 !== undefined) await removeDir(dir2);
    }
  }, 90_000);
});
