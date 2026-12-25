/**
 * Command-line argument parsing for the headless entry point.
 *
 * Parsing is pure: a slice of argv is read against a declared spec and a
 * result is returned. Nothing here touches process, the filesystem, or the
 * network, so the whole module is covered by ordinary table-driven tests.
 */

/** One positional parameter a command accepts. */
export interface PositionalSpec {
  readonly name: string
  readonly description: string
  /** Required positionals must appear. Defaults to true unless variadic. */
  readonly required?: boolean
  /** Collects every remaining value. Only the last positional may set this. */
  readonly variadic?: boolean
}

/** Value types a flag may carry. */
export type FlagValue = string | number | boolean

/** One flag a command accepts. */
export interface FlagSpec {
  readonly name: string
  readonly short?: string
  readonly kind: 'boolean' | 'string' | 'number'
  readonly description: string
  /** Value used when the flag is absent. Booleans default to false. */
  readonly default?: FlagValue
}

/** What a command expects from its slice of argv. */
export interface ArgSpec {
  readonly positionals?: readonly PositionalSpec[]
  readonly flags?: readonly FlagSpec[]
  /** Treat unknown flags as errors. Defaults to true. */
  readonly strict?: boolean
}

/** The outcome of a parse. Non-empty errors mean the caller should bail out. */
export interface ParsedArgs {
  readonly positionals: readonly string[]
  readonly named: Readonly<Record<string, string | readonly string[]>>
  readonly flags: Readonly<Record<string, FlagValue>>
  readonly errors: readonly string[]
}

/**
 * Parse argv against a spec.
 *
 * The parser never throws. Every issue (missing positional, unknown flag,
 * bad number, missing value, extra argument) is collected in errors so the
 * caller can show a complete complaint in one pass.
 */
export function parseArgs(argv: readonly string[], spec: ArgSpec): ParsedArgs {
  const positionals: string[] = []
  const flags: Record<string, FlagValue> = {}
  const errors: string[] = []

  const declared = spec.flags ?? []
  const longFlags = new Map<string, FlagSpec>()
  const shortFlags = new Map<string, FlagSpec>()
  for (const flag of declared) {
    longFlags.set(flag.name, flag)
    if (flag.short !== undefined) shortFlags.set(flag.short, flag)
  }

  // Seed defaults so a flag that was never supplied still reads back.
  for (const flag of declared) {
    if (flag.kind === 'boolean') {
      flags[flag.name] = typeof flag.default === 'boolean' ? flag.default : false
    } else {
      flags[flag.name] = flag.default ?? ''
    }
  }

  let afterTerminator = false
  let index = 0
  while (index < argv.length) {
    const token = argv[index]
    index++

    if (afterTerminator) {
      positionals.push(token)
      continue
    }
    if (token === '--') {
      afterTerminator = true
      continue
    }

    const isLong = token.startsWith('--') && token.length > 2
    const isShort = !isLong && token.startsWith('-') && token.length > 1 && token !== '-'
    if (!isLong && !isShort) {
      positionals.push(token)
      continue
    }

    // Split --name=value and -n=value into a name and an inline value.
    const body = isLong ? token.slice(2) : token.slice(1)
    const equals = body.indexOf('=')
    const name = equals < 0 ? body : body.slice(0, equals)
    const inline = equals < 0 ? undefined : body.slice(equals + 1)
    const flag = isLong ? longFlags.get(name) : shortFlags.get(name)

    if (flag === undefined) {
      if (spec.strict !== false) {
        const label = isLong ? `--${name}` : `-${name}`
        errors.push(`unknown option "${label}"${suggestOption(label, declared)}`)
      }
      continue
    }

    if (flag.kind === 'boolean') {
      // A bare boolean flag means true; an inline value may override it.
      if (inline === undefined) {
        flags[flag.name] = true
      } else {
        const value = readBoolean(inline)
        if (value === null) {
          errors.push(`option --${flag.name} expects true or false, got "${inline}"`)
        } else {
          flags[flag.name] = value
        }
      }
      continue
    }

    let raw = inline
    if (raw === undefined && index < argv.length) {
      raw = argv[index]
      index++
    }
    if (raw === undefined) {
      errors.push(`option --${flag.name} requires a ${flag.kind} value`)
      continue
    }

    if (flag.kind === 'number') {
      const value = Number(raw)
      if (raw.trim() === '' || !Number.isFinite(value)) {
        errors.push(`option --${flag.name} expects a number, got "${raw}"`)
        continue
      }
      flags[flag.name] = value
    } else {
      flags[flag.name] = raw
    }
  }

  // Match collected positionals against the declared positional parameters.
  const params = spec.positionals ?? []
  const named: Record<string, string | readonly string[]> = {}
  let consumed = 0
  for (const param of params) {
    const variadic = param.variadic === true
    const required = param.required ?? !variadic
    if (variadic) {
      const rest = positionals.slice(consumed)
      named[param.name] = rest
      consumed = positionals.length
      if (required && rest.length === 0) errors.push(`missing argument <${param.name}>`)
      continue
    }
    const value = positionals[consumed]
    if (value === undefined) {
      if (required) errors.push(`missing argument <${param.name}>`)
      continue
    }
    named[param.name] = value
    consumed++
  }

  if (params.length === 0) {
    positionals.forEach((value, i) => {
      named[`arg${i}`] = value
    })
  } else if (params[params.length - 1].variadic !== true) {
    const extras = positionals.slice(consumed)
    if (extras.length > 0) {
      const list = extras.map((value) => `"${value}"`).join(', ')
      errors.push(`unexpected argument${extras.length === 1 ? '' : 's'}: ${list}`)
    }
  }

  return { positionals, named, flags, errors }
}

/** Parse the accepted spellings of a boolean inline value. */
function readBoolean(raw: string): boolean | null {
  switch (raw.toLowerCase()) {
    case 'true':
    case '1':
    case 'yes':
    case 'on':
      return true
    case 'false':
    case '0':
    case 'no':
    case 'off':
      return false
    default:
      return null
  }
}

/**
 * Build a "did you mean" suffix for an unknown option. A declared name within
 * two edits wins; otherwise a single declared name that starts with the input
 * is suggested. Returns an empty string when nothing is close.
 */
export function suggestOption(input: string, flags: readonly FlagSpec[]): string {
  const candidates: string[] = []
  for (const flag of flags) {
    candidates.push(`--${flag.name}`)
    if (flag.short !== undefined) candidates.push(`-${flag.short}`)
  }

  let best: string | undefined
  let bestDistance = 3
  for (const candidate of candidates) {
    const distance = editDistance(input, candidate)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  if (best !== undefined) return ` (did you mean "${best}"?)`

  const prefixed = candidates.filter((candidate) => candidate.startsWith(input))
  if (prefixed.length === 1) return ` (did you mean "${prefixed[0]}"?)`
  return ''
}

/** Levenshtein edit distance between two strings. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  let previous = Array.from({ length: b.length + 1 }, (_unused, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const substitute = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, substitute)
    }
    previous = current
  }
  return previous[b.length]
}
