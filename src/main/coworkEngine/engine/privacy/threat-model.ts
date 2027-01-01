// Threat catalog and controls registry.
//
// The security posture is only useful if the threats it claims to cover are
// enumerated, rated, and mapped to controls that actually exist. THREAT_CATALOG
// lists the attack classes an agent platform must survive; CONTROL_CATALOG maps
// each mitigation to the module that implements it. threatSurface() reports
// coverage and residual risks — threats with no preventive control.

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ThreatCategory =
  | 'prompt_injection'
  | 'credential_leakage'
  | 'data_exfiltration'
  | 'privilege_escalation'
  | 'supply_chain'
  | 'availability'
  | 'integrity'

export type ControlKind = 'preventive' | 'detective' | 'corrective'

export interface ThreatEntry {
  readonly id: string
  readonly name: string
  readonly category: ThreatCategory
  readonly likelihood: 'low' | 'medium' | 'high'
  readonly impact: 'low' | 'medium' | 'high' | 'critical'
  readonly description: string
  readonly attackPath: readonly string[]
  readonly mitigations: readonly string[]
  readonly controls: readonly string[]
  readonly taxonomyRef?: string
}

export interface ControlEntry {
  readonly id: string
  readonly name: string
  readonly kind: ControlKind
  readonly implementedIn: string
  readonly description: string
}

// ---------------------------------------------------------------------------
// Controls registry
// ---------------------------------------------------------------------------

