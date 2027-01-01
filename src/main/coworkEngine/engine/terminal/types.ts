// ============================================================================

// ============================================================================
// TERMINAL COMMAND ENGINE — internal type vocabulary
// ----------------------------------------------------------------------------
// CommandSpec / CommandContext define the contract every built-in command
// implements. The executor constructs one CommandContext per pipeline stage,
// binding the workspace VFS operations, the per-session environment, and the
// output callbacks. Nothing in this module touches the host filesystem or
// process — only the VFS + node:crypto.
//
// LOCAL ADAPTERS (this stage): Work engine's `shared/contracts` and `shared/errors`
// are not part of this slice. The exact structural shapes the terminal pack
// consumes are reproduced here as type-only declarations, and `Result` is
// re-pinned to the wire `DomainError` default while delegating to the
// first-party `../../shared/result` implementation. `VfsBinding` is the
// type-only injection seam for the unported `@/lib/engine/vfs` runtime module.
// No brand, mode, or runtime behavior is introduced by these adapters.
// ============================================================================

import type {
  EnforcementMode,
  SemanticCategory,
  SnapshotTrigger,
  StructuralKind,
  TextEncoding,
  VfsOrigin,
  WorkspaceAccessMode,
} from '../shared/domainConstants'
import type { DomainError } from '../shared/wireErrors'
import type { Result as SharedResult } from '../shared/result'

// ---------------------------------------------------------------------------
// Result envelope (DomainError default).
// ---------------------------------------------------------------------------

/** Result envelope with the terminal pack's original DomainError default. */
export type Result<T, E = DomainError> = SharedResult<T, E>
export { err, ok } from '../shared/result'
export type { Err, Ok } from '../shared/result'

// ---------------------------------------------------------------------------
// Local type-only adapters for Work engine's shared/contracts shapes
// ---------------------------------------------------------------------------

export interface SignatureMatch {
  readonly signatureId: string
  readonly label: string
  readonly offset: number
  readonly matchedHex: string
  readonly specificity: number
}

export interface Hashes {
  readonly sha256: string
  readonly md5: string
  readonly crc32: string
}

export interface EntropyAnalysis {
  readonly shannon: number
  readonly chiSquare: number
  readonly printableRatio: number
  readonly controlRatio: number
  readonly verdict: 'low-entropy-text' | 'structured' | 'high-entropy-binary' | 'encrypted-or-compressed'
}

export interface TextAnalysis {
  readonly encoding: TextEncoding
  readonly lineCount: number
  readonly avgLineLength: number
  readonly maxLineLength: number
  readonly hasTrailingNewline: boolean
  readonly crlfLineEndings: boolean
  readonly tabIndented: boolean
  readonly indentationWidth: number | null
  readonly charCount: number
  readonly wordCount: number
  readonly nonAsciiRatio: number
  readonly naturalLanguage: string
}

export interface CodeAnalysis {
  readonly language: string
  readonly languageLabel: string
  readonly confidence: number
  readonly lines: { total: number; code: number; comment: number; blank: number }
  readonly commentStyle: 'line' | 'block' | 'both' | 'none'
  readonly imports: ReadonlyArray<string>
  readonly exports: ReadonlyArray<string>
  readonly dependencies: ReadonlyArray<string>
  readonly symbolsDeclared: number
  readonly maxNestingDepth: number
  readonly todoCount: number
  readonly framework: string
  readonly frameworkConfidence: number
  readonly packageManager: string | null
  readonly testFile: boolean
}

export interface DataAnalysis {
  readonly format: 'csv' | 'tsv' | 'json' | 'jsonl' | 'yaml' | 'toml' | 'xml' | 'ini' | 'env' | 'sql'
  readonly valid: boolean
  readonly parseError: string | null
  readonly recordCount: number
  readonly columns: ReadonlyArray<{ name: string; inferredType: string; nullCount: number; sampleValue: string }>
  readonly delimiter: string | null
  readonly hasHeader: boolean | null
  readonly nestedDepth: number
  readonly arrayLength: number | null
  readonly topLevelKeys: ReadonlyArray<string>
}

