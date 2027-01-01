/**
 * SelfImpulse Enterprise Agent Platform
 * src/compliance/frameworks.ts
 *
 * Compliance & regulatory readiness:
 *   - SOC 2 Type II (Trust Services Criteria)
 *   - ISO/IEC 27001:2022 (Annex A controls)
 *   - ISO/IEC 42001 (AI management system)
 *   - NIST AI RMF 1.0 (Govern/Map/Measure/Manage)
 *   - GDPR + DPA (incl. Art. 17 erasure, Art. 30 records)
 *   - HIPAA (BAA safeguards)
 *   - EU AI Act Article 50 (AI disclosure in customer interactions,
 *     enforceable since August 2026) + Articles 5/9/10 duties
 *
 * Each framework ships a CONTROL CATALOG mapping control ids to the
 * platform features that implement them, plus a check() function that
 * evaluates current deployment evidence into a readiness report with gaps.
 */

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

export type ControlStatus = 'implemented' | 'partial' | 'not-implemented';

export interface ControlRef {
  controlId: string;
  title: string;
  /** Feature ids in the platform that implement this control. */
  implementedBy: readonly string[];
  /** Evidence required for audit. */
  evidence: string;
}

export interface FrameworkCatalog {
  frameworkId: string;
  name: string;
  scope: string;
  controls: readonly ControlRef[];
}

export interface ReadinessReport {
  frameworkId: string;
  frameworkName: string;
  totalControls: number;
  implemented: number;
  partial: number;
  notImplemented: number;
  readinessPercent: number;
  gaps: ReadonlyArray<{ controlId: string; title: string; status: ControlStatus; neededEvidence: string }>;
}

/** Deployment evidence: which features are actually enabled. */
export type DeploymentEvidence = Readonly<Record<string, boolean>>;

// ---------------------------------------------------------------------------
// SOC 2 Type II — Trust Services Criteria
// ---------------------------------------------------------------------------

export const SOC2_CATALOG: FrameworkCatalog = {
  frameworkId: 'soc2-type2',
  name: 'SOC 2 Type II (Trust Services Criteria)',
  scope: 'Security, Availability, Confidentiality, Processing Integrity, Privacy',
  controls: [
    { controlId: 'CC6.1', title: 'Logical access: restrict system access to authorized users', implementedBy: ['sso', 'rbac', 'nhi-registry'], evidence: 'Access control policy + authentication logs + role matrix' },
    { controlId: 'CC6.2', title: 'Register and authorize new devices and credentials', implementedBy: ['nhi-registry', 'jit-credentials'], evidence: 'NHI inventory + JIT mint logs' },
    { controlId: 'CC6.3', title: 'Role-based access with least privilege', implementedBy: ['rbac', 'abac', 'query-time-filtering'], evidence: 'Policy pack exports + decision logs' },
    { controlId: 'CC6.6', title: 'Boundary protection against external threats', implementedBy: ['sandbox', 'egress-allowlist', 'injection-guard'], evidence: 'Sandbox profiles + egress rule set + injection detections' },
    { controlId: 'CC6.7', title: 'Data in transit and at rest protection', implementedBy: ['tls', 'aes-256-gcm', 'cmek'], evidence: 'Crypto configs + KMS key policy + envelope samples' },
    { controlId: 'CC6.8', title: 'Unauthorized software prevention', implementedBy: ['sandbox', 'tool-gateway'], evidence: 'Gateway-only egress proof + sandbox seccomp profiles' },
    { controlId: 'CC7.2', title: 'Anomalous activity monitoring', implementedBy: ['otel-tracing', 'anomaly-detection', 'siem-export'], evidence: 'SIEM streams + latency/cost spike alerts' },
    { controlId: 'CC7.3', title: 'Security event evaluation and response', implementedBy: ['audit-log', 'shadow-scanner'], evidence: 'Hash-chained audit + shadow-agent remediation tickets' },
    { controlId: 'CC8.1', title: 'Change management authorization and testing', implementedBy: ['hitl-gates', 'approval-chains'], evidence: 'Gate decisions + approver identities' },
    { controlId: 'A1.1', title: 'Availability: capacity and resilience', implementedBy: ['sandbox-pool', 'durable-state'], evidence: 'Prewarm plans + state store recovery runs' },
    { controlId: 'C1.1', title: 'Confidentiality commitments met', implementedBy: ['pii-masking', 'residency', 'e2e-channel'], evidence: 'Masking coverage report + residency policy exports' },
    { controlId: 'PI1.1', title: 'Processing integrity: complete, valid, authorized processing', implementedBy: ['verifier', 'audit-log', 'delegation-chains'], evidence: 'Criteria verification records + delegation chains' },
    { controlId: 'P4.1', title: 'Personal data collection/retention/disposal', implementedBy: ['erasure-registry', 'data-classes'], evidence: 'Erasure run logs + data inventory' },
  ],
};

