// ============================================================================
// TEXT PROBES — deep text-format detection pack
// ----------------------------------------------------------------------------
// 72 content probes that classify text payloads BEYOND extension matching.
// Each probe is a pure function (head, full?) => hit | null over the decoded
// text head (the pipeline's first ~8 KiB window) plus an optional larger
// sample. Probes never throw and never mutate; a null return means "not this
// format". Results are aggregated by runTextProbes, sorted by confidence.
//
// Organization (mirrors the pack brief):
//   Config & manifests   package-manager manifests and build/CI/infra files,
//                        from npm/bun discrimination through Bazel and Nix.
//   Data & interchange   NDJSON/JSON5/JSONC, a REAL CSV dialect sniffer
//                        (delimiter , ; \t | via field-count consistency and
//                        quote handling — the PEP 305 / csv.Sniffer method),
//                        email (RFC 5322), vCard/iCalendar, bibliography
//                        formats, graph/diagram DSLs, query languages.
//   Docs & writing       LaTeX vs plain TeX, reST, AsciiDoc, org-mode,
//                        Textile, roff, markdown flavor discrimination,
//                        Jupyter, Typst, pandoc citations.
//   Logs & telemetry     syslog, Apache/nginx CLF+Combined (real regexes),
//                        structured JSON logs, CEF/LEEF/GELF, OTLP, logfmt.
//
// Confidence semantics follow the pipeline's sniff tiers: 0.9+ for unambiguous
// structural markers, 0.6-0.85 for strong keyword combinations, 0.3-0.55 for
// heuristic density probes. Every entry cites the format standard in `spec`.
// ============================================================================

import type { SemanticCategory } from '../../shared/domainConstants';

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

/** What one probe reports when it fires. */
export interface TextProbeHit {
  readonly label: string;
  readonly mime: string | null;
  readonly category: SemanticCategory;
  readonly confidence: number;
  /** Sub-format discrimination, e.g. 'poetry' vs 'pep621', 'combined' vs 'common'. */
  readonly variant: string | null;
  readonly rationale: string;
}

/** A probe hit annotated with the probe that produced it. */
export interface TextProbeResult extends TextProbeHit {
  readonly probeId: string;
}

/** Pure probe function over the head window (and optional larger sample). */
export type TextProbeFn = (head: string, full?: string) => TextProbeHit | null;

export type TextProbeFamily = 'config-manifest' | 'data-interchange' | 'docs-writing' | 'logs-telemetry';

export interface TextProbeSpec {
  readonly id: string;
  readonly label: string;
  readonly family: TextProbeFamily;
  readonly mime: string | null;
  readonly category: SemanticCategory;
  /** Format standard / rationale citation. */
  readonly spec: string;
  readonly probe: TextProbeFn;
}

/** Registry metadata without the closures (safe for telemetry/UI tables). */
export interface TextProbeMeta {
  readonly id: string;
  readonly label: string;
  readonly family: TextProbeFamily;
  readonly mime: string | null;
  readonly category: SemanticCategory;
  readonly spec: string;
}

// ---------------------------------------------------------------------------
// Small utilities (all pure, all defensive)
// ---------------------------------------------------------------------------

function headLines(head: string, cap = 200): string[] {
  return head.split(/\r?\n/).slice(0, cap);
}

function nonEmptyLines(head: string, cap = 200): string[] {
  return headLines(head, cap).filter((l) => l.trim().length > 0);
}

function firstMeaningfulLine(head: string): string {
  for (const line of headLines(head, 40)) {
    const t = line.trim();
    if (t.length > 0 && !t.startsWith('#')) return t;
  }
  return '';
}

/** Strip a leading BOM and whitespace. */
function startOf(text: string): string {
  return text.replace(/^\uFEFF/, '').trimStart();
}

