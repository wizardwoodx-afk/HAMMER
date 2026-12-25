/**
 * The tools module barrel (F2 — typed tool layer, Spec §3.2).
 *
 * Public surface, grouped:
 *
 * - **Factory**: {@link createBuiltins} — the only entry the composition
 *   root needs.
 * - **Registry**: the concrete implementation, prompt-block rendering and
 *   the dynamic `tool.search` capability.
 * - **Contracts**: dependency ports (`ToolDeps`, `CommandPolicy`,
 *   `McpServerPolicy`) and helpers.
 * - **Builtins**: per-family factories (fs, shell, web, git, reason,
 *   explore, notes) for granular composition and tests.
 * - **Internals with public value**: path confinement, semver, arg-shape
 *   extraction and the diff engine (used by verifier/executor tests and
 *   the skill system's patch pipeline).
 * - **MCP**: client, config loading, JSON-RPC framing and the interactive
 *   process ports the shell implements.
 *
 * Nothing here imports other feature modules — only `../shared`,
 * `../host` and local files (CONVENTIONS §2).
 */

// -- factory ------------------------------------------------------------------

export { createBuiltins } from "./createBuiltins";
export type { BuiltinToolBundle, BuiltinMcpSurface, CreateBuiltinsOptions } from "./createBuiltins";
export { builtinToolNames } from "./createBuiltins";

// -- registry -------------------------------------------------------------------

export { ToolRegistryImpl, createToolSearchTool, registerAll, toPromptBlock, toCatalogIndex, toReadOnlyPromptBlock, maskToReadOnly, digestByFamily, familyOf } from "./registry";
export type { RegistryChange } from "./registry";

// -- contracts --------------------------------------------------------------------

export type { ToolDeps, CommandPolicy, McpServerPolicy, Stopwatch } from "./types";
export { allowAllCommands, allowAllMcpServers, commandPolicyOf, mcpPolicyOf, toolError, toolOk, formatBytes, defineTool, validateToolDeps, stopwatch, BUILTIN_TOOL_VERSION } from "./types";

// -- path confinement ---------------------------------------------------------------

export { resolveWithin, assertWithin, relWithin, isWithin, joinPath, dirname, basename, hasTrailingSlash } from "./pathGuard";
export type { PathGuardResult, PathWithin, PathEscape } from "./pathGuard";

// -- semver ---------------------------------------------------------------------------

export { parseSemver, parseSemverOrThrow, compareSemver, semverEquals, satisfiesRange, compatibleVersion } from "./semver";
export type { SemVer } from "./semver";

// -- arg shapes --------------------------------------------------------------------------

export { zodToArgShape, exampleInvocation, formatExampleInvocation, summarizeArgShape } from "./argShape";
export type { ArgShape, ArgFieldShape } from "./argShape";

// -- diff engine ---------------------------------------------------------------------------

export { parseUnifiedDiff, stripDiffPathPrefix, targetPathOf, isCreation, isDeletion } from "./diff/parsePatch";
export type { DiffLine, ParsedHunk, ParsedDiffFile, ParsePatchResult, ParsePatchError } from "./diff/parsePatch";
export { applyPatchToContent, levenshtein, lineDistanceRatio, diffStatsOf } from "./diff/applyPatch";
export type { PatchConflict, ApplyPatchResult, ApplyPatchOptions, DiffStats } from "./diff/applyPatch";

// -- builtin families -------------------------------------------------------------------------

export { createClassifyTools, createClassifyFileTool, createClassifyTreeTool } from "./builtins/classify";
export type { ClassifyFileResult, ClassifyTreeResult } from "./builtins/classify";
export { createFsTools, createFsReadTool, createFsWriteTool, createFsListTool, createFsStatTool, createFsPatchTool, createFsMoveTool } from "./builtins/fs";
export { createShellTools, createShellRunTool, createShellWhichTool, runGuardedCommand, formatCommandForDisplay, interpretExitCode } from "./builtins/shell";
export { createWebTools, createWebSearchTool, createWebFetchTool } from "./builtins/web";
export { createGitTools, createGitStatusTool, createGitDiffTool, createGitCommitTool } from "./builtins/git";
export { createReasonTools, createLlmReasonTool, findUnresolvedReferences, extractJsonPayload } from "./builtins/reason";
export { createExploreTools, createExploreQueryTool, createExploreTreeTool, matchGlob } from "./builtins/explore";
export { createNotesTools, createNotesReadTool, createNotesAppendTool, createTodoReadTool, scratchpadFile } from "./builtins/notes";

// -- MCP -----------------------------------------------------------------------------------------

export { McpClient, McpToolManager, HttpJsonRpcConnection, jsonSchemaToZod, loadMcpConfig, configPathOf, wrapMcpTool } from "./mcp/client";
export type { McpServerConfig, McpConfig, LoadMcpConfigResult, McpConnectOutcome, McpToolDescriptor, McpServerInfo, McpServerCapabilities } from "./mcp/client";
export { McpStdioConnection, MCP_PROTOCOL_VERSION, MCP_CLIENT_INFO, MCP_DEFAULT_TIMEOUT_MS, parseJsonRpcLine } from "./mcp/jsonRpc";
export type { InteractiveProcess, McpTransportHost, JsonRpcConnection, JsonRpcRequest, JsonRpcResponse, JsonRpcNotification, JsonRpcErrorShape, JsonRpcCallResult } from "./mcp/jsonRpc";
