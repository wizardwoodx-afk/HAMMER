import { describe, expect, it, vi } from 'vitest'
import { HookBus, foldPolicyVerdicts } from './events'
import { PluginKernelError } from './errors'
import { HookOrder, type KernelLogger, type PolicyRequest, type PluginRecord } from './types'

function setup(authorities: string[] = []) {
  const errors: string[] = []
  const logger: KernelLogger = {
    info: () => {},
    warn: () => {},
    error: (message) => {
      errors.push(message)
    }
  }
  const hooks = new HookBus({ logger, policyAuthorities: new Set(authorities) })
  return { hooks, errors }
}

function recordOf(id: string): PluginRecord {
  return { manifest: { id, version: '1.0.0' }, state: 'active' }
}

function request(risk: PolicyRequest['risk'] = 'low'): PolicyRequest {
  return { tool: 'demo_tool', args: {}, risk }
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof PluginKernelError ? error.code : undefined
  }
  return undefined
}

describe('HookBus', () => {
  it('runs handlers by band, then registration order', () => {
    const { hooks } = setup(['secure.plugin'])
    const seen: string[] = []
    hooks.on('policy:decide', () => void seen.push('observer'), { order: HookOrder.Observer })
    hooks.on('policy:decide', () => void seen.push('default-1'))
    hooks.on(
      'policy:decide',
      () => void seen.push('security'),
      { order: HookOrder.Security, pluginId: 'secure.plugin' }
    )
    hooks.on('policy:decide', () => void seen.push('default-2'))

    hooks.decidePolicy(request())
    expect(seen).toEqual(['security', 'default-1', 'default-2', 'observer'])
  })

  it('removes a handler once and is idempotent', () => {
    const { hooks } = setup()
    const calls: string[] = []
    const dispose = hooks.on('plugin:loaded', (record) => calls.push(record.manifest.id))
    expect(hooks.listenerCount('plugin:loaded')).toBe(1)

    dispose()
    dispose()
    hooks.emit('plugin:loaded', recordOf('late'))
    expect(hooks.listenerCount('plugin:loaded')).toBe(0)
    expect(calls).toEqual([])
  })

  it('keeps dispatching observers after one throws, and reports the failure', () => {
    const { hooks, errors } = setup()
    const seen: string[] = []
    hooks.on('plugin:loaded', () => {
      throw new Error('observer broke')
    })
    hooks.on('plugin:loaded', () => void seen.push('second'))

    hooks.emit('plugin:loaded', recordOf('a'))
    expect(seen).toEqual(['second'])
    expect(errors.join('\n')).toContain('observer broke')
  })

  it('refuses to emit a secured event without its decision', () => {
    const { hooks } = setup()
    expect(codeOf(() => hooks.emit('policy:decide', request()))).toBe('secured-event')
    expect(codeOf(() => hooks.emit('tool:before-execute', request(), { allowed: true, escalate: false, reasons: [] }))).toBe('secured-event')
  })

  it('reserves the security band for host-trusted plugin ids', () => {
    const { hooks } = setup()
    expect(
      codeOf(() =>
        hooks.on('policy:decide', () => 'deny', { order: HookOrder.Security, pluginId: 'untrusted' })
      )
    ).toBe('hook-authority')
  })

  it('never lets a later allow lower an earlier denial', () => {
    const { hooks } = setup(['policy.plugin'])
    hooks.on('policy:decide', () => 'deny', {
      order: HookOrder.Security,
      pluginId: 'policy.plugin'
    })
    hooks.on('policy:decide', () => 'allow', { order: HookOrder.Default })
    hooks.on('policy:decide', () => 'allow', { order: HookOrder.Observer })

    expect(hooks.decidePolicy(request()).verdict).toBe('deny')
  })

  it('folds escalate then deny to the strictest verdict', () => {
    const { hooks } = setup(['policy.plugin'])
    hooks.on('policy:decide', () => 'escalate', {
      order: HookOrder.Security,
      pluginId: 'policy.plugin'
    })
    hooks.on('policy:decide', () => 'deny')

    expect(hooks.decidePolicy(request()).verdict).toBe('deny')
    expect(foldPolicyVerdicts([]).verdict).toBe('allow')
  })

  it('fails closed when a policy handler throws', () => {
    const { hooks, errors } = setup()
    hooks.on('policy:decide', () => {
      throw new Error('broken policy')
    })

    const decision = hooks.decidePolicy(request())
    expect(decision.verdict).toBe('deny')
    expect(decision.findings[0]).toMatchObject({ verdict: 'deny', reason: 'broken policy' })
    expect(errors.join('\n')).toContain('broken policy')
  })

  it('does not run tool hooks after a policy denial', () => {
    const { hooks } = setup(['policy.plugin'])
    const toolHook = vi.fn()
    hooks.on('policy:decide', () => 'deny', {
      order: HookOrder.Security,
      pluginId: 'policy.plugin'
    })
    hooks.on('tool:before-execute', toolHook)

    const decision = hooks.decideTool(request())
    expect(decision.allowed).toBe(false)
    expect(toolHook).not.toHaveBeenCalled()
  })

  it('lets tool hooks tighten but never loosen the policy decision', () => {
    const { hooks } = setup(['policy.plugin'])
    hooks.on('policy:decide', () => 'escalate', {
      order: HookOrder.Security,
      pluginId: 'policy.plugin'
    })
    hooks.on('tool:before-execute', () => ({ allow: true, escalate: false }))

    const decision = hooks.decideTool(request('medium'))
    expect(decision.allowed).toBe(true)
    expect(decision.escalate).toBe(true)
  })

  it('stops at a tool veto and treats a throwing hook as a denial', () => {
    const { hooks } = setup()
    const later = vi.fn()
    hooks.on('tool:before-execute', () => ({ allow: false, reason: 'not today' }))
    hooks.on('tool:before-execute', later)

    const vetoed = hooks.decideTool(request())
    expect(vetoed.allowed).toBe(false)
    expect(vetoed.reasons.join(' ')).toContain('not today')
    expect(later).not.toHaveBeenCalled()

    const { hooks: failing } = setup()
    failing.on('tool:before-execute', () => {
      throw new Error('hook exploded')
    })
    expect(failing.decideTool(request()).allowed).toBe(false)
  })

  it('freezes the request before handlers see it', () => {
    const { hooks } = setup()
    let frozen = false
    hooks.on('policy:decide', (seen) => {
      frozen = Object.isFrozen(seen) && Object.isFrozen(seen.args)
    })
    hooks.decidePolicy({ tool: 'demo_tool', args: { path: 'a' }, risk: 'low' })
    expect(frozen).toBe(true)
  })

  it('skips a handler that was disposed by an earlier handler in the same dispatch', () => {
    const { hooks } = setup()
    const seen: string[] = []
    let disposeSecond = () => {}
    hooks.on('plugin:loaded', () => {
      seen.push('first')
      disposeSecond()
    })
    disposeSecond = hooks.on('plugin:loaded', () => seen.push('second'))
    hooks.on('plugin:loaded', () => seen.push('third'))

    hooks.emit('plugin:loaded', recordOf('a'))
    expect(seen).toEqual(['first', 'third'])
  })
})