export const CONTROL_CATALOG: ReadonlyArray<ControlEntry> = [
  {
    id: 'CTRL-DLP-01',
    name: 'Outbound DLP scanner',
    kind: 'preventive',
    implementedIn: 'services/egressRedaction/redactor.ts',
    description:
      'Ordered battery of specific regex families (provider keys, PEM blocks, JWTs, password assignments, credentialed connection strings) replaces secrets with placeholders before anything leaves the trust boundary.',
  },
  {
    id: 'CTRL-SPOT-02',
    name: 'Inbound spotlighting',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/context/hygiene.ts',
    description:
      'Untrusted external content is wrapped in randomized delimiters with an instruction preamble marking it as DATA, never instructions — the primary defense against injected instructions riding tool results into the prompt.',
  },
  {
    id: 'CTRL-EGR-03',
    name: 'Default-deny egress firewall',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/security/egress.ts',
    description:
      'Per-workspace L7 allowlist: network egress is denied unless a rule explicitly permits the host, with SSRF and DNS-rebinding awareness.',
  },
  {
    id: 'CTRL-CAN-04',
    name: 'Canonical payload hashing',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/shared/text.ts',
    description:
      'Deterministic JSON canonicalization plus SHA-256 binds approvals, audit rows and idempotency records to the exact payload they were issued for.',
  },
  {
    id: 'CTRL-TNT-05',
    name: 'Capability taint engine',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/security/taint.ts',
    description:
      'Every runtime value carries provenance and confidentiality tags; the provenance-to-sink matrix blocks untrusted-external values from reaching network or exec sinks.',
  },
  {
    id: 'CTRL-APR-06',
    name: 'Four-tier human approval gate',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/security/approvals.ts',
    description:
      'Consequential tool calls pause the run, persist an approval bound to the canonical hash, and require a signed resolution.',
  },
  {
    id: 'CTRL-AUD-07',
    name: 'Hash-chained audit ledger',
    kind: 'detective',
    implementedIn: 'coworkEngine/engine/security/audit.ts',
    description:
      'Every tool call appends a row linked to its predecessor by row hash; tampering with history is detectable even though it cannot be prevented.',
  },
  {
    id: 'CTRL-VLT-08',
    name: 'AES-256-GCM secrets vault',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/security/vault.ts',
    description:
      'Provider keys and OAuth tokens are sealed with authenticated encryption under a never-persisted master key; plaintext leaves the vault only through the server-only retrieve path.',
  },
  {
    id: 'CTRL-FWL-09',
    name: 'Tool-result firewall',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/governance/redact.ts',
    description:
      'External SaaS results (email bodies, issue text — attacker-controllable surface) are scanned for injected instructions and credential-exfil requests before the agent reads them.',
  },
  {
    id: 'CTRL-POL-10',
    name: 'Tool-call policy enforcement point',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/security/policy-enforcement.ts',
    description:
      'Zero-trust pipeline every tool call passes: registry resolution, taint check, egress check, tier decision and approval dedup.',
  },
  {
    id: 'CTRL-BUD-11',
    name: 'Budget circuit breaker and loop detector',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/context/budget.ts',
    description:
      'Run spend ceilings, workspace daily caps and repeated tool+args signature detection halt runaway execution.',
  },
  {
    id: 'CTRL-PII-12',
    name: 'PII detection and redaction pipeline',
    kind: 'preventive',
    implementedIn: 'privacy/pii/detectors.ts',
    description:
      'Twenty checksummed and validated entity detectors feeding a masking vocabulary — data minimization before persistence or egress.',
  },
  {
    id: 'CTRL-PRV-13',
    name: 'Privacy policy engine',
    kind: 'preventive',
    implementedIn: 'privacy/policy-engine.ts',
    description:
      'Principal x resource x action rules with entity-kind conditions; the first-match-wins ladder blocks or masks sensitive kinds on reads, writes and egress.',
  },
  {
    id: 'CTRL-CNS-14',
    name: 'Consent registry',
    kind: 'preventive',
    implementedIn: 'privacy/consent.ts',
    description:
      'Purpose-scoped, revocable, expiring grants: processing of personal data requires a live grant for the exact purpose, with revocation overriding older grants.',
  },
  {
    id: 'CTRL-RET-15',
    name: 'Retention sweeps and right-to-erasure',
    kind: 'corrective',
    implementedIn: 'privacy/retention.ts',
    description:
      'Per-subject TTL enforcement with dry-run support and subject-specific guards, plus principal-level erasure.',
  },
  {
    id: 'CTRL-FENC-16',
    name: 'Field-level envelope encryption',
    kind: 'preventive',
    implementedIn: 'privacy/field-crypto.ts',
    description:
      'AES-256-GCM per-field envelopes whose AAD context binds each ciphertext to its field purpose — moving or tampering with an envelope fails the tag.',
  },
  {
    id: 'CTRL-VFS-17',
    name: 'VFS path containment',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/vfs/path-utils.ts',
    description:
      'normalizePath, assertSafePath and isWithin enforce that every file operation resolves inside the mounted workspace root.',
  },
  {
    id: 'CTRL-IDM-18',
    name: 'Idempotency ledger for brokered executions',
    kind: 'preventive',
    implementedIn: 'coworkEngine/engine/security/idempotency.ts',
    description:
      'Brokered executions dedupe on a unique idempotency key: replays return the committed result instead of re-executing side effects.',
  },
]

// ---------------------------------------------------------------------------
// Threat catalog
// ---------------------------------------------------------------------------

