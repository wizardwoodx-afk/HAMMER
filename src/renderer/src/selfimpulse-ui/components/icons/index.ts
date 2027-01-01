/**
 * SelfImpulse — icon library barrel.
 *
 * Glyphs are grouped by domain (`core` = interface furniture,
 * `agent` = run-console vocabulary) but exported as one flat
 * namespace: `import { ChevronRightIcon } from '../icons'`. Every
 * glyph is an `IconComponent` — forwardRef, `currentColor`, sized in
 * pixels, invisible to assistive tech by default.
 */

export { makeIcon } from './core'
export type { IconComponent, IconProps } from './core'

export * from './core'
export * from './agent'
