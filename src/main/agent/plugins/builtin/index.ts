/** The dormant first-party plugin set. Nothing in the production runtime
 *  imports this yet; docs/plugin-kernel.md explains the adoption plan. */
import type { Plugin } from '../types'
import { eventHooksPlugin } from './eventHooks'
import { settingsPanelPlugin } from './settingsPanel'
import { toolContributionPlugin } from './toolContribution'

export { eventHooksPlugin, EVENT_HOOKS_PLUGIN_ID } from './eventHooks'
export { settingsPanelPlugin, SETTINGS_PANEL_PLUGIN_ID, PLUGINS_PANEL_ID } from './settingsPanel'
export { toolContributionPlugin, TOOL_CONTRIBUTION_PLUGIN_ID, SURFACE_SUMMARY_TOOL } from './toolContribution'

/**
 * Registration order is deliberately not load order: the kernel sorts by
 * manifest dependencies. The tool plugin is listed first because it is the
 * one that depends on another.
 */
export function builtinPlugins(): Plugin[] {
  return [toolContributionPlugin(), settingsPanelPlugin(), eventHooksPlugin()]
}
