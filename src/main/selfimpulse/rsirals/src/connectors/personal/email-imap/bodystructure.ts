/**
 * IMAP4rev1 BODYSTRUCTURE engine (RFC 3501 §7.4.2): converts the s-expression
 * atom tree produced by imap-parser.ts into a typed MIME part tree with IMAP
 * part numbers ("1", "1.2", "2.1"), extension-data extraction (MD5,
 * disposition + filename param, language) and part-location helpers used by
 * FETCH BODY[<part>] requests (find the first text part, list attachments).
 */

import type { ImapAtom } from './imap-parser.js';

/** One typed node of a parsed BODYSTRUCTURE tree. */
export interface BodyStructurePart {
  /** IMAP part number inside the message ("1", "1.2"; "" for the root). */
  partNumber: string;
  /** Full MIME type ("text/plain", "multipart/mixed"). */
  mimeType: string;
  /** Lower-cased main type ("text", "multipart", "application"...). */
  type: string;
  /** Lower-cased subtype ("plain", "mixed"...). */
  subtype: string;
  /** Content-Type parameters (charset, name, boundary...). */
  params: Record<string, string>;
  charset: string | null;
  contentId: string | null;
  description: string | null;
  /** Content-Transfer-Encoding ("BASE64", "QUOTED-PRINTABLE", "7BIT"...). */
  encoding: string | null;
  /** Size in octets of the encoded body. */
  sizeBytes: number;
  /** Line count (text/* and message/* parts). */
  lines: number | null;
  /** Content-Disposition (extension data). */
  disposition: string | null;
  /** Filename from disposition params or Content-Type name. */
  filename: string | null;
  /** Child parts (multipart/* and message/rfc822 envelopes). */
  children: BodyStructurePart[];
}

/**
 * Parse one BODYSTRUCTURE atom list into the typed part tree. `partNumber`
 * assigns IMAP numbering: children of a multipart are 1..n under the parent
 * path; an enveloped message/rfc822 body continues under "<parent>.1" per
 * RFC 3501 (the embedded body is treated as part TEXT).
 */
export function parseBodyStructure(atom: ImapAtom, partNumber = ''): BodyStructurePart | null {
  if (!Array.isArray(atom) || atom.length === 0) return null;
  // Multipart? The list ends with the subtype (+ extension data) after the child lists.
  const isMultipart = isMultipartList(atom);
  if (isMultipart) {
    return parseMultipart(atom, partNumber);
  }
  return parseLeaf(atom, partNumber);
}

/** A multipart list is one whose trailing elements (after the child lists) name a subtype. */
function isMultipartList(atom: readonly ImapAtom[]): boolean {
  if (atom.length === 0) return false;
  // walk from the end: [child, child, ...] "SUBTYPE" (params) [disposition] [language] [location]
  // A subtype string is required at position len - 1 - trailing-ext-count; simplest
  // robust test: find the first element that is a bare string AND every element
  // after it is a string / NIL / list — with at least one leading child list.
  let i = 0;
  let childLists = 0;
  while (i < atom.length && Array.isArray(atom[i])) {
    childLists++;
    i++;
  }
  if (childLists === 0) return false;
  // The element right after the children must be a bare string subtype.
  return typeof atom[i] === 'string';
}

/** Parse a multipart part: children first, then "SUBTYPE" (params) + extensions. */
function parseMultipart(atom: readonly ImapAtom[], partNumber: string): BodyStructurePart {
  let i = 0;
  const children: BodyStructurePart[] = [];
  while (i < atom.length && Array.isArray(atom[i])) {
    const child = parseBodyStructure(atom[i], `${partNumber}${partNumber.length > 0 ? '.' : ''}${children.length + 1}`);
    if (child !== null) children.push(child);
    i++;
  }
  const subtype = String(atom[i] ?? 'mixed').toLowerCase();
  i++;
  const paramsRaw = atom[i];
  const params = paramsRaw !== undefined && Array.isArray(paramsRaw) ? parseParams(paramsRaw) : {};
  i++;
  const { disposition, filename } = parseDispositionAt(atom, i);
  // language / location may follow; nothing further is consumed.
  const part: BodyStructurePart = {
    partNumber,
    mimeType: `multipart/${subtype}`,
    type: 'multipart',
    subtype,
    params,
    charset: params['CHARSET'] ?? null,
    contentId: null,
    description: null,
    encoding: null,
    sizeBytes: children.reduce((n, c) => n + c.sizeBytes, 0),
    lines: null,
    disposition,
    filename,
    children,
  };
  return part;
}

