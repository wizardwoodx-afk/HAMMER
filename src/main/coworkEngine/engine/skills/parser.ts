/**
 * SKILL.md parsing and deterministic rendering (Spec §5.2 U2, §3.2).
 *
 * The on-disk format is a YAML frontmatter block delimited by `---` lines,
 * followed by a markdown body:
 *
 * ```md
 * ---
 * name: deploy-checks
 * description: Run the deploy checklist before shipping to production.
 * when_to_use: Before any deployment step that touches production.
 * version: 1.2.0
 * scripts:
 *   - check.sh
 * ---
 *
 * ## Instructions
 * 1. ...
 * ```
 *
 * The parser implements a deliberate YAML-lite subset (single-line scalars
 * with optional quotes, full-line and inline `#` comments, block lists) and
 * rejects everything it does not understand with line-accurate errors — an
 * unknown key is a hard error, which is what makes `renderSkillMd` a
 * lossless inverse: `parse(render(parse(x))) === parse(x)` for every
 * supported document (see {@link isRoundTripStable}).
 */

import { deepEqual } from "../shared/json";
import { SkillError } from "../shared/errors";
import type { SkillFile } from "./types";

// ---------------------------------------------------------------------------
// Format constants
// ---------------------------------------------------------------------------

/** Conventional file name inside every skill directory. */
export const SKILL_FILE_NAME = "SKILL.md";

/** Maximum skill name length (kebab-case slug). */
export const MAX_NAME_LENGTH = 48;

/** Maximum description length in chars (the prompt-facing text). */
export const MAX_DESCRIPTION_LENGTH = 240;

/** Maximum `when_to_use` length in chars. */
export const MAX_WHEN_TO_USE_LENGTH = 400;

/** Maximum version string length. */
export const MAX_VERSION_LENGTH = 32;

/** Maximum body size in chars (16 KB — bodies hydrate on demand, not wholesale). */
export const MAX_BODY_CHARS = 16_384;

/** Maximum number of bundled scripts per skill. */
export const MAX_SCRIPTS = 16;

/** Maximum length of a single script name. */
export const MAX_SCRIPT_LENGTH = 64;

/** Name pattern: lowercase kebab-case slug. */
export const NAME_PATTERN = /^[a-z0-9-]+$/;

/** Version pattern: loose semver (`1`, `1.2`, `1.2.3`, `v1.2.3-rc.1+meta`). */
const VERSION_PATTERN = /^v?\d+\.\d+(\.\d+)?(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/** Frontmatter keys this format supports; anything else is rejected. */
const KNOWN_KEYS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "when_to_use",
  "version",
  "scripts",
]);

/** Keys that may carry a list value; all others are scalars. */
const LIST_KEYS: ReadonlySet<string> = new Set(["scripts"]);

const FRONTMATTER_DELIMITER = "---";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Build a parse/validation error carrying the 1-based offending line. */
function skillParseError(
  code: string,
  message: string,
  details: Record<string, unknown>,
): SkillError {
  return new SkillError(code, message, details);
}

// ---------------------------------------------------------------------------
// Path helper (host-agnostic, deterministic)
// ---------------------------------------------------------------------------

/**
 * Join path segments with `/`, collapsing duplicate separators and stripping
 * trailing slashes. Pure string work — no host path module (CONVENTIONS §1).
 *
 * @param parts - non-empty segments; empty segments are skipped.
 * @returns the joined path; `"."` when all parts are empty.
 */
export function joinPath(...parts: string[]): string {
  const joined = parts
    .filter((p) => p.length > 0)
    .join("/")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  return joined.length > 0 ? joined : ".";
}

/**
 * Path of the SKILL.md inside a skill directory.
 *
 * @param dir - skill directory path.
 */
export function skillFilePath(dir: string): string {
  return joinPath(dir, SKILL_FILE_NAME);
}

// ---------------------------------------------------------------------------
// YAML-lite scalar parsing
// ---------------------------------------------------------------------------

/**
 * Parse one scalar token: double-quoted (JSON escapes), single-quoted (raw),
 * or bare with an optional trailing ` # comment`. Returns `null` when the
 * token is empty after comment stripping — callers decide whether that is
 * fatal for the key.
 */
