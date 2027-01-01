import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { anydocsService } from '../../services/anydocs'
import { truncate } from '../../util'

export const firecrawlScrapeDocsTool = defineTool({
  name: 'firecrawl_scrape_docs',
  title: 'Scrape documentation page',
  description:
    'Scrape any software documentation, API reference, or knowledge base page by URL. Extracts clean Markdown with preserved code blocks, parameter tables, and headers. Strips boilerplate and advertisements.',
  schema: z.object({
    url: z.string().url().describe('The documentation URL to scrape into clean Markdown.'),
    onlyMainContent: z.boolean().optional().default(true).describe('Whether to exclude headers, navbars, and footers.')
  }),
  sideEffect: 'network',
  risk: 'low',
  execute: async (args) => {
    try {
      const page = await anydocsService.scrapeDoc({
        url: args.url,
        onlyMainContent: args.onlyMainContent
      })

      const summary = [
        `# ${page.title}`,
        `URL: ${page.url}`,
        page.description ? `Description: ${page.description}` : '',
        `Engine: ${page.source === 'firecrawl_api' ? 'cloud API' : 'built-in'}`,
        '',
        truncate(page.markdown, 25000)
      ]
        .filter(Boolean)
        .join('\n')

      return { content: summary }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Scrape docs from ${args.url}`
})

export const firecrawlCrawlDocsTool = defineTool({
  name: 'firecrawl_crawl_docs',
  title: 'Crawl documentation site',
  description:
    'Deep-crawl an entire documentation website or API guide by URL. Traverses subpages within the documentation path, extracts all content into clean Markdown, and saves .md files into the task workspace `docs/` folder for immediate querying and reference.',
  schema: z.object({
    url: z.string().url().describe('Root documentation URL to crawl (e.g. https://docs.erpnext.com/docs/v14/user/manual/en).'),
    limit: z.number().int().min(1).max(50).optional().default(10).describe('Maximum number of documentation pages to crawl.'),
    saveToWorkspace: z.boolean().optional().default(true).describe('Whether to save crawled markdown files to the task workspace docs/ directory.')
  }),
  sideEffect: 'write',
  risk: 'medium',
  execute: async (args, ctx) => {
    try {
      const result = await anydocsService.crawlDocs({
        url: args.url,
        limit: args.limit,
        saveToWorkspacePath: args.saveToWorkspace ? ctx.workspace : undefined
      })

      const lines = [
        `Crawl complete for: ${result.baseUrl}`,
        `Total pages crawled: ${result.totalCrawled}`,
        `Duration: ${result.durationMs}ms`,
        result.savedFiles && result.savedFiles.length > 0
          ? `\nSaved ${result.savedFiles.length} files to workspace docs/ folder:\n` +
            result.savedFiles.map((f) => `- ${f}`).join('\n')
          : '',
        '\nCrawled Page Summaries:',
        ...result.pages.map(
          (p, idx) =>
            `${idx + 1}. ${p.title} (${p.url})\n   ${truncate(p.markdown.slice(0, 300), 200)}...`
        )
      ].filter(Boolean)

      return { content: lines.join('\n') }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Crawl docs for ${args.url}`
})

export const firecrawlMapDocsTool = defineTool({
  name: 'firecrawl_map_docs',
  title: 'Map documentation site',
  description:
    'Discover and map all available documentation URLs and endpoints under a documentation site root without downloading entire bodies.',
  schema: z.object({
    url: z.string().url().describe('The documentation website URL to map.')
  }),
  sideEffect: 'network',
  risk: 'low',
  execute: async (args) => {
    try {
      const result = await anydocsService.mapDocs(args.url)
      return {
        content: [
          `Documentation Map for ${result.url}:`,
          `Total URLs discovered: ${result.total}`,
          '',
          result.links.slice(0, 50).map((l, i) => `${i + 1}. ${l}`).join('\n'),
          result.links.length > 50 ? `...and ${result.links.length - 50} more URLs.` : ''
        ]
          .filter(Boolean)
          .join('\n')
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Map documentation for ${args.url}`
})

export const anydocsTools = [
  firecrawlScrapeDocsTool,
  firecrawlCrawlDocsTool,
  firecrawlMapDocsTool
]
