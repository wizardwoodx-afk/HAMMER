/**
 * Dynamic Island theme bridge tests.
 *
 * The accent mapping rules, the color math (brighten / deepen /
 * soften), the hex parsing edge cases and the fallback behavior when
 * a theme is unusable. The chrome never themes — that is the device.
 */

import { describe, expect, test } from 'vitest'
import {
  AUTHENTIC_ACCENTS,
  AUTHENTIC_SURFACE,
  FIXED_CHROME,
  accentsFromTheme,
  brighten,
  deepen,
  hexToRgb,
  readThemeStatus,
  rgbToHex,
  soften,
  surfaceForTheme,
  themedAccent
} from './theme'
import { ISLAND_COLORS } from './morph'
import { THEMES, THEME_ENTRIES, getTheme } from '../../themes'
import type { ThemeTokens } from '../../design/types'

describe('color math', (): void => {
  test('hexToRgb parses 6-digit hex', (): void => {
    expect(hexToRgb('#30D158')).toEqual([48, 209, 88])
    expect(hexToRgb('FF453A')).toEqual([255, 69, 58])
  })

  test('hexToRgb expands 3-digit shorthand', (): void => {
    expect(hexToRgb('#fff')).toEqual([255, 255, 255])
    expect(hexToRgb('#000')).toEqual([0, 0, 0])
  })

  test('hexToRgb tolerates 8-digit (alpha ignored)', (): void => {
    expect(hexToRgb('#30D15880')).toEqual([48, 209, 88])
  })

  test('hexToRgb rejects garbage', (): void => {
    expect(hexToRgb('nope')).toBeNull()
    expect(hexToRgb('#ZZZZZZ')).toBeNull()
    expect(hexToRgb('')).toBeNull()
  })

  test('rgbToHex round-trips', (): void => {
    expect(rgbToHex(48, 209, 88)).toBe('#30d158')
    expect(rgbToHex(0, 0, 0)).toBe('#000000')
    expect(rgbToHex(300, -5, 128)).toBe('#ff0080')
  })

  test('brighten mixes toward white', (): void => {
    expect(brighten('#000000', 1)).toBe('#ffffff')
    expect(brighten('#000000', 0)).toBe('#000000')
    expect(brighten('#30d158', 0.5)).not.toBe('#30d158')
  })

  test('deepen mixes toward black', (): void => {
    expect(deepen('#ffffff', 1)).toBe('#000000')
    expect(deepen('#ffffff', 0)).toBe('#ffffff')
  })

  test('soften mixes toward the chrome background', (): void => {
    const softened = soften('#ffffff', 1)
    expect(softened.toLowerCase()).toBe(FIXED_CHROME.background)
    expect(soften('#ffffff', 0)).toBe('#ffffff')
  })

  test('garbage inputs pass through unchanged', (): void => {
    expect(brighten('not-a-color', 0.5)).toBe('not-a-color')
    expect(deepen('nope', 0.5)).toBe('nope')
  })
})

describe('AUTHENTIC_SURFACE', (): void => {
  test('the accent map is exactly the Apple system colors', (): void => {
    expect(AUTHENTIC_ACCENTS).toEqual({
      green: '#30D158',
      red: '#FF453A',
      orange: '#FF9F0A',
      blue: '#0A84FF',
      yellow: '#FFD60A',
      teal: '#40C8E0',
      indigo: '#5E5CE6'
    })
  })

  test('the chrome is fixed hardware black', (): void => {
    expect(FIXED_CHROME.background).toBe('#000000')
    expect(FIXED_CHROME.ink).toBe(ISLAND_COLORS.ink)
    expect(AUTHENTIC_SURFACE.chrome.background).toBe('#000000')
  })
})

describe('accentsFromTheme', (): void => {
  const theme: ThemeTokens = getTheme('black-mercury')

  test('maps status tokens to the accent vocabulary', (): void => {
    const accents = accentsFromTheme(theme)
    expect(accents.green).toBe(theme.status.success.base)
    expect(accents.red).toBe(theme.status.danger.base)
    expect(accents.orange).toBe(theme.status.warning.base)
    expect(accents.blue).toBe(theme.color.accent)
  })

  test('yellow derives from warning brightened, teal from accent softened', (): void => {
    const accents = accentsFromTheme(theme)
    expect(accents.yellow).toBe(brighten(theme.status.warning.base, 0.18))
    expect(accents.teal).toBe(soften(theme.color.accent, 0.25))
    expect(accents.indigo).toBe(deepen(theme.color.accent, 0.2))
  })

  test('every shipped theme derives a full accent map', (): void => {
    for (const entry of THEME_ENTRIES) {
      const accents = accentsFromTheme(getTheme(entry.id))
      for (const accent of Object.values(accents)) {
        expect(accent, `${entry.id}: ${accent}`).toMatch(/^#[0-9a-fA-F]{6}$/)
      }
    }
  })
})

describe('surfaceForTheme', (): void => {
  test('a theme produces themed accents over fixed chrome', (): void => {
    const surface = surfaceForTheme(getTheme('kyoto-matcha'))
    expect(surface.accents.green).toBe(getTheme('kyoto-matcha').status.success.base)
    expect(surface.chrome.background).toBe('#000000')
  })

  test('null and undefined fall back to authentic', (): void => {
    expect(surfaceForTheme(null)).toEqual(AUTHENTIC_SURFACE)
    expect(surfaceForTheme(undefined)).toEqual(AUTHENTIC_SURFACE)
  })
})

describe('themedAccent', (): void => {
  test('each accent kind resolves from the surface', (): void => {
    const theme = getTheme('obsidian-pine')
    const surface = surfaceForTheme(theme)
    expect(themedAccent('call', '#30D158', surface)).toBe(surface.accents.green)
    expect(themedAccent('recording', '#FF453A', surface)).toBe(surface.accents.red)
    expect(themedAccent('maps', '#40C8E0', surface)).toBe(surface.accents.teal)
    expect(themedAccent('focus', '#5E5CE6', surface)).toBe(surface.accents.indigo)
    expect(themedAccent('charging', '#FFD60A', surface)).toBe(surface.accents.yellow)
    expect(themedAccent('faceid', '#0A84FF', surface)).toBe(surface.accents.blue)
  })

  test('unmapped kinds keep their authentic accent', (): void => {
    const surface = surfaceForTheme(getTheme('black-mercury'))
    expect(themedAccent('sports', '#ffffff', surface)).toBe('#ffffff')
    expect(themedAccent('timer', '#FF9F0A', surface)).toBe('#FF9F0A')
  })

  test('a null surface is a pure passthrough', (): void => {
    expect(themedAccent('call', '#30D158', null)).toBe('#30D158')
  })
})

describe('readThemeStatus', (): void => {
  test('reads a well-formed theme', (): void => {
    const status = readThemeStatus(THEMES['cashmere-sand'])
    expect(status).not.toBeNull()
    expect(status?.success).toBe(THEMES['cashmere-sand'].status.success.base)
  })

  test('rejects malformed shapes', (): void => {
    expect(readThemeStatus(null)).toBeNull()
    expect(readThemeStatus('theme')).toBeNull()
    expect(readThemeStatus({})).toBeNull()
    expect(readThemeStatus({ status: { success: 1, warning: 'x', danger: 'y' } })).toBeNull()
  })
})
