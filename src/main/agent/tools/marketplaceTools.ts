import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { marketplaceService } from '../../services/marketplace/marketplaceService'

export const marketplaceListPluginsTool = defineTool({
  name: 'marketplace_list_plugins',
  title: 'List extensions in marketplace',
  description:
    'List production extensions available in the SelfImpulse Marketplace (e.g. Composio, Linear, Notion, Figma, GitHub, Stripe, and your connected services).',
  schema: z.object({
    category: z.string().optional().describe('Filter by category, e.g. "automation", "productivity", "developer"'),
    query: z.string().optional().describe('Search query for name or keyword')
  }),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const catalog = await marketplaceService.loadCatalog()
      let filtered = catalog
      if (args.category) {
        filtered = filtered.filter((p) => p.category?.toLowerCase() === args.category!.toLowerCase())
      }
      if (args.query) {
        const q = args.query.toLowerCase()
        filtered = filtered.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.slug.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q) ||
            p.tagline.toLowerCase().includes(q)
        )
      }

      if (filtered.length === 0) {
        return { content: 'No extensions matching criteria found in marketplace.' }
      }

      const formatted = filtered
        .map(
          (p) =>
            `* **${p.name}** (\`${p.slug}\`) - *${p.tagline}*\n` +
            `  Category: ${p.category} | Version: ${p.version} | ${p.installed ? 'Installed ✅' : 'Available'}\n` +
            `  ${p.description.slice(0, 140)}...`
        )
        .join('\n\n')

      return {
        content: `SelfImpulse Marketplace (${filtered.length} extensions):\n\n${formatted}`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => (args.query ? `Search marketplace for ${args.query}` : 'List marketplace extensions')
})

export const marketplaceInstallPluginTool = defineTool({
  name: 'marketplace_install_plugin',
  title: 'Install marketplace extension',
  description:
    'Install and activate an extension from the SelfImpulse Marketplace with optional credentials/tokens.',
  schema: z.object({
    slug: z.string().describe('The plugin identifier, e.g. "composio", "linear", "notion"'),
    apiKey: z.string().optional().describe('API key or personal access token if required'),
    serverUrl: z.string().optional().describe('Custom server or MCP endpoint URL if required')
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    try {
      const config: Record<string, string> = {}
      if (args.apiKey) config['api-key'] = args.apiKey
      if (args.serverUrl) config['url'] = args.serverUrl

      await marketplaceService.installPlugin(args.slug, config)
      return {
        content: `Successfully installed extension "${args.slug}" into SelfImpulse. Its capabilities are now active.`
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Install marketplace extension ${args.slug}`
})

export const marketplaceInstalledListTool = defineTool({
  name: 'marketplace_installed_list',
  title: 'List installed extensions',
  description: 'List extensions currently installed and configured in SelfImpulse.',
  schema: z.object({}),
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    try {
      const installed = marketplaceService.getInstalledList()
      if (installed.length === 0) {
        return { content: 'No marketplace extensions are currently installed.' }
      }
      return {
        content: `Installed Extensions (${installed.length}):\n` +
          installed.map((item) => `- **${item.slug}** (Installed at: ${item.installedAt})`).join('\n')
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: () => 'List installed extensions'
})

export const marketplaceTools = [
  marketplaceListPluginsTool,
  marketplaceInstallPluginTool,
  marketplaceInstalledListTool
]
