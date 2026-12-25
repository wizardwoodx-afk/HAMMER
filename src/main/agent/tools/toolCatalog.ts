/**
 * Tool Catalog & Capability Registry — two-tier needs-based tool dispatch.
 *
 * Rather than registering all 130+ tools to the model regardless of need,
 * SelfImpulse organizes tools into capability groups:
 *
 *   1. Tier 1 (Core Always-On): The agent's primary belt (~17 tools for file
 *      ops, execution, web, planning and memory).
 *   2. Tier 2 (On-Demand Catalog): Specialized tool groups (coding, browser,
 *      documents, studio, enterprise, governance, worker, automation).
 *
 * The agent can query or activate on-demand groups via `request_capability`.
 */

import { z } from 'zod'
import { defineTool, type AgentTool, type ToolContext, type ToolResult } from './types'
import { inbuiltGroupNames } from '../../inbuiltTools'

export type CapabilityGroupId =
  | 'core'
  | 'coding'
  | 'browser'
  | 'documents'
  | 'studio'
  | 'enterprise'
  | 'governance'
  | 'worker'
  | 'automation'

export interface CapabilityGroupDefinition {
  id: CapabilityGroupId
  name: string
  description: string
  toolNames: readonly string[]
}

export const CAPABILITY_GROUPS: Record<CapabilityGroupId, CapabilityGroupDefinition> = {
  core: {
    id: 'core',
    name: 'Core Workspace Tools',
    description: 'Essential tools for files, terminal, web, planning and memory.',
    toolNames: [
      'list_files',
      'read_file',
      'write_file',
      'edit_file',
      'make_directory',
      'move_path',
      'delete_path',
      'search_files',
      'run_command',
      'run_checks',
      'web_fetch',
      'web_search',
      'update_plan',
      'exit_plan_mode',
      'react_to_message',
      'ask_user',
      'remember',
      'recall_memory',
      'delegate_to_subagent',
      'request_capability'
    ]
  },
  coding: {
    id: 'coding',
    name: 'Coding & Patching',
    description: 'Chunked reading, AST symbols, surgical diff application, and code repair.',
    toolNames: [
      'read_file_chunk',
      'apply_code_patch',
      'outline_symbols',
      'apply_changes',
      'list_archive',
      'extract_archive'
    ]
  },
  browser: {
    id: 'browser',
    name: 'Browser & Web Automation',
    description: 'Full browser control, visual inspection, stealth navigation, and DOM actuation.',
    toolNames: [
      'browser_open',
      'browser_click',
      'browser_type',
      'browser_select',
      'browser_press',
      'browser_scroll',
      'browser_extract',
      'browser_capture',
      'browser_back',
      'browser_wait',
      'browser_show',
      'stage_act',
      'stage_observe',
      'stage_extract',
      'stage_navigate',
      'browser_visual_act',
      'browser_task_controller_act',
      'browser_stealth_search'
    ]
  },
  documents: {
    id: 'documents',
    name: 'Office & Document Generation',
    description: 'Document reading, conversion, and creation of PDF, Word, Excel, and presentations.',
    toolNames: [
      'read_document',
      'convert_document',
      'create_document',
      'create_spreadsheet',
      'create_presentation',
      'create_pdf',
      'craft_apps_list',
      'craft_app_commands',
      'craft_app_run',
      'craft_app_convert',
      'craft_app_info',
      'craft_pdf',
      'craft_image'
    ]
  },
  studio: {
    id: 'studio',
    name: 'Creative Studio & Design',
    description: 'Image composition, video sequencing, audio mixing, vector design, and token compiling.',
    toolNames: [
      'studio_commands',
      'studio_run',
      'studio_stage_scene',
      'studio_compose_image',
      'studio_spreadsheet_op',
      'studio_design_vector',
      'studio_sequence_video',
      'studio_mix_audio',
      'studio_draft_cad',
      'studio_manipulate_pdf',
      'opendesign_compile_tokens',
      'opendesign_generate_prototype'
    ]
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise & ERP Integration',
    description: 'The owner\'s desk (orders, unpaid invoices, quotes, stock, machine stops, promises), ERPNext document management, query reporting, and Promey Agent UI.',
    toolNames: [
      'desk_read',
      'desk_save',
      'desk_followed_up',
      'erpnext_query',
      'erpnext_get_doc',
      'erpnext_create_doc',
      'erpnext_update_doc',
      'erpnext_submit_doc',
      'erpnext_run_report',
      'promey_generate_brief',
      'promey_triage_stream',
      'promey_request_approval',
      'promey_mask_credentials',
      'promey_scan_dlp',
      'promey_stream_agent_ui'
    ]
  },
  governance: {
    id: 'governance',
    name: 'Governance & Security Proofs',
    description: 'Belief verification, risk simulation, dual ledger status, and passport verification.',
    toolNames: [
      'rsirals_query_belief',
      'rsirals_evaluate_risk',
      'rsirals_simulate_action',
      'rsirals_diagnose_failure',
      'rsirals_publish_claim',
      'rsirals_acquire_task',
      'rsirals_evaluate_output',
      'rsirals_semantic_search',
      'rsirals_dual_ledger_status',
      'cowork_kinetic_actuate',
      'cowork_perceive_dom',
      'cowork_quarantine_check',
      'cowork_verify_passport',
      'cowork_check_blast_radius',
      'cowork_attest_proof',
      'cowork_isolate_memory',
      'cowork_distill_evolution'
    ]
  },
  worker: {
    id: 'worker',
    name: 'Digital Worker & GUI Grounding',
    description: 'Visual grounding, GUI actuation, research synthesis, and change requests.',
    toolNames: [
      'rook_visual_ground',
      'rook_gui_actuate',
      'rook_code_patch',
      'rook_permission_mode',
      'rook_create_change_request',
      'rook_synthesize_research',
      'rook_ask_clarification',
      'rook_package_deliverable'
    ]
  },
  automation: {
    id: 'automation',
    name: 'Automation & Knowledge Crawl',
    description: 'Autonomous routine scheduling, web crawling (Firecrawl), credential vault, and skills.',
    toolNames: [
      'autonomous_schedule_routine',
      'autonomous_trigger_event',
      'autonomous_list_routines',
      'autonomous_cancel_routine',
      'firecrawl_scrape_docs',
      'firecrawl_crawl_docs',
      'firecrawl_map_docs',
      'context_spine_search',
      'context_spine_verify_citation',
      'vault_list_logins',
      'vault_save_login',
      'browser_open_authenticated',
      'browser_parallel_act',
      'work_discovery_scan',
      'work_discovery_propose',
      'marketplace_list_plugins',
      'marketplace_install_plugin',
      'marketplace_installed_list',
      'attendant_review',
      'attendant_record',
      'attendant_forget',
      'auto_save_skill',
      'read_skill',
      'list_skills',
      'marketspace_search',
      'marketspace_read',
      'marketspace_install',
      'marketspace_apply',
      'list_library_pages',
      'read_library_page',
      'review_library_page'
    ]
  }
}

