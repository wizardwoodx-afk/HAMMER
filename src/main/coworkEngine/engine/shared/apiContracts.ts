// ============================================================================
// API projection contracts
// ----------------------------------------------------------------------------
//
// Cross-module view / projection types: no runtime dependencies, safe across
// the main<->renderer boundary via `import type`. The domain enum vocabulary is
// the canonical `./domainConstants` barrel (Work engine's `./constants`); those
// re-exports forward the exact same bindings, not new declarations. Identifiers
// that collided with our runtime vocabulary are renamed with an `Api` prefix
// (`RunStatus` -> `ApiRunStatus`, `RunSummary` -> `ApiRunSummary`,
// `PlanStep` -> `ApiPlanStep`), and `RunDetail` is published as `RunDetailView`
// to match the established `*View` projection naming. No bare `ToolContext` is
// introduced (our canonical one lives in `./tool`).
// No @/ path aliases and no third-party dependencies are introduced here.
// ============================================================================

import type {
  ApiRunStatus,
  ApprovalAction,
  ApprovalStatus,
  ArtifactFormat,
  BrowserTier,
  CapabilitySink,
  ChannelKind,
  ChannelOrigin,
  ChannelStatus,
  ChannelToolProfile,
  Confidentiality,
  ConstraintScope,
  DispatchDirection,
  DispatchStatus,
  EgressEffect,
  EgressMatchType,
  EnforcementMode,
  InboxKind,
  InboxResolution,
  LocatorKind,
  MemoryFactCategory,
  MissedWakePolicy,
  ModelAvailability,
  ModelRole,
  PairingStatus,
  PeerStatus,
  Provenance,
  RecipeStatus,
  RecipeTrigger,
  RiskTier,
  RunMessageRole,
  RunPhase,
  RunStepKind,
  RunStepStatus,
  SemanticCategory,
  SnapshotTrigger,
  StructuralKind,
  TextEncoding,
  TelemetryKind,
  TerminalLineKind,
  ToolName,
  VfsOrigin,
  WorkspaceAccessMode,
} from './domainConstants';

// Re-export the domain enum types so client code can import everything from
// the contracts barrel (single import surface across the app boundary). These
// are forwards of the canonical bindings in ./domainConstants, whose only
// collision rename was `RunStatus` -> `ApiRunStatus`.
export type {
  ApiRunStatus,
  ApprovalAction,
  ApprovalStatus,
  ArtifactFormat,
  BrowserTier,
  CapabilitySink,
  ChannelKind,
  ChannelOrigin,
  ChannelStatus,
  ChannelToolProfile,
  Confidentiality,
  ConstraintScope,
  DispatchDirection,
  DispatchStatus,
  EgressEffect,
  EgressMatchType,
  EnforcementMode,
  InboxKind,
  InboxResolution,
  LocatorKind,
  MemoryFactCategory,
  MissedWakePolicy,
  ModelAvailability,
  ModelRole,
  PairingStatus,
  PeerStatus,
  Provenance,
  RecipeStatus,
  RecipeTrigger,
  RiskTier,
  RunMessageRole,
  RunPhase,
  RunStepKind,
  RunStepStatus,
  SemanticCategory,
  SnapshotTrigger,
  StructuralKind,
  TelemetryKind,
  TerminalLineKind,
  ToolName,
  VfsOrigin,
  WorkspaceAccessMode,
};

// ============================================================================
// 1. CAPABILITY & PROVENANCE (CaMeL taint model — security.ts)
// ============================================================================

/** Immutable provenance tag attached to every runtime value. */
export interface CapabilityTag {
  readonly valueId: string;
  readonly provenance: Provenance;
  readonly sourceUri: string;
  readonly confidentiality: Confidentiality;
  readonly allowedSinks: ReadonlyArray<CapabilitySink>;
  /** Wall-clock ms when the tag was minted. */
  readonly mintedAt: number;
}

/** A value flowing through the engine carrying its capability tag. */
export interface TaintedValue<T = unknown> {
  readonly value: T;
  readonly tag: CapabilityTag;
}

// ============================================================================
// 2. FILE CLASSIFICATION (classifier engine — the crown jewel)
// ============================================================================

