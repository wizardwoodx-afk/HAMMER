/**
 * Minimal YAML subset parser for policy DSL files. Supports the policy
 * document shape: nested mappings, sequences (block and inline), scalars
 * (string/number/bool/null), quoted strings, and comments. Not a general
 * YAML engine — documents outside the subset are rejected with a precise
 * error so users fall back to JSON (which is always accepted).
 */

export interface YamlParseResult {
  value: unknown;
  /** Lines skipped as comments/blank (for diagnostics). */
  comments: number;
}

export class YamlSyntaxError extends Error {
  constructor(message: string, readonly line: number) {
    super(`${message} (line ${line})`);
  }
}

interface Line {
  indent: number;
  text: string;
  number: number;
}

/** Tokenize into significant lines with indentation. */
function tokenize(input: string): Line[] {
  const lines: Line[] = [];
  input.split('\n').forEach((raw, i) => {
    const noComment = stripComment(raw);
    if (noComment.trim().length === 0) return;
    const indent = noComment.match(/^ */)?.[0].length ?? 0;
    lines.push({ indent, text: noComment.trim(), number: i + 1 });
  });
  return lines;
}

/** Strip `#` comments not inside quotes. */
function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1] ?? ''))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/** Parse a scalar: quoted strings, numbers, bools, null. */
function parseScalar(text: string, lineNo: number): unknown {
  const t = text.trim();
  if (t === '' || t === 'null' || t === '~') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    if (t.length < 2) throw new YamlSyntaxError('unterminated string', lineNo);
    const body = t.slice(1, -1);
    if (t[0] === '"') return JSON.parse(`"${body.replace(/"/g, '\\"')}"`);
    return body.replace(/''/g, "'");
  }
  if (/^\{.*\}$/.test(t)) {
    // inline flow mapping
    const inner = t.slice(1, -1).trim();
    if (inner === '') return {};
    const out: Record<string, unknown> = {};
    for (const pair of splitInline(inner)) {
      const m = pair.match(/^([^:]+):\s*(.*)$/);
      if (!m) throw new YamlSyntaxError(`invalid flow mapping entry '${pair}'`, lineNo);
      out[m[1]!.trim()] = parseScalar(m[2]!, lineNo);
    }
    return out;
  }
  if (/^-?\d+$/.test(t)) return parseInt(t, 10);
  if (/^-?\d*\.\d+$/.test(t)) return parseFloat(t);
  if (/^\[.*\]$/.test(t)) {
    // inline list
    const inner = t.slice(1, -1).trim();
    if (inner === '') return [];
    return splitInline(inner).map((part) => parseScalar(part, lineNo));
  }
  if (t.includes(': ') && !t.startsWith('"') && !t.startsWith("'")) {
    throw new YamlSyntaxError(`unexpected mapping value '${t}' where scalar expected`, lineNo);
  }
  return t;
}

/** Split inline list on commas respecting quotes. */
function splitInline(text: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (const ch of text) {
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble && (ch === '[' || ch === '{')) depth++;
    else if (!inSingle && !inDouble && (ch === ']' || ch === '}')) depth--;
    if (ch === ',' && !inSingle && !inDouble && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) parts.push(cur.trim());
  return parts;
}

/** Recursive descent over tokenized lines. */
function parseBlock(lines: Line[], start: number, indent: number): { value: unknown; next: number } {
  if (start >= lines.length || lines[start]!.indent < indent) return { value: null, next: start };
  if (lines[start]!.text.startsWith('- ') || lines[start]!.text === '-') {
    // sequence at this indent
    const items: unknown[] = [];
    let i = start;
    while (i < lines.length && lines[i]!.indent === indent && (lines[i]!.text.startsWith('- ') || lines[i]!.text === '-')) {
      const line = lines[i]!;
      const rest = line.text === '-' ? '' : line.text.slice(2).trim();
      if (rest === '') {
        // nested block item
        const nested = parseBlock(lines, i + 1, indent + 1);
        items.push(nested.value);
        i = nested.next;
      } else if (rest.includes(': ') && !/^["']/.test(rest)) {
        // map starting inline in a list item: synthesize a deeper indent
        const synthetic: Line[] = [{ indent: indent + 2, text: rest, number: line.number }];
        let j = i + 1;
        while (j < lines.length && lines[j]!.indent > indent) {
          synthetic.push({ indent: lines[j]!.indent, text: lines[j]!.text, number: lines[j]!.number });
          j++;
        }
        const parsed = parseBlock(synthetic, 0, indent + 2);
        items.push(parsed.value);
        i = j;
      } else {
        items.push(parseScalar(rest, line.number));
        i++;
      }
    }
    return { value: items, next: i };
  }
  // mapping
  const obj: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length && lines[i]!.indent === indent) {
    const line = lines[i]!;
    const m = line.text.match(/^([^:]+):\s*(.*)$/);
    if (!m) throw new YamlSyntaxError(`expected 'key: value' got '${line.text}'`, line.number);
    const key = m[1]!.trim().replace(/^["']|["']$/g, '');
    const rest = m[2]!.trim();
    if (rest === '') {
      // nested block or empty
      if (i + 1 < lines.length && lines[i + 1]!.indent > indent) {
        const nested = parseBlock(lines, i + 1, lines[i + 1]!.indent);
        obj[key] = nested.value;
        i = nested.next;
      } else {
        obj[key] = null;
        i++;
      }
    } else {
      obj[key] = parseScalar(rest, line.number);
      i++;
    }
  }
  return { value: obj, next: i };
}

/** Parse a YAML-subset document into a JSON-compatible value. */
export function parseYaml(input: string): unknown {
  const lines = tokenize(input);
  if (lines.length === 0) return null;
  const baseIndent = lines[0]!.indent;
  const result = parseBlock(lines, 0, baseIndent);
  if (result.next < lines.length) {
    throw new YamlSyntaxError(`dangling content at line ${lines[result.next]!.number}`, lines[result.next]!.number);
  }
  return result.value;
}

/** Parse YAML or JSON (detected by first non-ws char). */
export function parsePolicyDocument(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return JSON.parse(trimmed) as unknown;
  return parseYaml(text);
}