/** Active on-demand capability groups per task/session */
const activeCapabilityGroupsByTask = new Map<string, Set<CapabilityGroupId>>()

export function getActiveCapabilityGroups(taskId: string): Set<CapabilityGroupId> {
  return activeCapabilityGroupsByTask.get(taskId) ?? new Set<CapabilityGroupId>()
}

export function activateCapabilityGroup(taskId: string, group: CapabilityGroupId): void {
  const current = activeCapabilityGroupsByTask.get(taskId) ?? new Set<CapabilityGroupId>()
  current.add(group)
  activeCapabilityGroupsByTask.set(taskId, current)
}

export function clearActiveCapabilityGroups(taskId: string): void {
  activeCapabilityGroupsByTask.delete(taskId)
}

/** Filter tools down to those in the requested capability groups */
export function filterToolsByCapabilities(
  allTools: AgentTool[],
  groups: CapabilityGroupId[]
): AgentTool[] {
  const allowedNames = new Set<string>()
  for (const group of groups) {
    const def = CAPABILITY_GROUPS[group]
    if (def) {
      for (const name of def.toolNames) {
        allowedNames.add(name)
      }
    }
  }
  return allTools.filter((tool) => allowedNames.has(tool.name))
}

/** Tool allowing the model to list or activate capability groups on demand */
export const requestCapabilityTool = defineTool({
  name: 'request_capability',
  title: 'Request or Activate Capability Group',
  description:
    `Query the on-demand tool catalog and activate a specialized capability group (${inbuiltGroupNames(true).join(', ')}) when the core toolbelt is insufficient.`,
  sideEffect: 'none',
  schema: z.object({
    action: z
      .enum(['list', 'activate'])
      .describe("'list' to see all available capability groups and their tools; 'activate' to enable a specific group for this turn/phase."),
    group: z
      .enum(['coding', 'browser', 'documents', 'studio', 'enterprise', 'governance', 'worker', 'automation'])
      .optional()
      .describe('The capability group to activate (required when action is activate).')
  }),
  execute: async (args, ctx: ToolContext): Promise<ToolResult> => {
    if (args.action === 'list') {
      const summary = Object.values(CAPABILITY_GROUPS)
        .filter((g) => g.id !== 'core')
        .map((g) =>
          `• ${g.id} (${g.name}): ${g.description}\n  Tools: ${g.toolNames.slice(0, 6).join(', ')}${g.toolNames.length > 6 ? ` (+${g.toolNames.length - 6} more)` : ''}`
        )
        .join('\n\n')

      return {
        content: `Available Capability Groups in Catalog:\n\n${summary}\n\nTo activate a group directly, call request_capability with action: "activate" and group: "<id>".`
      }
    }

    if (!args.group) {
      return {
        content: 'Error: activating a capability group requires specifying the "group" parameter.',
        isError: true
      }
    }

    const groupDef = CAPABILITY_GROUPS[args.group]
    if (!groupDef) {
      return {
        content: `Error: unknown capability group "${args.group}".`,
        isError: true
      }
    }

    activateCapabilityGroup(ctx.task.id, args.group)

    return {
      content: `Capability group "${groupDef.name}" (${args.group}) activated for this task phase. Tools unlocked: ${groupDef.toolNames.join(', ')}.`
    }
  }
})
