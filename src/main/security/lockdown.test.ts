import { describe, expect, it } from 'vitest'
import { ManualClock } from './clock'
import { KillSwitchRegistry, LOCKDOWN_ORDER, LockdownCoordinator } from './lockdown'
import { ThreatBus } from './threatBus'

describe('KillSwitchRegistry', () => {
  it('guards declared scopes and toggles them', () => {
    const switches = new KillSwitchRegistry({ clock: new ManualClock(500) })
    switches.declare('outbound-http', 'all outbound HTTP')
    expect(() => switches.guard('outbound-http')).not.toThrow()
    switches.disable('outbound-http', 'network abuse', 'operator')
    expect(switches.isEnabled('outbound-http')).toBe(false)
    try {
      switches.guard('outbound-http', { url: 'https://x' })
      expect.unreachable('should have thrown')
    } catch (e) {
      const error = e as { code?: string; details?: Record<string, unknown> }
      expect(error.code).toBe('POLICY_DENIED')
      expect(error.details).toMatchObject({ scope: 'outbound-http', reason: 'network abuse', actor: 'operator', disabledAt: 500 })
    }
    switches.enable('outbound-http', 'operator')
    expect(() => switches.guard('outbound-http')).not.toThrow()
    expect(switches.disabledScopes()).toEqual([])
  })

  it('fails closed on undeclared scopes in strict mode', () => {
    const strict = new KillSwitchRegistry()
    expect(() => strict.isEnabled('fs-write')).toThrow(/undeclared/)
    expect(() => strict.guard('fs-write')).toThrow(/undeclared/)
    const lenient = new KillSwitchRegistry({ strictScopes: false })
    expect(lenient.isEnabled('fs-write')).toBe(true)
  })

  it('notifies subscribers once per transition and isolates failures', () => {
    const switches = new KillSwitchRegistry()
    const seen: boolean[] = []
    switches.subscribe((status) => seen.push(status.enabled))
    switches.subscribe(() => {
      throw new Error('broken observer')
    })
    switches.declare('agent-exec')
    switches.disable('agent-exec', 'r', 'a')
    switches.disable('agent-exec', 'r', 'a') // no-op: already disabled
    switches.enable('agent-exec', 'a')
    expect(seen).toEqual([true, false, true])
  })

  it('validates disable inputs', () => {
    const switches = new KillSwitchRegistry()
    expect(() => switches.disable('fs-write', '', 'a')).toThrow(/reason/)
    expect(() => switches.disable('fs-write', 'r', '')).toThrow(/actor/)
  })
})