// ---------------------------------------------------------------------------
// ISO/IEC 27001:2022 Annex A (subset of agent-relevant controls)
// ---------------------------------------------------------------------------

export const ISO27001_CATALOG: FrameworkCatalog = {
  frameworkId: 'iso27001-2022',
  name: 'ISO/IEC 27001:2022 Annex A',
  scope: 'Information security controls for the agent platform',
  controls: [
    { controlId: 'A.5.15', title: 'Access control: identity verification for human and NHI', implementedBy: ['sso', 'nhi-registry'], evidence: 'SSO assertion validation logs' },
    { controlId: 'A.5.16', title: 'Identity management lifecycle', implementedBy: ['nhi-registry', 'delegation-service'], evidence: 'NHI lifecycle state machine transitions' },
    { controlId: 'A.5.17', title: 'Authentication information (secrets)', implementedBy: ['jit-credentials', 'token-vault'], evidence: 'No static keys; TTL caps + vault encryption' },
    { controlId: 'A.5.18', title: 'Access rights: grant/revoke/review', implementedBy: ['rbac', 'shadow-scanner', 'access-review'], evidence: 'Policy pack versions + review work items' },
    { controlId: 'A.6.3', title: 'Information security in supplier/agentic chains', implementedBy: ['a2a-validation', 'delegation-chains'], evidence: 'Agent Card validation + signature verification' },
    { controlId: 'A.8.2', title: 'Privileged access rights', implementedBy: ['risk-tiers', 'hitl-gates'], evidence: 'Gate records for high-risk actions' },
    { controlId: 'A.8.3', title: 'Information access restriction (query-time)', implementedBy: ['query-time-filtering', 'field-level-rbac'], evidence: 'Projection proofs (denied fields never leave connector)' },
    { controlId: 'A.8.24', title: 'Use of cryptography', implementedBy: ['aes-256-gcm', 'cmek', 'hkdf'], evidence: 'Key hierarchy doc + rotation schedule' },
    { controlId: 'A.8.28', title: 'Secure coding for sandboxed execution', implementedBy: ['sandbox', 'syscall-profiles'], evidence: 'Sandbox limits + egress allowlist' },
    { controlId: 'A.8.30', title: 'Outsourced development (model vendors)', implementedBy: ['data-guarantees', 'model-router'], evidence: 'Zero-retention guarantee registry per model' },
    { controlId: 'A.8.31', title: 'Separation of environments (tenants)', implementedBy: ['tenant-isolation', 'workspace-isolation'], evidence: 'Tenant isolation test results' },
    { controlId: 'A.8.32', title: 'Change management', implementedBy: ['hitl-gates', 'rollback-engine'], evidence: 'Rollback plans + compensating actions' },
    { controlId: 'A.8.33', title: 'Test information protection', implementedBy: ['pii-masking', 'synthetic-data'], evidence: 'Masking in all test corpora' },
  ],
};

// ---------------------------------------------------------------------------
// ISO/IEC 42001 — AI management system
// ---------------------------------------------------------------------------

export const ISO42001_CATALOG: FrameworkCatalog = {
  frameworkId: 'iso42001',
  name: 'ISO/IEC 42001 AI management system',
  scope: 'AI-specific governance controls',
  controls: [
    { controlId: 'A.5', title: 'AI policy, purpose and roles defined', implementedBy: ['role-catalog', 'nhi-registry'], evidence: 'Role definitions + NHI ownership map' },
    { controlId: 'A.6', title: 'AI impact assessment on stakeholders', implementedBy: ['risk-tiers', 'autonomy-certificates'], evidence: 'Impact assessments per workflow' },
    { controlId: 'A.7', title: 'AI lifecycle management with checkpoints', implementedBy: ['verifier', 'hitl-gates'], evidence: 'Criteria verification + gate approvals' },
    { controlId: 'A.8', title: 'Data for AI: quality and provenance', implementedBy: ['grounding-check', 'citation-ids'], evidence: 'Grounding reports per output' },
    { controlId: 'A.9', title: 'Human oversight of AI systems', implementedBy: ['hitl-gates', 'escalation-chains'], evidence: 'Gate SLA records + escalations' },
    { controlId: 'A.10', title: 'Third-party AI relationship management', implementedBy: ['model-router', 'a2a-validation'], evidence: 'Vendor model guarantee registry' },
    { controlId: 'A.11', title: 'AI system documentation for transparency', implementedBy: ['audit-log', 'portable-export'], evidence: 'Audit chain + export bundles' },
    { controlId: 'A.12', title: 'Autonomy bounds and AI certificates', implementedBy: ['autonomy-certificates', 'levels-of-autonomy'], evidence: 'Certificate issuance/revocation log' },
  ],
};