/** Capped JSON.parse — returns the parsed value or null (never throws). */
function tryJson(text: string): unknown {
  if (text.length > 2_000_000) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function countMatches(text: string, re: RegExp): number {
  const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let count = 0;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null && count < 500) {
    count++;
    if (m.index === rx.lastIndex) rx.lastIndex++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// REAL CSV dialect sniffer — delimiter , ; \t | via field-count consistency
// and quote handling (the PEP 305 / Python csv.Sniffer method, ~80 lines).
// ---------------------------------------------------------------------------

export interface CsvDialect {
  readonly delimiter: string;
  /** Canonical dialect name: csv | semicolon-csv | tsv | pipe-csv. */
  readonly name: string;
  readonly fieldCount: number;
  /** Fraction of sampled lines carrying the modal field count (0..1). */
  readonly consistency: number;
  /** At least one line used double-quoted fields with "" escaping. */
  readonly quoted: boolean;
}

/** Parse one line into fields honoring double quotes and "" escapes. */
function csvFields(line: string, delimiter: string): { fields: string[]; quoted: boolean } | null {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  let quoted = false;
  let anyQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
      anyQuote = true;
    } else if (ch === delimiter) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (inQuotes) return null; // unterminated quote — not this dialect
  fields.push(current);
  if (anyQuote && fields.length > 1) quoted = true;
  return { fields, quoted };
}

/**
 * Sniff the CSV dialect of a text head. Samples up to 20 non-empty lines,
 * scores each candidate delimiter by the consistency of its modal field
 * count (must exceed 1) and prefers the delimiter with the wider, more
 * consistent field split — exactly the heuristic Python's csv.Sniffer uses.
 */
export function sniffCsvDialect(head: string): CsvDialect | null {
  const lines = nonEmptyLines(head, 20);
  if (lines.length < 3) return null;
  const candidates = [',', ';', '\t', '|'];
  let best: (CsvDialect & { score: number }) | null = null;
  for (const delim of candidates) {
    let quoted = false;
    const counts: number[] = [];
    let parseable = 0;
    for (const line of lines) {
      const parsed = csvFields(line, delim);
      if (parsed === null) {
        counts.push(-1);
        continue;
      }
      parseable++;
      if (parsed.quoted) quoted = true;
      counts.push(parsed.fields.length);
    }
    if (parseable < lines.length * 0.8) continue;
    const valid = counts.filter((c) => c >= 2);
    if (valid.length < lines.length * 0.6) continue;
    // Modal field count across the sample.
    const histogram = new Map<number, number>();
    for (const c of valid) histogram.set(c, (histogram.get(c) ?? 0) + 1);
    let modalCount = 0;
    let modal = 2;
    for (const [count, n] of histogram) {
      if (n > modalCount || (n === modalCount && count > modal)) {
        modalCount = n;
        modal = count;
      }
    }
    const consistency = modalCount / lines.length;
    if (consistency < 0.7 || modal < 2) continue;
    // Wider splits win ties: a 10-column comma file beats a 2-column one.
    const score = consistency * Math.min(modal / 4, 1) + (quoted ? 0.05 : 0);
    const name = delim === ',' ? 'csv' : delim === '\t' ? 'tsv' : delim === ';' ? 'semicolon-csv' : 'pipe-csv';
    if (best === null || score > best.score) {
      best = { delimiter: delim, name, fieldCount: modal, consistency, quoted, score };
    }
  }
  if (best === null) return null;
  const { score: _score, ...dialect } = best;
  return dialect;
}

// ---------------------------------------------------------------------------
// Probe builders — tiny factories that keep the registry declarative
// ---------------------------------------------------------------------------

function hit(
  label: string,
  mime: string | null,
  category: SemanticCategory,
  confidence: number,
  rationale: string,
  variant: string | null = null,
): TextProbeHit {
  return { label, mime, category, confidence, variant, rationale };
}

// ===========================================================================
// FAMILY 1 — CONFIG & MANIFESTS
// ===========================================================================

const CONFIG_PROBES: readonly TextProbeSpec[] = [
  {
    id: 'npm-package-manifest', label: 'Node package manifest', family: 'config-manifest', mime: 'application/json', category: 'config',
    spec: 'npm package.json documentation (fields: name/version/scripts); "packageManager": "bun@…" per corepack.',
    probe: (head) => {
      const obj = tryJson(head);
      if (!isPlainObject(obj)) return null;
      const hasScripts = 'scripts' in obj;
      const hasIdentity = 'name' in obj && 'version' in obj;
      if (!hasScripts && !hasIdentity) return null;
      const pm = typeof obj['packageManager'] === 'string' ? (obj['packageManager'] as string) : '';
      const isBun = pm.startsWith('bun@');
      return hit(
        'Node package manifest', 'application/json', 'config', 0.95,
        `JSON with package identity fields${hasScripts ? ' plus a scripts table' : ''}${isBun ? ' and a corepack packageManager pin (bun)' : ''}.`,
        isBun ? 'bun' : 'npm',
      );
    },
  },
  {
    id: 'cargo-manifest', label: 'Cargo manifest', family: 'config-manifest', mime: 'application/toml', category: 'config',
    spec: 'The Cargo Book — Manifest Format ([package], [dependencies]).',
    probe: (head) => {
      if (!/^\s*\[package\]/m.test(head)) return null;
      if (!/^(?:name|version|edition|authors)\s*=/m.test(head)) return null;
      return hit('Cargo manifest', 'application/toml', 'config', 0.93, 'TOML [package] table with name/version/edition keys.');
    },
  },
  {
    id: 'go-module', label: 'Go module', family: 'config-manifest', mime: 'text/x-go-mod', category: 'config',
    spec: 'Go Modules Reference (go.mod directives: module, go, require).',
    probe: (head) => {
      if (!/^module\s+\S+/m.test(head)) return null;
      if (!/^(?:go|toolchain)\s+\d/m.test(head) && !/^require\s/m.test(head)) return null;
      return hit('Go module definition', 'text/x-go-mod', 'config', 0.94, 'module directive plus a go/toolchain/require directive.');
    },
  },
  {
    id: 'pyproject-manifest', label: 'Python project manifest', family: 'config-manifest', mime: 'application/toml', category: 'config',
    spec: 'PEP 518/621 ([project] table) · Poetry pyproject documentation ([tool.poetry]) · uv docs ([tool.uv]).',
    probe: (head) => {
      if (!/^\s*\[project\]/m.test(head) && !/^\s*\[tool\.poetry\]/m.test(head) && !/^\s*\[tool\.uv\]/m.test(head)) return null;
      if (/^\s*\[tool\.poetry\]/m.test(head)) {
        return hit('Python project manifest (Poetry)', 'application/toml', 'config', 0.94, 'TOML [tool.poetry] table.', 'poetry');
      }
      if (/^\s*\[project\]/m.test(head) && /^(?:name|version|dependencies|requires-python)\s*=/m.test(head)) {
        const uv = /^\s*\[tool\.uv\]/m.test(head);
        return hit('Python project manifest', 'application/toml', 'config', 0.94,
          `PEP 621 [project] table${uv ? ' with a [tool.uv] workspace section' : ''}.`, uv ? 'uv' : 'pep621');
      }
      if (/^\s*\[tool\.uv\]/m.test(head)) {
        return hit('Python project manifest (uv)', 'application/toml', 'config', 0.88, 'TOML [tool.uv] table.', 'uv');
      }
      return null;
    },
  },
  {
    id: 'gemfile', label: 'Ruby Gemfile', family: 'config-manifest', mime: 'text/x-ruby', category: 'config',
    spec: 'Bundler Gemfile documentation (source + gem directives).',
    probe: (head) => {
      if (!/^source\s+["']https?:\/\/rubygems\.org/m.test(head)) return null;
      if (!/^\s*gem\s+["'][\w-]+["']/m.test(head)) return null;
      return hit('Bundler Gemfile', 'text/x-ruby', 'config', 0.93, 'rubygems.org source line plus gem declarations.');
    },
  },
  {
    id: 'composer-manifest', label: 'Composer manifest', family: 'config-manifest', mime: 'application/json', category: 'config',
    spec: 'Composer documentation — composer.json schema (require, autoload).',
    probe: (head) => {
      const obj = tryJson(head);
      if (!isPlainObject(obj)) return null;
      if (!('require' in obj)) return null;
      if (!('autoload' in obj) && !('php' in (obj['require'] as Record<string, unknown> ?? {}))) return null;
      return hit('PHP Composer manifest', 'application/json', 'config', 0.93, 'JSON require table with PHP platform entry and/or autoload config.');
    },
  },
  {
    id: 'pipfile', label: 'Pipfile', family: 'config-manifest', mime: 'application/toml', category: 'config',
    spec: 'Pipenv documentation — Pipfile sections ([[source]], [packages]).',
    probe: (head) => {
      if (!/^\s*\[\[source\]\]/m.test(head)) return null;
      if (!/^\s*\[(?:dev-)?packages\]/m.test(head)) return null;
      return hit('Pipenv Pipfile', 'application/toml', 'config', 0.92, 'TOML [[source]] array plus [packages]/[dev-packages] tables.');
    },
  },
  {
    id: 'deno-manifest', label: 'Deno manifest', family: 'config-manifest', mime: 'application/json', category: 'config',
    spec: 'Deno configuration documentation (deno.json tasks/imports/compilerOptions).',
    probe: (head) => {
      const obj = tryJson(head);
      if (!isPlainObject(obj)) return null;
      if (!('tasks' in obj) && !('imports' in obj) && !('compilerOptions' in obj)) return null;
      return hit('Deno configuration', 'application/json', 'config', 0.92, 'JSON with deno.json task/import-map/compilerOptions keys.');
    },
  },
  {
    id: 'deno-lockfile', label: 'Deno lockfile', family: 'config-manifest', mime: 'application/json', category: 'lockfile',
    spec: 'Deno lockfile format (JSON v3: version + specifiers/remote/npm tables).',
    probe: (head) => {
      const obj = tryJson(head);
      if (!isPlainObject(obj)) return null;
      if (!('version' in obj) || !('specifiers' in obj)) return null;
      return hit('Deno dependency lockfile', 'application/json', 'lockfile', 0.9, 'JSON with a version word and a specifiers table (deno.lock v3 shape).');
    },
  },
  {
    id: 'terraform-hcl', label: 'Terraform configuration', family: 'config-manifest', mime: 'text/x-hcl', category: 'config',
    spec: 'HashiCorp Terraform language (blocks: terraform/provider/resource/module).',
    probe: (head) => {
      if (!/^(?:terraform|provider|resource|module|variable|output|data|locals)\s+(?:"[^"]+"|[\w-]+)/m.test(head)) return null;
      return hit('Terraform HCL configuration', 'text/x-hcl', 'config', 0.9, 'Terraform block keyword opening a quoted label.', 'hcl2');
    },
  },
  {
    id: 'ansible-playbook', label: 'Ansible playbook', family: 'config-manifest', mime: 'application/yaml', category: 'config',
    spec: 'Ansible playbooks documentation (hosts/tasks/roles keys).',
    probe: (head) => {
      if (!/(?:^|- )hosts:\s*\S/m.test(head)) return null;
      if (!/\b(?:tasks|roles|handlers|vars):\s*$/m.test(head)) return null;
      return hit('Ansible playbook', 'application/yaml', 'config', 0.9, 'YAML play with a hosts target plus a tasks/roles/handlers section.');
    },
  },
  {
    id: 'kubernetes-manifest', label: 'Kubernetes manifest', family: 'config-manifest', mime: 'application/yaml', category: 'config',
    spec: 'Kubernetes API conventions — required apiVersion/kind on every object.',
    probe: (head) => {
      if (!/^apiVersion:\s*\S+/m.test(head)) return null;
      if (!/^kind:\s*\S+/m.test(head)) return null;
      return hit('Kubernetes object manifest', 'application/yaml', 'config', 0.93, 'apiVersion + kind object headers (Kubernetes resource).');
    },
  },
  {
    id: 'dockerfile', label: 'Dockerfile', family: 'config-manifest', mime: 'text/x-dockerfile', category: 'config',
    spec: 'Dockerfile reference (FROM/RUN/CMD/ENTRYPOINT instructions).',
    probe: (head) => {
      if (!/^(?:FROM|RUN|CMD|ENTRYPOINT|COPY|ADD|ARG|WORKDIR|ENV|LABEL|EXPOSE)\s+\S/m.test(head)) return null;
      return hit('Container build file', 'text/x-dockerfile', 'config', 0.9, 'Dockerfile instruction keyword opening a line.');
    },
  },
  {
    id: 'docker-compose', label: 'Compose file', family: 'config-manifest', mime: 'application/yaml', category: 'config',
    spec: 'Compose file reference (top-level services: mapping).',
    probe: (head) => {
      if (!/^services:\s*$/m.test(head)) return null;
      if (!/^\s+(?:image|build|ports|volumes|depends_on|environment|command):\s/m.test(head)) return null;
      return hit('Compose service definition', 'application/yaml', 'config', 0.9, 'top-level services table with image/build/port keys.');
    },
  },
  {
    id: 'helm-chart', label: 'Helm chart metadata', family: 'config-manifest', mime: 'application/yaml', category: 'config',
    spec: 'Helm Charts documentation — Chart.yaml required fields.',
    probe: (head) => {
      if (!/^apiVersion:\s*v[12]\s*$/m.test(head)) return null;
      if (!/^name:\s+\S+/m.test(head) || !/^version:\s*\d/m.test(head)) return null;
      return hit('Helm chart metadata', 'application/yaml', 'config', 0.85, 'Chart.yaml apiVersion v1/v2 plus name and semver version fields.');
    },
  },
  {
    id: 'github-actions-workflow', label: 'GitHub Actions workflow', family: 'config-manifest', mime: 'application/yaml', category: 'config',
    spec: 'GitHub Actions workflow syntax (on: triggers + jobs: matrix).',
    probe: (head) => {
      if (!/^on:\s*(?:\r?\n|$)/m.test(head) && !/^on:\s*\{/m.test(head)) return null;
      if (!/^jobs:\s*(?:\r?\n|$)/m.test(head)) return null;
      return hit('GitHub Actions workflow', 'application/yaml', 'config', 0.92, 'workflow on: trigger block followed by a jobs: table.');
    },
  },
  {
    id: 'gitlab-ci', label: 'GitLab CI pipeline', family: 'config-manifest', mime: 'application/yaml', category: 'config',
    spec: 'GitLab CI YAML reference (stages:, script: job keys).',
    probe: (head) => {
      if (!/^stages:\s*(?:\r?\n|)/m.test(head)) return null;
      if (!/^\s+(?:script|stage|image|artifacts|rules|extends):\s/m.test(head)) return null;
      return hit('GitLab CI configuration', 'application/yaml', 'config', 0.88, 'stages list plus job-body script/stage/image keys.');
    },
  },
  {
    id: 'jenkinsfile', label: 'Jenkins pipeline', family: 'config-manifest', mime: 'text/x-groovy', category: 'config',
    spec: 'Jenkins Pipeline syntax — Declarative (pipeline { }) vs Scripted Groovy (node/stage).',
    probe: (head) => {
      if (/^pipeline\s*\{/m.test(head)) {
        return hit('Jenkins declarative pipeline', 'text/x-groovy', 'config', 0.9, 'top-level pipeline { } declarative block.', 'declarative');
      }
      if (/^\s*node\s*\(/m.test(head) && /^\s*stage\s*\(/m.test(head)) {
        return hit('Jenkins scripted pipeline', 'text/x-groovy', 'config', 0.72, 'Groovy node()/stage() scripted calls.', 'scripted');
      }
      return null;
    },
  },
  {
    id: 'makefile', label: 'Makefile', family: 'config-manifest', mime: 'text/x-makefile', category: 'config',
    spec: 'GNU make manual — rules are "targets: prerequisites" + tab recipes.',
    probe: (head) => {
      const rule = /^[\w$.%/()+-]+(?:\s+[\w$.%/+-]+)*:(?:[^\n]*)\r?\n\t[^\n]+/m;
      if (!rule.test(head)) return null;
      const phony = /^\.PHONY\s*:/m.test(head);
      return hit('Make build script', 'text/x-makefile', 'config', phony ? 0.92 : 0.82,
        `target line followed by a tab-indented recipe${phony ? ' plus a .PHONY declaration' : ''}.`);
    },
  },
  {
    id: 'justfile', label: 'Justfile', family: 'config-manifest', mime: 'text/x-justfile', category: 'config',
    spec: "Just documentation — recipes are 'name params:' lines with := assignments and set directives.",
    probe: (head) => {
      const recipe = /^[\w-]+(?:\s+[\w ?*+-]+)*:\s*$/m;
      if (!recipe.test(head)) return null;
      if (!/^(?:set\s+(?:shell|dotenv-load|export)|[a-z_][\w-]*\s*:=)/m.test(head)) return null;
      return hit('Just command runner', 'text/x-justfile', 'config', 0.82, 'argument-less recipe line plus a := assignment or set directive.');
    },
  },
  {
    id: 'cmake', label: 'CMake script', family: 'config-manifest', mime: 'text/x-cmake', category: 'config',
    spec: 'CMake documentation — cmake_minimum_required() / project() commands.',
    probe: (head) => {
      if (!/cmake_minimum_required\s*\(\s*VERSION/i.test(head)) return null;
      return hit('CMake build script', 'text/x-cmake', 'config', 0.93, 'cmake_minimum_required(VERSION …) command.');
    },
  },
  {
    id: 'bazel', label: 'Bazel file', family: 'config-manifest', mime: 'text/x-bazel', category: 'config',
    spec: 'Bazel BUILD style guide (load(), rule calls with name=) · Bzlmod MODULE.bazel.',
    probe: (head) => {
      if (/^load\s*\(\s*"/m.test(head)) return hit('Bazel BUILD/module file', 'text/x-bazel', 'config', 0.9, 'Bazel load() directive pulling symbols from a label.', 'starlark');
      if (/^module\s*\(/m.test(head)) return hit('Bzlmod module file', 'text/x-bazel', 'config', 0.88, 'MODULE.bazel module() directive.', 'bzlmod');
      if (/^\w+\s*\(\s*\r?\n?\s*name\s*=\s*"/m.test(head)) {
        return hit('Bazel rule file', 'text/x-bazel', 'config', 0.7, 'Starlark rule call with a name = attribute.', 'starlark');
      }
      return null;
    },
  },
  {
    id: 'nix-expression', label: 'Nix expression', family: 'config-manifest', mime: 'text/x-nix', category: 'config',
    spec: 'Nix language reference — { pkgs ? import <nixpkgs> … } argument idiom.',
    probe: (head) => {
      if (/<nixpkgs>/.test(head)) {
        return hit('Nix expression', 'text/x-nix', 'config', 0.93, 'nixpkgs angle-path import.', 'package');
      }
      if (/^\{\s*[\w-]+\s*\?/m.test(head) && /\blet\b[\s\S]*\bin\b/.test(head)) {
        return hit('Nix expression', 'text/x-nix', 'config', 0.75, 'default-argument function header with let … in bindings.', 'expression');
      }
      if (/\b(?:pkgs|lib)\.\w+\s*[\s{]/.test(head) && /\blet\b/.test(head)) {
        return hit('Nix expression', 'text/x-nix', 'config', 0.65, 'pkgs/lib attribute calls inside a let body.', 'expression');
      }
      return null;
    },
  },
  {
    id: 'systemd-unit', label: 'Systemd unit', family: 'config-manifest', mime: 'text/x-ini', category: 'config',
    spec: 'systemd.unit documentation ([Unit]/[Service] sections, ExecStart).',
    probe: (head) => {
      if (!/^\[Unit\]\s*$/m.test(head)) return null;
      if (!/^\[(?:Service|Socket|Timer|Mount|Install)\]\s*$/m.test(head)) return null;
      if (!/^(?:ExecStart|Type|Description|After|WantedBy)=/m.test(head)) return null;
      return hit('Systemd unit file', 'text/x-ini', 'config', 0.92, '[Unit]/[Service] sections with systemd directives.');
    },
  },
  {
    id: 'crontab', label: 'Crontab', family: 'config-manifest', mime: 'text/x-crontab', category: 'config',
    spec: 'cron(8)/crontab(5) — five time fields then the command.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 50).filter((l) => !l.trim().startsWith('#'));
      if (lines.length === 0) return null;
      const entry = /^(?:\*|\d+|[\d,-/*]+)\s+(?:\*|\d+|[\d,-/*]+)\s+(?:\*|\d+|[\d,-/*]+)\s+(?:\*|\d+|[\d,-/*]+)\s+(?:\*|\d+|[\d,-/*]+)\s+\S/;
      const matching = lines.filter((l) => entry.test(l)).length;
      const withCronNames = lines.filter((l) => /^@(?:reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)\s+\S/.test(l)).length;
      const density = (matching + withCronNames) / lines.length;
      if (density < 0.8 || matching + withCronNames < 1) return null;
      return hit('Cron schedule table', 'text/x-crontab', 'config', density === 1 ? 0.85 : 0.6,
        `${matching + withCronNames}/${lines.length} non-comment lines are five-field schedule entries.`);
    },
  },
  {
    id: 'dotenv', label: 'Environment file', family: 'config-manifest', mime: 'text/x-env', category: 'secret',
    spec: 'dotenv format (KEY=VALUE lines, # comments) — secrets-bearing per the risk scanner.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 80).filter((l) => !l.trim().startsWith('#'));
      if (lines.length < 2) return null;
      const kv = lines.filter((l) => /^[A-Z_][A-Z0-9_]*\s*=\s*\S/.test(l)).length;
      const density = kv / lines.length;
      if (density < 0.6) return null;
      return hit('Dotenv environment file', 'text/x-env', 'secret', density > 0.9 ? 0.8 : 0.6,
        `${Math.round(density * 100)}% of non-comment lines are KEY=VALUE assignments.`);
    },
  },
  {
    id: 'ini-config', label: 'INI configuration', family: 'config-manifest', mime: 'text/x-ini', category: 'config',
    spec: 'INI file convention — [section] headers with bare key=value pairs.',
    probe: (head) => {
      if (!/^\[[\w ./-]+\]\s*$/m.test(head)) return null;
      if (!/^[\w .-]+\s*=\s*[^\n=]*$/m.test(head)) return null;
      // TOML discrimination: typed values / dotted keys / nested tables mean TOML.
      if (/^[\w.-]+\s*=\s*(?:true|false)\s*$/m.test(head) || /^\[\[[\w.-]+\]\]/m.test(head)) return null;
      return hit('INI configuration', 'text/x-ini', 'config', 0.72, '[section] headers plus untyped key=value pairs.');
    },
  },
  {
    id: 'toml-config', label: 'TOML document', family: 'config-manifest', mime: 'application/toml', category: 'config',
    spec: 'TOML v1.0 — tables, typed scalars (bool/number/dates), arrays of tables.',
    probe: (head) => {
      if (!/^\s*\[+[\w."-]+\]+\s*$/m.test(head)) return null;
      const typedValue = /^[\w.-]+\s*=\s*(?:"[^"\n]*"|'(?:[^'\\]|\\.)*'|true|false|\d{4}-\d{2}-\d{2}|\[[^\]]*\]|-?\d+(?:\.\d+)?)/m;
      if (!typedValue.test(head)) return null;
      return hit('TOML document', 'application/toml', 'config', 0.8, 'table headers plus typed scalar/array values.');
    },
  },
  {
    id: 'xml-external-dtd', label: 'XML with DTD', family: 'config-manifest', mime: 'application/xml', category: 'markup',
    spec: 'W3C XML 1.0 §2.8 — doctype declaration with SYSTEM/PUBLIC external IDs.',
    probe: (head) => {
      const m = /^<!DOCTYPE\s+\w+\s+(?:SYSTEM|PUBLIC)\s+["']/m.exec(head);
      if (m === null) return null;
      return hit('XML document (external DTD)', 'application/xml', 'markup', 0.85, 'DOCTYPE declaration referencing an external DTD.');
    },
  },
  {
    id: 'svg-document', label: 'SVG image', family: 'config-manifest', mime: 'image/svg+xml', category: 'markup',
    spec: 'W3C SVG 2 — the svg root element in the SVG namespace.',
    probe: (head) => {
      if (!/<svg[\s>]/.test(head)) return null;
      return hit('SVG vector image', 'image/svg+xml', 'markup', 0.9, '<svg> root element.');
    },
  },
  {
    id: 'rss-feed', label: 'RSS feed', family: 'config-manifest', mime: 'application/rss+xml', category: 'markup',
    spec: 'RSS 2.0 specification — <rss version="2.0"> root.',
    probe: (head) => {
      const m = /<rss[^>]*version="([\d.]+)"/.exec(head);
      if (m === null && !/<rss[\s>]/.test(head)) return null;
      return hit('RSS syndication feed', 'application/rss+xml', 'markup', 0.9, '<rss> channel root.', m !== null ? m[1] : null);
    },
  },
  {
    id: 'atom-feed', label: 'Atom feed', family: 'config-manifest', mime: 'application/atom+xml', category: 'markup',
    spec: 'RFC 4287 — Atom <feed> root with <entry> children.',
    probe: (head) => {
      if (!/<feed[\s>]/.test(head)) return null;
      if (!/<entry[\s>]/.test(head)) return null;
      return hit('Atom syndication feed', 'application/atom+xml', 'markup', 0.9, '<feed> root with <entry> elements (RFC 4287).');
    },
  },
  {
    id: 'openapi-spec', label: 'OpenAPI document', family: 'config-manifest', mime: 'application/vnd.oai.openapi+yaml', category: 'data',
    spec: 'OpenAPI 2.0 (swagger:) vs OpenAPI 3.x (openapi:) version fields.',
    probe: (head) => {
      const v2 = /["']?swagger["']?\s*:\s*["']2\.\d+/m.exec(head);
      if (v2 !== null) {
        return hit('Swagger / OpenAPI 2.0 document', 'application/vnd.oai.openapi+yaml', 'data', 0.92, 'swagger: "2.x" version field.', 'openapi-2');
      }
      const v3 = /["']?openapi["']?\s*:\s*["']3\.\d+/m.exec(head);
      if (v3 !== null) {
        return hit('OpenAPI 3.x document', 'application/vnd.oai.openapi+yaml', 'data', 0.92,
          `openapi: "3.x" version field${v3[0].includes('3.1') ? ' (3.1 dialect)' : ''}.`,
          v3[0].includes('3.1') ? 'openapi-3.1' : 'openapi-3.0');
      }
      return null;
    },
  },
  {
    id: 'graphql-schema', label: 'GraphQL schema', family: 'config-manifest', mime: 'application/graphql', category: 'code',
    spec: 'GraphQL spec §Type System — type Query / schema definition language.',
    probe: (head) => {
      if (/^type\s+Query\b/m.test(head) || /^schema\s*\{/m.test(head)) {
        return hit('GraphQL schema definition', 'application/graphql', 'code', 0.9, 'SDL type Query or schema { } root.');
      }
      if (/^\s*(?:scalar|interface|enum|union|input)\s+\w+/m.test(head) && /:\s*\[?\w+!?\]?\s*$/m.test(head)) {
        return hit('GraphQL schema definition', 'application/graphql', 'code', 0.7, 'SDL type declarations with field signatures.');
      }
      return null;
    },
  },
  {
    id: 'protobuf-schema', label: 'Protobuf schema', family: 'config-manifest', mime: 'text/x-proto', category: 'code',
    spec: 'Protocol Buffers language guide — syntax = "proto3" prologue.',
    probe: (head) => {
      const m = /^\s*syntax\s*=\s*["']proto(\d)["']/m.exec(head);
      if (m !== null) {
        return hit('Protocol buffer schema', 'text/x-proto', 'code', 0.95, `syntax = "proto${m[1]}" declaration.`, `proto${m[1]}`);
      }
      if (/^(?:package|import|option)\s+\S/m.test(head) && /^\s*message\s+\w+\s*\{/m.test(head)) {
        return hit('Protocol buffer schema', 'text/x-proto', 'code', 0.7, 'package/import directives plus a message block (proto2 dialect).', 'proto2');
      }
      return null;
    },
  },
  {
    id: 'thrift-idl', label: 'Thrift IDL', family: 'config-manifest', mime: 'text/x-thrift', category: 'code',
    spec: 'Apache Thrift IDL — namespace/include headers and service blocks.',
    probe: (head) => {
      if (!/^(?:namespace|include)\s+\S+/m.test(head)) return null;
      if (!/^\s*service\s+\w+\s*\{/m.test(head) && !/^\s*(?:struct|enum|exception)\s+\w+\s*\{/m.test(head)) return null;
      return hit('Thrift interface definition', 'text/x-thrift', 'code', 0.88, 'namespace/include header plus service/struct/enum block.');
    },
  },
  {
    id: 'avro-idl', label: 'Avro IDL', family: 'config-manifest', mime: 'text/x-avdl', category: 'code',
    spec: 'Avro IDL specification — @namespace/@protocol annotations and protocol blocks.',
    probe: (head) => {
      if (!/^@(?:namespace|protocol|version)\b/m.test(head)) return null;
      if (!/^\s*protocol\s+\w+\s*\{/m.test(head)) return null;
      return hit('Avro interface definition', 'text/x-avdl', 'code', 0.88, '@-annotation header plus a protocol block.');
    },
  },
  {
    id: 'jsonnet', label: 'Jsonnet config', family: 'config-manifest', mime: 'text/x-jsonnet', category: 'config',
    spec: 'Jsonnet language — local bindings, std.* library, computed field names.',
    probe: (head) => {
      if (/^\s*local\s+\w+(?:\s*=[^=]|:\s*\[)/m.test(head)) {
        return hit('Jsonnet configuration', 'text/x-jsonnet', 'config', 0.88, 'local binding at statement level.');
      }
      if (/\bstd\.(?:format|strReplace|join|mergePatch|objectHas)\s*\(/.test(head)) {
        return hit('Jsonnet configuration', 'text/x-jsonnet', 'config', 0.82, 'std.* standard-library call.');
      }
      return null;
    },
  },
  {
    id: 'hcl-blocks', label: 'HCL configuration', family: 'config-manifest', mime: 'text/x-hcl', category: 'config',
    spec: 'HashiCorp Configuration Language — HCL2 blocks vs flat HCL1 assignments.',
    probe: (head) => {
      const block = /^\w+\s+"[^"]+"\s*\{/m;
      if (block.test(head)) {
        return hit('HCL2 configuration', 'text/x-hcl', 'config', 0.75, 'labeled block syntax (type "name" {).', 'hcl2');
      }
      if (/^[\w-]+\s*=\s*(?:"[^"]*"|\[|\{)/m.test(head) && !/[;{]\s*$/m.test(head)) {
        return hit('HCL1 configuration', 'text/x-hcl', 'config', 0.55, 'flat attribute assignments without blocks.', 'hcl1');
      }
      return null;
    },
  },
];

// ===========================================================================
// FAMILY 2 — DATA & INTERCHANGE
// ===========================================================================

const DATA_PROBES: readonly TextProbeSpec[] = [
  {
    id: 'ndjson', label: 'Newline-delimited JSON', family: 'data-interchange', mime: 'application/jsonl', category: 'data',
    spec: 'NDJSON / JSON Lines convention — one JSON value per line.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 40);
      if (lines.length < 2) return null;
      let objects = 0;
      for (const line of lines.slice(0, 20)) {
        const t = line.trim();
        if (!t.startsWith('{') && !t.startsWith('[')) continue;
        if (tryJson(t) !== null) objects++;
      }
      if (objects < Math.max(2, Math.floor(lines.length * 0.8))) return null;
      return hit('Newline-delimited JSON stream', 'application/jsonl', 'data', 0.9,
        `${objects}/${lines.length} lines independently parse as JSON values.`);
    },
  },
  {
    id: 'json-array', label: 'JSON array document', family: 'data-interchange', mime: 'application/json', category: 'data',
    spec: 'RFC 8259 — a JSON document whose root is an array (JSONL discrimination).',
    probe: (head) => {
      const s = startOf(head);
      if (!s.startsWith('[')) return null;
      const value = tryJson(head);
      if (Array.isArray(value)) {
        return hit('JSON array document', 'application/json', 'data', 0.9, `root array with ${value.length} elements.`, 'array');
      }
      return null;
    },
  },
  {
    id: 'json5', label: 'JSON5 document', family: 'data-interchange', mime: 'application/json5', category: 'data',
    spec: 'JSON5 internet draft — unquoted keys, single quotes, trailing commas, comments.',
    probe: (head) => {
      const s = startOf(head);
      if (!s.startsWith('{') && !s.startsWith('[')) return null;
      if (tryJson(head) !== null) return null; // strict JSON — not JSON5
      let evidence = 0;
      if (/^\s*['"]?[\w$-]+['"]?\s*:\s*['"][^'"\n]*['"],?\s*\r?\n\s*['"]?[\w$-]+['"]?\s*:\s*['"]/.test(head)) evidence += 2;
      if (/['"]\s*,?\s*\r?\n\s*[}\]]/.test(head)) evidence += 2; // trailing comma
      if (/^\s*[}\]]\s*,\s*\r?\n/m.test(head)) evidence += 1;
      if (/(?:^|[,{[]\s*)[A-Za-z_$][\w$-]*\s*:/.test(head)) evidence += 1; // unquoted key
      if (/^\/\/|\/\*/.test(s)) evidence += 1;
      if (evidence < 2) return null;
      return hit('JSON5 document', 'application/json5', 'data', 0.7, 'brace-delimited data with JSON5-only syntax (comments/trailing commas/relaxed keys).');
    },
  },
  {
    id: 'jsonc', label: 'JSON with comments', family: 'data-interchange', mime: 'application/json', category: 'config',
    spec: 'VS Code / tsconfig JSONC convention — comments inside a brace document.',
    probe: (head) => {
      const s = startOf(head);
      if (!s.startsWith('{') && !s.startsWith('[')) return null;
      const comments = countMatches(head, /\/\/[^\n]*|\/\*[\s\S]*?\*\//);
      if (comments < 2) return null;
      const keys = countMatches(head, /["'][\w.$-]+["']\s*:/);
      if (keys < 3) return null;
      // Strip comments, then the document must be strict JSON.
      const stripped = head.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      if (tryJson(stripped) === null) return null;
      return hit('JSONC (commented JSON)', 'application/json', 'config', 0.88,
        `${comments} comments inside a brace document that is strict JSON once comments are stripped.`);
    },
  },
  {
    id: 'yaml-flow', label: 'YAML flow collections', family: 'data-interchange', mime: 'application/yaml', category: 'data',
    spec: 'YAML 1.2 §7.4 — explicit flow style {a: 1, b: 2} / [a, b].',
    probe: (head) => {
      const s = startOf(head).replace(/^---\s*/, '');
      if (!s.startsWith('{') && !s.startsWith('[')) return null;
      if (tryJson(head) !== null) return null; // it is JSON, not flow YAML
      if (!/:\s/.test(s)) return null;
      return hit('YAML flow-style document', 'application/yaml', 'data', 0.65, 'flow collection with colon-space mappings that is not strict JSON.', 'flow');
    },
  },
  {
    id: 'csv-dialect', label: 'Delimited table', family: 'data-interchange', mime: 'text/csv', category: 'data',
    spec: 'RFC 4180 (CSV) · TSV/pipe conventions — dialect sniffed PEP 305-style.',
    probe: (head) => {
      if (startOf(head).startsWith('{') || startOf(head).startsWith('[')) return null;
      const dialect = sniffCsvDialect(head);
      if (dialect === null) return null;
      const mimes: Record<string, string> = {
        csv: 'text/csv', tsv: 'text/tab-separated-values', 'semicolon-csv': 'text/csv', 'pipe-csv': 'text/csv',
      };
      return hit(
        `Delimited data table (${dialect.fieldCount} columns)`, mimes[dialect.name] ?? 'text/csv', 'data',
        Math.min(0.95, 0.55 + dialect.consistency * 0.4),
        `field-count consistency ${Math.round(dialect.consistency * 100)}% on the '${dialect.delimiter === '\t' ? 'TAB' : dialect.delimiter}' delimiter${dialect.quoted ? ' with RFC 4180 quoted fields' : ''}.`,
        dialect.name,
      );
    },
  },
  {
    id: 'gfm-pipe-table', label: 'GFM table', family: 'data-interchange', mime: 'text/markdown', category: 'markup',
    spec: 'GitHub Flavored Markdown spec §Tables — a delimiter row of | --- | cells.',
    probe: (head) => {
      const table = /\|[^\n|]*\|[^\n]*\r?\n\s*\|[\s:|-]+\|/m;
      if (!table.test(head)) return null;
      return hit('Markdown table (GFM)', 'text/markdown', 'markup', 0.8, 'pipe header row followed by a | --- | delimiter row.', 'gfm-table');
    },
  },
  {
    id: 'rfc822-message', label: 'Email message', family: 'data-interchange', mime: 'message/rfc822', category: 'data',
    spec: 'RFC 5322 header fields (From/To/Subject/Message-ID/Received).',
    probe: (head) => {
      const headerNames = ['From', 'To', 'Cc', 'Bcc', 'Subject', 'Date', 'Message-ID', 'Received', 'Return-Path', 'Reply-To', 'MIME-Version', 'Content-Type', 'X-Mailer'];
      const present = headerNames.filter((h) => new RegExp(`^${h}:((?!\\S)|\\s)`, 'm').test(head));
      if (present.length < 2) return null;
      return hit('RFC 5322 email message', 'message/rfc822', 'data', 0.88, `header fields present: ${present.slice(0, 4).join(', ')}.`);
    },
  },
  {
    id: 'eml-mime', label: 'MIME email', family: 'data-interchange', mime: 'message/rfc822', category: 'data',
    spec: 'RFC 2045 — MIME-Version + Content-Type multipart structure.',
    probe: (head) => {
      if (!/^MIME-Version:\s*1/m.test(head)) return null;
      if (!/^Content-Type:\s*\S+/m.test(head)) return null;
      const multipart = /boundary="([^"]+)"/m.exec(head);
      return hit('MIME email message', 'message/rfc822', 'data', 0.93,
        `MIME-Version + Content-Type headers${multipart !== null ? ' with a multipart boundary' : ''}.`,
        multipart !== null ? 'multipart' : 'singlepart');
    },
  },
  {
    id: 'mbox-mailbox', label: 'MBOX mailbox', family: 'data-interchange', mime: 'application/mbox', category: 'data',
    spec: 'mbox(5) — "From sender timestamp" postmark lines separating messages.',
    probe: (head) => {
      if (!/^From\s+\S+@\S+\s+\w{3}\s+\w{3}/m.test(head) && !/^From\s+\S+\s+\w{3}\s+\w{3}\s+\d/m.test(head)) return null;
      const embedded = /^From\s+\S+@\S+\s+\w{3}\s+\w{3}/m.test(head.slice(head.indexOf('\n') + 1));
      return hit('MBOX mailbox store', 'application/mbox', 'data', embedded ? 0.9 : 0.78,
        embedded ? 'multiple From-postmark message separators.' : 'single From postmark line (mboxrd or single-message spool).',
        embedded ? 'multi-message' : 'single');
    },
  },
  {
    id: 'vcard', label: 'vCard contact', family: 'data-interchange', mime: 'text/vcard', category: 'data',
    spec: 'RFC 6350 (vCard 4) / RFC 2426 (3.0) / vCard 2.1 (VCARD Versit spec).',
    probe: (head) => {
      if (!/^BEGIN:VCARD\s*$/m.test(head)) return null;
      const version = /^VERSION:(\d\.\d)/m.exec(head);
      return hit('vCard address card', 'text/vcard', 'data', 0.93,
        'BEGIN:VCARD wrapper' + (version !== null ? ` with VERSION:${version[1]}` : '') + '.',
        version !== null ? version[1] : null);
    },
  },
  {
    id: 'icalendar', label: 'iCalendar object', family: 'data-interchange', mime: 'text/calendar', category: 'data',
    spec: 'RFC 5545 — BEGIN:VCALENDAR with VERSION/PRODID properties.',
    probe: (head) => {
      if (!/^BEGIN:VCALENDAR\s*$/m.test(head)) return null;
      if (!/^VERSION:\s*2\.0/m.test(head)) return null;
      return hit('iCalendar schedule', 'text/calendar', 'data', 0.93, 'BEGIN:VCALENDAR + VERSION:2.0 (RFC 5545).', '2.0');
    },
  },
  {
    id: 'vdir-member', label: 'vDir collection member', family: 'data-interchange', mime: 'text/calendar', category: 'data',
    spec: 'vdir storage convention — bare VEVENT/VTODO/VCARD objects without the collection wrapper.',
    probe: (head) => {
      if (/^BEGIN:VCALENDAR/m.test(head)) return null;
      const m = /^BEGIN:(VEVENT|VTODO|VJOURNAL|VFREEBUSY|VCARD)\s*$/m.exec(head);
      if (m === null) return null;
      return hit('vDir object (unwrapped)', 'text/calendar', 'data', 0.8, `BEGIN:${m[1]} with no VCALENDAR wrapper (vdir member).`, m[1].toLowerCase());
    },
  },
  {
    id: 'bibtex', label: 'BibTeX database', family: 'data-interchange', mime: 'application/x-bibtex', category: 'data',
    spec: 'BibTeX/LaTeX companion — @type{key, field = value} entries.',
    probe: (head) => {
      const m = /^@(\w+)\{[\w:.#+-]+,/m.exec(head);
      if (m === null) return null;
      const t = m[1].toLowerCase();
      if (['comment', 'string', 'preamble'].includes(t)) return null;
      return hit('BibTeX bibliography', 'application/x-bibtex', 'data', 0.9, `@${m[1]}{key, entry.`, t);
    },
  },
  {
    id: 'ris-records', label: 'RIS citation file', family: 'data-interchange', mime: 'application/x-research-info-systems', category: 'data',
    spec: 'RIS tag format — "XX  - " two-space tag lines, TY…ER records.',
    probe: (head) => {
      if (!/^(?:TY|AU|TI|AB|PY|JO|ER)\s{2}-\s/m.test(head)) return null;
      const hasEnd = /^ER\s{2}-\s*$/m.test(head);
      return hit('RIS bibliographic record', 'application/x-research-info-systems', 'data', hasEnd ? 0.92 : 0.82,
        `two-space RIS tag lines${hasEnd ? ' closed by an ER terminator' : ''}.`);
    },
  },
  {
    id: 'csl-json', label: 'CSL JSON bibliography', family: 'data-interchange', mime: 'application/vnd.citationstyles.csl+json', category: 'data',
    spec: 'CiteProc JSON schema — items with type/id plus citation-type vocabulary.',
    probe: (head) => {
      const s = startOf(head);
      if (!s.startsWith('[') && !s.startsWith('{')) return null;
      const value = tryJson(head);
      const items = Array.isArray(value) ? value : isPlainObject(value) && Array.isArray((value as Record<string, unknown>)['items']) ? (value as Record<string, unknown>)['items'] as unknown[] : null;
      if (items === null || items.length === 0) return null;
      const first = items[0];
      if (!isPlainObject(first) || !('type' in first) || !('id' in first)) return null;
      const types = ['article-journal', 'book', 'chapter', 'paper-conference', 'report', 'thesis', 'webpage'];
      if (!types.includes(String(first['type']))) return null;
      return hit('CSL JSON bibliography', 'application/vnd.citationstyles.csl+json', 'data', 0.9,
        `${items.length} citation item(s) with CSL type vocabulary.`, 'items');
    },
  },
  {
    id: 'graphviz-dot', label: 'Graphviz DOT', family: 'data-interchange', mime: 'text/vnd.graphviz', category: 'data',
    spec: 'Graphviz DOT language — (strict) (di)graph name { … }.',
    probe: (head) => {
      const m = /^(?:strict\s+)?(di)?graph\s+(?:[\w"]+\s*)?\{/m.exec(head);
      if (m === null) return null;
      return hit('Graphviz graph', 'text/vnd.graphviz', 'data', 0.9,
        `${m[1] === 'di' ? 'directed' : 'undirected'} graph statement.`,
        m[1] === 'di' ? 'digraph' : 'graph');
    },
  },
  {
    id: 'mermaid-diagram', label: 'Mermaid diagram', family: 'data-interchange', mime: 'text/x-mermaid', category: 'markup',
    spec: 'Mermaid.js diagram syntax — the first keyword selects the diagram type.',
    probe: (head) => {
      const first = firstMeaningfulLine(head);
      const table: readonly [RegExp, string][] = [
        [/^sequenceDiagram\b/, 'sequence'],
        [/^(?:graph|flowchart)\s+(?:TB|TD|BT|RL|LR)\b/i, 'flowchart'],
        [/^erDiagram\b/, 'entity-relationship'],
        [/^stateDiagram(?:-v2)?\b/, 'state'],
        [/^classDiagram\b/, 'class'],
        [/^gantt\b/, 'gantt'],
        [/^pie\b/, 'pie'],
        [/^journey\b/, 'journey'],
        [/^mindmap\b/, 'mindmap'],
        [/^gitGraph\b/, 'git'],
        [/^timeline\b/, 'timeline'],
        [/^quadrantChart\b/, 'quadrant'],
      ];
      for (const [re, kind] of table) {
        const m = re.exec(first);
        if (m !== null) {
          return hit('Mermaid diagram', 'text/x-mermaid', 'markup', 0.88, `first keyword "${m[0].split(/\s/)[0]}" selects the diagram type.`, kind);
        }
      }
      return null;
    },
  },
  {
    id: 'plantuml', label: 'PlantUML diagram', family: 'data-interchange', mime: 'text/x-plantuml', category: 'markup',
    spec: 'PlantUML language — @startuml … @enduml framing.',
    probe: (head) => {
      if (!/^@startuml\b/m.test(head)) return null;
      return hit('PlantUML diagram', 'text/x-plantuml', 'markup', 0.93, '@startuml directive.');
    },
  },
  {
    id: 'gml-graph', label: 'GML graph', family: 'data-interchange', mime: 'application/gml+xml', category: 'data',
    spec: 'Graph Modelling Language — graph [ node [ … ] edge [ … ] ] brackets.',
    probe: (head) => {
      const keys = ['graph', 'node', 'edge'].filter((k) => new RegExp(`^\\s*${k}\\s*\\[`, 'm').test(head));
      if (keys.length < 2) return null;
      return hit('GML graph file', 'application/gml+xml', 'data', 0.82, `bracket blocks present: ${keys.join(', ')}.`);
    },
  },
  {
    id: 'cypher-query', label: 'Cypher script', family: 'data-interchange', mime: 'application/x-cypher', category: 'data',
    spec: 'OpenCypher — MATCH/CREATE node patterns with (variable:Label).',
    probe: (head) => {
      if (!/^\s*(?:CREATE|MERGE|MATCH|OPTIONAL\s+MATCH|UNWIND|RETURN|WITH)\b[^\n]*\(/m.test(head)) return null;
      const pattern = /-\[?[^\]]*\]?->|<-\[[^\]]*\]-|\(\s*\w*\s*:\s*\w+/;
      if (!pattern.test(head)) return null;
      return hit('Cypher graph query', 'application/x-cypher', 'data', 0.82, 'Cypher clause with node/relationship patterns.');
    },
  },
  {
    id: 'sparql-query', label: 'SPARQL query', family: 'data-interchange', mime: 'application/sparql-query', category: 'data',
    spec: 'SPARQL 1.1 — PREFIX/SELECT/ASK/CONSTRUCT/DESCRIBE prologues.',
    probe: (head) => {
      if (!/^\s*(?:PREFIX|BASE)\s+\w*:\s*</m.test(head)) return null;
      if (!/\b(?:SELECT|ASK|CONSTRUCT|DESCRIBE)\b/i.test(head)) return null;
      return hit('SPARQL query', 'application/sparql-query', 'data', 0.9, 'PREFIX prologue plus a query form keyword.');
    },
  },
  {
    id: 'sql-script', label: 'SQL script', family: 'data-interchange', mime: 'application/sql', category: 'data',
    spec: 'ISO/IEC 9075 statements — dump vs query vs DDL discrimination.',
    probe: (head) => {
      const inserts = countMatches(head, /^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+/im);
      const selects = countMatches(head, /^\s*SELECT\s+[\s\S]{0,400}?\bFROM\b/im);
      const creates = countMatches(head, /^\s*CREATE\s+(?:TABLE|INDEX|VIEW|TRIGGER)\b/im);
      if (inserts >= 3 && inserts > selects) {
        return hit('SQL database dump', 'application/sql', 'data', 0.9, `${inserts} INSERT INTO statements dominate (dump).`, 'dump');
      }
      if (selects >= 1 && inserts === 0 && creates === 0) {
        return hit('SQL query script', 'application/sql', 'data', 0.8, `${selects} SELECT statements, no INSERT/CREATE (live query).`, 'query');
      }
      if (creates >= 1 && inserts === 0) {
        return hit('SQL schema (DDL)', 'application/sql', 'data', 0.85, `${creates} CREATE TABLE/INDEX/VIEW statements.`, 'ddl');
      }
      return null;
    },
  },
  {
    id: 'graphql-document', label: 'GraphQL document', family: 'data-interchange', mime: 'application/graphql', category: 'data',
    spec: 'GraphQL spec §Documents — operation or fragment shorthand.',
    probe: (head) => {
      if (!/^\s*(?:query|mutation|subscription|fragment)\s+\w*\s*(?:\([^)]*\))?\s*\{/m.test(head)) return null;
      const kind = /^\s*(query|mutation|subscription|fragment)/m.exec(head);
      return hit('GraphQL operation document', 'application/graphql', 'data', 0.9, 'operation/fragment shorthand with a selection set.', kind !== null ? kind[1] : null);
    },
  },
  {
    id: 'java-properties', label: 'Java properties', family: 'data-interchange', mime: 'text/x-java-properties', category: 'config',
    spec: 'java.util.Properties.load — key=value / key:value lines, # and ! comments.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 80);
      if (lines.length < 3) return null;
      const kv = lines.filter((l) => /^[\w.*+-]+(?:\.[\w.*+-]+)*\s*[=:]\s*\S/.test(l)).length;
      const comments = lines.filter((l) => /^[#!]/.test(l.trim())).length;
      const density = kv / lines.length;
      if (density < 0.7) return null;
      return hit('Java properties bundle', 'text/x-java-properties', 'config', density > 0.9 ? 0.85 : 0.65,
        `${Math.round(density * 100)}% of lines are dotted key=value pairs${comments > 0 ? ' with #/! comments' : ''}.`,
        'properties');
    },
  },
  {
    id: 'apple-plist-xml', label: 'Apple property list', family: 'data-interchange', mime: 'application/xml', category: 'config',
    spec: 'Apple XML property list — <plist version="1.0"> root.',
    probe: (head) => {
      if (!/<plist[^>]*>/m.test(head)) return null;
      return hit('Apple property list', 'application/xml', 'config', 0.9, '<plist> root element (binary plists are bplist00 — base signature).', 'xml');
    },
  },
  {
    id: 'rdf-turtle', label: 'RDF Turtle', family: 'data-interchange', mime: 'text/turtle', category: 'data',
    spec: 'W3C Turtle — @prefix/@base directives or SPARQL-style PREFIX with predicate lists.',
    probe: (head) => {
      if (/^@(?:prefix|base)\s/i.test(head)) {
        return hit('RDF Turtle document', 'text/turtle', 'data', 0.88, '@prefix/@base directive.', 'turtle');
      }
      if (/^\s*PREFIX\s+\w*:\s*</m.test(head) && /;\s*\r?\n\s*\w+:/.test(head)) {
        return hit('RDF Turtle (SPARQL style)', 'text/turtle', 'data', 0.75, 'PREFIX prologue with semicolon predicate lists.', 'turtle-sparql-style');
      }
      return null;
    },
  },
];

// ===========================================================================
// FAMILY 3 — DOCS & WRITING
// ===========================================================================

const DOCS_PROBES: readonly TextProbeSpec[] = [
  {
    id: 'latex', label: 'LaTeX document', family: 'docs-writing', mime: 'application/x-latex', category: 'document',
    spec: 'LaTeX2e — \\documentclass{class} preamble with \\usepackage imports.',
    probe: (head) => {
      if (!/\\documentclass\s*[{]/.test(head)) return null;
      const pkgs = countMatches(head, /\\usepackage(\[[^\]]*\])?\{/);
      return hit('LaTeX document', 'application/x-latex', 'document', 0.95,
        `\\documentclass preamble${pkgs > 0 ? ` with ${pkgs} \\usepackage imports` : ''}.`, 'latex');
    },
  },
  {
    id: 'plain-tex', label: 'Plain TeX', family: 'docs-writing', mime: 'application/x-tex', category: 'document',
    spec: "Knuth's plain TeX format — \\def/\\newcount macros without a documentclass.",
    probe: (head) => {
      if (/\\documentclass|\\begin\{document\}/.test(head)) return null;
      const macros = countMatches(head, /\\(?:def|newcount|newdimen|catcode|font|expandafter)\b/);
      if (macros < 3) return null;
      return hit('Plain TeX macro file', 'application/x-tex', 'document', 0.72, `${macros} plain-TeX primitives, no LaTeX preamble.`, 'tex');
    },
  },
  {
    id: 'rst', label: 'reStructuredText', family: 'docs-writing', mime: 'text/x-rst', category: 'document',
    spec: 'Docutils reST — "… ::" directives and over/underline section titles.',
    probe: (head) => {
      const directives = countMatches(head, /^\.\.\s+[\w:-]+::/m);
      const underlines = countMatches(head, /^([=\-~^"'+*])\1{2,}\s*$/m);
      if (directives < 1 && underlines < 2) return null;
      return hit('reStructuredText document', 'text/x-rst', 'document', directives >= 1 ? 0.88 : 0.72,
        `${directives} ".. directive ::" markers, ${underlines} section underlines.`);
    },
  },
  {
    id: 'asciidoc', label: 'AsciiDoc', family: 'docs-writing', mime: 'text/asciidoc', category: 'document',
    spec: 'AsciiDoc language — "= Title" level-0 headings and ":attribute:" entries.',
    probe: (head) => {
      if (!/^=\s+\S/m.test(head)) return null;
      if (!/^:[\w-]+:\s*\S/m.test(head) && !/^==\s+\S/m.test(head)) return null;
      return hit('AsciiDoc document', 'text/asciidoc', 'document', 0.85, 'level-0 "=" title plus attribute or level-1 headings.');
    },
  },
  {
    id: 'org-mode', label: 'Org-mode document', family: 'docs-writing', mime: 'text/x-org', category: 'document',
    spec: 'Org mode syntax — #+KEYWORD: lines and asterisk outlines.',
    probe: (head) => {
      if (!/^#\+TITLE:\s*\S/m.test(head) && countMatches(head, /^#\+\w+:/m) < 2) return null;
      if (!/^\*+\s\S/m.test(head)) return null;
      return hit('Emacs Org-mode document', 'text/x-org', 'document', 0.9, '#+TITLE keyword plus asterisk heading outline.');
    },
  },
  {
    id: 'textile', label: 'Textile', family: 'docs-writing', mime: 'text/x-textile', category: 'document',
    spec: 'Textile markup — h1.-style block signatures and *bold* phrases.',
    probe: (head) => {
      const blocks = countMatches(head, /^(?:h[1-6]|p|bq|bc|fn\d+)[.()#]+ /m);
      if (blocks < 2) return null;
      return hit('Textile document', 'text/x-textile', 'document', 0.8, `${blocks} block signatures (h1./p./bq.).`);
    },
  },
  {
    id: 'man-roff', label: 'Roff/man page', family: 'docs-writing', mime: 'text/troff', category: 'document',
    spec: "man(7) — '.TH title section' header and .SH section macros.",
    probe: (head) => {
      if (!/^\.TH\s+\S/m.test(head)) return null;
      if (!/^\.SH\s+(?:"[^"]+"|\S)/m.test(head)) return null;
      return hit('Roff manual page', 'text/troff', 'document', 0.92, '.TH header macro plus .SH sections.', 'man');
    },
  },
  {
    id: 'markdown-flavor', label: 'Markdown document', family: 'docs-writing', mime: 'text/markdown', category: 'document',
    spec: 'CommonMark + GFM extensions (tables/strikethrough/task lists) + YAML frontmatter convention.',
    probe: (head) => {
      const s = startOf(head);
      let variant = 'commonmark';
      let rationale = 'CommonMark constructs only.';
      if (s.startsWith('---')) {
        const close = s.indexOf('\n---', 3);
        if (close > 0 && /^[A-Za-z][\w-]*:\s*\S/m.test(s.slice(3, close))) {
          variant = 'frontmatter';
          rationale = 'YAML frontmatter block before the document body.';
        }
      }
      if (variant === 'commonmark') {
        const gfm =
          /\|[^\n|]*\|[^\n]*\r?\n\s*\|[\s:|-]+\|/m.test(head) ||
          /~~[^~\n]+~~/.test(head) ||
          /^[-*+]\s+\[[ xX]\]\s+\S/m.test(head);
        if (gfm) {
          variant = 'gfm';
          rationale = 'GFM-only constructs (pipe tables / ~~strikethrough~~ / task-list items).';
        }
      }
      const headings = countMatches(head, /^#{1,6}\s+\S/m);
      const emphasis = countMatches(head, /(?:^|\s)\*\*[^*\n]+\*\*(?:\s|$)/m);
      const links = countMatches(head, /\[[^\]\n]+\]\([^)\n]+\)/);
      const lists = countMatches(head, /^\s*(?:[-*+]|\d+\.)\s+\S/m);
      const strength = headings + Math.min(emphasis, 6) + Math.min(links, 6) + Math.min(lists, 6);
      if (strength < 3 && variant === 'commonmark') return null;
      return hit('Markdown document', 'text/markdown', 'document', variant === 'commonmark' ? 0.6 + Math.min(strength / 30, 0.25) : 0.85, rationale, variant);
    },
  },
  {
    id: 'jupyter-notebook', label: 'Jupyter notebook', family: 'docs-writing', mime: 'application/x-ipynb+json', category: 'notebook',
    spec: 'nbformat — JSON with nbformat/nbformat_minor/cells keys.',
    probe: (head) => {
      const obj = tryJson(head);
      if (!isPlainObject(obj)) return null;
      if (!('nbformat' in obj) || !('cells' in obj)) return null;
      const version = obj['nbformat'];
      return hit('Jupyter notebook', 'application/x-ipynb+json', 'notebook', 0.96,
        `JSON notebook with nbformat ${String(version)} cells table.`, `nbformat-${String(version)}`);
    },
  },
  {
    id: 'typst', label: 'Typst document', family: 'docs-writing', mime: 'text/x-typst', category: 'document',
    spec: 'Typst language — #set/#let/#import code and "=" headings.',
    probe: (head) => {
      const code = countMatches(head, /^#(?:set|let|import|show|page|align)\b/m);
      if (code >= 1) {
        return hit('Typst document', 'text/x-typst', 'document', 0.85, `${code} #set/#let/#import code expressions.`);
      }
      if (/^=\s+\S/m.test(head) && /^==\s+\S/m.test(head) && !/^#{1,6}\s/m.test(head)) {
        return hit('Typst document', 'text/x-typst', 'document', 0.6, 'level-1/2 "=" heading ladder without markdown-style # headings.', 'headings-only');
      }
      return null;
    },
  },
  {
    id: 'pandoc-markdown', label: 'Pandoc markdown', family: 'docs-writing', mime: 'text/markdown', category: 'document',
    spec: 'Pandoc citations — [@key] citation keys plus bibliography metadata.',
    probe: (head) => {
      const citations = countMatches(head, /\[@[\w:.$-]+(?:\s*,\s*[\w:.$-]+)*\]/);
      if (citations < 1) return null;
      const biblio = /^bibliography:\s*\S/m.test(head);
      return hit('Pandoc-flavored markdown', 'text/markdown', 'document', biblio ? 0.88 : 0.78,
        `${citations} [@citation] keys${biblio ? ' with a bibliography header' : ''}.`, 'pandoc');
    },
  },
];

// ===========================================================================
// FAMILY 4 — LOGS & TELEMETRY
// ===========================================================================

/** Apache Common Log Format line (RFC 1413 ident + RFC 931 auth). */
const CLF_LINE = /^(\S+) (\S+) (\S+) \[([^\]]+)\] "(\S+) ([^"]*) (\S+)" (\d{3}) (\S+)/;
/** CLF + referer + user-agent = Apache Combined Log Format. */
const COMBINED_LINE = /^(\S+) (\S+) (\S+) \[([^\]]+)\] "(\S+) ([^"]*) (\S+)" (\d{3}) (\S+) "([^"]*)" "([^"]*)"/;

const LOG_PROBES: readonly TextProbeSpec[] = [
  {
    id: 'syslog', label: 'Syslog message', family: 'logs-telemetry', mime: 'text/x-syslog', category: 'log',
    spec: 'RFC 3164 / RFC 5424 — <PRI> priority + Mmm dd hh:mm:ss host tag lines.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 40);
      if (lines.length === 0) return null;
      const pri = lines.filter((l) => /^<[0-9]{1,3}>\d?/.test(l)).length;
      const legacy = lines.filter((l) => /^[A-Z][a-z]{2}\s+\d{1,2}\s\d{2}:\d{2}:\d{2}\s\S+\s[\w./-]+(?:\[\d+\])?:/.test(l)).length;
      const matches = Math.max(pri, legacy);
      if (matches < Math.max(2, Math.floor(lines.length * 0.6))) return null;
      return hit('Syslog stream', 'text/x-syslog', 'log', pri >= legacy ? 0.88 : 0.8,
        `${matches}/${lines.length} lines carry the ${pri >= legacy ? '<PRI> RFC 5424' : 'RFC 3164 timestamp+tag'} shape.`,
        pri >= legacy ? 'rfc5424' : 'rfc3164');
    },
  },
  {
    id: 'apache-combined', label: 'Apache/nginx access log (combined)', family: 'logs-telemetry', mime: 'text/x-apache-access', category: 'log',
    spec: 'Apache HTTP Server log docs — Combined Log Format adds referer + user-agent to CLF.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 40).filter((l) => !l.startsWith('#'));
      if (lines.length < 3) return null;
      const combined = lines.filter((l) => COMBINED_LINE.test(l)).length;
      if (combined < Math.max(3, Math.floor(lines.length * 0.8))) return null;
      return hit('HTTP access log (combined)', 'text/x-apache-access', 'log', 0.92,
        `${combined}/${lines.length} lines match the Combined Log Format (referer + user-agent present).`, 'combined');
    },
  },
  {
    id: 'apache-common', label: 'HTTP access log (common)', family: 'logs-telemetry', mime: 'text/x-apache-access', category: 'log',
    spec: 'Apache Common Log Format — host ident authuser [date] "request" status bytes.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 40).filter((l) => !l.startsWith('#'));
      if (lines.length < 3) return null;
      const common = lines.filter((l) => CLF_LINE.test(l)).length;
      const combined = lines.filter((l) => COMBINED_LINE.test(l)).length;
      if (common < Math.max(3, Math.floor(lines.length * 0.8))) return null;
      if (combined >= common) return null; // it is really combined
      return hit('HTTP access log (common)', 'text/x-apache-access', 'log', 0.88,
        `${common}/${lines.length} lines match CLF without referer/agent fields.`, 'common');
    },
  },
  {
    id: 'json-structured-log', label: 'Structured JSON log', family: 'logs-telemetry', mime: 'application/json', category: 'log',
    spec: 'Structured logging conventions — @timestamp (ECS) / time / ts plus level/message keys.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 30);
      if (lines.length < 2) return null;
      const timeKeys = ['@timestamp', 'timestamp', 'time', 'ts'];
      const msgKeys = ['message', 'msg', 'short_message', 'event'];
      let hits = 0;
      let variant: string | null = null;
      for (const line of lines.slice(0, 15)) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        const obj = tryJson(t);
        if (!isPlainObject(obj)) continue;
        const hasTime = timeKeys.some((k) => k in obj);
        const hasMsg = msgKeys.some((k) => k in obj) || 'level' in obj;
        if (hasTime && hasMsg) {
          hits++;
          if (variant === null) {
            variant = '@timestamp' in obj ? 'ecs' : ('time' in obj ? 'time-key' : 'ts-key');
          }
        }
      }
      if (hits < Math.max(2, Math.floor(lines.length * 0.6))) return null;
      return hit('Structured JSON log stream', 'application/json', 'log', 0.85,
        `${hits}/${lines.length} lines are JSON records with timestamp + level/message keys.`, variant);
    },
  },
  {
    id: 'cef-event', label: 'CEF event stream', family: 'logs-telemetry', mime: 'application/x-cef', category: 'log',
    spec: 'ArcSight Common Event Format — "CEF:Version|Device|…|" pipe-delimited extension records.',
    probe: (head) => {
      const events = countMatches(head, /^CEF:\d\|[^\n]*\|/m);
      if (events < 1) return null;
      return hit('Common Event Format stream', 'application/x-cef', 'log', 0.92, `${events} "CEF:0|" event headers.`, 'cef');
    },
  },
  {
    id: 'leef-event', label: 'LEEF event stream', family: 'logs-telemetry', mime: 'application/x-leef', category: 'log',
    spec: 'QRadar Log Event Extended Format — "LEEF:version|vendor|product|…".',
    probe: (head) => {
      const events = countMatches(head, /^LEEF:\d+(?:\.\d+)?\|/m);
      if (events < 1) return null;
      return hit('LEEF event stream', 'application/x-leef', 'log', 0.92, `${events} "LEEF:" event headers.`, 'leef');
    },
  },
  {
    id: 'gelf-message', label: 'GELF message', family: 'logs-telemetry', mime: 'application/json', category: 'log',
    spec: 'Graylog Extended Log Format spec — version "1.1" + short_message + host/level fields.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 20);
      let hits = 0;
      for (const line of lines) {
        const obj = tryJson(line.trim());
        if (!isPlainObject(obj)) continue;
        if (obj['version'] === '1.1' && typeof obj['short_message'] === 'string') hits++;
      }
      if (hits < Math.max(1, Math.floor(lines.length * 0.5))) return null;
      return hit('GELF log stream', 'application/json', 'log', 0.9, `${hits} GELF 1.1 records (version + short_message).`, 'gelf-1.1');
    },
  },
  {
    id: 'otlp-json', label: 'OTLP JSON export', family: 'logs-telemetry', mime: 'application/json', category: 'log',
    spec: 'OpenTelemetry Protocol — resourceSpans/resourceMetrics/resourceLogs envelopes.',
    probe: (head) => {
      const obj = tryJson(head);
      if (!isPlainObject(obj)) return null;
      const keys = ['resourceSpans', 'resourceMetrics', 'resourceLogs'];
      const found = keys.filter((k) => k in obj && Array.isArray(obj[k]));
      if (found.length === 0) return null;
      return hit('OpenTelemetry export payload', 'application/json', 'log', 0.93, `${found.join('/')} envelope(s) present.`, found[0]);
    },
  },
  {
    id: 'logfmt', label: 'logfmt stream', family: 'logs-telemetry', mime: 'text/x-logfmt', category: 'log',
    spec: 'Heroku logfmt — key=value tokens separated by spaces, quoted values allowed.',
    probe: (head) => {
      const lines = nonEmptyLines(head, 40);
      if (lines.length < 3) return null;
      let hits = 0;
      for (const line of lines) {
        const tokens = line.trim().split(/\s+/);
        const kv = tokens.filter((t) => /^[\w.-]+=(?:"[^"]*"|\S+)/.test(t)).length;
        if (kv >= 2 && kv / tokens.length >= 0.6) hits++;
      }
      const density = hits / lines.length;
      if (density < 0.7) return null;
      return hit('logfmt stream', 'text/x-logfmt', 'log', density > 0.9 ? 0.85 : 0.7,
        `${hits}/${lines.length} lines are key=value token lists (≥2 pairs each).`, 'logfmt');
    },
  },
];

// ---------------------------------------------------------------------------
// Registry assembly + aggregation
// ---------------------------------------------------------------------------

/** The full probe registry, config → data → docs → logs. */
export const TEXT_PROBES: readonly TextProbeSpec[] = [
  ...CONFIG_PROBES,
  ...DATA_PROBES,
  ...DOCS_PROBES,
  ...LOG_PROBES,
];

/** Registry metadata (no closures) for telemetry and UI tables. */
export const TEXT_PROBE_REGISTRY: readonly TextProbeMeta[] = TEXT_PROBES.map((p) => ({
  id: p.id,
  label: p.label,
  family: p.family,
  mime: p.mime,
  category: p.category,
  spec: p.spec,
}));

/** Number of registered probes (exported for engine telemetry). */
export const TEXT_PROBE_COUNT = TEXT_PROBES.length;

/** Probes per family (exported for the pack banner / UI coverage stats). */
export const TEXT_PROBE_FAMILY_COUNTS: Readonly<Record<TextProbeFamily, number>> = {
  'config-manifest': CONFIG_PROBES.length,
  'data-interchange': DATA_PROBES.length,
  'docs-writing': DOCS_PROBES.length,
  'logs-telemetry': LOG_PROBES.length,
};

/**
 * Run every probe over the decoded text head (first ~8 KiB window) with an
 * optional larger sample, aggregating all scored hits sorted by confidence
 * (desc), then probe id for stable ordering. Pure, never throws — a probe
 * that misbehaves is skipped, matching the pipeline's containment policy.
 */
export function runTextProbes(head: string, sample?: string): TextProbeResult[] {
  const results: TextProbeResult[] = [];
  for (const spec of TEXT_PROBES) {
    try {
      const found = spec.probe(head, sample);
      if (found !== null) {
        results.push({ probeId: spec.id, ...found });
      }
    } catch {
      // Containment: a probe defect must not break the aggregate.
    }
  }
  results.sort((a, b) => b.confidence - a.confidence || (a.probeId < b.probeId ? -1 : a.probeId > b.probeId ? 1 : 0));
  return results;
}
