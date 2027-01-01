/**
 * Engine contract: the two engines differ where the spec says they must -
 * settings sections, hidden settings, tool packs, model policy, approvals -
 * and the backend refuses what a hidden control would have prevented.
 */
import { describe, expect, it } from 'vitest'
import {
  CAPABILITY_FAMILY_IDS,
  CAPABILITY_FAMILY_LABELS,
  ENGINE_REGISTRY,
  PERSONAL_CAPABILITY_FAMILIES,
  WORK_CAPABILITY_FAMILIES,
  engineCapabilityFamilies,
  engineDefinitionProblems,
  engineDisplayName,
  engineIds,
  engineMetadata,
  engineRoleLabel,
  engineShortLabel,
  engineSpec,
  engineSpecs,
  engineSummaries,
  listEngines,
  parseEngineDefinition,
  parseEngineMetadata,
  resolveEngine,
  type EngineDefinition
} from '@shared/engines'

describe('engine registry', () => {
  it('ships exactly the two engines, each valid', () => {
    const engines = listEngines()
    expect(engines.map((e) => e.id)).toEqual(['personal', 'work'])
    for (const engine of engines) {
      expect(engineDefinitionProblems(engine, engines)).toEqual([])
    }
  })

  it('keeps display names in one registry', () => {
    expect(ENGINE_REGISTRY.personal.displayName).toBe('PersonalSpace')
    expect(ENGINE_REGISTRY.work.displayName).toBe('WorkSpace')
  })

  it('resolves personal and work to themselves (nothing inherits yet)', () => {
    expect(resolveEngine('personal').id).toBe('personal')
    expect(resolveEngine('work').id).toBe('work')
  })

  it('resolves an unknown engine id to the personal default', () => {
    expect(resolveEngine('future-engine').id).toBe('personal')
    expect(engineDisplayName('future-engine')).toBe(ENGINE_REGISTRY.personal.displayName)
  })

  it('summarizes every registered engine, once, in registry order', () => {
    const summaries = engineSummaries()
    expect(summaries.map((summary) => summary.id)).toEqual(engineIds())
    for (const summary of summaries) {
      expect(summary.displayName).toBe(ENGINE_REGISTRY[summary.id].displayName)
    }
  })

  it('gives the two engines different settings panels, defaults and tone', () => {
    const personal = resolveEngine('personal')
    const work = resolveEngine('work')
    expect(personal.ui.settingsSections).not.toEqual(work.ui.settingsSections)
    expect(personal.tone).not.toEqual(work.tone)
    expect(personal.tone.defaultTitle).toBeTruthy()
    expect(work.tone.defaultTitle).toBeTruthy()
  })

  it('hides chat colour and voice on the work engine and nothing like that on personal', () => {
    const work = resolveEngine('work')
    expect(work.ui.hiddenSettings).toEqual(expect.arrayContaining(['chatColor', 'voice']))
    const personal = resolveEngine('personal')
    expect(personal.ui.hiddenSettings).not.toContain('chatColor')
    expect(personal.ui.hiddenSettings).not.toContain('voice')
  })

  it('starts the work engine with no folder access', () => {
    const work = resolveEngine('work')
    expect(work.dataBoundary.defaultRoots).toEqual([])
    expect(work.dataBoundary.rootsRequireExplicitGrant).toBe(true)
    expect(work.dataBoundary.crossEngineAccess).toBe('deny')
  })

  it('blocks free-tier models on work and allows them on personal', () => {
    expect(resolveEngine('work').modelPolicy.allowFreeTierModels).toBe(false)
    expect(resolveEngine('personal').modelPolicy.allowFreeTierModels).toBe(true)
  })

  it('never allows "allow always" for irreversible actions on work', () => {
    expect(resolveEngine('work').approvals.allowAlwaysForIrreversible).toBe(false)
    expect(resolveEngine('work').approvals.outboundOrIrreversible).toBe('always_ask')
  })

  it('turns messaging and photos off on work, on for personal', () => {
    const work = resolveEngine('work')
    const personal = resolveEngine('personal')
    expect(work.toolPacks.messaging?.enabled).not.toBe(true)
    expect(personal.toolPacks.messaging?.enabled).toBe(true)
    expect(work.toolPacks.photos?.enabled).not.toBe(true)
    expect(personal.toolPacks.photos?.enabled).toBe(true)
  })

  it('declares an explicit per-task spend ceiling on both engines', () => {
    // No engine ships unbounded: a null cap is an unbounded invoice.
    for (const engine of listEngines()) {
      expect(typeof engine.limits.maxSpendPerTaskUsd).toBe('number')
      expect(engine.limits.maxSpendPerTaskUsd).toBeGreaterThan(0)
    }
    expect(resolveEngine('work').limits.maxSpendPerTaskUsd).toBe(100)
    expect(resolveEngine('personal').limits.maxSpendPerTaskUsd).toBe(50)
  })
})