export interface DocumentAnalysis {
  readonly format: string
  readonly pageCount: number | null
  readonly generator: string | null
  readonly title: string | null
  readonly author: string | null
  readonly encrypted: boolean
  readonly wordCount: number | null
  readonly hasEmbeddedMedia: boolean
  readonly ooxmlParts: ReadonlyArray<string>
}

export interface ImageAnalysis {
  readonly format: string
  readonly width: number | null
  readonly height: number | null
  readonly bitDepth: number | null
  readonly hasAlpha: boolean
  readonly colorType: string | null
  readonly exifPresent: boolean
  readonly animated: boolean
  readonly iccProfile: boolean
  readonly frameCount: number | null
}

export interface ArchiveEntry {
  readonly name: string
  readonly byteSize: number
  readonly compressedSize: number | null
  readonly isDirectory: boolean
}

export interface ArchiveAnalysis {
  readonly format: string
  readonly entryCount: number
  readonly totalUncompressed: number
  readonly totalCompressed: number | null
  readonly compressionRatio: number | null
  readonly entries: ReadonlyArray<ArchiveEntry>
  readonly nestedArchives: ReadonlyArray<string>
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
    | 'executable_payload'
  readonly severity: 'low' | 'medium' | 'high' | 'critical'
  readonly line: number | null
  readonly column: number | null
  readonly snippet: string
  readonly masked: string
  readonly patternId: string
}

export interface RiskAssessment {
  readonly score: number
  readonly band: 'clean' | 'low' | 'medium' | 'high' | 'critical'
  readonly findings: ReadonlyArray<RiskFinding>
  readonly secretCount: number
  readonly piiCount: number
  readonly isLikelySecretsFile: boolean
  readonly quarantineRecommended: boolean
}

export interface SemanticAssessment {
  readonly category: SemanticCategory
  readonly subcategory: string
  readonly roles: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly rationale: string
}

/** The complete classification report persisted as FileClassification.resultJson. */
export interface ClassificationReport {
  readonly schemaVersion: 2
  readonly input: {
    readonly fileName: string
    readonly byteSize: number
    readonly extension: string
    readonly declaredMime: string | null
  }
  readonly identity: {
    readonly matchedSignatures: ReadonlyArray<SignatureMatch>
    readonly mimeType: string
    readonly mimeSource: 'magic' | 'extension' | 'content' | 'sniff' | 'fallback'
    readonly structuralKind: StructuralKind
    readonly formatFamily: string
    readonly formatVersion: string | null
    readonly description: string
    readonly confidence: number
    readonly mismatches: ReadonlyArray<string>
  }
  readonly text: TextAnalysis | null
  readonly code: CodeAnalysis | null
  readonly data: DataAnalysis | null
  readonly document: DocumentAnalysis | null
  readonly image: ImageAnalysis | null
  readonly archive: ArchiveAnalysis | null
  readonly semantics: SemanticAssessment
  readonly risk: RiskAssessment
  readonly entropy: EntropyAnalysis
  readonly hashes: Hashes
  readonly deepProbes: {
    readonly textFormats: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly mime: string
      readonly confidence: number
      readonly rationale: string
    }>
  } | null
  readonly media: {
    readonly kind: 'image' | 'audio' | 'video'
    readonly container: string
    readonly formatVersion: string | null
    readonly durationSeconds: number | null
    readonly warnings: ReadonlyArray<string>
    readonly streams: ReadonlyArray<{
      readonly type: string
      readonly codec: string
      readonly width?: number
      readonly height?: number
      readonly channels?: number
      readonly sampleRate?: number
    }>
  } | null
  readonly deepBinary: {
    readonly font: {
      readonly format: string
      readonly family: string
      readonly weightName: string | null
      readonly numGlyphs: number | null
      readonly italic: boolean
      readonly bold: boolean
    } | null
    readonly executable: {
      readonly format: 'pe' | 'elf' | 'macho'
      readonly arch: string
      readonly type: string
      readonly security: ReadonlyArray<string>
      readonly sections: number
      readonly overlayBytes: number | null
    } | null
    readonly office: {
      readonly kind: 'ooxml' | 'odf'
      readonly flavor: string
      readonly title: string | null
      readonly application: string | null
      readonly macroRisk: string | null
      readonly externalHosts: ReadonlyArray<string>
    } | null
    readonly epub: {
      readonly title: string | null
      readonly creator: string | null
      readonly spineItems: number | null
      readonly hasCover: boolean
    } | null
    readonly archive: {
      readonly format: 'zip' | 'tar'
      readonly entryCount: number
      readonly ratio: number | null
      readonly bundleKind: string
      readonly risks: ReadonlyArray<{ readonly kind: string; readonly severity: string; readonly detail: string }>
    } | null
  } | null
  readonly processing: {
    readonly stages: ReadonlyArray<{ stage: string; durationMs: number; note?: string }>
    readonly totalMs: number
  }
}

