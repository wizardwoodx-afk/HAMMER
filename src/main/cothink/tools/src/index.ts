/**
 * @co-think/tools — tool interfaces and the safe core tool set.
 */

export * from "./core/registry.js";
export * from "./fs/diff.js";
export * from "./fs/fs-capability.js";
export * from "./fs/staged-writer.js";
export * from "./fs/fs-tools.js";
export * from "./analysis/analysis-tools.js";
export * from "./analysis/document-intelligence.js";
export * from "./web/fetch-tool.js";
export * from "./mcp/connector.js";
export * from "./mcp/sse-transport.js";
export * from "./remote/adapters.js";
export * from "./engine/tool-runner.js";
export * from "./engine/builtin-tools.js";

import { FsListTool, FsReadTool, FsSearchTool, FsCreateTool, FsEditTool, FsMoveTool, FsDeleteTool } from "./fs/fs-tools.js";
import { FsStatTool, FsHashTool, FsTreeTool, TableParseTool, JsonQueryTool, TextExtractTool } from "./analysis/analysis-tools.js";
import { NetFetchTool } from "./web/fetch-tool.js";
import { ScopedFs } from "./fs/fs-capability.js";
import { StagedWriter } from "./fs/staged-writer.js";
import { ToolRegistry } from "./core/registry.js";
import type { Capability } from "@co-think/contracts";

export interface BuiltinToolOptions {
  readonly capabilities: readonly Capability[];
  readonly networkFetchAllowed: boolean;
  readonly networkAllowedHosts?: readonly string[];
}

/**
 * Compose the standard builtin registry for a given set of capabilities.
 * The same ScopedFs/StagedWriter pair backs all FS tools so staged writes
 * are consistent across create/edit.
 */
export function buildBuiltinRegistry(options: BuiltinToolOptions): {
  readonly registry: ToolRegistry;
  readonly scopedFs: ScopedFs;
  readonly writer: StagedWriter;
} {
  const scopedFs = new ScopedFs(options.capabilities);
  const writer = new StagedWriter(scopedFs);
  const registry = new ToolRegistry();
  registry.register(new FsListTool(scopedFs));
  registry.register(new FsReadTool(scopedFs));
  registry.register(new FsSearchTool(scopedFs));
  registry.register(new FsCreateTool(scopedFs, writer));
  registry.register(new FsEditTool(scopedFs, writer));
  registry.register(new FsMoveTool(scopedFs));
  registry.register(new FsDeleteTool(scopedFs));
  registry.register(new FsStatTool(scopedFs));
  registry.register(new FsHashTool(scopedFs));
  registry.register(new FsTreeTool(scopedFs));
  registry.register(new TableParseTool(scopedFs));
  registry.register(new JsonQueryTool(scopedFs));
  registry.register(new TextExtractTool(scopedFs));
  registry.register(new NetFetchTool({ allowedHosts: options.networkAllowedHosts }), {
    enabled: options.networkFetchAllowed,
  });
  return { registry, scopedFs, writer };
}
