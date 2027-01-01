/**
 * SelfImpulse — variant engine.
 *
 * A typed, dependency-free class composer in the spirit of CVA, tuned
 * for this codebase's rule: one variant axis per prop, no runtime
 * Tailwind-merge parsing. Components declare `base`, per-prop variant
 * maps and optional compound overrides; the engine folds props into a
 * class string and exports a `VariantProps` type so consumers get
 * autocomplete without importing React types.
 */

export type ClassValue = string | false | null | undefined

export interface VariantConfig {
  /** Classes always present (layout + typography rules). */
  base?: ClassValue
  /** One map per variant prop. Keys are values, values are classes. */
  variants?: Record<string, Record<string, string>>
  /** Default value applied when the prop is undefined. */
  defaults?: Record<string, string | undefined>
  /** Classes applied when several props match at once (AND semantics). */
  compound?: ReadonlyArray<{
    when: Record<string, string>
    classes: string
  }>
}

/** Flatten any mix of strings/falsies into a space-joined class string. */
export function classes(...values: ClassValue[]): string {
  const out: string[] = []
  for (const value of values) if (typeof value === 'string' && value.length > 0) out.push(value)
  return out.join(' ')
}

/**
 * Create a variant resolver. The returned function accepts the variant
 * props plus extra classes and produces the final class string.
 *
 * ```tsx
 * const button = variant({
 *   base: 'inline-flex items-center',
 *   variants: { tone: { solid: 'bg-accent', ghost: 'bg-transparent' } },
 *   defaults: { tone: 'solid' },
 * })
 * button({ tone: 'ghost' }) // => 'inline-flex items-center bg-transparent'
 * ```
 */
export function variant<Config extends VariantConfig>(config: Config) {
  type VariantProps = Partial<{ [K in keyof Config['variants']]: string }> & {
    className?: string
  }

  function resolve(props: VariantProps = {}): string {
    const parts: string[] = []
    if (config.base) parts.push(config.base)

    const effective: Record<string, string> = {}
    for (const axis of Object.keys(config.variants ?? {})) {
      const given = (props as Record<string, unknown>)[axis]
      const fallback = config.defaults?.[axis]
      effective[axis] = typeof given === 'string' ? given : (fallback ?? '')
    }

    for (const [axis, map] of Object.entries(config.variants ?? {})) {
      const key = effective[axis]
      if (key && map[key]) parts.push(map[key])
    }

    for (const rule of config.compound ?? []) {
      let match = true
      for (const [axis, value] of Object.entries(rule.when)) {
        if (effective[axis] !== value) {
          match = false
          break
        }
      }
      if (match) parts.push(rule.classes)
    }

    const extra = (props as { className?: string }).className
    if (extra) parts.push(extra)
    return parts.join(' ')
  }

  return resolve
}

/** Extract the prop signature a variant resolver accepts. */
export type VariantPropsOf<T> = T extends (props: infer P) => string ? P : never
