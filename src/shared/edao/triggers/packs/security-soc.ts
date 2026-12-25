/**
 * triggers/packs/security-soc.ts — The Security SOC pack.
 *
 * Detection-response automation for a security operations center:
 * authentication anomalies, impossible-travel signins, suspected token
 * leaks, vulnerability disclosures and network scans. The pack encodes
 * triage by CONFIDENCE x ASSET CRITICALITY — crown-jewel assets get
 * containment at P0 regardless of shift, low-confidence signals get
 * cheap probes and audits, and everything leaves an evidence trail.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.auth.anomaly ::
 *     { anomalyId, principal, assetCriticality ('crown_jewel'|
 *       'production'|'internal'|'sandbox'), confidence (0-1), signalType
 *       ('credential_stuffing'|'brute_force'|'password_spray'|
 *       'mfa_fatigue'|'privilege_escalation'), affectedHosts: string[],
 *       mfaSatisfied: boolean, title }
 *   custom.signin.impossible_travel ::
 *     { signinId, principal, fromCountry, toCountry, kmDistance,
 *       minutesBetween, deviceKnown: boolean, riskScore, title }
 *   custom.token.leak_suspected ::
 *     { tokenFingerprint, service, scope ('read'|'write'|'admin'|
 *       'billing'), exposure ('public_gist'|'log_dump'|'repo'|
 *       'darknet'), ageHours, activeSessions, title }
 *   custom.vuln.disclosed ::
 *     { cveId, cvss, exploitAvailable: boolean, affectedAssets:
 *       string[], patchAvailable: boolean, kevListed: boolean, service,
 *       title }
 *   custom.scan.detected ::
 *     { scanId, sourceIp, targetPorts: number[], packetsPerSecond,
 *       targetAsset, scanType ('port_scan'|'service_enum'|'web_crawl'|
 *       'vuln_scan'), title }
 *
 * Stance: crown-jewel + high-confidence, MFA-fatigue with satisfied
 * MFA, impossible travel on unknown devices, privileged/freshly-public
 * tokens, and KEV-listed exploits all get P0 containment scanners.
 * Probes and audits carry the rest. A sustained IdP error-rate threshold
 * and a nightly endpoint-drift sweep cover what no single event shows.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the security SOC domain. */