// ---------------------------------------------------------------------------
// NIST AI RMF
// ---------------------------------------------------------------------------

export const NIST_AIRMF_CATALOG: FrameworkCatalog = {
  frameworkId: 'nist-airmf',
  name: 'NIST AI Risk Management Framework 1.0',
  scope: 'Govern / Map / Measure / Manage',
  controls: [
    { controlId: 'GOV-1', title: 'Accountability structures for AI risk', implementedBy: ['role-catalog', 'audit-log'], evidence: 'RACI via roles + audit chain' },
    { controlId: 'GOV-2', title: 'Risk tolerance and human oversight policies', implementedBy: ['autonomy-certificates', 'hitl-gates'], evidence: 'Tier thresholds + certificate registry' },
    { controlId: 'MAP-1', title: 'Intended purposes and contexts documented', implementedBy: ['four-tuple', 'role-catalog'], evidence: 'Instruction + success criteria per delegation' },
    { controlId: 'MAP-3', title: 'AI tasks mapped to risk tiers', implementedBy: ['risk-tiers'], evidence: 'Tool registry risk annotations' },
    { controlId: 'MEAS-1', title: 'System performance and reliability measured', implementedBy: ['verifier', 'failure-clustering'], evidence: 'Criteria pass rates + failure digests' },
    { controlId: 'MEAS-2', title: 'Cost monitoring', implementedBy: ['ai-finops', 'budget-alerts'], evidence: 'Per-team cost allocation reports' },
    { controlId: 'MGMT-1', title: 'Prioritized risks treated by mitigations', implementedBy: ['injection-guard', 'sandbox'], evidence: 'Injection blocked records + sandbox profiles' },
    { controlId: 'MGMT-3', title: 'Incident response and rollback', implementedBy: ['rollback-engine', 'compensating-actions'], evidence: 'Rollback execution logs' },
  ],
};

// ---------------------------------------------------------------------------
// GDPR + DPA
// ---------------------------------------------------------------------------

export const GDPR_CATALOG: FrameworkCatalog = {
  frameworkId: 'gdpr-dpa',
  name: 'GDPR + Data Processing Addendum',
  scope: 'EU personal data protection',
  controls: [
    { controlId: 'Art.5', title: 'Lawfulness, purpose limitation, minimization', implementedBy: ['pii-masking', 'data-classes', 'least-privilege-tools'], evidence: 'Masking coverage + tool scope sets' },
    { controlId: 'Art.6', title: 'Lawful basis recorded per processing activity', implementedBy: ['audit-log', 'delegation-chains'], evidence: 'Basis tags on audit records' },
    { controlId: 'Art.9', title: 'Special category data (health) protections', implementedBy: ['phi-class', 'care-team-rules'], evidence: 'PHI policy pack + masking rules' },
    { controlId: 'Art.17', title: 'Right to erasure across transcripts and caches', implementedBy: ['erasure-registry', 'memory-cache-erasure'], evidence: 'Erasure run logs (transcript + cache + vector)' },
    { controlId: 'Art.25', title: 'Data protection by design and default', implementedBy: ['query-time-filtering', 'default-deny'], evidence: 'Default-deny policy engine' },
    { controlId: 'Art.30', title: 'Records of processing activities', implementedBy: ['audit-log', 'siem-export'], evidence: 'Exported processing logs' },
    { controlId: 'Art.32', title: 'Security of processing', implementedBy: ['aes-256-gcm', 'cmek', 'e2e-channel'], evidence: 'Crypto audit + KMS ops' },
    { controlId: 'Art.35', title: 'DPIA for high-risk processing', implementedBy: ['impact-assessment', 'hitl-gates'], evidence: 'DPIA records per workflow' },
    { controlId: 'Ch.V', title: 'Transfers: regional residency enforcement', implementedBy: ['residency-policy', 'model-residency'], evidence: 'Residency routing decisions' },
  ],
};

