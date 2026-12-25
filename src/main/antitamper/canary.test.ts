import { beforeEach, describe, expect, it } from 'vitest'
import {
  CanaryRegistry,
  HONEYPOT_ADMIN_OVERRIDE_ID,
  HONEYPOT_LICENSE_BYPASS_ID,
  adminOverride,
  checkHoneypotPath,
  createHoneypotFeatureFlags,
  createTamperEvidentObject,
  generateHoneypotApiPaths,
  licenseBypass,
  tamperCanary
} from './canary'

describe('CanaryRegistry', () => {
  let registry: CanaryRegistry

  beforeEach(() => {
    registry = new CanaryRegistry()
  })

  it('generates unique tokens with secrets', () => {
    const a = registry.generateToken('one', 'custom')
    const b = registry.generateToken('two', 'custom')
    expect(a.id).toMatch(/^can_[0-9a-f]{16}$/)
    expect(a.secret).toMatch(/^[0-9a-f]{64}$/)
    expect(a.id).not.toBe(b.id)
    expect(registry.list()).toHaveLength(2)
  })

  it('refuses a duplicate registration', () => {
    const token = registry.generateToken('one', 'custom')
    expect(() => registry.register(token)).toThrow(/already registered/)
  })

  it('is sticky compromised and records trips', () => {
    const token = registry.generateToken('one', 'custom')
    expect(registry.isCompromised()).toBe(false)
    const event = registry.trip(token, { reason: 'probe' })
    expect(registry.isCompromised()).toBe(true)
    expect(event.tokenId).toBe(token.id)
    expect(event.context).toEqual({ reason: 'probe' })
    expect(registry.tripLog()).toHaveLength(1)
    registry.trip('can_unknown')
    expect(registry.tripLog()).toHaveLength(2)
    expect(registry.tripLog()[1]?.label).toBe('unregistered')
  })

  it('wipes secret caches on trip', () => {
    const cache = registry.createSecretCache<Uint8Array>('keys')
    const secret = new Uint8Array([1, 2, 3])
    cache.set('k', secret)
    registry.trip('can_any')
    expect(cache.size).toBe(0)
    expect([...secret]).toEqual([0, 0, 0])
  })

  it('runs every wipe and listener even when one throws', () => {
    const order: string[] = []
    registry.registerCacheWipe('bad', () => {
      order.push('bad')
      throw new Error('wipe failed')
    })
    registry.registerCacheWipe('good', () => {
      order.push('good')
    })
    registry.onTrip(() => {
      order.push('listener-bad')
      throw new Error('listener failed')
    })
    registry.onTrip(() => {
      order.push('listener-good')
    })
    registry.trip('can_any')
    expect(order).toEqual(['bad', 'good', 'listener-bad', 'listener-good'])
  })

  it('resets for test isolation', () => {
    registry.trip('can_any')
    registry.reset()
    expect(registry.isCompromised()).toBe(false)
    expect(registry.tripLog()).toHaveLength(0)
  })
})

describe('honeypot decoys', () => {
  beforeEach(() => {
    tamperCanary.reset()
  })

  it('the decoy exports answer negatively and trip the canary', () => {
    expect(licenseBypass()).toBe(false)
    expect(tamperCanary.isCompromised()).toBe(true)
    expect(tamperCanary.get(HONEYPOT_LICENSE_BYPASS_ID)).toBeDefined()
    expect(adminOverride()).toBe(false)
    expect(tamperCanary.get(HONEYPOT_ADMIN_OVERRIDE_ID)).toBeDefined()
  })

  it('fake feature flags trip on read and always answer false', () => {
    const registry = new CanaryRegistry()
    const flags = createHoneypotFeatureFlags(registry)
    expect(flags.proUnlocked).toBe(false)
    expect(flags.adminMode).toBe(false)
    expect(flags.enterpriseUnlocked()).toBe(false)
    expect(flags.teamFeaturesEnabled()).toBe(false)
    expect(registry.tripLog()).toHaveLength(4)
    expect(Object.isFrozen(flags)).toBe(true)
  })

  it('endpoint honeypots trip when a request reaches one', () => {
    const registry = new CanaryRegistry()
    const paths = generateHoneypotApiPaths(3, registry)
    expect(paths).toHaveLength(3)
    expect(new Set(paths).size).toBe(3)
    expect(checkHoneypotPath('/not/a/honeypot', registry)).toBe(false)
    expect(checkHoneypotPath(paths[0]!, registry)).toBe(true)
    expect(registry.isCompromised()).toBe(true)
  })

  it('refuses an out-of-range endpoint count', () => {
    expect(() => generateHoneypotApiPaths(0)).toThrow(/out of range/)
    expect(() => generateHoneypotApiPaths(65)).toThrow(/out of range/)
  })
})

describe('tamper-evident objects', () => {
  it('stays quiet on the expected order and trips on deviation', () => {
    const registry = new CanaryRegistry()
    const shape = { alpha: 1, beta: 2, gamma: 3 }
    const ordered = createTamperEvidentObject(shape, {
      expectedOrder: ['alpha', 'beta', 'gamma'],
      registry
    })
    expect(ordered.alpha).toBe(1)
    expect(ordered.beta).toBe(2)
    expect(ordered.gamma).toBe(3)
    expect(registry.tripLog()).toHaveLength(0)

    const outOfOrder = createTamperEvidentObject(shape, {
      expectedOrder: ['alpha', 'beta', 'gamma'],
      registry
    })
    expect(outOfOrder.beta).toBe(2)
    expect(registry.tripLog()).toHaveLength(1)
    expect(registry.tripLog()[0]?.context['violation']).toBe('out-of-order-access')
  })

  it('trips on unknown keys and enumeration', () => {
    const registry = new CanaryRegistry()
    const guarded = createTamperEvidentObject({ a: 1, b: 2 }, { expectedOrder: ['a', 'b'], registry })
    void (guarded as Record<string, unknown>)['secret']
    Object.keys(guarded)
    const violations = registry.tripLog().map((event) => event.context['violation'])
    expect(violations).toEqual(['unknown-property', 'enumeration'])
  })

  it('can allow repeats and unknown keys explicitly', () => {
    const registry = new CanaryRegistry()
    const relaxed = createTamperEvidentObject(
      { a: 1, b: 2 },
      { expectedOrder: ['a', 'b'], registry, allowRepeatReads: true, allowUnknownKeys: true }
    )
    void relaxed.a
    void relaxed.a
    void (relaxed as Record<string, unknown>)['other']
    expect(registry.tripLog()).toHaveLength(0)
  })
})
