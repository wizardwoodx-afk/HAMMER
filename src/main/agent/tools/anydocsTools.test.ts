import { describe, expect, it, vi } from 'vitest'
import {
  firecrawlScrapeDocsTool,
  firecrawlCrawlDocsTool,
  firecrawlMapDocsTool
} from './anydocsTools'
import { anydocsService } from '../../services/anydocs'
import type { ToolContext } from './types'

describe('anydocsTools', () => {
  it('firecrawl_scrape_docs executes correctly and returns markdown summary', async () => {
    vi.spyOn(anydocsService, 'scrapeDoc').mockResolvedValueOnce({
      url: 'https://docs.erpnext.com/api',
      title: 'ERPNext API Reference',
      description: 'API docs for resources and endpoints.',
      markdown: '# Overview\n\nUse endpoints to read doctypes.',
      source: 'builtin_offline_engine'
    })

    const result = await firecrawlScrapeDocsTool.execute(
      { url: 'https://docs.erpnext.com/api', onlyMainContent: true },
      { workspace: 'C:/mock/workspace', task: { id: 'test-task' } } as unknown as ToolContext
    )

    expect(result.content).toContain('ERPNext API Reference')
    expect(result.content).toContain('# Overview')
    expect(result.content).toContain('Engine: built-in')
  })

  it('firecrawl_crawl_docs crawls and summarizes pages', async () => {
    vi.spyOn(anydocsService, 'crawlDocs').mockResolvedValueOnce({
      baseUrl: 'https://docs.erpnext.com',
      totalCrawled: 2,
      pages: [
        {
          url: 'https://docs.erpnext.com/page1',
          title: 'Page 1',
          markdown: '# Page 1 content',
          source: 'builtin_offline_engine'
        },
        {
          url: 'https://docs.erpnext.com/page2',
          title: 'Page 2',
          markdown: '# Page 2 content',
          source: 'builtin_offline_engine'
        }
      ],
      savedFiles: ['C:/mock/workspace/docs/01-Page-1.md', 'C:/mock/workspace/docs/02-Page-2.md'],
      durationMs: 450
    })

    const result = await firecrawlCrawlDocsTool.execute(
      { url: 'https://docs.erpnext.com', limit: 2, saveToWorkspace: true },
      { workspace: 'C:/mock/workspace', task: { id: 'test-task' } } as unknown as ToolContext
    )

    expect(result.content).toContain('Total pages crawled: 2')
    expect(result.content).toContain('01-Page-1.md')
    expect(result.content).toContain('Page 1')
  })

  it('firecrawl_map_docs maps documentation URLs', async () => {
    vi.spyOn(anydocsService, 'mapDocs').mockResolvedValueOnce({
      url: 'https://docs.erpnext.com',
      links: [
        'https://docs.erpnext.com/intro',
        'https://docs.erpnext.com/auth',
        'https://docs.erpnext.com/models'
      ],
      total: 3
    })

    const result = await firecrawlMapDocsTool.execute(
      { url: 'https://docs.erpnext.com' },
      { workspace: 'C:/mock/workspace', task: { id: 'test-task' } } as unknown as ToolContext
    )

    expect(result.content).toContain('Total URLs discovered: 3')
    expect(result.content).toContain('https://docs.erpnext.com/intro')
  })
})