describe('LockdownCoordinator', () => {
  function escalated(options: ConstructorParameters<typeof LockdownCoordinator>[0] = {}): LockdownCoordinator {
    const coordinator = new LockdownCoordinator({ clock: new ManualClock(0), ...options })
    for (let i = 0; i < 5; i++) coordinator.report('blocked-input')
    return coordinator
  }

  it('climbs the ladder one level per tripped window', () => {
    const coordinator = escalated()
    expect(coordinator.currentLevel).toBe('restricted')
    expect(coordinator.effects()).toMatchObject({ connectorsEnabled: true, agentExecRequiresApproval: true })
    for (let i = 0; i < 5; i++) coordinator.report('blocked-input')
    expect(coordinator.currentLevel).toBe('lockdown')
    expect(coordinator.effects()).toMatchObject({ connectorsEnabled: false, outboundHttpFrozen: true, agentExecFrozen: true })
    for (let i = 0; i < 10; i++) coordinator.report('auth-flood')
    expect(coordinator.currentLevel).toBe('sealed')
    expect(coordinator.effects().requiresUnlockProof).toBe(true)
  })

  it('tamper seals immediately and audit hooks see every transition', () => {
    const transitions: string[] = []
    const coordinator = new LockdownCoordinator({ clock: new ManualClock(0) })
    coordinator.onStateChange((t) => transitions.push(`${t.from}->${t.to}`))
    coordinator.report('tamper', 0, 'receipt chain broken')
    expect(coordinator.currentLevel).toBe('sealed')
    expect(transitions).toEqual(['normal->sealed'])
    expect(coordinator.state.lastStateChangeAt).toBe(0)
  })

  it('forgets old stamps outside the window', () => {
    const clock = new ManualClock(0)
    const coordinator = new LockdownCoordinator({ clock, blockedWindowMs: 1000 })
    for (let i = 0; i < 4; i++) coordinator.report('blocked-input')
    clock.advance(1001)
    coordinator.report('blocked-input')
    expect(coordinator.currentLevel).toBe('normal')
  })

  it('de-escalates one step only after cooldown and quiet period', () => {
    const clock = new ManualClock(0)
    const coordinator = escalated({ clock, deEscalateCooldownMs: 100, quietPeriodMs: 200 })
    expect(coordinator.tryDeEscalate()).toBe(false)
    clock.advance(150) // cooldown met, quiet not yet
    expect(coordinator.tryDeEscalate()).toBe(false)
    clock.advance(100)
    expect(coordinator.tryDeEscalate()).toBe(true)
    expect(coordinator.currentLevel).toBe('normal')
  })

  it('requires a validated proof to leave sealed', () => {
    const clock = new ManualClock(0)
    const coordinator = new LockdownCoordinator({
      clock,
      deEscalateCooldownMs: 10,
      quietPeriodMs: 10,
      unlockProofValidator: (proof) => proof === 'solved-challenge'
    })
    coordinator.report('tamper')
    clock.advance(100)
    expect(coordinator.tryDeEscalate()).toBe(false) // no proof
    expect(coordinator.provideUnlockProof('wrong')).toBe(false)
    expect(coordinator.provideUnlockProof('solved-challenge')).toBe(true)
    expect(coordinator.state.proofPending).toBe(true)
    expect(coordinator.tryDeEscalate()).toBe(true)
    expect(coordinator.currentLevel).toBe('lockdown')
    // The proof is spent; the next step needs a fresh one.
    clock.advance(100)
    expect(coordinator.tryDeEscalate()).toBe(true)
    expect(coordinator.currentLevel).toBe('restricted')
  })

  it('rejects unlock proofs outside sealed or without a validator', () => {
    const noValidator = new LockdownCoordinator({ clock: new ManualClock(0) })
    expect(() => noValidator.provideUnlockProof('x')).toThrow(/sealed/)
    const sealed = new LockdownCoordinator({ clock: new ManualClock(0) })
    sealed.report('tamper')
    expect(() => sealed.provideUnlockProof('x')).toThrow(/validator/)
  })

  it('forceSet jumps levels, validates names and resets windows', () => {
    const coordinator = new LockdownCoordinator({ clock: new ManualClock(0) })
    coordinator.forceSet('lockdown', 'drill')
    expect(coordinator.currentLevel).toBe('lockdown')
    expect(() => coordinator.forceSet('nope' as never, 'x')).toThrow(/level/)
    expect(LOCKDOWN_ORDER).toEqual(['normal', 'restricted', 'lockdown', 'sealed'])
  })

  it('mirrors its effects onto a kill-switch registry', () => {
    const switches = new KillSwitchRegistry()
    switches.declare('outbound-http')
    switches.declare('agent-exec')
    const coordinator = new LockdownCoordinator({ clock: new ManualClock(0) })
    coordinator.forceSet('lockdown', 'drill')
    coordinator.applyToSwitches(switches)
    expect(switches.isEnabled('outbound-http')).toBe(false)
    expect(switches.isEnabled('agent-exec')).toBe(false)
    coordinator.forceSet('normal', 'drill over')
    coordinator.applyToSwitches(switches)
    expect(switches.isEnabled('outbound-http')).toBe(true)
    expect(switches.isEnabled('agent-exec')).toBe(true)
  })

  it('escalates from events published on the threat bus', () => {
    const bus = new ThreatBus({ clock: new ManualClock(0) })
    const coordinator = new LockdownCoordinator({ clock: new ManualClock(0) })
    coordinator.attachThreatBus(bus)
    for (let i = 0; i < 5; i++) {
      bus.publish({ kind: 'waf-block', severity: 80, subject: 'ip:9.9.9.9' })
    }
    expect(coordinator.currentLevel).toBe('restricted')
  })
})