/** Parse a non-multipart part: ("TYPE" "SUBTYPE" (params) cid description encoding size [lines] [ext...]). */
function parseLeaf(atom: readonly ImapAtom[], partNumber: string): BodyStructurePart {
  const type = typeof atom[0] === 'string' ? (atom[0] as string).toLowerCase() : 'text';
  const subtype = typeof atom[1] === 'string' ? (atom[1] as string).toLowerCase() : 'plain';
  const params = atom[2] !== undefined && Array.isArray(atom[2]) ? parseParams(atom[2]) : {};
  const contentId = atomValue(atom[3]);
  const description = atomValue(atom[4]);
  const encoding = (atomValue(atom[5]) ?? '7BIT').toUpperCase();
  const sizeBytes = typeof atom[6] === 'number' ? atom[6] : 0;
  const lines = typeof atom[7] === 'number' ? atom[7] : null;
  // Extension data after the basic fields (body-fld-octets already consumed):
  // md5 at [8], disposition at [9], language [10], location [11] — but servers
  // vary; disposition is located by scanning.
  const { disposition, filename } = parseDispositionAt(atom, 8);
  const nameFromParams = params['NAME'] ?? params['name'] ?? null;
  const part: BodyStructurePart = {
    partNumber,
    mimeType: `${type}/${subtype}`,
    type,
    subtype,
    params,
    charset: params['CHARSET'] ?? null,
    contentId,
    description,
    encoding,
    sizeBytes,
    lines,
    disposition,
    filename: filename ?? nameFromParams,
    children: [],
  };
  // message/rfc822: the enveloped structure carries a nested body at [child] —
  // RFC 3501 body-type-msg = enveloped message with its own children list.
  if (type === 'message' && subtype === 'rfc822') {
    for (let i = 7; i < atom.length; i++) {
      if (Array.isArray(atom[i])) {
        const nested = parseBodyStructure(atom[i], `${partNumber}${partNumber.length > 0 ? '.' : ''}1`);
        if (nested !== null) part.children.push(nested);
      }
    }
  }
  return part;
}

/** Parse a body-fld-param list: ("KEY" "value" "KEY2" "value2") or NIL. */
function parseParams(atom: readonly ImapAtom[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < atom.length; i += 2) {
    const key = atom[i];
    const value = atom[i + 1];
    if (typeof key === 'string' && typeof value === 'string') {
      out[key.toUpperCase()] = value;
    }
  }
  return out;
}

/**
 * Extract the disposition + filename from the extension data starting at
 * `from`. A disposition is the parenthesized `("ATTACHMENT" ("FILENAME" "x"))`
 * entry; NIL / language / location entries are skipped.
 */
function parseDispositionAt(atom: readonly ImapAtom[], from: number): { disposition: string | null; filename: string | null } {
  for (let i = from; i < atom.length; i++) {
    const entry = atom[i];
    if (Array.isArray(entry) && typeof entry[0] === 'string') {
      const kind = (entry[0] as string).toUpperCase();
      if (kind === 'ATTACHMENT' || kind === 'INLINE') {
        const filename = entry.length > 1 && Array.isArray(entry[1]) ? parseParams(entry[1])['FILENAME'] ?? null : null;
        return { disposition: kind.toLowerCase(), filename };
      }
    }
  }
  return { disposition: null, filename: null };
}

/** String value or null for NIL. */
function atomValue(atom: ImapAtom | undefined): string | null {
  if (atom === undefined || atom === null) return null;
  return typeof atom === 'string' ? atom : null;
}

/* ------------------------------------------------------------------ */
/* Part lookup helpers                                                 */
/* ------------------------------------------------------------------ */

/** Depth-first flatten of a part tree. */
export function flattenBodyParts(part: BodyStructurePart): BodyStructurePart[] {
  const out: BodyStructurePart[] = [part];
  for (const child of part.children) {
    out.push(...flattenBodyParts(child));
  }
  return out;
}

/** First displayable text part (text/plain preferred, any text/* fallback). */
export function findFirstTextPart(root: BodyStructurePart): BodyStructurePart | null {
  const flat = flattenBodyParts(root).filter((p) => p.children.length === 0 && !p.mimeType.startsWith('multipart/'));
  const plain = flat.find((p) => p.mimeType === 'text/plain' && p.disposition !== 'attachment');
  if (plain !== undefined) return plain;
  const anyText = flat.find((p) => p.type === 'text' && p.disposition !== 'attachment');
  return anyText ?? null;
}

/** First text/html part (or null). */
export function findHtmlPart(root: BodyStructurePart): BodyStructurePart | null {
  const flat = flattenBodyParts(root).filter((p) => p.children.length === 0);
  const html = flat.find((p) => p.mimeType === 'text/html');
  return html ?? null;
}

/** Attachment-like leaf parts (disposition attachment or named non-text). */
export function attachmentParts(root: BodyStructurePart): BodyStructurePart[] {
  return flattenBodyParts(root).filter(
    (p) =>
      p.children.length === 0 &&
      !p.mimeType.startsWith('multipart/') &&
      (p.disposition === 'attachment' ||
        (p.filename !== null && p.type !== 'text' && p.mimeType !== 'message/rfc822')),
  );
}

/** Find a part by its IMAP part number ("1.2"). */
export function findPartByNumber(root: BodyStructurePart, partNumber: string): BodyStructurePart | null {
  return flattenBodyParts(root).find((p) => p.partNumber === partNumber) ?? null;
}

/** Render the tree as a readable outline (diagnostics + tests). */
export function describeBodyStructure(part: BodyStructurePart, indent = 0): string {
  const pad = '  '.repeat(indent);
  const head = `${pad}${part.partNumber.length > 0 ? `[${part.partNumber}] ` : ''}${part.mimeType}${part.encoding !== null ? ` (${part.encoding.toLowerCase()}, ${part.sizeBytes}B)` : ''}${part.filename !== null ? ` — ${part.filename}` : ''}`;
  const childLines = part.children.map((c) => describeBodyStructure(c, indent + 1));
  return [head, ...childLines].filter((l) => l.length > 0).join('\n');
}