export interface SignatureMatch {
  /** Registry id, e.g. 'png', 'zip-lfh', 'elf'. */
  readonly signatureId: string;
  readonly label: string;
  readonly offset: number;
  /** Hex preview of the matched window. */
  readonly matchedHex: string;
  /** Signature specificity 0..1 — higher wins on multi-match. */
  readonly specificity: number;
}

export interface Hashes {
  readonly sha256: string;
  readonly md5: string;
  readonly crc32: string;
}

export interface EntropyAnalysis {
  /** Shannon entropy over the byte histogram, 0..8 bits/byte. */
  readonly shannon: number;
  /** Chi-squared uniformity statistic (lower = more uniform). */
  readonly chiSquare: number;
  /** Fraction of bytes that are printable ASCII. */
  readonly printableRatio: number;
  /** Fraction of NUL/high-bit bytes. */
  readonly controlRatio: number;
  readonly verdict: 'low-entropy-text' | 'structured' | 'high-entropy-binary' | 'encrypted-or-compressed';
}

export interface TextAnalysis {
  readonly encoding: TextEncoding;
  readonly lineCount: number;
  readonly avgLineLength: number;
  readonly maxLineLength: number;
  readonly hasTrailingNewline: boolean;
  readonly crlfLineEndings: boolean;
  readonly tabIndented: boolean;
  readonly indentationWidth: number | null;
  readonly charCount: number;
  readonly wordCount: number;
  readonly nonAsciiRatio: number;
  /** Detected natural language guess ('' when undetermined). */
  readonly naturalLanguage: string;
}

export interface CodeAnalysis {
  /** Canonical language id, e.g. 'typescript', 'python', 'go'. */
  readonly language: string;
  readonly languageLabel: string;
  readonly confidence: number;
  /** Line counts: { total, code, comment, blank }. */
  readonly lines: { total: number; code: number; comment: number; blank: number };
  readonly commentStyle: 'line' | 'block' | 'both' | 'none';
  readonly imports: ReadonlyArray<string>;
  readonly exports: ReadonlyArray<string>;
  readonly dependencies: ReadonlyArray<string>;
  readonly symbolsDeclared: number;
  readonly maxNestingDepth: number;
  readonly todoCount: number;
  readonly framework: string;
  readonly frameworkConfidence: number;
  readonly packageManager: string | null;
  readonly testFile: boolean;
}

export interface DataAnalysis {
  readonly format: 'csv' | 'tsv' | 'json' | 'jsonl' | 'yaml' | 'toml' | 'xml' | 'ini' | 'env' | 'sql';
  readonly valid: boolean;
  readonly parseError: string | null;
  readonly recordCount: number;
  readonly columns: ReadonlyArray<{ name: string; inferredType: string; nullCount: number; sampleValue: string }>;
  readonly delimiter: string | null;
  readonly hasHeader: boolean | null;
  readonly nestedDepth: number;
  readonly arrayLength: number | null;
  readonly topLevelKeys: ReadonlyArray<string>;
}

export interface DocumentAnalysis {
  readonly format: string;
  readonly pageCount: number | null;
  readonly generator: string | null;
  readonly title: string | null;
  readonly author: string | null;
  readonly encrypted: boolean;
  readonly wordCount: number | null;
  readonly hasEmbeddedMedia: boolean;
  /** For OOXML containers: the distinct parts found in the zip directory. */
  readonly ooxmlParts: ReadonlyArray<string>;
}

export interface ImageAnalysis {
  readonly format: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly bitDepth: number | null;
  readonly hasAlpha: boolean;
  readonly colorType: string | null;
  readonly exifPresent: boolean;
  readonly animated: boolean;
  readonly iccProfile: boolean;
  readonly frameCount: number | null;
}

export interface ArchiveEntry {
  readonly name: string;
  readonly byteSize: number;
  readonly compressedSize: number | null;
  readonly isDirectory: boolean;
}

export interface ArchiveAnalysis {
  readonly format: string;
  readonly entryCount: number;
  readonly totalUncompressed: number;
  readonly totalCompressed: number | null;
  readonly compressionRatio: number | null;
  readonly entries: ReadonlyArray<ArchiveEntry>;
  readonly nestedArchives: ReadonlyArray<string>;
}