// ---------------------------------------------------------------------------
// HIPAA (BAA)
// ---------------------------------------------------------------------------

export const HIPAA_CATALOG: FrameworkCatalog = {
  frameworkId: 'hipaa-baa',
  name: 'HIPAA Security Rule + BAA',
  scope: 'PHI protection for covered workloads',
  controls: [
    { controlId: '164.308(a)(1)', title: 'Security officer + risk analysis', implementedBy: ['risk-tiers', 'failure-clustering'], evidence: 'Risk tier matrix + failure reports' },
    { controlId: '164.308(a)(3)', title: 'Workforce access authorization', implementedBy: ['care-team-rules', 'rbac'], evidence: 'Care-team policy pack' },
    { controlId: '164.308(a)(4)', title: 'Information access management', implementedBy: ['query-time-filtering'], evidence: 'Field-level projection proofs' },
    { controlId: '164.308(b)', title: 'Business associate agreements per model vendor', implementedBy: ['model-compliance-approvals'], evidence: 'hipaa-baa flag per model in registry' },
    { controlId: '164.312(a)(1)', title: 'Unique user identification (incl. NHIs)', implementedBy: ['nhi-registry', 'obo'], evidence: 'NHI registry + OBO subject binding' },
    { controlId: '164.312(a)(2)(iv)', title: 'Encryption and decryption', implementedBy: ['aes-256-gcm', 'cmek'], evidence: 'Envelope encryption implementation' },
    { controlId: '164.312(b)', title: 'Audit controls', implementedBy: ['audit-log', 'hash-chain'], evidence: 'Tamper-evident chain verification' },
    { controlId: '164.312(c)(1)', title: 'Integrity controls', implementedBy: ['content-hashes', 'verifier'], evidence: 'Artifact checksums' },
    { controlId: '164.312(e)(1)', title: 'Transmission security', implementedBy: ['tls', 'e2e-channel'], evidence: 'TLS configs + E2E channel transcripts' },
  ],
};

// ---------------------------------------------------------------------------
// EU AI Act — Article 50 transparency + related duties (Aug 2026 enforceable)
// ---------------------------------------------------------------------------

export const EU_AI_ACT_CATALOG: FrameworkCatalog = {
  frameworkId: 'eu-ai-act',
  name: 'EU AI Act (Regulation (EU) 2024/1689)',
  scope: 'Transparency obligations for agent deployments in the EU',
  controls: [
    { controlId: 'Art.50(1)', title: 'AI disclosure: customers informed they interact with AI', implementedBy: ['ai-disclosure-banner', 'a2a-card-disclosure'], evidence: 'Disclosure event logs in chat transcripts' },
    { controlId: 'Art.50(2)', title: 'Synthetic content disclosure (deepfake marking)', implementedBy: ['content-provenance', 'output-marking'], evidence: 'Provenance metadata on outputs' },
    { controlId: 'Art.50(3)', title: 'Emotion recognition disclosure', implementedBy: ['capability-registry'], evidence: 'Capability declarations (emotion features off by default)' },
    { controlId: 'Art.50(4)', title: 'AI-generated text disclosure in public interest matters', implementedBy: ['output-marking'], evidence: 'Marking rules for public-facing outputs' },
    { controlId: 'Art.12', title: 'Logging (record-keeping) of AI systems', implementedBy: ['audit-log', 'otlp-traces'], evidence: 'Six-month retention config + chain verification' },
    { controlId: 'Art.13', title: 'Transparency and instructions to deployers', implementedBy: ['docs', 'portable-export'], evidence: 'Operator documentation set' },
    { controlId: 'Art.14', title: 'Human oversight capability', implementedBy: ['hitl-gates', 'kill-switch'], evidence: 'Gate + subtree-revoke runbooks' },
    { controlId: 'Art.26', title: 'Deployer obligations incl. input data relevance', implementedBy: ['grounding-check', 'injection-guard'], evidence: 'Grounding + injection scan records' },
    { controlId: 'Art.27', title: 'Fundamental rights impact assessment (FRIA)', implementedBy: ['impact-assessment'], evidence: 'FRIA records for high-risk workflows' },
  ],
};

/** Every catalog in one registry. */
export const ALL_FRAMEWORKS: readonly FrameworkCatalog[] = [
  SOC2_CATALOG,
  ISO27001_CATALOG,
  ISO42001_CATALOG,
  NIST_AIRMF_CATALOG,
  GDPR_CATALOG,
  HIPAA_CATALOG,
  EU_AI_ACT_CATALOG,
];

