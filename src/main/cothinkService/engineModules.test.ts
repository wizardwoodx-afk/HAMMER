/**
 * Contract of the live engine-module inventory. The catalog must describe only
 * modules that are actually linked into the app, derive every number from the
 * imported surfaces, and expose nothing but ids and bounded counts.
 */
import { describe, expect, it } from 'vitest'
import { engineModuleInventory, engineModuleSummary } from './engineModules'

describe('engine module inventory', () => {
  it('lists only real, linked capability modules with unique ids', () => {
    const inventory = engineModuleInventory()
    expect(inventory.length).toBeGreaterThan(0)
    const ids = inventory.map((module) => module.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ['observatory', 'research', 'dataplane', 'skillforge', 'pluginhost', 'simulab', 'voice', 'chat']) {
      expect(ids, `${id} must be linked into the app`).toContain(id)
    }
  })

  it('derives a real export count and a known family for every module', () => {
    for (const module of engineModuleInventory()) {
      expect(Number.isInteger(module.exports)).toBe(true)
      expect(module.exports).toBeGreaterThan(0)
      expect(['engine', 'runtime', 'service']).toContain(module.family)
      expect(Object.keys(module)).toEqual(['id', 'family', 'exports'])
    }
  })

  it('returns frozen data that callers cannot change', () => {
    const inventory = engineModuleInventory()
    expect(Object.isFrozen(inventory)).toBe(true)
    expect(Object.isFrozen(inventory[0])).toBe(true)
    expect(Object.isFrozen(engineModuleSummary())).toBe(true)
  })

  it('summarises the real inventory into bounded counts', () => {
    const inventory = engineModuleInventory()
    const summary = engineModuleSummary()
    expect(Object.keys(summary)).toEqual(['observed', 'modules', 'exports', 'families'])
    expect(summary.observed).toBe(true)
    expect(summary.modules).toBe(inventory.length)
    expect(summary.exports).toBe(inventory.reduce((total, module) => total + module.exports, 0))
    expect(summary.families).toBe(new Set(inventory.map((module) => module.family)).size)
  })
})