export interface RiskFinding {
  readonly kind:
    | 'api_key'
    | 'aws_key'
    | 'gcp_key'
    | 'github_token'
    | 'private_key'
    | 'jwt'
    | 'password_assignment'
    | 'connection_string'
    | 'ssn'
    | 'credit_card'
    | 'iban'
    | 'email'
    | 'phone'
    | 'ip_address'
    | 'dotenv'
    | 'sql_injection_hint'
    | 'eval_usage'
    | 'executable_payload';
  readonly severity: 'low' | 'medium' | 'high' | 'critical';
  readonly line: number | null;
  readonly column: number | null;
  readonly snippet: string;
  /** Redacted preview — secrets are masked before the report leaves the engine. */
  readonly masked: string;
  readonly patternId: string;
}

export interface RiskAssessment {
  readonly score: number; // 0..100
  readonly band: 'clean' | 'low' | 'medium' | 'high' | 'critical';
  readonly findings: ReadonlyArray<RiskFinding>;
  readonly secretCount: number;
  readonly piiCount: number;
  readonly isLikelySecretsFile: boolean;
  readonly quarantineRecommended: boolean;
}

export interface SemanticAssessment {
  readonly category: SemanticCategory;
  readonly subcategory: string;
  readonly roles: ReadonlyArray<string>;
  readonly tags: ReadonlyArray<string>;
  readonly rationale: string;
}

/** The complete classification report persisted as FileClassification.resultJson. */
export interface ClassificationReport {
  readonly schemaVersion: 2;
  readonly input: {
    readonly fileName: string;
    readonly byteSize: number;
    readonly extension: string;
    readonly declaredMime: string | null;
  };
  readonly identity: {
    readonly matchedSignatures: ReadonlyArray<SignatureMatch>;
    readonly mimeType: string;
    /** Which signal produced the final MIME decision. */
    readonly mimeSource: 'magic' | 'extension' | 'content' | 'sniff' | 'fallback';
    readonly structuralKind: StructuralKind;
    readonly formatFamily: string;
    readonly formatVersion: string | null;
    readonly description: string;
    readonly confidence: number;
    readonly mismatches: ReadonlyArray<string>;
  };
  readonly text: TextAnalysis | null;
  readonly code: CodeAnalysis | null;
  readonly data: DataAnalysis | null;
  readonly document: DocumentAnalysis | null;
  readonly image: ImageAnalysis | null;
  readonly archive: ArchiveAnalysis | null;
  readonly semantics: SemanticAssessment;
  readonly risk: RiskAssessment;
  readonly entropy: EntropyAnalysis;
  readonly hashes: Hashes;
  /** Deep detection pack results (expansion wave): text format probes. */
  readonly deepProbes: {
    readonly textFormats: ReadonlyArray<{
      readonly id: string;
      readonly label: string;
      readonly mime: string;
      readonly confidence: number;
      readonly rationale: string;
    }>;
  } | null;
  /** Media container inspection (expansion wave): streams + duration. */
  readonly media: {
    readonly kind: 'image' | 'audio' | 'video';
    readonly container: string;
    readonly formatVersion: string | null;
    readonly durationSeconds: number | null;
    readonly warnings: ReadonlyArray<string>;
    readonly streams: ReadonlyArray<{
      readonly type: string;
      readonly codec: string;
      readonly width?: number;
      readonly height?: number;
      readonly channels?: number;
      readonly sampleRate?: number;
    }>;
  } | null;
  /** Deep binary inspection: fonts, executables, offices, archives. */
  readonly deepBinary: {
    readonly font: {
      readonly format: string;
      readonly family: string;
      readonly weightName: string | null;
      readonly numGlyphs: number | null;
      readonly italic: boolean;
      readonly bold: boolean;
    } | null;
    readonly executable: {
      readonly format: 'pe' | 'elf' | 'macho';
      readonly arch: string;
      readonly type: string;
      readonly security: ReadonlyArray<string>;
      readonly sections: number;
      readonly overlayBytes: number | null;
    } | null;
    readonly office: {
      readonly kind: 'ooxml' | 'odf';
      readonly flavor: string;
      readonly title: string | null;
      readonly application: string | null;
      readonly macroRisk: string | null;
      readonly externalHosts: ReadonlyArray<string>;
    } | null;
    readonly epub: {
      readonly title: string | null;
      readonly creator: string | null;
      readonly spineItems: number | null;
      readonly hasCover: boolean;
    } | null;
    readonly archive: {
      readonly format: 'zip' | 'tar';
      readonly entryCount: number;
      readonly ratio: number | null;
      readonly bundleKind: string;
      readonly risks: ReadonlyArray<{ readonly kind: string; readonly severity: string; readonly detail: string }>;
    } | null;
  } | null;
  readonly processing: {
    readonly stages: ReadonlyArray<{ stage: string; durationMs: number; note?: string }>;
    readonly totalMs: number;
  };
}

