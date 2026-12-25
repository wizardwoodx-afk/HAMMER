/**
 * Classifier module — content-based language detection.
 *
 * For extension-less or ambiguous TEXT files: a structural pass (JSON,
 * NDJSON, YAML, TOML, INI, CSV/TSV, Markdown, HTML, XML, SQL) followed by
 * weighted keyword/comment-token scoring for the common programming
 * languages. Deterministic by construction — fixed weights, fixed probe
 * window, ties broken alphabetically. No ML, no histograms of every token:
 * cheap signal counting over the first 16 KB only.
 */

/** One ranked language guess. */
export interface LanguageGuess {
  /** Language identifier (`typescript`, `yaml`). */
  language: string;
  /** 0–1 confidence. */
  confidence: number;
}

/** Probe window: only the first 16 KB of content is scored. */
const PROBE_BYTES = 16 * 1024;
/** Minimum content length before structural guesses are trusted. */
const MIN_STRUCTURAL_CHARS = 8;

// ---------------------------------------------------------------------------
// Structural detectors
// ---------------------------------------------------------------------------

/**
 * Structural pass — formats recognizable by layout alone. Returns the best
 * structural guess (highest confidence first wins) or null.
 */
function detectStructural(probe: string, wholeText: string): LanguageGuess | null {
  const trimmed = probe.trim();
  if (trimmed.length < MIN_STRUCTURAL_CHARS) return null;
  const lines = probe.split("\n").map((l) => l.replace(/\r$/, ""));
  const nonEmpty = lines.filter((l) => l.trim().length > 0);

  // JSON — full parse when the probe covers the whole text.
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    if (probe === wholeText && safeJsonParse(trimmed)) {
      return { language: "json", confidence: 0.95 };
    }
    if (/^\s*[{].*["}\]]\s*$/.test(probe) && /"[^"]+"\s*:/.test(probe)) {
      return { language: "json", confidence: 0.8 };
    }
  }

  // NDJSON — every non-empty line a JSON value.
  if (nonEmpty.length >= 2 && nonEmpty.every((l) => /^[{].*[\]}]\s*,?\s*$/.test(l.trim()))) {
    const allParse = nonEmpty.slice(0, 5).every((l) => safeJsonParse(l.trim().replace(/,$/, "")));
    if (allParse) return { language: "ndjson", confidence: 0.85 };
  }

  // HTML — doctype or paired tag soup.
  const htmlSignals = [
    /^<!doctype\s+html/i.test(trimmed),
    /<html[\s>]/i.test(probe),
    (probe.match(/<(div|span|p|body|head|a|table|script|style|h1|h2)[\s>/]/gi) ?? []).length >= 3,
  ].filter(Boolean).length;
  if (htmlSignals >= 2) return { language: "html", confidence: 0.85 };

  // XML — declaration or a single root element that is not HTML.
  if (trimmed.startsWith("<?xml")) return { language: "xml", confidence: 0.95 };
  if (trimmed.startsWith("<") && !htmlSignals) {
    const rootClose = trimmed.lastIndexOf("</");
    if (rootClose > 0 && /\/>\s*$/.test(trimmed)) return { language: "xml", confidence: 0.7 };
    if (/^<[a-zA-Z][\w.:-]*>/.test(trimmed) && rootClose > 0) {
      return { language: "xml", confidence: 0.65 };
    }
  }

  // Markdown — ATX headings, fences, links, lists.
  let mdScore = 0;
  if (/^#{1,6}\s+\S/m.test(probe)) mdScore += 2;
  if (/^```/m.test(probe)) mdScore += 2;
  if (/\[[^\]]+\]\([^)]+\)/.test(probe)) mdScore += 2;
  if (/^\s*[-*+]\s+\S/m.test(probe)) mdScore += 1;
  if (/^\s*\d+\.\s+\S/m.test(probe)) mdScore += 1;
  if (/^>\s+\S/m.test(probe)) mdScore += 1;
  if (mdScore >= 4) return { language: "markdown", confidence: 0.75 };

  // TOML — [section] headers plus `key = value` with typed/quoted values.
  const tomlSection = lines.filter((l) => /^\[[\w.$-]+\]\s*$/.test(l)).length;
  const tomlAssign = lines.filter((l) => /^[\w.$-]+\s*=\s*("[^"]*"|\d+|true|false|\[|\{)/.test(l)).length;
  if (tomlSection >= 1 && tomlAssign >= 1) return { language: "toml", confidence: 0.85 };
  if (tomlAssign >= 3) return { language: "toml", confidence: 0.6 };

  // INI — [section] plus bare key=value (no quotes requirement).
  const iniSection = lines.filter((l) => /^\[[\w. -]+\]\s*$/.test(l)).length;
  const iniAssign = lines.filter((l) => /^[\w.$ -]+\s*=\s*\S/.test(l)).length;
  if (iniSection >= 1 && iniAssign >= 2) return { language: "ini", confidence: 0.7 };

  // YAML — `key: value` and list dashes with indentation, no top braces.
  const yamlKey = lines.filter((l) => /^\s{0,4}[\w."'-]+:\s(\S.*)?$/.test(l)).length;
  const yamlDash = lines.filter((l) => /^\s*-\s+\S/.test(l)).length;
  const yamlDoc = trimmed.startsWith("---");
  if ((yamlKey >= 2 || (yamlKey >= 1 && yamlDash >= 2) || yamlDash >= 3 || (yamlDoc && yamlKey >= 1)) && !trimmed.startsWith("{")) {
    return { language: "yaml", confidence: yamlKey + yamlDash >= 6 ? 0.85 : 0.7 };
  }

  // CSV/TSV — consistent delimiter counts across the first lines.
  const table = detectTable(nonEmpty);
  if (table) return table;

  // SQL — leading DDL/DML verbs with terminator semicolons.
  if (
    /^\s*(select|insert\s+into|create\s+(table|index|view)|update|delete\s+from|alter\s+table|with|pragma)\b/i.test(
      trimmed,
    ) &&
    /;\s*$/m.test(probe)
  ) {
    return { language: "sql", confidence: 0.7 };
  }

  return null;
}

/** CSV/TSV detection: a delimiter with a consistent field count across lines. */
function detectTable(nonEmptyLines: string[]): LanguageGuess | null {
  if (nonEmptyLines.length < 3) return null;
  const sample = nonEmptyLines.slice(0, 8);
  for (const [delimiter, language] of [
    ["\t", "tsv"],
    [",", "csv"],
    [";", "csv"],
    ["|", "csv"],
  ] as const) {
    const counts = sample.map((l) => l.split(delimiter).length - 1);
    if (counts.every((c) => c >= 1 && c === counts[0])) {
      return { language, confidence: sample.length >= 5 ? 0.7 : 0.55 };
    }
  }
  return null;
}

/** JSON.parse wrapped so a probe can never throw. */
function safeJsonParse(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Keyword scoring
// ---------------------------------------------------------------------------

/** One weighted token: a regex (usually a phrase anchor) and its weight. */
interface TokenRule {
  re: RegExp;
  weight: number;
}

/** A language's weighted keyword profile. */
interface LanguageProfile {
  language: string;
  tokens: readonly TokenRule[];
}

/** Per-token occurrence cap — one `import` repeated 50× must not dominate. */
const TOKEN_OCCURRENCE_CAP = 3;

const PROFILES: readonly LanguageProfile[] = [
  {
    language: "typescript",
    tokens: [
      { re: /:\s*(string|number|boolean|void|any|unknown)\b/g, weight: 3 },
      { re: /\binterface\s+[A-Z]\w*/g, weight: 3 },
      { re: /\bimport\s+type\b|\bexport\s+type\b/g, weight: 3 },
      { re: /\btype\s+\w+\s*=/g, weight: 2 },
      { re: /\benum\s+\w+/g, weight: 2 },
      { re: /\bas\s+const\b/g, weight: 2 },
      { re: /<[A-Z]\w*(,\s*\w+)*>/g, weight: 1 },
      { re: /\breadonly\b/g, weight: 2 },
    ],
  },
  {
    language: "javascript",
    tokens: [
      { re: /\bconst\s+\w+\s*=/g, weight: 2 },
      { re: /=>/g, weight: 2 },
      { re: /\bfunction\b/g, weight: 2 },
      { re: /\bmodule\.exports\b|\bexports\.\w+|\bexport\s+default\b|\bimport\s+.*\bfrom\b/g, weight: 2 },
      { re: /\brequire\(/g, weight: 2 },
      { re: /\bconsole\.(log|error|warn)\(/g, weight: 1 },
      { re: /\basync\b|\bawait\b/g, weight: 1 },
    ],
  },
  {
    language: "python",
    tokens: [
      { re: /^\s*def\s+\w+\s*\(/m, weight: 3 },
      { re: /^\s*class\s+\w+\s*[(:]/m, weight: 3 },
      { re: /^\s*(from\s+[\w.]+\s+)?import\s+\w+/m, weight: 3 },
      { re: /\belif\b|\bNone\b|\bTrue\b|\bFalse\b/g, weight: 2 },
      { re: /__name__\s*==\s*['"]__main__['"]/g, weight: 3 },
      { re: /self\./g, weight: 1 },
      { re: /\bprint\(/g, weight: 1 },
      { re: /:\s*$/m, weight: 1 },
    ],
  },
  {
    language: "rust",
    tokens: [
      { re: /\bfn\s+\w+/g, weight: 3 },
      { re: /\blet\s+mut\b/g, weight: 3 },
      { re: /\bimpl\s+\w+/g, weight: 3 },
      { re: /\bpub\s+(fn|struct|enum|mod)\b/g, weight: 3 },
      { re: /\buse\s+[\w:]+::/g, weight: 2 },
      { re: /::new\(\)|\.unwrap\(\)|\.expect\(/g, weight: 2 },
      { re: /\bmatch\s+\w+\s*\{/g, weight: 1 },
    ],
  },
  {
    language: "go",
    tokens: [
      { re: /^package\s+\w+/m, weight: 4 },
      { re: /\bfunc\s+(\(\s*\w+\s+\*?\w+\s*\)\s*)?\w+\s*\(/g, weight: 3 },
      { re: /:=/g, weight: 3 },
      { re: /\bimport\s*\(/g, weight: 2 },
      { re: /\bnil\b/g, weight: 1 },
      { re: /\bstruct\s*\{/g, weight: 2 },
      { re: /\bchan\s+\w+|\bgo\s+func\b/g, weight: 2 },
    ],
  },
  {
    language: "java",
    tokens: [
      { re: /\bpublic\s+(final\s+)?class\b/g, weight: 4 },
      { re: /\bpackage\s+[\w.]+;/g, weight: 3 },
      { re: /\bimport\s+java(x)?\.[\w.]+;/g, weight: 3 },
      { re: /\bSystem\.out\.print/g, weight: 3 },
      { re: /@Override\b/g, weight: 2 },
      { re: /\bprivate\s+(static\s+)?\w+\s+\w+\s*\(/g, weight: 2 },
    ],
  },
  {
    language: "ruby",
    tokens: [
      { re: /^\s*def\s+\w+/m, weight: 3 },
      { re: /^\s*(end|class|module)\b/m, weight: 2 },
      { re: /\brequire(_relative)?\s+['"]/g, weight: 3 },
      { re: /\bputs\s+/g, weight: 2 },
      { re: /\bdo\s*\|[\w,\s]*\|/g, weight: 3 },
      { re: /attr_(accessor|reader|writer)\b/g, weight: 2 },
    ],
  },
  {
    language: "php",
    tokens: [
      { re: /<\?php/g, weight: 4 },
      { re: /\bfunction\s+\w+\s*\(/g, weight: 2 },
      { re: /\$\w+\s*=/g, weight: 1 },
      { re: /\becho\s+/g, weight: 2 },
      { re: /->\w+\(/g, weight: 1 },
      { re: /\buse\s+[\w\\]+;/g, weight: 2 },
    ],
  },
  {
    language: "cpp",
    tokens: [
      { re: /#include\s*<(iostream|vector|string|memory)>/g, weight: 4 },
      { re: /\bstd::\w+/g, weight: 3 },
      { re: /\btemplate\s*</g, weight: 3 },
      { re: /\bnamespace\s+\w+/g, weight: 2 },
      { re: /\bcout\s*<</g, weight: 3 },
    ],
  },
  {
    language: "c",
    tokens: [
      { re: /#include\s*<\w+\.h>/g, weight: 4 },
      { re: /\bint\s+main\s*\(/g, weight: 4 },
      { re: /\bprintf\s*\(/g, weight: 2 },
      { re: /\bstruct\s+\w+\s*\{/g, weight: 2 },
      { re: /\btypedef\b/g, weight: 2 },
      { re: /\bmalloc\(|\bfree\(/g, weight: 2 },
    ],
  },
  {
    language: "csharp",
    tokens: [
      { re: /\busing\s+[\w.]+;/g, weight: 3 },
      { re: /\bnamespace\s+[\w.]+/g, weight: 3 },
      { re: /\bConsole\.(Write|Read)/g, weight: 3 },
      { re: /\bpublic\s+(partial\s+)?class\b/g, weight: 2 },
      { re: /\bstring\s+\w+\s*=|\bvar\s+\w+\s*=/g, weight: 1 },
    ],
  },
  {
    language: "shellscript",
    tokens: [
      { re: /^#!/m, weight: 3 },
      { re: /\bif\s*\[.*\];?\s*then\b/g, weight: 4 },
      { re: /^fi$/m, weight: 4 },
      { re: /\bdone$/m, weight: 2 },
      { re: /\$\{?\w+\}?/g, weight: 1 },
      { re: /\becho\s+/g, weight: 1 },
      { re: /^set\s+-e/m, weight: 3 },
    ],
  },
];

/** Score one profile over the probe: Σ min(hits, cap) × weight. */
function scoreProfile(profile: LanguageProfile, probe: string): number {
  let score = 0;
  for (const token of profile.tokens) {
    const hits = (probe.match(token.re) ?? []).length;
    if (hits > 0) score += Math.min(hits, TOKEN_OCCURRENCE_CAP) * token.weight;
  }
  return score;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Detect the language of TEXT content by structure and keywords.
 *
 * @param text - The decoded content (any length; only the first 16 KB is
 *   examined).
 * @returns Up to three ranked guesses (confidence desc, then name asc);
 *   empty when the content is too short or too unstructured to score.
 */
export function detectLanguageFromContent(text: string): LanguageGuess[] {
  if (typeof text !== "string" || text.trim().length === 0) return [];
  const probe = text.slice(0, PROBE_BYTES);
  const results: LanguageGuess[] = [];

  const structural = detectStructural(probe, text);
  if (structural) results.push(structural);

  const scored: Array<{ language: string; score: number }> = [];
  for (const profile of PROFILES) {
    const score = scoreProfile(profile, probe);
    if (score >= 4) scored.push({ language: profile.language, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.language < b.language ? -1 : 1));

  // Map scores to confidences relative to the top keyword score; structural
  // guesses keep their own (usually higher) confidence.
  const topScore = scored[0]?.score ?? 0;
  for (const entry of scored.slice(0, 3)) {
    const confidence = Math.min(0.9, Math.max(0.25, entry.score / (topScore + 4)));
    const existing = results.find((r) => r.language === entry.language);
    if (existing) {
      existing.confidence = Math.max(existing.confidence, confidence);
    } else {
      results.push({ language: entry.language, confidence });
    }
  }

  results.sort((a, b) => b.confidence - a.confidence || (a.language < b.language ? -1 : 1));
  return results.slice(0, 3);
}
