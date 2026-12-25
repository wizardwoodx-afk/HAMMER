// ============================================================================
// TERMINAL COMMAND ENGINE — getopt-style argument parser
// ----------------------------------------------------------------------------
// A strict minimist-lite used by every command so flag handling stays
// consistent: combined short flags (-la), long flags (--all), long aliases
// (--human-readable -> h), options with values (-n 5, -n5, --lines=5), '--'
// end-of-options marker, and collected errors with coreutils-style messages.
// ============================================================================

export interface ArgSpec {
  /** Boolean flags (canonical short names, e.g. 'l', 'a', 'R'). */
  readonly flags?: readonly string[];
  /** Options that consume a value (canonical short names, e.g. 'n', 'e'). */
  readonly options?: readonly string[];
  /** Long-name -> canonical-name map (e.g. { all: 'a' }). */
  readonly alias?: Readonly<Record<string, string>>;
}

export interface ParsedArgs {
  /** Canonical boolean flags that appeared. */
  readonly flags: ReadonlySet<string>;
  /** Canonical option -> value (last occurrence wins). */
  readonly options: ReadonlyMap<string, string>;
  /** Positional operands after flag extraction. */
  readonly positional: readonly string[];
  /** Human-readable parse errors (invalid option, missing value, ...). */
  readonly errors: readonly string[];
}

const LONG_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;

function canonical(spec: ArgSpec, name: string): string | null {
  const alias = spec.alias ?? {};
  if (Object.prototype.hasOwnProperty.call(alias, name)) return alias[name];
  const flags = spec.flags ?? [];
  const options = spec.options ?? [];
  if (flags.includes(name) || options.includes(name)) return name;
  return null;
}

/**
 * Parses argv against the spec. Unknown options and missing values are
 * recorded in `errors` (callers map them to usage messages + exit codes);
 * parsing continues so all problems surface in one shot.
 */
export function parseArgs(argv: readonly string[], spec: ArgSpec): ParsedArgs {
  const flags = new Set<string>();
  const options = new Map<string, string>();
  const positional: string[] = [];
  const errors: string[] = [];
  let noMoreOptions = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (noMoreOptions || arg === '-' || !arg.startsWith('-') || arg === '') {
      positional.push(arg);
      continue;
    }
    if (arg === '--') {
      noMoreOptions = true;
      continue;
    }

    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      const name = eq === -1 ? body : body.slice(0, eq);
      const inlineValue = eq === -1 ? null : body.slice(eq + 1);
      if (!LONG_NAME.test(name)) {
        errors.push(`unrecognized option '${arg}'`);
        continue;
      }
      const canon = canonical(spec, name);
      if (canon === null) {
        errors.push(`unrecognized option '${arg}'`);
        continue;
      }
      const isOption = (spec.options ?? []).includes(canon);
      if (isOption) {
        if (inlineValue !== null) {
          options.set(canon, inlineValue);
        } else if (i + 1 < argv.length) {
          options.set(canon, argv[i + 1]);
          i += 1;
        } else {
          errors.push(`option '--${name}' requires an argument`);
        }
      } else if (inlineValue !== null) {
        errors.push(`option '--${name}' doesn't allow an argument`);
      } else {
        flags.add(canon);
      }
      continue;
    }

    // Short-option cluster: -abc / -n5 / -n 5
    const cluster = arg.slice(1);
    for (let c = 0; c < cluster.length; c += 1) {
      const ch = cluster[c];
      const canon = canonical(spec, ch);
      if (canon === null) {
        errors.push(`invalid option -- '${ch}'`);
        continue;
      }
      if ((spec.options ?? []).includes(canon)) {
        const rest = cluster.slice(c + 1);
        if (rest.length > 0) {
          options.set(canon, rest);
        } else if (i + 1 < argv.length) {
          options.set(canon, argv[i + 1]);
          i += 1;
        } else {
          errors.push(`option requires an argument -- '${ch}'`);
        }
        break;
      }
      flags.add(canon);
    }
  }

  return { flags, options, positional, errors };
}

/** Reads an integer option; returns null when absent or not a clean integer. */
export function intOption(parsed: ParsedArgs, name: string): number | null {
  const raw = parsed.options.get(name);
  if (raw === undefined) return null;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || String(value) !== raw.trim()) return null;
  return value;
}

/** Reads a positive-integer option (0 rejected); null when absent/invalid. */
export function positiveIntOption(parsed: ParsedArgs, name: string): number | null {
  const value = intOption(parsed, name);
  return value !== null && value > 0 ? value : null;
}