export const securitySocPack: TriggerPack = {
  packId: 'security-soc',
  name: 'Security SOC Pack',
  description:
    'SOC automation over auth anomalies, impossible travel, token leaks, vulnerability '
    + 'disclosures and network scans: containment scanners act on crown-jewel and high-confidence '
    + 'signals at P0, api-probers fingerprint exposure surfaces, and auditors build the case '
    + 'files. Triage is driven by confidence times asset criticality, not by whoever shouts '
    + 'loudest in the channel.',
  domain: 'security',
  tags: ['soc', 'security', 'auth', 'token-leak', 'vulnerability', 'recon', 'containment'],
  rules: [
    {
      name: 'soc-crown-jewel-containment',
      description:
        'A high-confidence anomaly on a crown-jewel asset is an active intrusion until proven '
        + 'otherwise; the containment scanner starts sweeping before the analyst finishes reading.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.auth.anomaly', tenantId: 'tenant-default' } },
      condition: "event.payload.assetCriticality == 'crown_jewel' and event.payload.confidence >= 0.8",
      render: {
        templateSlug: 'security-scanner',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Anomaly {{event.payload.anomalyId}} on crown-jewel principal {{event.payload.principal}} '
          + 'at {{event.payload.confidence}} confidence ({{event.payload.title}}). Run immediate '
          + 'containment checks across {{event.payload.affectedHosts}}: active sessions, lateral '
          + 'movement evidence, and what the identity touched in the last 24h.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.affectedHosts' },
        successCriteria: [
          'Containment checks cover every host in the anomaly scope of {{event.payload.anomalyId}}.',
          'A contained/not-contained verdict is posted with the evidence trail.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 30, maxActiveAgents: 8, maxPending: 10 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-credential-stuffing-audit',
      description:
        'Credential stuffing sprayed across five-plus hosts is a campaign with a victim list; '
        + 'the audit assembles the campaign scope for the reset and notify decision.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.auth.anomaly', tenantId: 'tenant-default' } },
      condition: "event.payload.signalType == 'credential_stuffing' and len(event.payload.affectedHosts) >= 5",
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Credential-stuffing anomaly {{event.payload.anomalyId}} spans '
          + '{{event.payload.affectedHosts}}. Audit the campaign: credentials source (breach corpus '
          + 'fingerprint), success-rate estimate, and the forced-reset list ranked by asset value.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.signalType' },
        successCriteria: [
          'A campaign audit for {{event.payload.anomalyId}} estimates the success rate with evidence.',
          'A ranked forced-reset list is produced.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-mfa-fatigue-containment',
      description:
        'MFA fatigue only shows when the pushes eventually got APPROVED — an attacker holds a '
        + 'satisfied session; the scanner hunts and kills that session family first.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.auth.anomaly', tenantId: 'tenant-default' } },
      condition: "event.payload.signalType == 'mfa_fatigue' and event.payload.mfaSatisfied == true",
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          'MFA-fatigue anomaly {{event.payload.anomalyId}} on {{event.payload.principal}} ENDED WITH '
          + 'MFA SATISFIED — assume the attacker holds a live session. Scan and revoke the active '
          + 'session family on {{event.payload.affectedHosts}}, reset factors, and report what the '
          + 'session did post-approval.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.affectedHosts' },
        successCriteria: [
          'All sessions for {{event.payload.principal}} are revoked with timestamps.',
          'Post-approval activity of the revoked sessions is documented.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-brute-force-surface-probe',
      description:
        'Brute force against production or crown-jewel assets means the exposure surface is '
        + 'wrong; the prober maps what is actually reachable before the attacker finds it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.auth.anomaly', tenantId: 'tenant-default' } },
      condition: "event.payload.signalType == 'brute_force' and event.payload.assetCriticality in ['production', 'crown_jewel']",
      render: {
        templateSlug: 'api-prober',
        overrides: [],
        instructionTemplate:
          'Brute-force anomaly {{event.payload.anomalyId}} targets {{event.payload.principal}} '
          + '({{event.payload.assetCriticality}}). Probe the exposed surface: which endpoints permit '
          + 'unauthenticated attempts, rate-limit gaps, and lockout behavior — then report the '
          + 'hardening list.',
        contextPaths: { mission: 'event.payload.title', target_system: 'event.payload.principal' },
        successCriteria: [
          'The exposure-surface probe for {{event.payload.principal}} lists every weak endpoint.',
          'A hardening list with rate-limit and lockout fixes is delivered.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-impossible-travel-session-kill',
      description:
        'Signin 5000km from the last one on an unknown device is textbook takeover; the '
        + 'scanner kills the session and locks the identity pending verification.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.signin.impossible_travel', tenantId: 'tenant-default' } },
      condition: 'event.payload.deviceKnown == false and event.payload.kmDistance >= 5000',
      render: {
        templateSlug: 'security-scanner',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Impossible travel {{event.payload.signinId}}: {{event.payload.principal}} jumped '
          + '{{event.payload.kmDistance}}km ({{event.payload.fromCountry}} to {{event.payload.toCountry}}) '
          + 'in {{event.payload.minutesBetween}} minutes on an UNKNOWN device. Kill the session '
          + 'family, lock the identity, and prepare the legitimate-user verification path.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.principal' },
        successCriteria: [
          'Sessions from the {{event.payload.toCountry}} signin are killed and verified dead.',
          'The identity lock and recovery path are in place.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-impossible-travel-forensics',
      description:
        'Even travel that turns out legitimate deserves a forensic record — 800km inside an '
        + 'hour is worth explaining; the auditor builds the timeline either way.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.signin.impossible_travel', tenantId: 'tenant-default' } },
      condition: 'event.payload.minutesBetween <= 60 and event.payload.kmDistance >= 800',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Forensic record for impossible travel {{event.payload.signinId}} on '
          + '{{event.payload.principal}}: {{event.payload.kmDistance}}km in '
          + '{{event.payload.minutesBetween}} minutes, device known = {{event.payload.deviceKnown}}. '
          + 'Assemble the full timeline — both signins, IP chains, device history — and record the '
          + 'benign-or-hostile verdict.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.signinId' },
        successCriteria: [
          'A complete timeline for {{event.payload.signinId}} exists with both endpoints.',
          'The benign-or-hostile verdict cites the deciding evidence.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-travel-replay-probe',
      description:
        'High-risk travel on a KNOWN device points at token or session replay rather than a '
        + 'stolen password; the prober checks whether tokens replay from the far endpoint.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.signin.impossible_travel', tenantId: 'tenant-default' } },
      condition: 'event.payload.riskScore >= 70 and event.payload.deviceKnown == true',
      render: {
        templateSlug: 'api-prober',
        overrides: [],
        instructionTemplate:
          'Impossible travel {{event.payload.signinId}} on a KNOWN device (risk '
          + '{{event.payload.riskScore}}) suggests token replay. Probe {{event.payload.principal}}\'s '
          + 'token surface: which tokens issued in the last 24h still validate from '
          + '{{event.payload.toCountry}}, and which audiences they unlock.',
        contextPaths: { mission: 'event.payload.title', target_system: 'event.payload.principal' },
        successCriteria: [
          'Every still-validating token for {{event.payload.principal}} is enumerated.',
          'Replay-capable tokens are flagged for revocation.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-token-privileged-revoke',
      description:
        'A suspected leak with admin or billing scope cannot wait for confirmation; the '
        + 'scanner revokes the token family and traces what it touched while live.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.token.leak_suspected', tenantId: 'tenant-default' } },
      condition: "event.payload.scope in ['admin', 'billing']",
      render: {
        templateSlug: 'security-scanner',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Suspected leak of a {{event.payload.scope}}-scoped token for {{event.payload.service}} '
          + '(fingerprint {{event.payload.tokenFingerprint}}, {{event.payload.activeSessions}} active '
          + 'sessions). Revoke the token family now, then trace every action it performed since the '
          + 'exposure window opened.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.service' },
        successCriteria: [
          'The token family behind {{event.payload.tokenFingerprint}} is revoked and verified.',
          'Actions performed during the exposure window are traced and listed.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-token-fresh-public-exposure',
      description:
        'A token that landed in a gist or repo within the last day is being scraped RIGHT '
        + 'NOW — automated scanners find public secrets in minutes; revocation races them.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.token.leak_suspected', tenantId: 'tenant-default' } },
      condition: "event.payload.exposure in ['public_gist', 'repo'] and event.payload.ageHours <= 24",
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          'Token for {{event.payload.service}} exposed {{event.payload.ageHours}}h ago in a public '
          + '{{event.payload.exposure}} ({{event.payload.title}}). Treat as actively scraped: revoke, '
          + 'rotate dependent secrets, and check for usage from unknown principals since exposure.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.exposure' },
        successCriteria: [
          'The exposed token is revoked and dependent secrets rotated.',
          'Usage since exposure is checked and anomalous callers are flagged.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 15, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-token-session-sweep',
      description:
        'Ten or more live sessions on a leaked token mean blast radius, not just one bad '
        + 'session; the sweep enumerates and kills them all.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.token.leak_suspected', tenantId: 'tenant-default' } },
      condition: 'event.payload.activeSessions >= 10',
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          'Leaked token for {{event.payload.service}} ({{event.payload.tokenFingerprint}}) has '
          + '{{event.payload.activeSessions}} ACTIVE sessions. Sweep them: enumerate every session, '
          + 'kill with prejudice, and record which ones showed automated behavior patterns.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.service' },
        successCriteria: [
          'All {{event.payload.activeSessions}} sessions are enumerated and terminated.',
          'Sessions showing automation patterns are documented as likely-attacker.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-vuln-kev-exploit-emergency',
      description:
        'A KEV-listed CVE with a public exploit is the 3am phone call of vulnerability '
        + 'management; the scanner finds every exposed instance before breakfast.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.vuln.disclosed', tenantId: 'tenant-default' } },
      condition: 'event.payload.kevListed == true and event.payload.exploitAvailable == true',
      render: {
        templateSlug: 'security-scanner',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'EMERGENCY: {{event.payload.cveId}} (CVSS {{event.payload.cvss}}) is KEV-listed with a '
          + 'public exploit, affecting {{event.payload.service}}. Scan {{event.payload.affectedAssets}} '
          + 'for exposure NOW, apply the mitigation order (patch, virtual patch, isolate), and report '
          + 'per-asset status.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.affectedAssets' },
        successCriteria: [
          'Every asset in the {{event.payload.cveId}} scope has an exposure verdict.',
          'Mitigation is applied or in flight per asset with owners named.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 8, maxPending: 10 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-vuln-critical-no-patch',
      description:
        'CVSS 9-plus with no vendor patch leaves virtual patching and isolation as the only '
        + 'moves; the scanner applies them and documents the interim risk acceptance.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.vuln.disclosed', tenantId: 'tenant-default' } },
      condition: 'event.payload.cvss >= 9 and event.payload.patchAvailable == false',
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          '{{event.payload.cveId}} scores {{event.payload.cvss}} with NO patch available for '
          + '{{event.payload.service}}. Execute interim containment: WAF/virtual-patch rules for '
          + '{{event.payload.affectedAssets}}, isolation candidates, and the documented risk '
          + 'acceptance for anything that stays exposed.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.affectedAssets' },
        successCriteria: [
          'Virtual patches or WAF rules cover the exploit path on every exposed asset.',
          'A written risk acceptance exists for anything left exposed.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 12, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-vuln-fleet-scan',
      description:
        'A CVE naming twenty-plus internal assets needs a fleet scan, not a checklist; the '
        + 'scanner sweeps the named scope and produces the patch ledger.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.vuln.disclosed', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.affectedAssets) >= 20',
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          '{{event.payload.cveId}} (CVSS {{event.payload.cvss}}) claims '
          + '{{event.payload.affectedAssets}} affected assets — fleet scale. Run the fleet scan for '
          + 'the vulnerable version markers, produce the patch ledger with per-owner SLAs, and flag '
          + 'internet-facing instances first.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.affectedAssets' },
        successCriteria: [
          'The fleet scan covers every named asset with a vulnerable/clean verdict.',
          'The patch ledger assigns an owner and SLA per vulnerable asset.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-vuln-scan-recon-probe',
      description:
        'Dedicated vulnerability scanning against our perimeter is pre-attack recon; the '
        + 'prober fingerprints the scanner to tell script kiddies from targeted actors.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.scan.detected', tenantId: 'tenant-default' } },
      condition: "event.payload.scanType == 'vuln_scan'",
      render: {
        templateSlug: 'api-prober',
        overrides: [],
        instructionTemplate:
          'Vulnerability scan {{event.payload.scanId}} from {{event.payload.sourceIp}} targeted '
          + '{{event.payload.targetAsset}}. Probe back within policy: fingerprint the scanner '
        + '(tool, version signatures from probe responses), correlate with threat intel, and '
        + 'assess targeted-vs-opportunistic.',
        contextPaths: { mission: 'event.payload.title', target_system: 'event.payload.targetAsset' },
        successCriteria: [
          'The scanner behind {{event.payload.sourceIp}} is fingerprinted with confidence.',
          'A targeted-vs-opportunistic assessment cites the threat-intel match.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-heavy-scan-edge-verify',
      description:
        'Five-thousand-plus packets per second is a firehose; the scanner verifies the edge '
        + 'actually blocked it and that no backend saw a single probe.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.scan.detected', tenantId: 'tenant-default' } },
      condition: 'event.payload.packetsPerSecond >= 5000',
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          'Heavy scan {{event.payload.scanId}} from {{event.payload.sourceIp}} at '
          + '{{event.payload.packetsPerSecond}} pps against {{event.payload.targetAsset}}. Verify the '
          + 'edge: block rules actually fired, zero probes reached backends, and rate-limit telemetry '
          + 'matches the block decision.',
        contextPaths: { mission: 'event.payload.title', codebase: 'event.payload.targetAsset' },
        successCriteria: [
          'Edge block effectiveness for {{event.payload.scanId}} is verified with telemetry.',
          'Backend probe counts are confirmed zero or investigated.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-multi-port-scan-audit',
      description:
        'Scanning forty-plus ports is a service census — someone is building a map; the audit '
        + 'records the map they got and what it says about our exposure.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.scan.detected', tenantId: 'tenant-default' } },
      condition: 'len(event.payload.targetPorts) >= 40',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Scan {{event.payload.scanId}} from {{event.payload.sourceIp}} swept '
          + '{{event.payload.targetPorts}} ports on {{event.payload.targetAsset}}. Audit the '
          + 'exposure census: which of those ports answered, what versions they leaked, and the '
          + 'hardening actions that would make the next census empty.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.targetAsset' },
        successCriteria: [
          'The exposure census for {{event.payload.scanId}} lists every answering port.',
          'Hardening actions are proposed per answering service.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-idp-error-rate-threshold',
      description:
        'IdP error rates sustained above 8% for three minutes break every login-dependent '
        + 'control — the threshold rule probes the IdP directly and verifies the blast radius.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'soc.idp_error_rate', comparator: '>', threshold: 8, sustainedMs: 180_000, resetThreshold: 3 },
      },
      condition: 'true',
      render: {
        templateSlug: 'api-prober',
        overrides: [],
        instructionTemplate:
          'IdP error rate is {{metrics.soc_idp_error_rate}}% and has held above 8% for three '
          + 'minutes. Probe the IdP authentication paths end-to-end: which flows fail, whether '
          + 'fail-open or fail-closed, and which dependent services lost their auth backstop.',
        contextPaths: { mission: 'rule.description', target_system: 'rule.name' },
        successCriteria: [
          'Every IdP authentication flow has a working/failing verdict.',
          'Dependent services running without auth backstop are named.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
    {
      name: 'soc-endpoint-drift-sweep',
      description:
        'Every night at 03:00, more than 25 new endpoints in 24h triggers a drift sweep — '
        + 'unknown assets are where the KEV exploits actually land.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 3 * * *', timezone: 'UTC' } },
      condition: 'metrics.soc_new_endpoints_24h > 25',
      render: {
        templateSlug: 'security-scanner',
        overrides: [],
        instructionTemplate:
          'Endpoint drift sweep: {{metrics.soc_new_endpoints_24h}} new endpoints appeared in the '
          + 'last 24h. Scan the drift set: ownership, exposure, and whether any match open CVE '
          + 'markers — then update the asset inventory.',
        contextPaths: { mission: 'rule.description', codebase: 'metrics.soc_new_endpoints_24h' },
        successCriteria: [
          'Every new endpoint in the drift set has an owner or is flagged orphan.',
          'CVE-marker matches in the drift set are escalated.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'crown-jewel-stuffing',
      description: 'High-confidence credential stuffing against the payments API across six hosts.',
      name: 'custom.auth.anomaly',
      priority: 'urgent',
      payload: {
        anomalyId: 'AN-1101',
        principal: 'svc-payments-api',
        assetCriticality: 'crown_jewel',
        confidence: 0.91,
        signalType: 'credential_stuffing',
        affectedHosts: ['api-1', 'api-2', 'api-3', 'api-4', 'api-5', 'api-6'],
        mfaSatisfied: false,
        title: 'Credential stuffing against the payments API',
      },
      mustMatch: ['soc-crown-jewel-containment', 'soc-credential-stuffing-audit'],
      mustNotMatch: ['soc-mfa-fatigue-containment', 'soc-brute-force-surface-probe'],
    },
    {
      exampleId: 'mfa-fatigue-bastion',
      description: 'An MFA-fatigue push storm on the bastion that ended with MFA satisfied.',
      name: 'custom.auth.anomaly',
      priority: 'urgent',
      payload: {
        anomalyId: 'AN-1102',
        principal: 'ops-oncall',
        assetCriticality: 'production',
        confidence: 0.78,
        signalType: 'mfa_fatigue',
        affectedHosts: ['bastion-1'],
        mfaSatisfied: true,
        title: 'MFA fatigue push storm on bastion',
      },
      mustMatch: ['soc-mfa-fatigue-containment'],
      mustNotMatch: [
        'soc-crown-jewel-containment',
        'soc-credential-stuffing-audit',
        'soc-brute-force-surface-probe',
      ],
    },
    {
      exampleId: 'ssh-brute-force-crown',
      description: 'Medium-confidence SSH brute force on a crown-jewel legacy edge host.',
      name: 'custom.auth.anomaly',
      payload: {
        anomalyId: 'AN-1103',
        principal: 'svc-legacy-ssh',
        assetCriticality: 'crown_jewel',
        confidence: 0.55,
        signalType: 'brute_force',
        affectedHosts: ['edge-1'],
        mfaSatisfied: false,
        title: 'SSH brute force on legacy edge',
      },
      mustMatch: ['soc-brute-force-surface-probe'],
      mustNotMatch: [
        'soc-crown-jewel-containment',
        'soc-credential-stuffing-audit',
        'soc-mfa-fatigue-containment',
      ],
    },
    {
      exampleId: 'impossible-travel-unknown-device',
      description: 'The deployer identity signs in from Japan 40 minutes after a Brazil signin, unknown device.',
      name: 'custom.signin.impossible_travel',
      priority: 'urgent',
      payload: {
        signinId: 'ST-2210',
        principal: 'prod-deployer',
        fromCountry: 'BR',
        toCountry: 'JP',
        kmDistance: 18500,
        minutesBetween: 40,
        deviceKnown: false,
        riskScore: 88,
        title: 'Impossible travel to Japan on the deployer identity',
      },
      mustMatch: ['soc-impossible-travel-session-kill', 'soc-impossible-travel-forensics'],
      mustNotMatch: ['soc-travel-replay-probe'],
    },
    {
      exampleId: 'impossible-travel-known-device',
      description: 'High-risk travel on a known device — the token-replay signature.',
      name: 'custom.signin.impossible_travel',
      payload: {
        signinId: 'ST-2211',
        principal: 'prod-deployer',
        fromCountry: 'US',
        toCountry: 'DE',
        kmDistance: 7800,
        minutesBetween: 35,
        deviceKnown: true,
        riskScore: 76,
        title: 'Token replay from Germany on a known device',
      },
      mustMatch: ['soc-impossible-travel-forensics', 'soc-travel-replay-probe'],
      mustNotMatch: ['soc-impossible-travel-session-kill'],
    },
    {
      exampleId: 'admin-token-public-gist',
      description: 'An admin-scoped CI token pasted into a public gist three hours ago.',
      name: 'custom.token.leak_suspected',
      priority: 'urgent',
      payload: {
        tokenFingerprint: 'tk_ci_a91f',
        service: 'ci-runner',
        scope: 'admin',
        exposure: 'public_gist',
        ageHours: 3,
        activeSessions: 2,
        title: 'Admin token pasted in a public gist',
      },
      mustMatch: ['soc-token-privileged-revoke', 'soc-token-fresh-public-exposure'],
      mustNotMatch: ['soc-token-session-sweep'],
    },
    {
      exampleId: 'read-token-log-dump',
      description: 'A read-scoped mobile API token found in a log dump with 14 live sessions.',
      name: 'custom.token.leak_suspected',
      payload: {
        tokenFingerprint: 'tk_mob_77c2',
        service: 'mobile-api',
        scope: 'read',
        exposure: 'log_dump',
        ageHours: 72,
        activeSessions: 14,
        title: 'Read token found in a log dump with live sessions',
      },
      mustMatch: ['soc-token-session-sweep'],
      mustNotMatch: ['soc-token-privileged-revoke', 'soc-token-fresh-public-exposure'],
    },
    {
      exampleId: 'kev-gateway-rce',
      description: 'A KEV-listed CVSS 9.8 gateway RCE with a public exploit and no patch.',
      name: 'custom.vuln.disclosed',
      priority: 'critical',
      payload: {
        cveId: 'CVE-2026-1188',
        cvss: 9.8,
        exploitAvailable: true,
        affectedAssets: ['edge', 'api', 'worker', 'cache', 'db-proxy'],
        patchAvailable: false,
        kevListed: true,
        service: 'api-gateway',
        title: 'KEV-listed gateway RCE with public exploit',
      },
      mustMatch: ['soc-vuln-kev-exploit-emergency', 'soc-vuln-critical-no-patch'],
      mustNotMatch: ['soc-vuln-fleet-scan'],
    },
    {
      exampleId: 'fleet-middleware-cve',
      description: 'A CVSS 8.1 middleware CVE with 21 affected ingest hosts and a patch ready.',
      name: 'custom.vuln.disclosed',
      payload: {
        cveId: 'CVE-2026-1204',
        cvss: 8.1,
        exploitAvailable: false,
        affectedAssets: [
          'ingest-01', 'ingest-02', 'ingest-03', 'ingest-04', 'ingest-05',
          'ingest-06', 'ingest-07', 'ingest-08', 'ingest-09', 'ingest-10',
          'ingest-11', 'ingest-12', 'ingest-13', 'ingest-14', 'ingest-15',
          'ingest-16', 'ingest-17', 'ingest-18', 'ingest-19', 'ingest-20',
          'ingest-21',
        ],
        patchAvailable: true,
        kevListed: false,
        service: 'ingest-fleet',
        title: 'Fleet-wide middleware vulnerability with patch ready',
      },
      mustMatch: ['soc-vuln-fleet-scan'],
      mustNotMatch: ['soc-vuln-kev-exploit-emergency', 'soc-vuln-critical-no-patch'],
    },
    {
      exampleId: 'heavy-vuln-scan-dmz',
      description: 'A 6200 pps vulnerability scan sweeping 41 ports against the DMZ web tier.',
      name: 'custom.scan.detected',
      priority: 'urgent',
      payload: {
        scanId: 'SC-4401',
        sourceIp: '198.51.100.23',
        targetPorts: [
          22, 23, 25, 53, 80, 110, 123, 143, 161, 389, 443, 445, 465, 587,
          993, 995, 1433, 1521, 2049, 2181, 2375, 2376, 3306, 3389, 4444,
          5432, 5601, 5672, 5900, 6379, 6443, 8080, 8443, 8888, 9000, 9090,
          9200, 9300, 11211, 27017, 50000,
        ],
        packetsPerSecond: 6200,
        targetAsset: 'dmz-web',
        scanType: 'vuln_scan',
        title: 'Heavy vuln scan against the DMZ web tier',
      },
      mustMatch: [
        'soc-vuln-scan-recon-probe',
        'soc-heavy-scan-edge-verify',
        'soc-multi-port-scan-audit',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'casual-web-crawl',
      description: 'A casual three-port web crawl from a search bot — nothing hostile, nothing spawns.',
      name: 'custom.scan.detected',
      payload: {
        scanId: 'SC-4402',
        sourceIp: '203.0.113.50',
        targetPorts: [22, 80, 443],
        packetsPerSecond: 300,
        targetAsset: 'edge-lb',
        scanType: 'web_crawl',
        title: 'Casual web crawl from a search bot',
      },
      mustMatch: [],
      mustNotMatch: [
        'soc-vuln-scan-recon-probe',
        'soc-heavy-scan-edge-verify',
        'soc-multi-port-scan-audit',
      ],
    },
  ],
};
