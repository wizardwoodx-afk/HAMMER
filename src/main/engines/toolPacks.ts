/**
 * Per-tool metadata: which pack a tool belongs to and how reversible it is.
 *
 * This is a registry beside the tool definitions, not a rewrite of them: no
 * tool is renamed, and a tool's behaviour is unchanged. The entries exist so
 * `effectiveTools()` can intersect a coworker's toolbelt with its engine's
 * allowed packs, and so the approval layer can treat an action by its class.
 *
 * An action class says what a mistake costs:
 *
 *   read              reads only                         -> runs automatically
 *   local_reversible  changes local files, undoable      -> snapshot/copy first
 *   stageable         outward action that can be held    -> outbox with a hold
 *   irreversible      cannot be undone                   -> exact preview + approval
 *
 * A tool with no entry, or an entry with no class, is `irreversible`. That is
 * the safe default on purpose: an unknown tool is assumed to be the loudest
 * kind, never the quietest.
 */
import type { ToolPackId } from '@shared/engines/schema'

export type ToolActionClass = 'read' | 'local_reversible' | 'stageable' | 'irreversible'

export interface ToolMetadata {
  pack: ToolPackId
  actionClass: ToolActionClass
}

/** The safe reading of any tool: unknown means it cannot be undone. */
export const UNKNOWN_TOOL_METADATA: ToolMetadata = {
  pack: 'core',
  actionClass: 'irreversible'
}

const read = (pack: ToolPackId): ToolMetadata => ({ pack, actionClass: 'read' })
const local = (pack: ToolPackId): ToolMetadata => ({ pack, actionClass: 'local_reversible' })
const stage = (pack: ToolPackId): ToolMetadata => ({ pack, actionClass: 'stageable' })
const hard = (pack: ToolPackId): ToolMetadata => ({ pack, actionClass: 'irreversible' })

/**
 * Tool id -> metadata, for every built-in tool.
 *
 * Packs are the general-purpose groups from the engine spec; they are not the
 * same thing as `CAPABILITY_GROUPS` in `agent/tools/toolCatalog.ts` (which is
 * about on-demand activation), though both describe the same toolbelt.
 */
