// Canonical JSON serialization and value guards used at every trust boundary
// of the plugin contract. Canonical bytes keep bundle digests stable when a
// manifest is reformatted or its keys are reordered.

import { isOpRef } from './types';
import type { JsonObject, JsonValue } from './types';

export function canonicalJson(value: JsonValue): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as JsonObject).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const item = (value as JsonObject)[key];
    if (item === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
  }
  return `{${parts.join(',')}}`;
}

export function jsonByteLength(value: JsonValue): number {
  const text = canonicalJson(value);
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

export function cloneJson<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function mapRefs(value: JsonValue, resolveRef: (ref: string) => JsonValue): JsonValue {
  if (isOpRef(value)) return resolveRef(value.ref);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out: JsonValue[] = [];
    for (const item of value) {
      if (item === undefined) continue;
      out.push(mapRefs(item, resolveRef));
    }
    return out;
  }
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value as JsonObject)) {
    if (item === undefined) continue;
    out[key] = mapRefs(item, resolveRef);
  }
  return out;
}

export function collectRefs(value: JsonValue, into: Set<string>): Set<string> {
  const walk = (item: JsonValue): void => {
    if (isOpRef(item)) { into.add(item.ref); return; }
    if (item === null || typeof item !== 'object') return;
    if (Array.isArray(item)) { for (const child of item) walk(child); return; }
    for (const child of Object.values(item as JsonObject)) {
      if (child !== undefined) walk(child);
    }
  };
  walk(value);
  return into;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
}

export function isJsonArray(value: unknown): value is JsonValue[] {
  return Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function getPath(value: JsonValue, path: string): JsonValue | undefined {
  if (path.length === 0) return value;
  let cursor: JsonValue | undefined = value;
  for (const segment of path.split('.')) {
    if (cursor === undefined || cursor === null || typeof cursor !== 'object') return undefined;
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(segment)) return undefined;
      cursor = cursor[Number(segment)];
      continue;
    }
    cursor = (cursor as JsonObject)[segment];
  }
  return cursor;
}

export function topicMatches(pattern: string, topic: string): boolean {
  if (pattern.length === 0 || topic.length === 0) return false;
  const patternSegs = pattern.split('.');
  const topicSegs = topic.split('.');
  for (let i = 0; i < patternSegs.length; i++) {
    const part = patternSegs[i];
    if (part === '#') return true;
    if (i >= topicSegs.length) return false;
    if (part === '*') {
      if (topicSegs[i].length === 0) return false;
      continue;
    }
    if (part !== topicSegs[i]) return false;
  }
  return patternSegs.length === topicSegs.length;
}

export function prefixMatches(prefixes: readonly string[], candidate: string): boolean {
  for (const prefix of prefixes) {
    if (prefix.length > 0 && candidate.startsWith(prefix)) return true;
  }
  return false;
}