// ============================================================================
// 3. VFS & WORKSPACES
// ============================================================================

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly accessMode: WorkspaceAccessMode;
  readonly enforcementMode: EnforcementMode;
  readonly isArchived: boolean;
  readonly nodeCount: number;
  readonly byteSize: number;
  readonly lastActiveAt: string;
  readonly createdAt: string;
}

export interface VfsNodeSummary {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDirectory: boolean;
  readonly byteSize: number;
  readonly origin: VfsOrigin;
  readonly mimeType: string | null;
  readonly semanticCategory: string | null;
  readonly language: string | null;
  readonly riskScore: number | null;
  readonly updatedAt: string;
  readonly childCount: number | null;
}

export interface VfsDirectoryListing {
  readonly path: string;
  readonly nodes: ReadonlyArray<VfsNodeSummary>;
}

export interface SnapshotSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly trigger: SnapshotTrigger;
  readonly reason: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly runId: string | null;
  readonly createdAt: string;
  readonly entries: ReadonlyArray<{ path: string; isDirectory: boolean; byteSize: number; wasDeleted: boolean }>;
}

// ============================================================================
// 4. RUNS, STEPS & MESSAGES
// ============================================================================

export interface ApiRunSummary {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly status: ApiRunStatus;
  readonly title: string;
  readonly channelOrigin: ChannelOrigin;
  readonly costUsdMicros: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly budgetUsdMicros: number;
  readonly stepCount: number;
  readonly openInterrupts: number;
  readonly startedAt: string;
  readonly completedAt: string | null;
}

export interface ApiPlanStep {
  readonly index: number;
  readonly kind: RunStepKind;
  readonly title: string;
  readonly detail: string;
  readonly toolName: string | null;
  readonly argsJson: string;
  readonly status: RunStepStatus;
  readonly riskTier: RiskTier | null;
  readonly resultJson: string | null;
  readonly postconditionJson: string | null;
  readonly durationMs: number | null;
}

export interface RunMessage {
  readonly id: string;
  readonly role: RunMessageRole;
  readonly content: string;
  readonly payloadJson: string | null;
  readonly createdAt: string;
}

export interface RunDetailView extends ApiRunSummary {
  readonly goal: string;
  readonly modelRoute: Record<string, string>;
  readonly steps: ReadonlyArray<ApiPlanStep>;
  readonly messages: ReadonlyArray<RunMessage>;
  readonly artifactIds: ReadonlyArray<string>;
}

/** SSE event envelope streamed by /api/runs/[id]/stream. */
export type RunStreamEvent =
  | { type: 'run.status'; runId: string; status: ApiRunStatus; at: string }
  | { type: 'step.update'; runId: string; step: ApiPlanStep }
  | { type: 'message.append'; runId: string; message: RunMessage }
  | { type: 'inbox.new'; runId: string; inboxItemId: string; kind: InboxKind }
  | { type: 'telemetry'; runId: string; costUsdMicros: number; tokensIn: number; tokensOut: number }
  | { type: 'artifact.updated'; runId: string; artifactId: string; revision: number }
  | { type: 'snapshot.created'; runId: string; snapshotId: string; reason: string }
  | { type: 'audit.append'; runId: string; seq: number; toolName: string; riskTier: RiskTier }
  | { type: 'error'; runId: string; code: string; message: string }
  | { type: 'heartbeat'; at: string };

