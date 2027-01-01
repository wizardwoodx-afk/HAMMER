/**
 * Deterministic canonical JSON and payload hashing.
 *
 * Two structurally equal values with different key insertion order must hash
 * identically, so payloads are serialized through a strict canonical form
 * instead of JSON.stringify: object keys are sorted by UTF-16 code unit,
 * arrays keep their order, strings follow RFC 8259 with well-formed surrogate
 * escaping, -0 collapses to 0, and non-finite numbers collapse to null.
 *
 * Depends only on node:crypto.
 */

import { createHash, randomUUID } from 'node:crypto';

/** Maximum nesting depth accepted by the serializer. */
const MAX_CANONICAL_DEPTH = 128;

/** Hash of the chain genesis marker. */
export const GENESIS_HASH = sha256Hex('hash-chain:genesis:v1');

const NAMED_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  '\\': '\\\\',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
};

function hex4(code: number): string {
  return code.toString(16).padStart(4, '0');
}

/** Escape a string per RFC 8259, escaping unpaired surrogates. */
function canonicalString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const ch = value[i];
    const named = NAMED_ESCAPES[ch];
    if (named !== undefined) {
      out += named;
      continue;
    }
    if (code < 0x20) {
      out += `\\u${hex4(code)}`;
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += ch + value[i + 1];
        i++;
      } else {
        out += `\\u${hex4(code)}`;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      out += `\\u${hex4(code)}`;
      continue;
    }
    out += ch;
  }
  return out + '"';
}

/** Shortest round-trip numeric literal; -0 -> 0, non-finite -> null. */
function canonicalNumber(value: number): string {
  if (Number.isNaN(value) || !Number.isFinite(value)) return 'null';
  if (value === 0) return '0';
  return String(value);
}

function writeCanonical(value: unknown, depth: number): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error(`canonicalize: nesting deeper than ${MAX_CANONICAL_DEPTH} levels is rejected`);
  }
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return canonicalNumber(value);
    case 'bigint':
      return canonicalString(String(value));
    case 'string':
      return canonicalString(value);
    case 'undefined':
    case 'symbol':
    case 'function':
      return 'null';
    case 'object': {
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (const item of value) {
          const type = typeof item;
          parts.push(
            type === 'undefined' || type === 'symbol' || type === 'function'
              ? 'null'
              : writeCanonical(item, depth + 1),
          );
        }
        return `[${parts.join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((key) => {
          const type = typeof record[key];
          return type !== 'undefined' && type !== 'symbol' && type !== 'function';
        })
        .sort();
      const parts: string[] = [];
      for (const key of keys) {
        parts.push(`${canonicalString(key)}:${writeCanonical(record[key], depth + 1)}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      return 'null';
  }
}

/** Serialize a JSON-compatible value into its deterministic canonical form. */
export function canonicalize(value: unknown): string {
  return writeCanonical(value, 0);
}

/** JSON.stringify with a total-function guarantee for unserializable values. */
export function jsonStringifySafe(value: unknown, fallback: string): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? fallback : text;
  } catch {
    return fallback;
  }
}

/** SHA-256 over a UTF-8 string or byte array, hex-encoded. */
export function sha256Hex(input: string | Uint8Array): string {
  const hash = createHash('sha256');
  if (typeof input === 'string') {
    hash.update(input, 'utf8');
  } else {
    hash.update(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
  }
  return hash.digest('hex');
}

/** First 8 hex characters of the SHA-256 digest. */
export function sha256_8(input: string | Uint8Array): string {
  return sha256Hex(input).slice(0, 8);
}

/** Canonical hash of a tool payload bound to a workspace. */
export function canonicalToolHash(toolName: string, args: unknown, workspaceId: string): string {
  return sha256Hex(canonicalize({ args, tool: toolName, workspaceId }));
}

/** Cryptographically random event identifier (uuid v4). */
export function newEventId(): string {
  return randomUUID();
}
