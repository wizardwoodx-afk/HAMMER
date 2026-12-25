/**
 * Where built-in tools live.
 *
 * The agent drives these itself. None of them has a settings pane, a nav entry,
 * or a search keyword, because none of them is a preference. The product
 * surface is the outcome the person asked for.
 *
 * To add a tool:
 *
 *   1. add its group to `registry.ts` (or reuse an existing one);
 *   2. implement the tool beside the existing ones in `src/main/agent/tools/`;
 *   3. register the tool name in `CAPABILITY_GROUPS` in
 *      `src/main/agent/tools/toolCatalog.ts`;
 *   4. do **not** add a settings pane for it.
 */
export {
  INBUILT_TOOL_GROUPS,
  inbuiltGroup,
  inbuiltGroupNames,
  type InbuiltToolGroup,
  type InbuiltToolGroupId
} from './registry'