// ============================================================================
// 5. INBOX & APPROVALS
// ============================================================================

export interface InboxItemView {
  readonly id: string;
  readonly runId: string | null;
  readonly runTitle: string | null;
  readonly kind: InboxKind;
  readonly title: string;
  readonly summary: string;
  readonly riskTier: number;
  readonly payload: InboxPayload;
  readonly resolution: InboxResolution;
  readonly createdAt: string;
}

export interface InboxPayload {
  /** For needs_approval: the approval card. */
  approval?: ApprovalCard;
  /** For question: the question body + suggested answers. */
  question?: { body: string; suggestions: ReadonlyArray<string> };
  /** For egress_block: blocked host + triggering tool. */
  egress?: { host: string; url: string; toolName: string; ruleMatched: string | null };
  /** For completed/partially_completed: artifact links + postcondition rollup. */
  outcome?: {
    status: ApiRunStatus;
    verifiedSteps: number;
    failedSteps: number;
    artifactLinks: ReadonlyArray<{ id: string; title: string; format: string }>;
  };
  /** For budget_warning: spend vs ceiling. */
  budget?: { spentMicros: number; capMicros: number; ratio: number };
  /** For channel_message: origin channel + peer. */
  channelMessage?: { channel: ChannelKind; peer: string; preview: string };
}

/** The Tier 2/3 approval card (DESIGN.md §6.3 anatomy). */
export interface ApprovalCard {
  readonly approvalId: string;
  readonly toolName: ToolName | string;
  readonly sink: string;
  readonly riskTier: RiskTier;
  readonly riskReason: string;
  readonly canonicalHash: string;
  readonly argsJson: string;
  /** Renderable diff when the tool mutates a file. */
  readonly diff: DiffPreview | null;
  /** Structured parameter table rows. */
  readonly params: ReadonlyArray<{ name: string; value: string; tainted: boolean }>;
  readonly sessionTrustEligible: boolean;
  readonly expiresAt: string | null;
}

export interface DiffPreview {
  readonly path: string;
  readonly hunks: ReadonlyArray<DiffHunk>;
  readonly additions: number;
  readonly deletions: number;
  readonly format: 'unified';
}

export interface DiffHunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly header: string;
  readonly lines: ReadonlyArray<{ type: 'add' | 'del' | 'context'; text: string; oldNumber: number | null; newNumber: number | null }>;
}

export interface ApprovalResolution {
  readonly approvalId: string;
  readonly action: ApprovalAction;
  readonly editedArgsJson: string | null;
  readonly note: string | null;
  readonly resolvedVia: ChannelOrigin;
}

// ============================================================================
// 6. TERMINAL
// ============================================================================

export interface TerminalExecRequest {
  readonly sessionId: string;
  readonly command: string;
  /** Who is typing: the human (take-over) or the agent. */
  readonly actor: 'human' | 'agent';
}

export interface TerminalLineView {
  readonly id: string;
  readonly kind: TerminalLineKind;
  readonly text: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly createdAt: string;
}

export interface TerminalExecResult {
  readonly lines: ReadonlyArray<TerminalLineView>;
  readonly exitCode: number;
  readonly cwd: string;
  readonly durationMs: number;
  /** Files mutated by the command (for the undo pill). */
  readonly mutatedPaths: ReadonlyArray<string>;
  readonly snapshotId: string | null;
  readonly takeOverRequired: boolean;
}

export interface TerminalSessionView {
  readonly id: string;
  readonly workspaceId: string;
  readonly cwd: string;
  readonly takeOverActive: boolean;
  readonly lastCommandExit: number;
  readonly lineCount: number;
  readonly lines: ReadonlyArray<TerminalLineView>;
  readonly createdAt: string;
}

// ============================================================================
// 7. BROWSER ENGINE (3-tier orchestrator)
// ============================================================================

export interface AXNode {
  readonly role: string;
  readonly name: string;
  readonly value: string | null;
  readonly children: ReadonlyArray<AXNode>;
  readonly actionable: boolean;
  readonly selector: string | null;
}

export interface BrowserPageModel {
  readonly url: string;
  readonly title: string;
  readonly tier: BrowserTier;
  readonly landmarkFingerprint: string;
  readonly axTree: AXNode;
  readonly textPreview: string;
  readonly interactiveCount: number;
}