// ---------------------------------------------------------------------------
// Readiness evaluation
// ---------------------------------------------------------------------------

/** Baseline evidence for a fully-secured reference deployment. */
export const REFERENCE_DEPLOYMENT_EVIDENCE: DeploymentEvidence = Object.fromEntries(
  [
    'sso', 'rbac', 'abac', 'query-time-filtering', 'field-level-rbac', 'nhi-registry', 'jit-credentials',
    'sandbox', 'egress-allowlist', 'injection-guard', 'tls', 'aes-256-gcm', 'cmek', 'otel-tracing',
    'anomaly-detection', 'siem-export', 'audit-log', 'hitl-gates', 'rollback-engine', 'verifier',
    'pii-masking', 'residency', 'e2e-channel', 'erasure-registry', 'data-classes', 'delegation-chains',
    'risk-tiers', 'model-router', 'data-guarantees', 'portable-export', 'shadow-scanner', 'access-review',
    'a2a-validation', 'grounding-check', 'citation-ids', 'autonomy-certificates', 'levels-of-autonomy',
    'failure-clustering', 'ai-finops', 'budget-alerts', 'compensating-actions', 'role-catalog', 'four-tuple',
    'tenant-isolation', 'workspace-isolation', 'token-vault', 'delegation-service', 'content-hashes',
    'memory-cache-erasure', 'synthetic-data', 'care-team-rules', 'phi-class', 'default-deny',
    'impact-assessment', 'model-compliance-approvals', 'content-provenance', 'output-marking',
    'ai-disclosure-banner', 'a2a-card-disclosure', 'capability-registry', 'docs', 'durable-state',
    'sandbox-pool', 'escalation-chains', 'approval-chains', 'kill-switch', 'otlp-traces', 'access-review',
    'synthetic-data', 'kat', 'placeholder-never-used',
  ].map((feature) => [feature, true]),
);

/** Evaluate one framework against deployment evidence. */
export function evaluateReadiness(catalog: FrameworkCatalog, evidence: DeploymentEvidence): ReadinessReport {
  const gaps: Array<{ controlId: string; title: string; status: ControlStatus; neededEvidence: string }> = [];
  let implemented = 0;
  let partial = 0;
  let notImplemented = 0;
  for (const control of catalog.controls) {
    const satisfied = control.implementedBy.map((feature) => evidence[feature] === true);
    const satisfiedCount = satisfied.filter(Boolean).length;
    let status: ControlStatus;
    if (satisfiedCount === control.implementedBy.length) {
      status = 'implemented';
      implemented += 1;
    } else if (satisfiedCount > 0) {
      status = 'partial';
      partial += 1;
    } else {
      status = 'not-implemented';
      notImplemented += 1;
    }
    if (status !== 'implemented') {
      gaps.push({ controlId: control.controlId, title: control.title, status, neededEvidence: control.evidence });
    }
  }
  const total = catalog.controls.length;
  return {
    frameworkId: catalog.frameworkId,
    frameworkName: catalog.name,
    totalControls: total,
    implemented,
    partial,
    notImplemented,
    readinessPercent: Math.round(((implemented + 0.5 * partial) / total) * 100),
    gaps,
  };
}

/** Evaluate all frameworks at once. */
export function fullComplianceScan(evidence: DeploymentEvidence): readonly ReadinessReport[] {
  return ALL_FRAMEWORKS.map((catalog) => evaluateReadiness(catalog, evidence));
}

/** AI disclosure requirement check (EU AI Act Art. 50(1)) for a channel. */
export function aiDisclosureRequired(channel: 'web' | 'api' | 'a2a-inbound' | 'proactive'): boolean {
  // Customer-facing channels need disclosure; internal API calls need it
  // in the response metadata instead of the body.
  return channel === 'web' || channel === 'proactive';
}

/** Disclosure text builders (must be shown verbatim in EU deployments). */
export const AI_DISCLOSURE_TEXTS: Readonly<Record<string, string>> = {
  'web': 'You are interacting with an AI agent operated by this organization. Actions that change systems require human approval.',
  'proactive': 'This action was initiated proactively by an AI agent. A human approved or can cancel it at any time.',
  'a2a-inbound': 'This task was delegated by an external AI agent. Its identity is recorded in the audit log.',
  'api': 'AI-generated response. Metadata: x-ai-generated=true',
};