describe('engine metadata', () => {
  it('gives each engine its eight capability families, a short word and a role badge', () => {
    expect(PERSONAL_CAPABILITY_FAMILIES).toHaveLength(8)
    expect(WORK_CAPABILITY_FAMILIES).toHaveLength(8)
    expect(engineCapabilityFamilies('personal')).toEqual([...PERSONAL_CAPABILITY_FAMILIES])
    expect(engineCapabilityFamilies('work')).toEqual([...WORK_CAPABILITY_FAMILIES])
    expect(engineShortLabel('personal')).toBe('PersonalSpace')
    expect(engineShortLabel('work')).toBe('WorkSpace')
    expect(engineRoleLabel('personal')).toBe('PersonalSpace')
    expect(engineRoleLabel('work')).toBe('WorkSpace')
    /* an id this build does not know resolves to the personal default */
    expect(engineRoleLabel('future-engine')).toBe('PersonalSpace')
  })

  it('keeps one label vocabulary: Build is shared, every other family is single-space', () => {
    expect(new Set(CAPABILITY_FAMILY_IDS).size).toBe(CAPABILITY_FAMILY_IDS.length)
    const shared = PERSONAL_CAPABILITY_FAMILIES.filter((family) =>
      WORK_CAPABILITY_FAMILIES.includes(family)
    )
    expect(shared).toEqual(['build'])
    for (const family of CAPABILITY_FAMILY_IDS) {
      expect(CAPABILITY_FAMILY_LABELS[family]).toBeTruthy()
    }
    expect(new Set(Object.values(CAPABILITY_FAMILY_LABELS)).size).toBe(CAPABILITY_FAMILY_IDS.length)
  })

  it('carries the metadata on the resolved definition and on the bridge summary', () => {
    const personal = resolveEngine('personal')
    expect(personal.shortLabel).toBe('PersonalSpace')
    expect(personal.roleLabel).toBe('PersonalSpace')
    expect(personal.capabilityFamilies).toEqual([...PERSONAL_CAPABILITY_FAMILIES])
    expect(engineMetadata('work')).toEqual({
      capabilityFamilies: [...WORK_CAPABILITY_FAMILIES],
      shortLabel: 'WorkSpace',
      roleLabel: 'WorkSpace'
    })
    for (const summary of engineSummaries()) {
      expect(summary.shortLabel).toBe(ENGINE_REGISTRY[summary.id].shortLabel)
      expect(summary.roleLabel).toBe(ENGINE_REGISTRY[summary.id].roleLabel)
      expect(summary.capabilityFamilies).toEqual([...ENGINE_REGISTRY[summary.id].capabilityFamilies])
    }
  })

  it('keeps a definition without metadata valid: the fields are optional', () => {
    const { capabilityFamilies, shortLabel, roleLabel, ...bare } = resolveEngine('personal')
    expect(capabilityFamilies).toBeDefined()
    expect(shortLabel).toBeDefined()
    expect(roleLabel).toBeDefined()
    expect(() => parseEngineDefinition(bare)).not.toThrow()
  })

  it('rejects an unknown family, a repeat, too many, and the other space', () => {
    const good = { capabilityFamilies: ['think'], shortLabel: 'Think', roleLabel: 'Personal' }
    expect(parseEngineMetadata(good, 'personal').shortLabel).toBe('Think')
    expect(() => parseEngineMetadata({ ...good, capabilityFamilies: ['explode'] }, 'personal')).toThrow()
    expect(() =>
      parseEngineMetadata({ ...good, capabilityFamilies: ['think', 'think'] }, 'personal')
    ).toThrow(/only once/)
    expect(() =>
      parseEngineMetadata({ ...good, capabilityFamilies: [...PERSONAL_CAPABILITY_FAMILIES, 'connect'] }, 'personal')
    ).toThrow()
    expect(() => parseEngineMetadata({ ...good, capabilityFamilies: [] }, 'personal')).toThrow()
    expect(() =>
      parseEngineMetadata({ ...good, capabilityFamilies: ['sell'] }, 'personal')
    ).toThrow(/cannot claim capability families/)
    expect(() =>
      parseEngineMetadata({ ...good, capabilityFamilies: ['manage'] }, 'work')
    ).toThrow(/cannot claim capability families/)
    expect(() => parseEngineMetadata({ ...good, shortLabel: '' }, 'personal')).toThrow()
  })
})

