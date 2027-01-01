/**
 * Minimal ZIP container (method 0 "store" only) with CRC-32, local file
 * headers, central directory, and end-of-central-directory records, plus a
 * hardened reader used by task capsules (CW-017).
 *
 * Reader guards: entry-name traversal (no `..`, no absolute, no NUL, no
 * drive letters), entry count cap, total uncompressed size cap, per-entry
 * size cap, compression-ratio sanity, duplicate-name rejection, and method
 * restriction (only 0). Anything else is rejected, not attempted.
 */

import { CoWorkError } from "@co-think/contracts";
import { CapsuleLimits } from "@co-think/contracts";

export class ZipFormatError extends CoWorkError {
  constructor(code: "capsule/invalid-manifest" | "capsule/path-escape" | "capsule/too-large" | "capsule/too-many-entries" | "capsule/checksum-mismatch", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "ZipFormatError";
  }
}

/* ------------------------------------------------------------------ *
 * CRC-32 (IEEE 802.3), table-driven
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------ *
 * Writer
 * ------------------------------------------------------------------ */

export interface ZipEntryInput {
  readonly name: string;
  readonly data: Uint8Array;
}

export interface ZipBuildResult {
  readonly bytes: Uint8Array;
  readonly entryCount: number;
  readonly totalUncompressed: number;
}

function dosDateTime(at: Date): { date: number; time: number } {
  const date = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2);
  return { date, time };
}

function validateEntryName(name: string): void {
  if (name.length === 0 || name.length > CapsuleLimits.maxPathLength) {
    throw new ZipFormatError("capsule/path-escape", `bad entry name length: ${name.length}`, "The capsule contains an invalid path.");
  }
  if (name.includes("\u0000")) {
    throw new ZipFormatError("capsule/path-escape", "NUL in entry name", "The capsule contains an invalid path.");
  }
  if (name.startsWith("/") || /^[A-Za-z]:/u.test(name) || name.includes("..") || name.includes("\\")) {
    throw new ZipFormatError("capsule/path-escape", `entry escapes container: ${JSON.stringify(name.slice(0, 60))}`, "The capsule contains a path outside its own folder.");
  }
}

export function buildZip(entries: readonly ZipEntryInput[], at: Date): ZipBuildResult {
  if (entries.length > CapsuleLimits.maxEntries) {
    throw new ZipFormatError("capsule/too-many-entries", `too many entries: ${entries.length}`, "The capsule exceeds the entry limit.");
  }
  let totalUncompressed = 0;
  const seen = new Set<string>();
  for (const entry of entries) {
    validateEntryName(entry.name);
    if (seen.has(entry.name)) {
      throw new ZipFormatError("capsule/invalid-manifest", `duplicate entry name: ${entry.name.slice(0, 60)}`, "The capsule contains duplicate entries.");
    }
    seen.add(entry.name);
    totalUncompressed += entry.data.length;
  }
  if (totalUncompressed > CapsuleLimits.maxUncompressedBytes) {
    throw new ZipFormatError("capsule/too-large", `total ${totalUncompressed} bytes`, "The capsule exceeds the size limit.");
  }

  const { date, time } = dosDateTime(at);
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const localDv = new DataView(local.buffer);
    localDv.setUint32(0, 0x04034b50, true); // local file header signature
    localDv.setUint16(4, 20, true); // version needed
    localDv.setUint16(6, 0x0800, true); // flags: UTF-8 names
    localDv.setUint16(8, 0, true); // method: store
    localDv.setUint16(10, time, true);
    localDv.setUint16(12, date, true);
    localDv.setUint32(14, crc, true);
    localDv.setUint32(18, size, true); // compressed
    localDv.setUint32(22, size, true); // uncompressed
    localDv.setUint16(26, nameBytes.length, true);
    localDv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    localParts.push(local, entry.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralDv = new DataView(central.buffer);
    centralDv.setUint32(0, 0x02014b50, true);
    centralDv.setUint16(4, 20, true);
    centralDv.setUint16(6, 20, true);
    centralDv.setUint16(8, 0x0800, true);
    centralDv.setUint16(10, 0, true);
    centralDv.setUint16(12, time, true);
    centralDv.setUint16(14, date, true);
    centralDv.setUint32(16, crc, true);
    centralDv.setUint32(20, size, true);
    centralDv.setUint32(24, size, true);
    centralDv.setUint16(28, nameBytes.length, true);
    centralDv.setUint16(30, 0, true);
    centralDv.setUint16(32, 0, true);
    centralDv.setUint16(34, 0, true);
    centralDv.setUint16(36, 0, true);
    centralDv.setUint32(38, 0, true);
    centralDv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length + size;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const eocdDv = new DataView(eocd.buffer);
  eocdDv.setUint32(0, 0x06054b50, true);
  eocdDv.setUint16(8, entries.length, true);
  eocdDv.setUint16(10, entries.length, true);
  eocdDv.setUint32(12, centralSize, true);
  eocdDv.setUint32(16, offset, true);

  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return { bytes: out, entryCount: entries.length, totalUncompressed };
}

/* ------------------------------------------------------------------ *
 * Reader (hardened)
 * ------------------------------------------------------------------ */

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly crcOk: boolean;
}

