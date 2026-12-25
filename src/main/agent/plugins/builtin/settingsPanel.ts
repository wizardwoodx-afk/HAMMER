/**
 * Demo plugin: contributes a settings-panel descriptor through the panel
 * registry seam.
 *
 * A descriptor is data, not UI code: the renderer decides how to draw it, so a
 * plugin cannot inject markup through this seam. Registering is an effect, so
 * disposing the kernel empties the panel list again.
 */
import { PANEL_REGISTRY_CAPABILITY, type PluginPanelRegistry } from '../seams'
import type { Plugin } from '../types'

export const SETTINGS_PANEL_PLUGIN_ID = 'selfimpulse.builtin.settings-panel'
export const PLUGINS_PANEL_ID = 'plugins'

export function settingsPanelPlugin(): Plugin {
  return {
    manifest: {
      id: SETTINGS_PANEL_PLUGIN_ID,
      version: '0.1.0',
      requires: [PANEL_REGISTRY_CAPABILITY]
    },
    setup(ctx) {
      const panels = ctx.require<PluginPanelRegistry>(PANEL_REGISTRY_CAPABILITY)
      ctx.effect(() =>
        panels.register({
          id: PLUGINS_PANEL_ID,
          title: 'Plugins',
          section: 'agent',
          order: 80
        })
      )
    }
  }
}