describe('engine definition validation', () => {
  const base = resolveEngine('personal')
  const withOverrides = (overrides: Partial<EngineDefinition>): EngineDefinition => ({
    ...base,
    ...overrides
  })

  it('refuses a credential namespace that would blur the vault key shape', () => {
    const bad = withOverrides({
      dataBoundary: { ...base.dataBoundary, credentialNamespace: 'personal:cw' }
    })
    expect(() => parseEngineDefinition(bad)).toThrow(/key-safe namespace/)
  })

  it('refuses an extends cycle and an extends of an unknown engine', () => {
    const child = withOverrides({ id: 'personal', extends: 'work' })
    const parent = withOverrides({ id: 'work', extends: 'personal' })
    expect(engineDefinitionProblems(child, [child, parent]).join(' ')).toMatch(/extends cycle/)
    expect(engineDefinitionProblems(child, [child]).join(' ')).toMatch(/does not exist/)
  })

  it('accepts an extends declared against a parent it cannot see yet, but never a self-extends', () => {
    expect(() => parseEngineDefinition(withOverrides({ id: 'work', extends: 'personal' }))).not.toThrow()
    expect(() => parseEngineDefinition(withOverrides({ extends: 'personal' }))).toThrow(/extends cycle/)
  })

  it('refuses a hidden setting that is also a visible section', () => {
    const bad = withOverrides({
      ui: { ...base.ui, settingsSections: ['chatColor'], hiddenSettings: ['chatColor'] }
    })
    expect(engineDefinitionProblems(bad, [bad]).join(' ')).toMatch(/hides a setting it also lists/)
  })

  it('refuses an engine without the core tool pack', () => {
    const bad = withOverrides({
      toolPacks: { ...base.toolPacks, core: { enabled: false, userCanDisable: false } }
    })
    expect(engineDefinitionProblems(bad, [bad]).join(' ')).toMatch(/must enable the core tool pack/)
  })

  it('refuses toolAllowlist / toolPacks drift', () => {
    const bad = withOverrides({
      toolAllowlist: {
        ...base.toolAllowlist,
        allowedPacks: [...base.toolAllowlist.allowedPacks, 'terminal']
      }
    })
    expect(engineDefinitionProblems(bad, [bad]).join(' ')).toMatch(/disabled pack "terminal"/)
  })

  it('refuses permissionLaw / approvals mismatch and budget / limits mismatch', () => {
    const badLaw = withOverrides({
      permissionLaw: { ...base.permissionLaw, allowAlwaysForIrreversible: false }
    })
    expect(engineDefinitionProblems(badLaw, [badLaw]).join(' ')).toMatch(/permissionLaw must match/)

    const badBudget = withOverrides({
      budgetDefaults: { ...base.budgetDefaults, maxStepsPerTask: 999 }
    })
    expect(engineDefinitionProblems(badBudget, [badBudget]).join(' ')).toMatch(/maxStepsPerTask must match/)
  })
})

describe('EngineSpec contract', () => {
  it('exposes complete isolated specs for PersonalSpace and WorkSpace', () => {
    const specs = engineSpecs()
    expect(specs.map((s) => s.id)).toEqual(['personal', 'work'])

    const personal = engineSpec('personal')
    const work = engineSpec('work')

    expect(personal.newCoworkerCard.summary.startsWith(personal.displayName)).toBe(false)
    expect(work.newCoworkerCard.summary.startsWith(work.displayName)).toBe(false)

    expect(personal.memoryLayer.id).toBe('personal_private_vault')
    expect(personal.memoryLayer.dbFile).toBe('personal-memory.sqlite')
    expect(personal.memoryLayer.crossEngineExport).toBe('deny')
    expect(work.memoryLayer.id).toBe('work_scoped_store')
    expect(work.memoryLayer.dbFile).toBe('work-memory.sqlite')
    expect(work.memoryLayer.provenanceRequired).toBe(true)
    expect(work.memoryLayer.auditLog).toBe(true)
    expect(work.memoryLayer.crossEngineExport).toBe('deny')

    expect(personal.toolAllowlist.deniedPacks).toContain('terminal')
    expect(work.toolAllowlist.allowedPacks).toContain('terminal')
    expect(work.toolAllowlist.gatedPackModes.email_work).toBe('draft_only')

    expect(personal.permissionLaw.id).toBe('local_first_consent')
    expect(work.permissionLaw.id).toBe('rbac_hitl_drift_guarded')
    expect(work.permissionLaw.allowAlwaysForIrreversible).toBe(false)

    expect(personal.driftGuardDefaults.autoApproveOnTimeout).toBe(false)
    expect(work.driftGuardDefaults.autoApproveOnTimeout).toBe(false)
    expect(work.driftGuardDefaults.check1AtApproval).toBe(true)
    expect(work.driftGuardDefaults.check2AtExecution).toBe(true)

    expect(personal.durablePolicy.enabled).toBe(false)
    expect(personal.durablePolicy.timerModel).toBe('foreground_only')
    expect(work.durablePolicy.enabled).toBe(true)
    expect(work.durablePolicy.wall1Fencing).toBe(true)
    expect(work.durablePolicy.wall2MutationSerialization).toBe(true)
    expect(work.durablePolicy.timerModel).toBe('durable_timers')

    expect(personal.budgetDefaults.maxSpendPerTaskUsd).toBe(50)
    expect(work.budgetDefaults.maxSpendPerTaskUsd).toBe(100)
    expect(personal.killSwitchScopes.map((k) => k.id)).toEqual([
      'pause_run',
      'freeze_schedule',
      'halt_mutations'
    ])
    expect(work.killSwitchScopes.map((k) => k.id)).toEqual([
      'pause_run',
      'freeze_schedule',
      'halt_mutations'
    ])
    expect(personal.crossEngineAccess).toBe('deny')
    expect(work.engineImmutableAfterCreate).toBe(true)
  })
})
