import { afterEach, describe, expect, it } from 'vitest'
import { pluginPanels, pluginTools, startPluginHost, stopPluginHost } from './host'
import { SURFACE_SUMMARY_TOOL } from './builtin'

describe('the live plugin host', () => {
  afterEach(() => stopPluginHost())

  it('loads the first-party set and exposes its tool and panel', () => {
    const report = startPluginHost()
    expect(report.failed).toEqual([])
    expect(report.loaded.length).toBeGreaterThanOrEqual(3)
    expect(pluginTools().map((tool) => tool.name)).toContain(SURFACE_SUMMARY_TOOL)
    expect(pluginPanels().length).toBeGreaterThan(0)
  })

  it('is idempotent and unloads everything on stop', () => {
    const first = startPluginHost()
    const second = startPluginHost()
    expect(new Set(second.loaded)).toEqual(new Set(first.loaded))

    stopPluginHost()
    expect(pluginTools()).toEqual([])
    expect(pluginPanels()).toEqual([])

    const third = startPluginHost()
    expect(new Set(third.loaded)).toEqual(new Set(first.loaded))
  })
})
