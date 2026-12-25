/** Built-in MCP tools: filesystem ops, sandbox exec, guarded http fetch, text utils. */
export { fileTools, resolveScoped, type FsToolOptions } from './file.js';
export { execTool, type ExecToolOptions } from './exec.js';
export { httpFetchTool, type HttpFetchToolOptions } from './http.js';
export { textTools } from './text.js';

import { fileTools } from './file.js';
import { execTool } from './exec.js';
import { httpFetchTool } from './http.js';
import { textTools } from './text.js';
import type { Tool } from '../tool.js';
import type { Sandbox } from '../../../core/agent/ports.js';

/** Assemble the default built-in toolset for a workspace + sandbox. */
export function defaultToolset(opts: {
  allowedRoots: string[];
  sandbox: Sandbox;
  allowedHosts?: string[];
  denyCommandSubstrings?: string[];
}): Tool[] {
  return [
    ...fileTools({ allowedRoots: opts.allowedRoots }),
    execTool({ sandbox: opts.sandbox, denySubstrings: opts.denyCommandSubstrings }),
    httpFetchTool({ allowedHosts: opts.allowedHosts ?? [] }),
    ...textTools(),
  ];
}