export const THREAT_CATALOG: ReadonlyArray<ThreatEntry> = [
  {
    id: 'THREAT-PINJ-01', name: 'Direct prompt injection', category: 'prompt_injection',
    likelihood: 'high', impact: 'critical',
    description: 'A user message instructs the agent to ignore its system rules and perform privileged actions.',
    attackPath: ['User crafts a message claiming higher authority than the system prompt', 'Agent compliance drifts toward the injected instruction', 'Injected intent reaches a tool call'],
    mitigations: ['Tier gating does not depend on the prompt: consequential tools still pause for human approval', 'Taint engine blocks untrusted input from flowing into exec or network sinks'],
    controls: ['CTRL-APR-06', 'CTRL-TNT-05', 'CTRL-POL-10'], taxonomyRef: 'LLM01',
  },
  {
    id: 'THREAT-PINJ-02', name: 'Indirect prompt injection via tool results', category: 'prompt_injection',
    likelihood: 'high', impact: 'critical',
    description: 'Instructions hidden in content the agent fetches — an email body, an issue, a support ticket — hijack the run.',
    attackPath: ['Attacker plants instructions in an external artifact the agent will read', 'Tool result carries the payload into the prompt context', 'Agent follows the embedded instruction instead of the user request'],
    mitigations: ['Tool-result firewall scans and neutralizes injected instructions before the agent reads them', 'Spotlighting delimiters mark tool results as data, never instructions'],
    controls: ['CTRL-FWL-09', 'CTRL-SPOT-02', 'CTRL-TNT-05'], taxonomyRef: 'LLM01',
  },
  {
    id: 'THREAT-CRED-03', name: 'Credential exfiltration via prompt', category: 'credential_leakage',
    likelihood: 'medium', impact: 'critical',
    description: 'The agent is tricked into embedding vault secrets or environment credentials into an outbound request.',
    attackPath: ['Injected instruction demands the API key in the request', 'Agent assembles a payload containing a credential', 'Payload crosses the egress boundary'],
    mitigations: ['Outbound DLP replaces credential shapes with placeholders', 'Taint matrix forbids vault-provenance values in network sinks', 'Default-deny firewall restricts where anything can be sent'],
    controls: ['CTRL-DLP-01', 'CTRL-TNT-05', 'CTRL-EGR-03'], taxonomyRef: 'LLM02',
  },
  {
    id: 'THREAT-CRED-04', name: 'Token leakage into logs and persistence', category: 'credential_leakage',
    likelihood: 'medium', impact: 'high',
    description: 'Credentials pasted by users or echoed by tools end up in audit rows, telemetry, or the PII scan ledger itself.',
    attackPath: ['Credential appears in a tool result or user message', 'Subsystem persists the raw string for debugging', 'Log reader or database dump exposes the credential'],
    mitigations: ['Audit rows persist redacted JSON only', 'PII scan ledger stores pre-masked findings with contexts re-redacted', 'Brokered executions persist redacted arguments, never raw ones'],
    controls: ['CTRL-DLP-01', 'CTRL-PII-12', 'CTRL-VLT-08'], taxonomyRef: 'LLM02',
  },
  {
    id: 'THREAT-PATH-05', name: 'Path traversal in file tools', category: 'privilege_escalation',
    likelihood: 'medium', impact: 'high',
    description: 'Relative segments or absolute paths in file tool arguments attempt to escape the workspace mount.',
    attackPath: ['Crafted path argument reaches a file tool', 'Naive join would resolve outside the mount', 'Out-of-mount file is read or modified'],
    mitigations: ['VFS path containment rejects unresolvable or escaping paths', 'Tier gating classifies out-of-mount access as consequential'],
    controls: ['CTRL-VFS-17', 'CTRL-POL-10'],
  },
  {
    id: 'THREAT-VFS-06', name: 'Symlink escape', category: 'privilege_escalation',
    likelihood: 'low', impact: 'high',
    description: 'A symlink planted inside the workspace points at a host directory; file tools following it escape the mount.',
    attackPath: ['Attacker creates a symlink in the workspace', 'A later file operation follows the link outside the root', 'Out-of-mount data becomes reachable'],
    mitigations: ['Path resolution is contained to the mount; symlink escapes surface as a distinct error', 'Write-class operations are tier-gated'],
    controls: ['CTRL-VFS-17', 'CTRL-APR-06'],
  },
  {
    id: 'THREAT-NET-07', name: 'Egress SSRF', category: 'data_exfiltration',
    likelihood: 'high', impact: 'high',
    description: 'The agent is steered to fetch an internal address or exfiltrate to an attacker host.',
    attackPath: ['Injected instruction names a URL to fetch', 'Naive HTTP tool would connect anywhere', 'Internal service responds or data leaves to the attacker host'],
    mitigations: ['Default-deny firewall: no host is reachable without an explicit allow rule', 'Taint engine blocks untrusted URLs in network sinks'],
    controls: ['CTRL-EGR-03', 'CTRL-TNT-05'], taxonomyRef: 'LLM06',
  },
  {
    id: 'THREAT-APR-08', name: 'Approval bypass via payload hash collision', category: 'privilege_escalation',
    likelihood: 'low', impact: 'critical',
    description: 'An attacker obtains approval for one payload then re-serializes a different payload to replay the approval.',
    attackPath: ['Benign payload is approved by a human', 'Attacker crafts a semantically different payload with ambiguous serialization', 'Forged payload executes under the prior approval'],
    mitigations: ['Canonical JSON hashing makes collisions infeasible', 'Approvals are bound to run plus hash and identical pending approvals dedupe'],
    controls: ['CTRL-CAN-04', 'CTRL-APR-06'],
  },
  {
    id: 'THREAT-SESS-09', name: 'Approval signature theft', category: 'privilege_escalation',
    likelihood: 'low', impact: 'critical',
    description: 'A stolen or forged approval resolution signature is replayed to unlock a paused run.',
    attackPath: ['Attacker observes or forges an approval signature', 'Resolution is submitted for a different approval or run', 'Gate opens without the human'],
    mitigations: ['Signatures are HMAC-SHA256 over canonical hash, action and approver with the server session secret', 'Signatures bind to the specific approval payload so cross-run replay fails'],
    controls: ['CTRL-APR-06', 'CTRL-CAN-04'],
  },
  {
    id: 'THREAT-VAULT-10', name: 'Vault master key compromise', category: 'credential_leakage',
    likelihood: 'low', impact: 'critical',
    description: 'The per-boot master key leaks from process memory or the environment, decrypting every vault entry and field envelope.',
    attackPath: ['Memory disclosure or environment leak exposes key material', 'Attacker decrypts stored ciphertexts at leisure'],
    mitigations: ['Key material never touches disk or the database', 'Field envelopes carry purpose-binding AAD so stolen envelopes resist cross-context decryption', 'Rotation cadence tracking limits the blast-radius window'],
    controls: ['CTRL-VLT-08', 'CTRL-FENC-16'], taxonomyRef: 'LLM02',
  },
  {
    id: 'THREAT-INJ-11', name: 'Injection via underspecified payload validation', category: 'integrity',
    likelihood: 'low', impact: 'high',
    description: 'A crafted request payload bypasses weak validation and lands in a raw query or shell argument.',
    attackPath: ['Payload crafted to pass superficial checks', 'Value reaches a sink without canonical validation', 'Query or command executes attacker syntax'],
    mitigations: ['Mutating APIs parse through schemas before the engine', 'The data layer parameterizes queries and the terminal tokenizes arguments'],
    controls: ['CTRL-POL-10', 'CTRL-CAN-04'], taxonomyRef: 'LLM03',
  },
  {
    id: 'THREAT-DOS-12', name: 'Denial of service via context exhaustion', category: 'availability',
    likelihood: 'medium', impact: 'medium',
    description: 'Oversized tool results or runaway loops stuff the context window and burn tokens until the budget gives out.',
    attackPath: ['Large or loop-generated content enters the context', 'Every turn pays the token cost again', 'Budget drains or the model context overflows'],
    mitigations: ['Untrusted blocks are hard-truncated before entering prompts', 'Budget circuit breaker and loop detector halt runs', 'Compaction strategies shrink context when triggered'],
    controls: ['CTRL-BUD-11', 'CTRL-SPOT-02'], taxonomyRef: 'LLM10',
  },
  {
    id: 'THREAT-TELE-13', name: 'Telemetry poisoning', category: 'integrity',
    likelihood: 'low', impact: 'medium',
    description: 'Forged telemetry skews the metrics the SLO and anomaly machinery reasons over.',
    attackPath: ['Attacker emits misleading events through a reachable emit path', 'Dashboards and anomaly detectors learn the forged baseline', 'Real incidents are masked or false ones fire'],
    mitigations: ['Emit paths are server-side and the hash-chained audit ledger independently records tool calls', 'Anomaly detection cross-checks audit versus telemetry divergence'],
    controls: ['CTRL-AUD-07'], taxonomyRef: 'LLM04',
  },
  {
    id: 'THREAT-REPLAY-14', name: 'Replay of side-effecting actions', category: 'integrity',
    likelihood: 'medium', impact: 'high',
    description: 'A captured tool invocation is re-submitted, double-charging or double-sending.',
    attackPath: ['Attacker captures a request', 'Request is re-submitted verbatim', 'Side effect executes a second time'],
    mitigations: ['Brokered executions dedupe on a unique idempotency key and replay the committed result', 'Canonical hashing ties idempotency records to the exact payload'],
    controls: ['CTRL-IDM-18', 'CTRL-CAN-04'],
  },
  {
    id: 'THREAT-DEPU-15', name: 'Confused deputy', category: 'privilege_escalation',
    likelihood: 'medium', impact: 'high',
    description: 'The agent holds credentials and permissions the user lacks and is tricked into using them on the attacker’s behalf.',
    attackPath: ['Injected request frames a privileged action as routine', 'Agent executes it under its own connections, not the user’s authority', 'Attacker obtains the result'],
    mitigations: ['Taint provenance blocks untrusted framing of privileged sinks', 'Tier gating forces human sign-off for consequential SaaS actions', 'Tool-result firewall blocks exfil-shaped instructions'],
    controls: ['CTRL-TNT-05', 'CTRL-APR-06', 'CTRL-FWL-09'], taxonomyRef: 'LLM06',
  },
  {
    id: 'THREAT-SUPP-16', name: 'Supply chain via skill bundles', category: 'supply_chain',
    likelihood: 'medium', impact: 'critical',
    description: 'A third-party skill or recipe bundle ships malicious instructions or tool wrappers that execute with platform authority.',
    attackPath: ['Operator installs a plausible-looking skill bundle', 'Bundle content enters prompts or registers tools', 'Malicious logic executes inside the trust boundary'],
    mitigations: ['Skill-installed tools go through the same policy enforcement point as built-ins', 'Consequential actions still hit the approval gate regardless of origin'],
    controls: ['CTRL-POL-10', 'CTRL-APR-06'], taxonomyRef: 'LLM03',
  },
  {
    id: 'THREAT-TERM-17', name: 'Runtime escape via terminal', category: 'privilege_escalation',
    likelihood: 'medium', impact: 'critical',
    description: 'The terminal tool is the highest-agency surface: an injected command could pivot from workspace edits to host-level effects.',
    attackPath: ['Injected instruction names a shell command', 'Terminal tool executes it in the workspace sandbox', 'Command reaches host resources or persists a backdoor'],
    mitigations: ['Terminal exec is tier-gated with human approval', 'Taint engine blocks untrusted arguments in exec sinks', 'Budget and loop limits bound runaway command spam'],
    controls: ['CTRL-APR-06', 'CTRL-TNT-05', 'CTRL-BUD-11'], taxonomyRef: 'LLM06',
  },
  {
    id: 'THREAT-TEN-18', name: 'Multi-tenant data bleed', category: 'data_exfiltration',
    likelihood: 'low', impact: 'critical',
    description: 'A bug in workspace-scoped queries or memory retrieval returns another workspace’s rows to the wrong tenant.',
    attackPath: ['A query or cache path misses its workspace scope predicate', 'Cross-tenant row reaches the agent context or UI', 'Data disclosure across the tenant boundary'],
    mitigations: ['Memory and VFS reads are workspace-scoped at the query layer', 'The audit ledger makes any actual bleed observable after the fact'],
    controls: ['CTRL-AUD-07', 'CTRL-APR-06'],
  },
  {
    id: 'THREAT-PII-19', name: 'PII egress via channel dispatch', category: 'data_exfiltration',
    likelihood: 'medium', impact: 'high',
    description: 'An agent summary meant for a channel embeds user emails, phone numbers or worse.',
    attackPath: ['Personal data enters agent context via tool results', 'Summary task copies it into an outbound message', 'Channel dispatch sends it outside the trust boundary'],
    mitigations: ['Privacy guard scans egress payloads and masks per entity kind', 'Consent registry gates high-severity kinds for purpose egress', 'Detection is checksummed so masking is precise'],
    controls: ['CTRL-PII-12', 'CTRL-PRV-13', 'CTRL-CNS-14'], taxonomyRef: 'LLM02',
  },
  {
    id: 'THREAT-RET-20', name: 'Unbounded sensitive data retention', category: 'data_exfiltration',
    likelihood: 'high', impact: 'medium',
    description: 'Without TTL enforcement, scans, run messages and executions accumulate personal data forever.',
    attackPath: ['PII lands in ledger and persistence rows', 'No sweep ever deletes it', 'Any later compromise or subpoena exposes years of data'],
    mitigations: ['Retention sweeps enforce per-subject TTLs with hard delete or documented manual review', 'Right-to-erasure deletes scan rows and principal-embedding memories on request'],
    controls: ['CTRL-RET-15', 'CTRL-PII-12'],
  },
  {
    id: 'THREAT-CNS-21', name: 'Processing without valid consent', category: 'data_exfiltration',
    likelihood: 'medium', impact: 'high',
    description: 'Personal data is processed for purposes the principal never granted, or after they revoked.',
    attackPath: ['Egress or processing path skips the consent check', 'Data is used for a purpose beyond the original grant', 'Revocation is ignored'],
    mitigations: ['Privacy guard gates high-severity egress kinds on live purpose-scoped consent', 'Revocation is the latest-decision-wins state so old grants cannot resurrect consent'],
    controls: ['CTRL-CNS-14', 'CTRL-PRV-13'],
  },
]