export interface WorkspaceSummary {
  readonly id: string
  readonly name: string
  readonly slug: string
  readonly description: string
  readonly accessMode: WorkspaceAccessMode
  readonly enforcementMode: EnforcementMode
  readonly isArchived: boolean
  readonly nodeCount: number
  readonly byteSize: number
  readonly lastActiveAt: string
  readonly createdAt: string
}

export interface VfsNodeSummary {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly isDirectory: boolean
  readonly byteSize: number
  readonly origin: VfsOrigin
  readonly mimeType: string | null
  readonly semanticCategory: string | null
  readonly language: string | null
  readonly riskScore: number | null
  readonly updatedAt: string
  readonly childCount: number | null
}

export interface VfsDirectoryListing {
  readonly path: string
  readonly nodes: ReadonlyArray<VfsNodeSummary>
}

export interface SnapshotSummary {
  readonly id: string
  readonly workspaceId: string
  readonly trigger: SnapshotTrigger
  readonly reason: string
  readonly fileCount: number
  readonly totalBytes: number
  readonly runId: string | null
  readonly createdAt: string
  readonly entries: ReadonlyArray<{ path: string; isDirectory: boolean; byteSize: number; wasDeleted: boolean }>
}

export interface DiffHunk {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly header: string
  readonly lines: ReadonlyArray<{ type: 'add' | 'del' | 'context'; text: string; oldNumber: number | null; newNumber: number | null }>
}

// ---------------------------------------------------------------------------
// VFS payload shapes (mirror of the frozen VFS return values)
// ---------------------------------------------------------------------------

export interface ReadFilePayload {
  readonly node: VfsNodeSummary
  readonly text: string | null
  readonly base64: string
  readonly byteSize: number
  readonly classification: ClassificationReport | null
}

export interface WriteFilePayload {
  readonly node: VfsNodeSummary
  readonly classification: ClassificationReport | null
  readonly previousExisted: boolean
}

export interface ReadBytesPayload {
  readonly bytes: Uint8Array
  readonly node: VfsNodeSummary
}

/**
 * Type-only seam for the unported `@/lib/engine/vfs` runtime module. The
 * terminal pack only binds these calls to a workspaceId; the implementation is
 * injected by the caller (test or a later vfs slice). No behavior is stubbed.
 */
export interface VfsBinding {
  listDirectory(workspaceId: string, path: string, opts?: { recursive?: boolean }): Promise<Result<VfsDirectoryListing>>
  statNode(workspaceId: string, path: string): Promise<Result<VfsNodeSummary>>
  readFile(workspaceId: string, path: string): Promise<Result<ReadFilePayload>>
  readNodeBytes(workspaceId: string, path: string): Promise<Result<ReadBytesPayload>>
  writeFile(input: {
    workspaceId: string
    path: string
    text?: string
    base64?: string
    origin?: VfsOrigin
    actor?: string
  }): Promise<Result<WriteFilePayload>>
  createDirectory(workspaceId: string, path: string): Promise<Result<VfsNodeSummary>>
  deleteNode(workspaceId: string, path: string, opts?: { recursive?: boolean }): Promise<Result<{ deletedPaths: string[] }>>
  moveNode(workspaceId: string, fromPath: string, toPath: string): Promise<Result<{ node: VfsNodeSummary }>>
  createSnapshot(input: {
    workspaceId: string
    trigger: SnapshotTrigger
    reason: string
    paths?: string[]
  }): Promise<Result<SnapshotSummary>>
  getWorkspace(workspaceId: string): Promise<Result<WorkspaceSummary>>
}

