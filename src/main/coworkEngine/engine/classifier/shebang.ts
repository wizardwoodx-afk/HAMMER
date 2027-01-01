/**
 * Classifier module — shebang (`#!`) interpreter parsing.
 *
 * Extracts the programming language from the first line of a script.
 * Handles direct interpreter paths (`#!/usr/bin/python3.11`), the
 * `/usr/bin/env` indirection with flags (`#!/usr/bin/env -S deno run -A`),
 * whitespace/BOM tolerance, CR line endings and the Nix special form
 * (`#!/usr/bin/env nix-shell -i python3 …`, where the REAL interpreter
 * follows the `-i` flag). Pure string work; no filesystem involved.
 */

/** Result of parsing a shebang line. */
export interface ShebangInfo {
  /** Language identifier (`python`, `shellscript`) or null when unrecognized. */
  language: string | null;
  /** The interpreter token as written after flag stripping (`python3.11`). */
  interpreter: string;
  /** Base name of the interpreter (`python3.11` → `python3`). */
  base: string;
  /** 0–1 confidence in the language mapping (family match ⇒ higher). */
  confidence: number;
}

/**
 * Map an interpreter base name to a language family.
 * Keys are matched after lowercasing and stripping version suffixes.
 */
const INTERPRETER_MAP: Readonly<Record<string, { language: string; confidence: number }>> = {
  python: { language: "python", confidence: 0.95 },
  python2: { language: "python", confidence: 0.95 },
  python3: { language: "python", confidence: 0.95 },
  pypy: { language: "python", confidence: 0.9 },
  pypy3: { language: "python", confidence: 0.9 },
  node: { language: "javascript", confidence: 0.95 },
  nodejs: { language: "javascript", confidence: 0.95 },
  deno: { language: "typescript", confidence: 0.85 },
  bun: { language: "javascript", confidence: 0.8 },
  tsx: { language: "typescript", confidence: 0.95 },
  "ts-node": { language: "typescript", confidence: 0.95 },
  bash: { language: "shellscript", confidence: 0.95 },
  sh: { language: "shellscript", confidence: 0.9 },
  dash: { language: "shellscript", confidence: 0.9 },
  zsh: { language: "shellscript", confidence: 0.95 },
  ksh: { language: "shellscript", confidence: 0.9 },
  csh: { language: "shellscript", confidence: 0.8 },
  tcsh: { language: "shellscript", confidence: 0.8 },
  fish: { language: "fish", confidence: 0.95 },
  ruby: { language: "ruby", confidence: 0.95 },
  rbx: { language: "ruby", confidence: 0.9 },
  jruby: { language: "ruby", confidence: 0.9 },
  perl: { language: "perl", confidence: 0.95 },
  perl6: { language: "raku", confidence: 0.9 },
  raku: { language: "raku", confidence: 0.9 },
  lua: { language: "lua", confidence: 0.95 },
  luajit: { language: "lua", confidence: 0.95 },
  php: { language: "php", confidence: 0.95 },
  "php-cli": { language: "php", confidence: 0.9 },
  pwsh: { language: "powershell", confidence: 0.95 },
  powershell: { language: "powershell", confidence: 0.95 },
  rscript: { language: "r", confidence: 0.95 },
  awk: { language: "awk", confidence: 0.95 },
  gawk: { language: "awk", confidence: 0.95 },
  mawk: { language: "awk", confidence: 0.95 },
  groovy: { language: "groovy", confidence: 0.95 },
  scala: { language: "scala", confidence: 0.95 },
  swift: { language: "swift", confidence: 0.95 },
  dart: { language: "dart", confidence: 0.95 },
  coffee: { language: "coffeescript", confidence: 0.95 },
  elixir: { language: "elixir", confidence: 0.95 },
  scheme: { language: "scheme", confidence: 0.95 },
  guile: { language: "scheme", confidence: 0.9 },
  csi: { language: "scheme", confidence: 0.9 },
  racket: { language: "racket", confidence: 0.95 },
  tclsh: { language: "tcl", confidence: 0.95 },
  wish: { language: "tcl", confidence: 0.9 },
  osascript: { language: "applescript", confidence: 0.9 },
  crystal: { language: "crystal", confidence: 0.95 },
  janet: { language: "janet", confidence: 0.9 },
  nix: { language: "nix", confidence: 0.9 },
  nim: { language: "nim", confidence: 0.9 },
  zig: { language: "zig", confidence: 0.9 },
  make: { language: "makefile", confidence: 0.9 },
  gnumake: { language: "makefile", confidence: 0.9 },
};

