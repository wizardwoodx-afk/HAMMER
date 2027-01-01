# Add a tool

Tools are plain objects (`AgentTool`) defined with `defineTool` from
`src/main/agent/tools/types.ts` and assembled into an engine's belt.

## Steps

1. **Define it** in a module under `src/main/agent/tools/` (or the owning
   domain). Use `defineTool({ name, title, description, schema, sideEffect,
   risk, approval, requiresCapability?, approvalReview?, execute })`. The zod
   `schema` becomes `inputSchema`; `execute` receives the parsed args and the
   `ToolContext` (task, workspace, roots, readRoots, approval TTL, artifacts).
   Never hand-roll argument parsing.
2. **Add it to the belt(s)** in `src/main/agent/tools/index.ts` - the
   `personalBelt` and/or `workBelt` arrays. Both engines only get it if both
   lists include it.
3. **Declare its pack and action class** in `TOOL_METADATA`
   (`src/main/engines/toolPacks.ts`): the `ToolPackId` and one of `read`,
   `local_reversible`, `stageable`, `irreversible`. A tool with no entry is
   treated as `core` + `irreversible`.
4. **Declare a capability requirement** if the tool needs a runtime capability
   (`workspace`, `shell`, `browser`, `artifacts`, `coding`): set
   `requiresCapability` on the tool, or add a name entry to
   `CAPABILITY_BY_TOOL` in `modeGate.ts` for legacy tools. `gateToolsForEngine`
   both filters the list and enforces the check inside `execute`.
5. **If it belongs to a new built-in group**, declare it in
   `src/main/inbuiltTools/registry.ts` (`userVisible: false` is a literal) and
   in the agent capability catalog (`agent/tools/toolCatalog.ts`). Built-in
   tools never get a settings pane.
6. **If it is a mechanism-service door** (the AGENTS.md list): add the service
   file + co-located test, a tool door in `agent/tools/`, registry entries in
   both mode lists, and a row in the AGENTS.md table.
7. **Test it** beside the module (`*.test.ts`) and run the affected suites:

       npx vitest run src/main/engines src/main/agent/tools

## Rules

- Paths go through `ctx.roots` / `ctx.readRoots` (already intersected with the
  engine's data boundary); never read a path the context did not grant.
- Approval is per tool (`never` / `policy` / `always`); use `approvalReview`
  to show the person exactly what will happen, especially for writes and
  irreversible actions.
- A tool returns a `ToolResult` (`content` plus optional `isError`); report a
  failure with `isError` instead of throwing.