function parseScalarToken(
  token: string,
  line: number,
  sourcePath: string | undefined,
): string | null {
  const trimmed = token.trim();
  if (trimmed === "") return null;

  // Double-quoted: JSON string semantics, optional trailing comment.
  const dq = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/.exec(trimmed);
  if (dq) {
    try {
      // SAFETY: the regex guarantees a well-formed JSON string literal body.
      return JSON.parse(`"${dq[1]!}"`) as string;
    } catch {
      throw skillParseError("skill.parse.bad_escape", "Invalid escape sequence in quoted value", {
        line,
        sourcePath,
        token: trimmed,
      });
    }
  }

  // Single-quoted: raw content, no escapes, optional trailing comment.
  const sq = /^'([^']*)'(?:\s+#.*)?$/.exec(trimmed);
  if (sq) {
    return sq[1] ?? "";
  }

  // Starts with a quote but does not close it — treat as malformed.
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    throw skillParseError("skill.parse.unterminated_quote", "Quoted value is not terminated", {
      line,
      sourcePath,
      token: trimmed.slice(0, 40),
    });
  }

  // Bare scalar: strip an inline comment introduced by whitespace + '#'.
  const commentIdx = trimmed.indexOf(" #");
  const bare = (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
  return bare.length > 0 ? bare : null;
}

// ---------------------------------------------------------------------------
// Frontmatter
// ---------------------------------------------------------------------------

/** Parsed frontmatter: scalars plus (possibly empty) block lists, with lines. */
interface Frontmatter {
  scalars: Map<string, { value: string; line: number }>;
  lists: Map<string, { items: string[]; lines: number[] }>;
}

/**
 * Parse the frontmatter line block. Every line must be a comment, blank, a
 * `key: value` pair, or a `- item` belonging to the last-declared key.
 * Unknown keys, duplicate keys, mixed scalar/list values, and list values on
 * scalar-only keys are hard errors.
 *
 * @param lines - raw lines BETWEEN the `---` delimiters.
 * @param lineOffset - 1-based line number of `lines[0]` in the full document.
 */
function parseFrontmatterLines(
  lines: string[],
  lineOffset: number,
  sourcePath: string | undefined,
): Frontmatter {
  const fm: Frontmatter = { scalars: new Map(), lists: new Map() };
  let currentKey: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const lineNo = lineOffset + i;
    const trimmedFull = raw.trim();

    if (trimmedFull === "") continue;
    if (trimmedFull.startsWith("#")) continue;

    // List item continuation.
    const listItem = /^(\s*)-\s+(.*)$/.exec(raw);
    if (listItem) {
      if (currentKey === null) {
        throw skillParseError(
          "skill.parse.orphan_list_item",
          "List item has no preceding key",
          { line: lineNo, sourcePath },
        );
      }
      if (fm.scalars.has(currentKey)) {
        throw skillParseError(
          "skill.parse.mixed_list",
          `Key "${currentKey}" mixes an inline value with list items`,
          { line: lineNo, sourcePath, key: currentKey },
        );
      }
      if (!LIST_KEYS.has(currentKey)) {
        throw skillParseError(
          "skill.parse.list_not_allowed",
          `Key "${currentKey}" does not accept a list value`,
          { line: lineNo, sourcePath, key: currentKey },
        );
      }
      const item = parseScalarToken(listItem[2] ?? "", lineNo, sourcePath);
      const entry = fm.lists.get(currentKey);
      if (!entry) {
        throw skillParseError("skill.parse.internal", "List state missing", {
          line: lineNo,
          sourcePath,
          key: currentKey,
        });
      }
      entry.items.push(item ?? "");
      entry.lines.push(lineNo);
      continue;
    }

    // key: value
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):(.*)$/.exec(raw);
    if (!kv) {
      throw skillParseError(
        "skill.parse.unparseable_line",
        "Line is not a key/value pair, comment, or list item",
        { line: lineNo, sourcePath, text: raw.slice(0, 60) },
      );
    }
    const key = kv[1]!;
    if (!KNOWN_KEYS.has(key)) {
      throw skillParseError(
        "skill.parse.unknown_key",
        `Unknown frontmatter key "${key}" (supported: ${[...KNOWN_KEYS].join(", ")})`,
        { line: lineNo, sourcePath, key },
      );
    }
    if (fm.scalars.has(key) || fm.lists.has(key)) {
      throw skillParseError("skill.parse.duplicate_key", `Duplicate key "${key}"`, {
        line: lineNo,
        sourcePath,
        key,
      });
    }

    const valuePart = (kv[2] ?? "").trim();
    currentKey = key;
    if (valuePart === "") {
      // Empty value: opens a block list. Scalar keys with no items surface as
      // empty strings later; validation rejects missing required values.
      fm.lists.set(key, { items: [], lines: [] });
      continue;
    }
    const scalar = parseScalarToken(valuePart, lineNo, sourcePath);
    if (scalar === null) {
      throw skillParseError(
        "skill.parse.empty_value",
        `Key "${key}" has an empty value (omit the key instead)`,
        { line: lineNo, sourcePath, key },
      );
    }
    fm.scalars.set(key, { value: scalar, line: lineNo });
  }

  return fm;
}

/**
 * Extract the body: everything after the closing `---`, with exactly one
 * leading blank line consumed as the conventional separator and trailing
 * whitespace normalized away (trailing newlines are not significant).
 */
