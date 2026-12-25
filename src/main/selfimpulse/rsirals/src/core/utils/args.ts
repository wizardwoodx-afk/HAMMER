/**
 * Typed CLI argument parser used by the config layer (defaults → env → CLI)
 * and the cli module. Supports long flags, `--key=value`, `--key value`,
 * negation via `--no-key`, repeated flags into arrays, and `--` positional
 * passthrough. Never throws: unknown args are reported for the caller.
 */

/** Parsed CLI arguments. */
export interface ParsedArgs {
  /** Long options: `--verbose` → true, `--n=5` → 5. */
  flags: Record<string, string | number | boolean | string[]>;
  /** Positional arguments (before `--`). */
  positionals: string[];
  /** Everything after `--` verbatim. */
  passthrough: string[];
  /** Unknown `--` flags not present in `known`. */
  unknown: string[];
}

/** Options for parse. */
export interface ParseArgsOptions {
  /** Known long flag names (for unknown detection). `--no-x` maps to `x`. */
  known?: readonly string[];
  /** Flags expected to take a value; others parse as booleans. */
  valueFlags?: readonly string[];
  /** Flags allowed to repeat (collected into arrays). */
  multiFlags?: readonly string[];
  /** Flags coerced to numbers. */
  numberFlags?: readonly string[];
  /** Aliases: short → long ('-v' → 'verbose'). */
  aliases?: Readonly<Record<string, string>>;
}

/**
 * Parse an argv array (excluding the executable and script path).
 */
export function parseArgs(argv: readonly string[], opts: ParseArgsOptions = {}): ParsedArgs {
  const valueFlags = new Set(opts.valueFlags ?? []);
  const multiFlags = new Set(opts.multiFlags ?? []);
  const numberFlags = new Set(opts.numberFlags ?? []);
  const known = new Set(opts.known ?? []);
  const aliases = opts.aliases ?? {};

  const flags: Record<string, string | number | boolean | string[]> = {};
  const positionals: string[] = [];
  const passthrough: string[] = [];
  const unknown: string[] = [];

  const setFlag = (name: string, raw: string | boolean): void => {
    // Kebab-case flags are exposed under both spellings (`--data-dir` →
    // flags['data-dir'] and flags.dataDir) so consumers can use either.
    const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    const set = (key: string): void => {
      if (multiFlags.has(name)) {
        const cur = flags[key];
        const value = typeof raw === 'boolean' ? String(raw) : raw;
        if (Array.isArray(cur)) (cur as unknown[]).push(value);
        else flags[key] = [value];
      } else {
        flags[key] = raw;
      }
    };
    set(name);
    if (camel !== name) set(camel);
  };

  let i = 0;
  let passthroughMode = false;
  while (i < argv.length) {
    const arg = argv[i]!;
    if (passthroughMode) {
      passthrough.push(arg);
      i++;
      continue;
    }
    if (arg === '--') {
      passthroughMode = true;
      i++;
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const rawName = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      const inlineValue = eq >= 0 ? arg.slice(eq + 1) : undefined;
      const negate = rawName.startsWith('no-');
      const name = negate ? rawName.slice(3) : rawName;
      if (valueFlags.has(name)) {
        let value: string;
        if (inlineValue !== undefined) value = inlineValue;
        else {
          i++;
          value = argv[i] ?? '';
        }
        if (numberFlags.has(name)) setFlag(name, String(Number(value)));
        else setFlag(name, value);
      } else if (inlineValue !== undefined) {
        // `--flag=value` on a boolean flag is still a boolean true
        setFlag(name, true);
      } else {
        setFlag(name, !negate);
      }
      if (known.size > 0 && !known.has(name) && !unknown.includes(name)) unknown.push(name);
      i++;
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      const aliasTarget = aliases[arg.slice(1)];
      if (aliasTarget) {
        const eq = arg.indexOf('=');
        if (valueFlags.has(aliasTarget)) {
          let value: string;
          if (eq >= 0) value = arg.slice(eq + 1);
          else {
            i++;
            value = argv[i] ?? '';
          }
          setFlag(aliasTarget, numberFlags.has(aliasTarget) ? String(Number(value)) : value);
        } else {
          setFlag(aliasTarget, true);
        }
        i++;
        continue;
      }
      // not a known alias — treat as positional (caller decides)
      positionals.push(arg);
      i++;
      continue;
    }
    positionals.push(arg);
    i++;
  }
  return { flags, positionals, passthrough, unknown };
}

/** Coerce a parsed flag to number with a default. */
export function flagNumber(flags: Record<string, string | number | boolean | string[]>, name: string, dflt: number): number {
  const v = flags[name];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v !== '' && Number.isFinite(Number(v))) return Number(v);
  return dflt;
}

/** Coerce a parsed flag to boolean with a default. */
export function flagBool(flags: Record<string, string | number | boolean | string[]>, name: string, dflt = false): boolean {
  const v = flags[name];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true' || v === '1' || v === 'yes';
  return dflt;
}

/** Coerce a parsed flag to string with a default. */
export function flagString(flags: Record<string, string | number | boolean | string[]>, name: string, dflt = ''): string {
  const v = flags[name];
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return dflt;
}

/** All values of a (possibly multi) flag as string[]. */
export function flagList(flags: Record<string, string | number | boolean | string[]>, name: string): string[] {
  const v = flags[name];
  if (v === undefined) return [];
  if (Array.isArray(v)) return v;
  return [String(v)];
}