/**
 * Parse the shebang line of `text`, if present.
 *
 * @param text - File content (only the first line is examined; a leading
 *   UTF-8 BOM and `#!` with optional following whitespace are tolerated).
 * @returns The parsed interpreter info, or null when there is no shebang.
 *
 * @example
 * ```ts
 * parseShebang("#!/usr/bin/env python3\nprint('hi')"); // { language: "python", … }
 * parseShebang("#! /bin/sh -eu");                       // { language: "shellscript", … }
 * parseShebang("const x = 1;");                         // null
 * ```
 */
export function parseShebang(text: string): ShebangInfo | null {
  if (typeof text !== "string" || text.length === 0) return null;
  let probe = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (!probe.startsWith("#!")) return null;
  // `#! ` (with space) is legal — allow optional whitespace after `#!`.
  probe = probe.slice(2).replace(/^[ \t]+/, "");
  const nl = probe.search(/[\r\n]/);
  const line = nl === -1 ? probe : probe.slice(0, nl);
  const tokens = line.trim().split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) return null;

  let index = 0;
  let interpreter = tokens[0] ?? "";

  // `/usr/bin/env` indirection (or bare `env`) — skip flags, take next arg.
  if (interpreter === "env" || interpreter.endsWith("/env")) {
    index = 1;
    while (index < tokens.length && (tokens[index] ?? "").startsWith("-")) {
      index++;
    }
    interpreter = tokens[index] ?? "";
    if (interpreter === "") return null;
  }

  // Strip any leading path from the interpreter.
  const lastSlash = interpreter.lastIndexOf("/");
  let base = lastSlash === -1 ? interpreter : interpreter.slice(lastSlash + 1);
  base = base.toLowerCase();

  // Nix form: `nix-shell -i <interpreter> …` — the real interpreter follows -i.
  if (base === "nix-shell") {
    for (let i = index + 1; i < tokens.length - 1; i++) {
      if (tokens[i] === "-i") {
        const real = tokens[i + 1] ?? "";
        const realBase = real.toLowerCase().replace(/.*\//, "");
        const mapped = lookupInterpreter(realBase);
        return {
          language: mapped?.language ?? null,
          interpreter: real,
          base: stripVersion(realBase),
          confidence: mapped?.confidence ?? 0.5,
        };
      }
    }
    return { language: "nix", interpreter, base, confidence: 0.7 };
  }

  const mapped = lookupInterpreter(base);
  return {
    language: mapped?.language ?? null,
    interpreter,
    base: stripVersion(base),
    confidence: mapped?.confidence ?? 0.5,
  };
}

/** Exact interpreter lookup with version-suffix fallback. */
function lookupInterpreter(base: string): { language: string; confidence: number } | undefined {
  const exact = INTERPRETER_MAP[base];
  if (exact) return exact;
  // python3.11 → python3 → python family.
  const noPatch = base.replace(/\.\d+$/, "");
  const coarse = INTERPRETER_MAP[noPatch] ?? INTERPRETER_MAP[noPatch.replace(/\d+$/, "")];
  return coarse;
}

/** `python3.11` → `python3`; `ruby2.7` → `ruby`. */
function stripVersion(base: string): string {
  return base.replace(/\.\d+.*$/, "");
}