function extractBody(restLines: string[]): string {
  let start = 0;
  if (restLines.length > 0 && restLines[0]!.trim() === "") start = 1;
  return restLines.slice(start).join("\n").replace(/\s+$/, "");
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Validate a parsed {@link SkillFile} against the format contract.
 *
 * @param file - the file to check.
 * @param sourcePath - origin path for error context (optional).
 * @throws {SkillError} with code `skill.validation.*` on any violation.
 */
export function validateSkillFile(file: SkillFile, sourcePath?: string): void {
  if (typeof file.name !== "string" || file.name.length === 0) {
    throw skillParseError("skill.validation.name_missing", "Skill name is required", {
      sourcePath,
      key: "name",
    });
  }
  if (file.name.length > MAX_NAME_LENGTH) {
    throw skillParseError(
      "skill.validation.name_too_long",
      `Skill name exceeds ${MAX_NAME_LENGTH} characters`,
      { sourcePath, key: "name", length: file.name.length },
    );
  }
  if (!NAME_PATTERN.test(file.name)) {
    throw skillParseError(
      "skill.validation.name_not_slug",
      "Skill name must be lowercase [a-z0-9-] (kebab-case slug)",
      { sourcePath, key: "name", name: file.name },
    );
  }

  if (typeof file.description !== "string" || file.description.length === 0) {
    throw skillParseError(
      "skill.validation.description_missing",
      "Skill description is required",
      { sourcePath, key: "description" },
    );
  }
  if (file.description.length > MAX_DESCRIPTION_LENGTH) {
    throw skillParseError(
      "skill.validation.description_too_long",
      `Skill description exceeds ${MAX_DESCRIPTION_LENGTH} characters`,
      { sourcePath, key: "description", length: file.description.length },
    );
  }

  if (file.whenToUse.length > MAX_WHEN_TO_USE_LENGTH) {
    throw skillParseError(
      "skill.validation.when_to_use_too_long",
      `when_to_use exceeds ${MAX_WHEN_TO_USE_LENGTH} characters`,
      { sourcePath, key: "when_to_use", length: file.whenToUse.length },
    );
  }

  if (file.version !== undefined) {
    if (file.version.length === 0 || file.version.length > MAX_VERSION_LENGTH) {
      throw skillParseError(
        "skill.validation.version_bad_length",
        `version must be 1–${MAX_VERSION_LENGTH} characters`,
        { sourcePath, key: "version" },
      );
    }
    if (!VERSION_PATTERN.test(file.version)) {
      throw skillParseError(
        "skill.validation.version_not_semver",
        "version must look like semver (1.2.3, v1.2.3-rc.1)",
        { sourcePath, key: "version", version: file.version },
      );
    }
  }

  if (!Array.isArray(file.scripts)) {
    throw skillParseError("skill.validation.scripts_not_list", "scripts must be a list", {
      sourcePath,
      key: "scripts",
    });
  }
  if (file.scripts.length > MAX_SCRIPTS) {
    throw skillParseError(
      "skill.validation.too_many_scripts",
      `scripts exceeds ${MAX_SCRIPTS} entries`,
      { sourcePath, key: "scripts", count: file.scripts.length },
    );
  }
  for (const script of file.scripts) {
    if (typeof script !== "string" || script.trim().length === 0) {
      throw skillParseError("skill.validation.script_empty", "scripts entries must be non-empty", {
        sourcePath,
        key: "scripts",
      });
    }
    if (script.length > MAX_SCRIPT_LENGTH) {
      throw skillParseError(
        "skill.validation.script_too_long",
        `scripts entry exceeds ${MAX_SCRIPT_LENGTH} characters`,
        { sourcePath, key: "scripts", script },
      );
    }
    if (/[\n\r]/.test(script)) {
      throw skillParseError(
        "skill.validation.script_multiline",
        "scripts entries must be single-line",
        { sourcePath, key: "scripts", script },
      );
    }
  }

  if (file.body.trim().length === 0) {
    throw skillParseError("skill.validation.empty_body", "Skill body is required", {
      sourcePath,
      key: "body",
    });
  }
  if (file.body.length > MAX_BODY_CHARS) {
    throw skillParseError(
      "skill.validation.body_too_large",
      `Skill body exceeds ${MAX_BODY_CHARS} characters`,
      { sourcePath, key: "body", length: file.body.length },
    );
  }
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

/**
 * Parse SKILL.md text into a {@link SkillFile}.
 *
 * @param text - raw file content; `\r\n` is normalized to `\n` first.
 * @param sourcePath - optional origin path attached to the result and errors.
 * @returns the parsed, validated file.
 * @throws {SkillError} code `skill.parse.*` / `skill.validation.*` with the
 *   1-based `line` in details for every format violation.
 */
export function parseSkillMd(text: string, sourcePath?: string): SkillFile {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  if (lines[0]?.trim() !== FRONTMATTER_DELIMITER) {
    throw skillParseError(
      "skill.parse.missing_frontmatter",
      `SKILL.md must start with a "${FRONTMATTER_DELIMITER}" frontmatter delimiter`,
      { line: 1, sourcePath },
    );
  }

  let closeIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]!.trim() === FRONTMATTER_DELIMITER) {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx < 0) {
    throw skillParseError(
      "skill.parse.unterminated_frontmatter",
      `Frontmatter is not closed by a second "${FRONTMATTER_DELIMITER}" line`,
      { line: lines.length, sourcePath },
    );
  }

  // Lines between delimiters start at document line 2 (1-based).
  const fm = parseFrontmatterLines(lines.slice(1, closeIdx), 2, sourcePath);
  const body = extractBody(lines.slice(closeIdx + 1));

  const scriptsList = fm.lists.get("scripts");
  const scriptsScalar = fm.scalars.get("scripts");
  let scripts: string[] = [];
  if (scriptsList && scriptsList.items.length > 0) {
    scripts = [...scriptsList.items];
  } else if (scriptsScalar) {
    // Comma-separated inline form: `scripts: check.sh, build.sh`.
    scripts = scriptsScalar.value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }

  const versionScalar = fm.scalars.get("version");
  const whenScalar = fm.scalars.get("when_to_use");

  const file: SkillFile = {
    name: fm.scalars.get("name")?.value ?? "",
    description: fm.scalars.get("description")?.value ?? "",
    whenToUse: whenScalar?.value ?? "",
    version: versionScalar?.value,
    scripts,
    body,
    sourcePath,
  };
  validateSkillFile(file, sourcePath);
  return file;
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

/**
 * Quote a scalar for rendering when the bare form would be ambiguous.
 * Double quotes (JSON escapes) are used so the parser inverts them exactly.
 */
function renderScalar(value: string): string {
  if (value === "") return '""';
  const needsQuotes =
    /^["']/.test(value) ||
    /^\s|\s$/.test(value) ||
    value.startsWith("#") ||
    value.startsWith("-") ||
    value.includes(" #") ||
    /[\n\r]/.test(value) ||
    value.includes(":") && value.trim() !== value;
  return needsQuotes ? JSON.stringify(value) : value;
}

/**
 * Serialize a {@link SkillFile} back to SKILL.md text.
 *
 * The output is canonical: keys in the fixed order name, description,
 * when_to_use, version, scripts; block-style lists; one blank line after the
 * closing delimiter; body verbatim with a single trailing newline. Rendering
 * an invalid file throws — use {@link validateSkillFile} first when the
 * input is untrusted.
 *
 * @param file - a validated skill file.
 * @returns the canonical SKILL.md text.
 * @throws {SkillError} when the file fails validation (programmer error).
 */
export function renderSkillMd(file: SkillFile): string {
  validateSkillFile(file, file.sourcePath);

  const lines: string[] = [];
  lines.push(FRONTMATTER_DELIMITER);
  lines.push(`name: ${renderScalar(file.name)}`);
  lines.push(`description: ${renderScalar(file.description)}`);
  if (file.whenToUse.length > 0) {
    lines.push(`when_to_use: ${renderScalar(file.whenToUse)}`);
  }
  if (file.version !== undefined && file.version.length > 0) {
    lines.push(`version: ${renderScalar(file.version)}`);
  }
  if (file.scripts.length > 0) {
    lines.push("scripts:");
    for (const script of file.scripts) {
      lines.push(`  - ${renderScalar(script)}`);
    }
  }
  lines.push(FRONTMATTER_DELIMITER);
  lines.push("");
  lines.push(file.body);
  return `${lines.join("\n")}\n`;
}

/**
 * Round-trip guarantee check: `parse(render(file))` must equal `file` for
 * every file in the supported subset (sourcePath excluded — it is provenance,
 * not content). Exported for tests and as executable documentation of the
 * format contract.
 *
 * @param file - a parsed skill file.
 * @returns true when the render→parse cycle is identity.
 */
export function isRoundTripStable(file: SkillFile): boolean {
  let reparsed: SkillFile;
  try {
    reparsed = parseSkillMd(renderSkillMd(file));
  } catch {
    return false;
  }
  const a: SkillFile = {
    name: file.name,
    description: file.description,
    whenToUse: file.whenToUse,
    version: file.version,
    scripts: file.scripts,
    body: file.body,
  };
  const b: SkillFile = {
    name: reparsed.name,
    description: reparsed.description,
    whenToUse: reparsed.whenToUse,
    version: reparsed.version,
    scripts: reparsed.scripts,
    body: reparsed.body,
  };
  return deepEqual(a, b);
}
