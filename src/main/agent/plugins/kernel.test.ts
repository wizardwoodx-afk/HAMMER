import { describe, expect, it, vi } from 'vitest'
import { PluginKernel } from './index'
import { PluginKernelError } from './errors'
import {
  PANEL_REGISTRY_CAPABILITY,
  TOOL_REGISTRY_CAPABILITY,
  ToolContributionRegistry,
  PanelContributionRegistry,
  type PluginToolRegistry
} from './seams'
import type { Plugin, PluginContext } from './types'
import type { AgentTool } from '../tools/types'

const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }

interface PluginSpec {
  dependencies?: string[]
  provides?: string[]
  requires?: string[]
  setup?: (ctx: PluginContext) => void
}

function plugin(id: string, spec: PluginSpec = {}): Plugin {
  return {
    manifest: {
      id,
      version: '1.0.0',
      dependencies: spec.dependencies,
      provides: spec.provides,
      requires: spec.requires
    },
    setup: spec.setup ?? (() => {})
  }
}

function fakeTool(name: string): AgentTool {
  return {
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object' },
    sideEffect: 'read',
    risk: 'low',
    approval: 'never',
    execute: async () => ({ content: 'ok' })
  }
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof PluginKernelError ? error.code : undefined
  }
  return undefined
}

describe('PluginKernel', () => {
  it('loads in dependency order regardless of registration order', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const seen: string[] = []
    kernel.register(plugin('app', { dependencies: ['tools'], setup: () => void seen.push('app') }))
    kernel.register(plugin('tools', { dependencies: ['base'], setup: () => void seen.push('tools') }))
    kernel.register(plugin('base', { setup: () => void seen.push('base') }))

    const report = kernel.load()
    expect(seen).toEqual(['base', 'tools', 'app'])
    expect(report).toMatchObject({ loaded: ['base', 'tools', 'app'], failed: [], skipped: [] })
    expect(kernel.loadOrder()).toEqual(['base', 'tools', 'app'])
    expect(kernel.record('tools')?.loadIndex).toBe(1)
    kernel.dispose()
  })

  it('refuses duplicate plugin ids', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    kernel.register(plugin('same'))
    expect(codeOf(() => kernel.register(plugin('same')))).toBe('duplicate-plugin')
  })

  it('refuses a missing dependency before any setup runs', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const setup = vi.fn()
    kernel.register(plugin('app', { dependencies: ['ghost'], setup }))
    expect(codeOf(() => kernel.load())).toBe('missing-dependency')
    expect(setup).not.toHaveBeenCalled()
    expect(kernel.state).toBe('idle')
  })

  it('refuses dependency cycles with the cycle path', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    kernel.register(plugin('a', { dependencies: ['b'] }))
    kernel.register(plugin('b', { dependencies: ['c'] }))
    kernel.register(plugin('c', { dependencies: ['a'] }))

    let message = ''
    try {
      kernel.load()
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('a -> b -> c -> a')
  })

  it('refuses a self-dependency at registration', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    expect(codeOf(() => kernel.register(plugin('self', { dependencies: ['self'] })))).toBe(
      'dependency-cycle'
    )
  })

  it('refuses an unresolvable capability before any setup runs', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const setup = vi.fn()
    kernel.register(plugin('ok', { setup }))
    kernel.register(plugin('needy', { requires: ['tools.registry'] }))

    expect(codeOf(() => kernel.load())).toBe('missing-capability')
    expect(setup).not.toHaveBeenCalled()
  })

  it('refuses duplicate capability names across host and plugins', () => {
    const kernel = new PluginKernel({
      logger: quietLogger,
      hostCapabilities: { 'tools.registry': new ToolContributionRegistry() }
    })
    kernel.register(plugin('shadow', { provides: ['tools.registry'] }))
    expect(codeOf(() => kernel.load())).toBe('duplicate-capability')

    const other = new PluginKernel({ logger: quietLogger })
    other.register(plugin('a', { provides: ['shared'] }))
    other.register(plugin('b', { provides: ['shared'] }))
    expect(codeOf(() => other.load())).toBe('duplicate-capability')
  })

  it('rolls back a plugin that throws during load and keeps independent plugins', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const unwound: string[] = []
    const steady = vi.fn()

    kernel.register(
      plugin('boom', {
        setup(ctx) {
          ctx.effect(() => () => void unwound.push('boom-effect'))
          ctx.hook('plugin:loaded', () => {})
          ctx.provide('runtime.cap', 1)
          throw new Error('setup exploded')
        }
      })
    )
    kernel.register(plugin('steady', { setup: steady }))

    const report = kernel.load()
    expect(report.failed).toEqual([{ id: 'boom', error: 'setup exploded' }])
    expect(report.loaded).toEqual(['steady'])
    expect(steady).toHaveBeenCalledOnce()
    expect(unwound).toEqual(['boom-effect'])
    expect(kernel.get('runtime.cap')).toBeUndefined()
    expect(kernel.listenerCount('plugin:loaded')).toBe(0)
    expect(kernel.record('boom')).toMatchObject({ state: 'failed', error: 'setup exploded' })
    kernel.dispose()
  })

  it('skips dependents of a failed plugin', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const child = vi.fn()
    kernel.register(
      plugin('boom', {
        setup() {
          throw new Error('nope')
        }
      })
    )
    kernel.register(plugin('child', { dependencies: ['boom'], setup: child }))

    const report = kernel.load()
    expect(report.skipped).toEqual([{ id: 'child', reason: 'dependency boom did not load' }])
    expect(child).not.toHaveBeenCalled()
  })

  it('disposes plugins in reverse load order and effects in reverse registration order', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const events: string[] = []
    kernel.register(
      plugin('a', {
        setup(ctx) {
          ctx.effect(() => () => void events.push('a-1'))
          ctx.effect(() => () => void events.push('a-2'))
        }
      })
    )
    kernel.register(
      plugin('b', {
        dependencies: ['a'],
        setup(ctx) {
          ctx.effect(() => () => void events.push('b-1'))
        }
      })
    )

    kernel.load()
    kernel.dispose()
    expect(events).toEqual(['b-1', 'a-2', 'a-1'])
    expect(() => kernel.dispose()).not.toThrow()
  })

  it('leaves no registrations behind after dispose', () => {
    const tools = new ToolContributionRegistry()
    const panels = new PanelContributionRegistry()
    const kernel = new PluginKernel({
      logger: quietLogger,
      hostCapabilities: {
        [TOOL_REGISTRY_CAPABILITY]: tools,
        [PANEL_REGISTRY_CAPABILITY]: panels
      }
    })
    kernel.register(
      plugin('contributor', {
        requires: [TOOL_REGISTRY_CAPABILITY],
        setup(ctx) {
          const registry = ctx.require<PluginToolRegistry>(TOOL_REGISTRY_CAPABILITY)
          ctx.effect(() => registry.register(fakeTool('contributed')))
          ctx.hook('tool:after-execute', () => {})
        }
      })
    )

    kernel.load()
    expect(tools.has('contributed')).toBe(true)
    expect(kernel.listenerCount()).toBe(1)

    kernel.dispose()
    expect(tools.list()).toEqual([])
    expect(kernel.listenerCount()).toBe(0)
    expect(kernel.has(TOOL_REGISTRY_CAPABILITY)).toBe(false)
    expect(kernel.get(TOOL_REGISTRY_CAPABILITY)).toBeUndefined()
  })

  it('runs every disposer before reporting disposal failures', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const cleaned: string[] = []
    kernel.register(
      plugin('fragile', {
        setup(ctx) {
          ctx.effect(() => () => void cleaned.push('still ran'))
          ctx.effect(() => () => {
            throw new Error('dispose failed')
          })
        }
      })
    )
    kernel.load()

    expect(() => kernel.dispose()).toThrowError(AggregateError)
    expect(cleaned).toEqual(['still ran'])
  })

  it('refuses registration after load started', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    kernel.load()
    expect(codeOf(() => kernel.register(plugin('late')))).toBe('kernel-state')
    expect(codeOf(() => kernel.load())).toBe('kernel-state')
    kernel.dispose()
  })

  it('exposes host capabilities and dependency-provided capabilities to setup', () => {
    const kernel = new PluginKernel({
      logger: quietLogger,
      hostCapabilities: { 'host.value': 42 }
    })
    const seen: number[] = []
    kernel.register(
      plugin('provider', {
        provides: ['derived'],
        setup(ctx) {
          ctx.provide('derived', 7)
        }
      })
    )
    kernel.register(
      plugin('consumer', {
        dependencies: ['provider'],
        requires: ['host.value', 'derived'],
        setup(ctx) {
          seen.push(ctx.require<number>('host.value'), ctx.require<number>('derived'))
        }
      })
    )

    kernel.load()
    expect(seen).toEqual([42, 7])
    kernel.dispose()
  })

  it('emits load and dispose lifecycle events in order', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const loaded: string[] = []
    const disposed: string[] = []
    kernel.on('plugin:loaded', (record) => loaded.push(record.manifest.id))
    kernel.on('plugin:disposed', (record) => disposed.push(record.manifest.id))
    kernel.register(plugin('a'))
    kernel.register(plugin('b', { dependencies: ['a'] }))

    kernel.load()
    kernel.dispose()
    expect(loaded).toEqual(['a', 'b'])
    expect(disposed).toEqual(['b', 'a'])
  })

  it('validates the frozen manifest, not the object the caller kept', () => {
    const kernel = new PluginKernel({ logger: quietLogger })
    const manifest = { id: 'frozen', version: '1.0.0', dependencies: [] as string[] }
    kernel.register({ manifest, setup: () => {} })
    manifest.dependencies.push('ghost')
    expect(() => kernel.load()).not.toThrow()
    kernel.dispose()
  })
})