/**
 * Workspace-bound view over the frozen VFS contract. The executor builds one
 * per command line; commands never juggle raw workspace ids.
 */
export interface VfsOps {
  listDirectory(path: string, opts?: { recursive?: boolean }): Promise<Result<VfsDirectoryListing>>
  statNode(path: string): Promise<Result<VfsNodeSummary>>
  readFile(path: string): Promise<Result<ReadFilePayload>>
  readNodeBytes(path: string): Promise<Result<ReadBytesPayload>>
  writeFile(input: {
    path: string
    text?: string
    base64?: string
    origin?: VfsOrigin
    actor?: string
  }): Promise<Result<WriteFilePayload>>
  createDirectory(path: string): Promise<Result<VfsNodeSummary>>
  deleteNode(path: string, opts?: { recursive?: boolean }): Promise<Result<{ deletedPaths: string[] }>>
  moveNode(fromPath: string, toPath: string): Promise<Result<{ node: VfsNodeSummary }>>
  /** Pre-mutation snapshot (trigger 'pre_terminal') for the undo pill. */
  createSnapshot(reason: string, paths?: string[]): Promise<Result<SnapshotSummary>>
  getWorkspace(): Promise<Result<WorkspaceSummary>>
}

// ---------------------------------------------------------------------------
// Per-session environment API (bound to a sessionId by ./environment.ts)
// ---------------------------------------------------------------------------

export interface SessionEnvApi {
  /** Undefined for unset variables (expansion still yields ''). */
  get(name: string): string | undefined
  set(name: string, value: string): void
  /** Sorted [key, value] pairs for `env`. */
  snapshot(): ReadonlyArray<readonly [string, string]>
  /** PWD previous directory (cd -), or null when never changed. */
  previousCwd(): string | null
  /** Updates PWD and records the previous directory. */
  setCwd(cwd: string): void
}

/** Expands $NAME / ${NAME} / $? during tokenization. Unknown -> ''. */
export type VarExpander = (name: string) => string

// ---------------------------------------------------------------------------
// Command execution context
// ---------------------------------------------------------------------------

export interface CommandContext {
  readonly sessionId: string
  readonly workspaceId: string
  /** Who issued the line ('human' take-over or 'agent') — provenance for writes. */
  readonly actor: 'human' | 'agent'
  /** Mutable working-directory reference shared across the whole command line. */
  cwd: { value: string }
  /** Text piped from the previous pipeline stage (or a `< file` redirect). */
  stdin: string | null
  /** Emits one output line (kind 'output'). */
  readonly stdout: (line: string) => void
  /** Emits one diagnostic line (kind 'error'). */
  readonly stderr: (line: string) => void
  /** Emits one system line (used by `clear` and engine notices). */
  readonly system: (line: string) => void
  /** Positional arguments after flag parsing + glob expansion. */
  readonly args: readonly string[]
  /** Full raw command line (for history / error context). */
  readonly raw: string
  /** Leading FOO=bar assignments (already applied to the session env). */
  readonly assignments: ReadonlyArray<{ key: string; value: string }>
  readonly env: SessionEnvApi
  readonly vfs: VfsOps
  /**
   * Registry access injected by the executor (avoids command -> registry
   * import cycles for `which` / `help`).
   */
  readonly registry: {
    list(): readonly CommandSpec[]
    get(name: string): CommandSpec | null
  }
  /** Collector of VFS paths this command mutated (feeds the undo pill). */
  mutatedPaths: string[]
  /** Set by `echo -n`: pipe output omits the final newline. */
  omitTrailingNewline: boolean
}

/** One built-in command implementation. */
export interface CommandSpec {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly summary: string
  readonly usage: string
  execute(ctx: CommandContext): Promise<number>
}

// ---------------------------------------------------------------------------
// POSIX-ish exit codes shared across the engine
// ---------------------------------------------------------------------------

export const EXIT_OK = 0
export const EXIT_GENERIC = 1
export const EXIT_USAGE = 2
export const EXIT_TIMEOUT = 124
export const EXIT_NOT_FOUND = 127
