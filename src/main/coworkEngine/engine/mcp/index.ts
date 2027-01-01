// ============================================================================
// MCP HOST BARREL — embedded JSON-RPC 2.0 / Model Context Protocol surface
// ----------------------------------------------------------------------------
// handleRpc is the single entry point for inbound JSON-RPC traffic (single or
// batch); mcpToolCatalog exposes the curated tool set for display and bridging.
// ============================================================================

export { handleRpc, mcpToolCatalog, MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } from './host';
export type { RpcRequest, RpcResponse, RpcErrorShape, McpToolCatalogEntry } from './host';
export type { McpHostDeps, WorkspaceRef, Result, Err, Ok } from './types';