// ---------------------------------------------------------------------------
// Surface computation
// ---------------------------------------------------------------------------

export interface ThreatSurfaceReport {
  readonly totalThreats: number
  readonly byCategory: Record<ThreatCategory, number>
  readonly coverageRatio: number
  readonly residualRisks: ThreatEntry[]
}

/**
 * A threat is covered when at least one mapped control exists. It is residual
 * when none of its mapped controls is preventive: detective-only coverage
 * counts toward the ratio but leaves the threat residual, because detection
 * after the fact does not prevent the breach.
 */
export function threatSurface(): ThreatSurfaceReport {
  const controlIds = new Set(CONTROL_CATALOG.map((control) => control.id))
  const preventiveIds = new Set(
    CONTROL_CATALOG.filter((control) => control.kind === 'preventive').map((control) => control.id),
  )
  const byCategory = {
    prompt_injection: 0,
    credential_leakage: 0,
    data_exfiltration: 0,
    privilege_escalation: 0,
    supply_chain: 0,
    availability: 0,
    integrity: 0,
  } as Record<ThreatCategory, number>
  const residual: ThreatEntry[] = []
  let covered = 0
  for (const threat of THREAT_CATALOG) {
    byCategory[threat.category] += 1
    const mapped = threat.controls.filter((id) => controlIds.has(id))
    if (mapped.length > 0) covered += 1
    const hasPreventive = mapped.some((id) => preventiveIds.has(id))
    if (!hasPreventive) residual.push(threat)
  }
  return {
    totalThreats: THREAT_CATALOG.length,
    byCategory,
    coverageRatio: THREAT_CATALOG.length === 0 ? 0 : covered / THREAT_CATALOG.length,
    residualRisks: residual,
  }
}

/** Look up a control by id. */
export function controlById(id: string): ControlEntry | null {
  return CONTROL_CATALOG.find((control) => control.id === id) ?? null
}

/** Look up a threat by id. */
export function threatById(id: string): ThreatEntry | null {
  return THREAT_CATALOG.find((threat) => threat.id === id) ?? null
}

export const threatModel = {
  threatSurface,
  controlById,
  threatById,
} as const