export interface BrowserActionRequest {
  readonly sessionId: string;
  readonly instruction: string;
  readonly url?: string;
}

export interface BrowserActionResult {
  readonly tier: BrowserTier;
  readonly tierTrace: ReadonlyArray<{ tier: BrowserTier; outcome: 'hit' | 'miss' | 'escalated'; note: string }>;
  readonly cacheHit: boolean;
  readonly instructionHash: string;
  readonly locator: string | null;
  readonly extractedJson: string | null;
  readonly pageModel: BrowserPageModel | null;
  /** Set when the orchestrator needs a human for SSO/MFA/CAPTCHA. */
  readonly humanTakeoverRequired: boolean;
  readonly message: string;
}

export interface BrowserSessionView {
  readonly id: string;
  readonly workspaceId: string;
  readonly startUrl: string;
  readonly currentUrl: string;
  readonly title: string;
  readonly activeTier: BrowserTier;
  readonly takeOverActive: boolean;
  readonly history: ReadonlyArray<{ url: string; title: string; tier: BrowserTier; ts: string }>;
  readonly pageModel: BrowserPageModel | null;
}

// ============================================================================
// 8. CHANNELS
// ============================================================================

export interface ChannelEnvelope {
  readonly messageId: string;
  readonly channel: ChannelKind;
  readonly peerExternalId: string;
  readonly peerDisplayName: string;
  readonly direction: DispatchDirection;
  readonly text: string;
  readonly mentions: ReadonlyArray<string>;
  readonly attachments: ReadonlyArray<{ name: string; byteSize: number; mime: string }>;
  readonly sentAt: string;
}

export interface ChannelHealth {
  readonly kind: ChannelKind;
  readonly displayName: string;
  readonly status: ChannelStatus;
  readonly latencyMs: number;
  readonly dmScope: 'per-channel-peer' | 'global';
  readonly toolProfile: ChannelToolProfile;
  readonly requireMention: boolean;
  readonly pairedPeers: number;
  readonly lastHeartbeatAt: string | null;
}

export interface PairingChallenge {
  readonly pairingId: string;
  readonly code: string;
  readonly expiresAt: string;
  readonly instructions: string;
}

export interface ChannelPeerView {
  readonly id: string;
  readonly externalId: string;
  readonly displayName: string;
  readonly status: PeerStatus;
  readonly provenance: Provenance;
  readonly toolProfile: ChannelToolProfile;
  readonly lastSeenAt: string | null;
}

// ============================================================================
// 9. SECURITY & AUDIT
// ============================================================================

export interface EgressRuleView {
  readonly id: string;
  readonly workspaceId: string;
  readonly pattern: string;
  readonly matchType: EgressMatchType;
  readonly effect: EgressEffect;
  readonly rationale: string;
  readonly createdAt: string;
}

export interface EgressDecision {
  readonly allowed: boolean;
  readonly host: string;
  readonly ruleMatched: string | null;
  readonly reason: string;
  readonly ssrfBlocked: boolean;
}

export interface AuditRowView {
  readonly seq: number;
  readonly eventId: string;
  readonly runId: string | null;
  readonly actorIdentity: string;
  readonly channelOrigin: string;
  readonly toolName: string;
  readonly canonicalArgsHash: string;
  readonly redactedArgsJson: string;
  readonly riskTier: number;
  readonly approvalId: string | null;
  readonly postconditionPassed: number;
  readonly prevRowHash: string;
  readonly rowHash: string;
  readonly timestampMs: string;
}

export interface AuditChainVerification {
  readonly valid: boolean;
  readonly rowsExamined: number;
  readonly firstBrokenSeq: number | null;
  readonly genesisHash: string;
  readonly headHash: string;
  readonly verifiedAt: string;
}

export interface ContentGuardRedaction {
  readonly original: string;
  readonly redacted: string;
  readonly replacements: ReadonlyArray<{ placeholder: string; kind: string; fingerprint: string }>;
  readonly untrustedBoundaryCount: number;
}