export function readZip(bytes: Uint8Array): readonly ZipEntry[] {
  if (bytes.length < 22) {
    throw new ZipFormatError("capsule/invalid-manifest", "file too small for zip", "That capsule file is not a valid archive.");
  }
  // Locate EOCD from the end (tolerate up to 64KiB comment).
  let eocdOffset = -1;
  const searchStart = Math.max(0, bytes.length - 22 - 65_536);
  for (let i = bytes.length - 22; i >= searchStart; i -= 1) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new ZipFormatError("capsule/invalid-manifest", "EOCD not found", "That capsule file is not a valid archive.");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryCount = dv.getUint16(eocdOffset + 10, true);
  const centralSize = dv.getUint32(eocdOffset + 12, true);
  const centralOffset = dv.getUint32(eocdOffset + 16, true);
  if (entryCount > CapsuleLimits.maxEntries) {
    throw new ZipFormatError("capsule/too-many-entries", `entries ${entryCount}`, "The capsule exceeds the entry limit.");
  }
  if (centralOffset + centralSize > bytes.length) {
    throw new ZipFormatError("capsule/invalid-manifest", "central directory out of bounds", "That capsule file is corrupted.");
  }

  const entries: ZipEntry[] = [];
  const seenNames = new Set<string>();
  let totalUncompressed = 0;
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > bytes.length || dv.getUint32(cursor, true) !== 0x02014b50) {
      throw new ZipFormatError("capsule/invalid-manifest", `bad central entry ${index}`, "That capsule file is corrupted.");
    }
    const flags = dv.getUint16(cursor + 8, true);
    const method = dv.getUint16(cursor + 10, true);
    const crc = dv.getUint32(cursor + 16, true);
    const compressedSize = dv.getUint32(cursor + 20, true);
    const uncompressedSize = dv.getUint32(cursor + 24, true);
    const nameLength = dv.getUint16(cursor + 28, true);
    const extraLength = dv.getUint16(cursor + 30, true);
    const commentLength = dv.getUint16(cursor + 32, true);
    const localHeaderOffset = dv.getUint32(cursor + 42, true);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = new TextDecoder().decode(nameBytes);
    validateEntryName(name);
    if (seenNames.has(name)) {
      throw new ZipFormatError("capsule/invalid-manifest", `duplicate entry: ${JSON.stringify(name.slice(0, 60))}`, "The capsule contains duplicate entries.");
    }
    seenNames.add(name);
    if (method !== 0) {
      throw new ZipFormatError("capsule/invalid-manifest", `unsupported compression method ${method}`, "The capsule uses an unsupported compression method.");
    }
    if (uncompressedSize > CapsuleLimits.maxEntryUncompressedBytes) {
      throw new ZipFormatError("capsule/too-large", `entry too large: ${name.slice(0, 60)}`, "The capsule contains an oversized entry.");
    }
    if (compressedSize !== uncompressedSize && uncompressedSize > 0) {
      const ratio = uncompressedSize / Math.max(1, compressedSize);
      if (ratio > CapsuleLimits.maxCompressionRatio) {
        throw new ZipFormatError("capsule/too-large", `suspicious ratio ${ratio}`, "The capsule compression looks unsafe.");
      }
    }
    // Local header sanity: fixed 30-byte prefix then name (+extra).
    if (localHeaderOffset + 30 > bytes.length || dv.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new ZipFormatError("capsule/invalid-manifest", `bad local header for ${JSON.stringify(name.slice(0, 60))}`, "That capsule file is corrupted.");
    }
    const localNameLength = dv.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = dv.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) {
      throw new ZipFormatError("capsule/invalid-manifest", `entry data out of bounds: ${JSON.stringify(name.slice(0, 60))}`, "That capsule file is corrupted.");
    }
    const data = bytes.subarray(dataStart, dataEnd);
    const actualCrc = crc32(data);
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > CapsuleLimits.maxUncompressedBytes) {
      throw new ZipFormatError("capsule/too-large", "total uncompressed exceeds cap", "The capsule exceeds the size limit.");
    }
    entries.push({ name, data, crcOk: actualCrc === crc });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
