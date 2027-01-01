/**
 * SelfImpulse — enterprise tool names.
 *
 * The fleet compiler binds a position's skills only to tools that really
 * exist, so this set names the enterprise surface this build ships: the
 * ERPNext document tools registered in `src/main/agent/tools/erpnextTools.ts`.
 * Keep it in step with that registry when an enterprise tool is added there.
 */

export const ENTERPRISE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'erpnext_query',
  'erpnext_get_doc',
  'erpnext_create_doc',
  'erpnext_update_doc',
  'erpnext_submit_doc',
  'erpnext_run_report'
])