export interface VaultEntryView {
  readonly id: string;
  readonly keyPath: string;
  readonly kind: string;
  readonly displayName: string;
  readonly fingerprint: string;
  readonly hint: string;
  readonly hasValue: boolean;
  readonly updatedAt: string;
}

// ============================================================================
// 10. MEMORY
// ============================================================================

export interface PinnedConstraintView {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly workspaceName: string | null;
  readonly scope: ConstraintScope;
  readonly ruleText: string;
  readonly rationale: string;
  readonly enforcementMode: EnforcementMode;
  readonly isActive: boolean;
  readonly hitCount: number;
  readonly createdAt: string;
}

export interface GlossaryEntryView {
  readonly id: string;
  readonly canonicalName: string;
  readonly synonyms: ReadonlyArray<string>;
  readonly authoritativeSource: string;
  readonly definitionSqlOrLogic: string;
  readonly ownerTeam: string;
  readonly unit: string;
  readonly isVerified: boolean;
  readonly updatedAt: string;
}

export interface MemoryFactView {
  readonly id: string;
  readonly category: MemoryFactCategory;
  readonly subject: string;
  readonly content: string;
  readonly sourceRunId: string | null;
  readonly confidence: number;
  readonly userVerified: boolean;
  readonly createdAt: string;
}

export interface MemorySearchHit {
  readonly source: 'fact' | 'glossary' | 'constraint';
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
}

// ============================================================================
// 11. ARTIFACTS
// ============================================================================

export interface ArtifactView {
  readonly id: string;
  readonly runId: string | null;
  readonly workspaceId: string | null;
  readonly nodeId: string | null;
  readonly title: string;
  readonly format: ArtifactFormat;
  readonly language: string;
  readonly content: string;
  readonly revision: number;
  readonly lastEditedBy: string;
  readonly updatedAt: string;
}

// ============================================================================
// 12. RECIPES & SKILLS
// ============================================================================

export interface RecipeView {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly yamlSource: string;
  readonly trigger: RecipeTrigger;
  readonly cronExpression: string;
  readonly missedWakePolicy: MissedWakePolicy;
  readonly status: RecipeStatus;
  readonly allowedPaths: ReadonlyArray<string>;
  readonly budgetUsdMicros: number;
  readonly lastRunAt: string | null;
  readonly runCount: number;
  readonly successCount: number;
  readonly failureCount: number;
}

export interface SkillView {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly version: string;
  readonly description: string;
  readonly markdown: string;
  readonly contentSha256: string;
  readonly allowedTools: ReadonlyArray<string>;
  readonly parameters: ReadonlyArray<{ name: string; type: string; required: boolean; description: string }>;
  readonly isEnabled: boolean;
  readonly invocationCount: number;
}

// ============================================================================
// 13. LLM ROUTER & TELEMETRY
// ============================================================================

export interface LlmModelView {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly provider: string;
  readonly primaryRole: ModelRole;
  readonly contextWindowTokens: number;
  readonly inputPricePerMTokensMicros: number;
  readonly outputPricePerMTokensMicros: number;
  readonly capabilities: { vision: boolean; tools: boolean; jsonMode: boolean; reasoning: boolean; cache: boolean };
  readonly availability: ModelAvailability;
  readonly isDefault: boolean;
  readonly notes: string;
}

export interface ModelRoute {
  readonly planner: string;
  readonly synthesizer: string;
  readonly parser: string;
}

export interface LlmUsage {
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly costUsdMicros: number;
  readonly model: string;
}

export interface TelemetryTick {
  readonly runId: string | null;
  readonly kind: TelemetryKind;
  readonly costUsdMicros: number;
  readonly tokensIn: number;
  readonly tokensOut: number;
  readonly activeRuns: number;
  readonly inboxOpen: number;
  readonly cacheHits: number;
  readonly at: string;
}

// ============================================================================
// 14. API META
// ============================================================================

export interface ApiError {
  readonly code: string;
  readonly message: string;
  readonly details?: Record<string, string | number | boolean | null>;
}

export interface SessionBootstrap {
  readonly token: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly scope: string;
}

/** Paginated list envelope. */
export interface Page<T> {
  readonly items: ReadonlyArray<T>;
  readonly total: number;
  readonly cursor: string | null;
}