export const TOOL_METADATA: Readonly<Record<string, ToolMetadata>> = {
  /* ── core: files inside the boundary ─────────────────────────────────── */
  list_files: read('core'),
  read_file: read('core'),
  search_files: read('core'),
  read_file_chunk: read('core'),
  outline_symbols: read('core'),
  write_file: local('core'),
  edit_file: local('core'),
  make_directory: local('core'),
  move_path: local('core'),
  apply_changes: local('core'),
  apply_code_patch: local('core'),
  list_archive: read('core'),
  extract_archive: local('core'),
  delete_path: hard('core'),
  update_plan: local('core'),
  desk_read: read('core'),
  desk_save: local('core'),
  desk_followed_up: local('core'),
  exit_plan_mode: local('core'),
  ask_user: read('core'),
  apps_find: read('core'),
  apps_read: read('core'),
  apps_run: hard('core'),
  delegate_to_subagent: stage('core'),
  request_capability: read('core'),

  /* ── terminal ───────────────────────────────────────────────────────── */
  run_command: hard('terminal'),
  run_checks: hard('terminal'),
  job_output: read('terminal'),
  job_stop: local('terminal'),
  studio_commands: hard('terminal'),
  studio_run: hard('terminal'),

  /* ── messaging: reaching other people ───────────────────────────────── */
  /* Workforce management is core work, not messaging: the teammate tools
   * exist in every engine (the work engine turns messaging off). */
  teammate: stage('core'),
  teammate_routine: stage('core'),

  /* ── calendar and reminders ─────────────────────────────────────────── */
  schedule_reminder: stage('calendar'),

  /* ── browser ────────────────────────────────────────────────────────── */
  browser_open: read('browser'),
  browser_click: stage('browser'),
  browser_type: stage('browser'),
  browser_select: stage('browser'),
  browser_press: stage('browser'),
  browser_scroll: read('browser'),
  browser_extract: read('browser'),
  browser_capture: read('browser'),
  browser_back: read('browser'),
  browser_wait: read('browser'),
  browser_show: read('browser'),
  browser_visual_act: stage('browser'),
  browser_task_controller_act: stage('browser'),
  browser_stealth_search: read('browser'),
  browser_open_authenticated: stage('browser'),
  browser_parallel_act: stage('browser'),
  stage_act: stage('browser'),
  stage_observe: read('browser'),
  stage_extract: read('browser'),
  stage_navigate: read('browser'),
  proceeder_browser_search: read('browser'),
  proceeder_browser_open: read('browser'),
  proceeder_browser_act: stage('browser'),
  web_fetch: read('research'),
  web_search: read('research'),

  /* ── research and briefing ─────────────────────────────────────────── */
  save_research_finding: local('research'),
  list_research_findings: read('research'),
  context_spine_search: read('research'),
  context_spine_verify_citation: read('research'),
  firecrawl_scrape_docs: read('research'),
  firecrawl_crawl_docs: read('research'),
  firecrawl_map_docs: read('research'),

  /* ── documents ─────────────────────────────────────────────────────── */
  read_document: read('documents'),
  read_xlsx: read('documents'),
  read_docx: read('documents'),
  read_pdf: read('documents'),
  pdf_info: read('documents'),
  convert_document: local('documents'),
  create_document: local('documents'),
  create_spreadsheet: local('documents'),
  create_presentation: local('documents'),
  create_pdf: local('documents'),
  write_docx: local('documents'),
  write_xlsx: local('documents'),
  write_pptx: local('documents'),
  write_markdown: local('documents'),
  craft_apps_list: read('documents'),
  craft_app_commands: read('documents'),
  craft_app_run: local('documents'),
  craft_app_convert: local('documents'),
  craft_app_info: read('documents'),
  craft_pdf: local('documents'),
  craft_image: local('documents'),

  /* ── data: comparing, reconciling, summarising ──────────────────────── */
  studio_spreadsheet_op: local('data'),
  compute_drivers: read('data'),

  /* ── photos and creative output ─────────────────────────────────────── */
  studio_stage_scene: local('photos'),
  studio_compose_image: local('photos'),
  studio_design_vector: local('photos'),
  studio_sequence_video: local('photos'),
  studio_mix_audio: local('photos'),
  studio_draft_cad: local('photos'),
  studio_manipulate_pdf: local('documents'),
  opendesign_compile_tokens: local('photos'),
  opendesign_generate_prototype: local('photos'),

  /* ── email_work ────────────────────────────────────────────────────── */
  erpnext_query: read('email_work'),
  erpnext_get_doc: read('email_work'),
  erpnext_create_doc: local('email_work'),
  erpnext_update_doc: local('email_work'),
  erpnext_submit_doc: stage('email_work'),
  erpnext_run_report: read('email_work'),
  promey_generate_brief: local('email_work'),
  promey_triage_stream: read('email_work'),
  promey_request_approval: stage('email_work'),
  promey_mask_credentials: read('email_work'),
  promey_scan_dlp: read('email_work'),
  promey_stream_agent_ui: local('email_work'),

  /* ── notes and memory ──────────────────────────────────────────────── */
  remember: local('notes'),
  recall_memory: read('notes'),
  memory_reflect: read('notes'),
  forget_memory: hard('notes'),
  secure_memory: local('notes'),
  list_library_pages: read('notes'),
  read_library_page: read('notes'),
  review_library_page: stage('notes'),
  auto_save_skill: local('notes'),
  read_skill: read('notes'),
  list_skills: read('notes'),
  marketspace_search: read('notes'),
  marketspace_read: read('notes'),
  marketspace_install: local('notes'),
  marketspace_apply: local('notes'),

  /* ── work connectors and adapters ──────────────────────────────────── */
  run_app_adapter: stage('core'),
  app_adapter_history: read('core'),
  manage_app_resource: stage('core'),
  manage_context_bundles: local('core'),
  manage_app_instances: stage('core'),
  manage_mcp_hosts: stage('core'),
  external_adapters: stage('core'),

  /* ── governance and verification ───────────────────────────────────── */
  cowork_kinetic_actuate: hard('core'),
  cowork_perceive_dom: read('core'),
  cowork_quarantine_check: read('core'),
  cowork_verify_passport: read('core'),
  cowork_check_blast_radius: read('core'),
  cowork_attest_proof: local('core'),
  cowork_isolate_memory: local('core'),
  cowork_distill_evolution: local('core'),
  cowork_orchestrate: stage('core'),
  rsirals_query_belief: read('core'),
  rsirals_evaluate_risk: read('core'),
  rsirals_simulate_action: read('core'),
  rsirals_diagnose_failure: read('core'),
  rsirals_publish_claim: local('core'),
  rsirals_acquire_task: local('core'),
  rsirals_evaluate_output: read('core'),
  rsirals_semantic_search: read('core'),
  rsirals_dual_ledger_status: read('core'),
  outcome_verify: read('core'),
  rewind_guard: local('core'),
  agent_authority: read('core'),
  portable_memory: local('core'),
  sensitivity_route: read('core'),
  flight_record: read('core'),
  goal_graph: local('core'),
  run_journal: read('core'),
  wake_queue: local('core'),
  tool_trust: local('core'),
  credential_proxy: read('core'),
  agent_iam: read('core'),
  mandate: read('core'),
  effect_outbox: read('core'),
  skill_learning: local('core'),
  subagent_spawn: stage('core'),
  subagent_call: stage('core'),
  subagent_answer: read('core'),
  subagent_settle: read('core'),

  /* ── worker: GUI grounding and desktop input ──────────────────────── */
  rook_visual_ground: read('core'),
  rook_gui_actuate: hard('terminal'),
  rook_code_patch: local('core'),
  rook_permission_mode: local('core'),
  rook_create_change_request: stage('core'),
  rook_synthesize_research: read('research'),
  rook_ask_clarification: read('core'),
  rook_package_deliverable: local('documents'),
  proceeder_run: hard('terminal'),
  proceeder_observe: read('core'),
  proceeder_stop: local('core'),
  proceeder_status: read('core'),
  computer_screenshot: read('core'),
  computer_windows: read('core'),
  computer_focus_window: read('core'),
  computer_click: hard('terminal'),
  computer_scroll: hard('terminal'),
  computer_hotkey: hard('terminal'),
  computer_type: hard('terminal'),
  computer_handoff: stage('core'),

  /* ── automation, discovery and marketplace ────────────────────────── */
  autonomous_schedule_routine: local('calendar'),
  autonomous_trigger_event: local('calendar'),
  autonomous_list_routines: read('calendar'),
  autonomous_cancel_routine: local('calendar'),
  work_discovery_scan: read('research'),
  work_discovery_propose: stage('research'),
  marketplace_list_plugins: read('core'),
  marketplace_install_plugin: local('core'),
  marketplace_installed_list: read('core'),
  attendant_review: local('notes'),
  attendant_record: local('notes'),
  attendant_forget: hard('notes'),
  vault_list_logins: read('core'),
  vault_save_login: local('core')
}

/** Metadata for one tool id; a stranger is core + irreversible. */
export function toolMetadata(toolId: string): ToolMetadata {
  return TOOL_METADATA[toolId] ?? UNKNOWN_TOOL_METADATA
}

/** The action class of one tool id, defaulting to the loudest one. */
export function actionClassOf(toolId: string): ToolActionClass {
  return toolMetadata(toolId).actionClass
}

/** The pack of one tool id. */
export function packOf(toolId: string): ToolPackId {
  return toolMetadata(toolId).pack
}
