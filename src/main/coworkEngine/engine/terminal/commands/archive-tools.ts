// ============================================================================
// ARCHIVE TOOLS — tar / zip / unzip over the workspace VFS
// ----------------------------------------------------------------------------
// Real binary format writers/parsers (ustar tar, stored-method zip) operating
// exclusively on VFS nodes. Every mutating operation is registered in
// MUTATING_COMMANDS so the executor snapshots before writing.
// ============================================================================

import { createHash } from 'node:crypto';
import type { CommandContext, CommandSpec } from '../types';
import { resolvePath } from '../paths';
import { decodeUtf8 } from '../text';

// ---------------------------------------------------------------------------
// Shared subtree walking
// ---------------------------------------------------------------------------

interface CollectedFile {
  path: string;
  bytes: Uint8Array;
}

async function collectSubtree(ctx: CommandContext, given: string): Promise<{ files: CollectedFile[]; dirs: string[]; error?: string }> {
  const abs = resolvePath(ctx.cwd.value, given);
  const dirs: string[] = [];
  const files: CollectedFile[] = [];

  const stat = await ctx.vfs.statNode(abs);
  if (!stat.ok) {
    return { files, dirs, error: `cannot stat '${given}': No such file or directory` };
  }
  if (!stat.value.isDirectory) {
    const read = await ctx.vfs.readNodeBytes(abs);
    if (!read.ok) return { files, dirs, error: `cannot read '${given}': ${read.error.message}` };
    files.push({ path: abs, bytes: read.value.bytes });
    return { files, dirs };
  }
  dirs.push(abs);
  const walk = await ctx.vfs.listDirectory(abs, { recursive: true });
  if (!walk.ok) return { files, dirs, error: `cannot walk '${given}': ${walk.error.message}` };
  for (const node of walk.value.nodes) {
    if (node.isDirectory) dirs.push(node.path);
    else {
      const read = await ctx.vfs.readNodeBytes(node.path);
      if (read.ok) files.push({ path: node.path, bytes: read.value.bytes });
    }
  }
  return { files, dirs };
}

// ---------------------------------------------------------------------------
// ustar tar writing
// ---------------------------------------------------------------------------

const TAR_BLOCK = 512;

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, '0') + '\0';
}

function tarHeader(name: string, size: number, typeflag: '0' | '5', mode: string): Uint8Array {
  const header = new Uint8Array(TAR_BLOCK);
  const encoder = new TextEncoder();
  // name[100]
  const nameBytes = encoder.encode(name.length > 99 ? name.slice(0, 99) : name);
  header.set(nameBytes, 0);
  header.set(encoder.encode(mode), 100); // mode[8]
  header.set(encoder.encode('0000000\0'), 108); // uid
  header.set(encoder.encode('0000000\0'), 116); // gid
  header.set(encoder.encode(octal(size, 12)), 124); // size[12]
  header.set(encoder.encode(octal(Math.floor(Date.now() / 1000), 12)), 136); // mtime[12]
  header.fill(32, 148, 156); // chksum placeholder (spaces)
  header.set(encoder.encode(typeflag), 156); // typeflag
  header.set(encoder.encode('ustar\0'), 257); // magic
  header.set(encoder.encode('00'), 263); // version
  header.set(encoder.encode('operator'), 265); // uname[32]
  header.set(encoder.encode('operator'), 297); // gname[32]
  // checksum: sum of all bytes with chksum field as spaces, then written octal
  let sum = 0;
  for (const byte of header) sum += byte;
  const chk = octal(sum, 8);
  header.set(encoder.encode(chk), 148);
  return header;
}

function padToBlock(bytes: Uint8Array): Uint8Array {
  const rem = bytes.length % TAR_BLOCK;
  if (rem === 0) return new Uint8Array(0);
  return new Uint8Array(TAR_BLOCK - rem);
}

// ---------------------------------------------------------------------------
// tar command
// ---------------------------------------------------------------------------

export const tarSpec: CommandSpec = {
  name: 'tar',
  summary: 'Create, list, or extract ustar archives over the VFS',
  usage: 'tar -c|-t|-x -f ARCHIVE [PATH...]',
  async execute(ctx) {
    const wantCreate = ctx.args.includes('-c') || ctx.args.includes('--create');
    const wantList = ctx.args.includes('-t') || ctx.args.includes('--list');
    const wantExtract = ctx.args.includes('-x') || ctx.args.includes('--extract');
    const modes = [wantCreate, wantList, wantExtract].filter(Boolean).length;
    if (modes !== 1) {
      ctx.stderr('tar: you must specify exactly one of -c, -t, -x');
      return 2;
    }
    if (ctx.args.includes('-z') || ctx.args.includes('--gzip')) {
      ctx.stderr('tar: -z (gzip compression) is not supported in the VFS sandbox; use plain ustar archives');
      return 1;
    }
    const fIndex = ctx.args.indexOf('-f');
    if (fIndex === -1 || fIndex + 1 >= ctx.args.length) {
      ctx.stderr('tar: option requires an argument -- -f ARCHIVE');
      return 2;
    }
    const archivePath = resolvePath(ctx.cwd.value, ctx.args[fIndex + 1]);
    const targets = ctx.args.slice(fIndex + 2).filter((a) => !a.startsWith('-'));

    if (wantCreate) {
      if (targets.length === 0) {
        ctx.stderr('tar: cowardly refusing to create an empty archive');
        return 2;
      }
      const chunks: Uint8Array[] = [];
      const collect = async (given: string): Promise<boolean> => {
        const walked = await collectSubtree(ctx, given);
        if (walked.error) {
          ctx.stderr(`tar: ${walked.error}`);
          return false;
        }
        for (const dir of walked.dirs) {
          chunks.push(tarHeader(dir.slice(1), 0, '5', '0000755\0'));
        }
        for (const file of walked.files) {
          chunks.push(tarHeader(file.path.slice(1), file.bytes.length, '0', '0000644\0'));
          chunks.push(file.bytes);
          chunks.push(padToBlock(file.bytes));
        }
        return true;
      };
      let ok = true;
      for (const target of targets) {
        if (!(await collect(target))) ok = false;
      }
      chunks.push(new Uint8Array(TAR_BLOCK * 2)); // two zero blocks terminate
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      const written = await ctx.vfs.writeFile({ path: archivePath, base64: Buffer.from(out).toString('base64') });
      if (!written.ok) {
        ctx.stderr(`tar: cannot create archive: ${written.error.message}`);
        return 1;
      }
      ctx.stdout(`tar: wrote ${total} bytes to ${archivePath}`);
      return ok ? 0 : 1;
    }

    const read = await ctx.vfs.readNodeBytes(archivePath);
    if (!read.ok) {
      ctx.stderr(`tar: ${archivePath}: cannot open archive`);
      return 1;
    }
    const bytes = read.value.bytes;

    if (wantList) {
      let offset = 0;
      let count = 0;
      while (offset + TAR_BLOCK <= bytes.length) {
        const block = bytes.subarray(offset, offset + TAR_BLOCK);
        if (block.every((b) => b === 0)) break;
        const name = decodeUtf8(block.subarray(0, 100)).replace(/\0.*$/, '');
        const sizeField = decodeUtf8(block.subarray(124, 136)).replace(/\0.*$/, '').trim();
        const size = parseInt(sizeField || '0', 8) || 0;
        const typeflag = String.fromCharCode(block[156] ?? 48);
        ctx.stdout(`${typeflag === '5' ? 'd' : '-'} ${String(size).padStart(9)}  /${name}`);
        count += 1;
        offset += TAR_BLOCK + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
      }
      ctx.stdout(`tar: ${count} entries`);
      return 0;
    }

    // Extract
    let offset = 0;
    let extracted = 0;
    while (offset + TAR_BLOCK <= bytes.length) {
      const block = bytes.subarray(offset, offset + TAR_BLOCK);
      if (block.every((b) => b === 0)) break;
      const name = decodeUtf8(block.subarray(0, 100)).replace(/\0.*$/, '');
      const sizeField = decodeUtf8(block.subarray(124, 136)).replace(/\0.*$/, '').trim();
      const size = parseInt(sizeField || '0', 8) || 0;
      const typeflag = String.fromCharCode(block[156] ?? 48);
      const target = resolvePath(ctx.cwd.value, `/${name}`);
      if (typeflag === '5') {
        const made = await ctx.vfs.createDirectory(target);
        if (!made.ok) ctx.stderr(`tar: cannot mkdir ${target}: ${made.error.message}`);
      } else {
        const data = bytes.subarray(offset + TAR_BLOCK, offset + TAR_BLOCK + size);
        const wrote = await ctx.vfs.writeFile({ path: target, base64: Buffer.from(data).toString('base64') });
        if (wrote.ok) extracted += 1;
        else ctx.stderr(`tar: cannot write ${target}: ${wrote.error.message}`);
      }
      offset += TAR_BLOCK + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    }
    ctx.stdout(`tar: extracted ${extracted} file(s)`);
    return 0;
  },
};

// ---------------------------------------------------------------------------
// ZIP (stored method) writing + central directory parsing
// ---------------------------------------------------------------------------

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
}

function u32(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

interface ZipEntryRecord {
  name: string;
  bytes: Uint8Array;
  crc: number;
  offset: number;
}

function buildZip(entries: ZipEntryRecord[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  let offset = 0;
  const centralParts: Uint8Array[] = [];

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const local = concatBytes([
      u32(0x04034b50),
      u16(20), // version needed
      u16(0), // flags
      u16(0), // method: stored
      u16(0), u16(0), // time/date
      u32(entry.crc),
      u32(entry.bytes.length),
      u32(entry.bytes.length),
      u16(nameBytes.length),
      u16(0), // extra len
      nameBytes,
      entry.bytes,
    ]);
    localParts.push(local);
    const central = concatBytes([
      u32(0x02014b50),
      u16(20), u16(20), // versions
      u16(0), u16(0), u16(0), u16(0),
      u32(entry.crc),
      u32(entry.bytes.length),
      u32(entry.bytes.length),
      u16(nameBytes.length),
      u16(0), u16(0), u16(0), u16(0), u16(0),
      u32(0), // external attrs
      u32(offset),
      nameBytes,
    ]);
    centralParts.push(central);
    offset += local.length;
  }

  const centralBytes = concatBytes(centralParts);
  const end = concatBytes([
    u32(0x06054b50),
    u16(0), u16(0),
    u16(entries.length), u16(entries.length),
    u32(centralBytes.length),
    u32(offset),
    u16(0),
  ]);
  return concatBytes([...localParts, centralBytes, end]);
}

interface ParsedZipEntry {
  name: string;
  size: number;
  offset: number;
  isDirectory: boolean;
}

function parseZipDirectory(bytes: Uint8Array): ParsedZipEntry[] | null {
  // Locate EOCD by scanning backward for the signature.
  let eocd = -1;
  const minPos = Math.max(0, bytes.length - 66_000);
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const dv = (o: number) => bytes[o] | (bytes[o + 1] << 8);
  const dv32 = (o: number) => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
  const entryCount = dv(eocd + 10);
  let ptr = dv32(eocd + 16);
  const out: ParsedZipEntry[] = [];
  for (let i = 0; i < entryCount; i += 1) {
    if (ptr + 46 > bytes.length) return null;
    if (dv32(ptr) !== 0x02014b50) return null;
    const size = dv32(ptr + 24);
    const nameLen = dv(ptr + 28);
    const extraLen = dv(ptr + 30);
    const commentLen = dv(ptr + 32);
    const localOffset = dv32(ptr + 42);
    const name = decodeUtf8(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    out.push({ name, size, offset: localOffset, isDirectory: name.endsWith('/') || size === 0 && name.endsWith('/') });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function readZipEntryBytes(bytes: Uint8Array, entry: ParsedZipEntry): Uint8Array | null {
  const o = entry.offset;
  if (o + 30 > bytes.length) return null;
  const nameLen = bytes[o + 26] | (bytes[o + 27] << 8);
  const extraLen = bytes[o + 28] | (bytes[o + 29] << 8);
  const dataStart = o + 30 + nameLen + extraLen;
  if (dataStart + entry.size > bytes.length) return null;
  return bytes.subarray(dataStart, dataStart + entry.size);
}

// ---------------------------------------------------------------------------
// zip / unzip commands
// ---------------------------------------------------------------------------

export const zipSpec: CommandSpec = {
  name: 'zip',
  summary: 'Create a stored-method ZIP archive from VFS paths',
  usage: 'zip ARCHIVE.zip PATH... | zip -l ARCHIVE.zip',
  async execute(ctx) {
    if (ctx.args.includes('-l')) {
      const archivePath = resolvePath(ctx.cwd.value, ctx.args[ctx.args.indexOf('-l') + 1] ?? '');
      const read = await ctx.vfs.readNodeBytes(archivePath);
      if (!read.ok) {
        ctx.stderr(`zip: ${archivePath}: cannot open archive`);
        return 1;
      }
      const entries = parseZipDirectory(read.value.bytes);
      if (entries === null) {
        ctx.stderr('zip: cannot parse central directory (not a ZIP archive)');
        return 1;
      }
      for (const entry of entries) {
        ctx.stdout(`${String(entry.size).padStart(9)}  ${entry.isDirectory ? 'd' : '-'}  ${entry.name}`);
      }
      ctx.stdout(`zip: ${entries.length} entries`);
      return 0;
    }
    const positional = ctx.args.filter((a) => !a.startsWith('-'));
    if (positional.length < 2) {
      ctx.stderr('zip: usage: zip ARCHIVE.zip PATH...');
      return 2;
    }
    const archivePath = resolvePath(ctx.cwd.value, positional[0]);
    const records: ZipEntryRecord[] = [];
    let offset = 0;
    const encoder = new TextEncoder();
    for (const given of positional.slice(1)) {
      const walked = await collectSubtree(ctx, given);
      if (walked.error) {
        ctx.stderr(`zip: ${walked.error}`);
        continue;
      }
      for (const file of walked.files) {
        const name = file.path.slice(1);
        const record: ZipEntryRecord = { name, bytes: file.bytes, crc: crc32(file.bytes), offset };
        records.push(record);
        // local header 30 + name + data
        offset += 30 + encoder.encode(name).length + file.bytes.length;
      }
    }
    if (records.length === 0) {
      ctx.stderr('zip: nothing to archive');
      return 1;
    }
    const zipBytes = buildZip(records);
    const written = await ctx.vfs.writeFile({ path: archivePath, base64: Buffer.from(zipBytes).toString('base64') });
    if (!written.ok) {
      ctx.stderr(`zip: cannot write archive: ${written.error.message}`);
      return 1;
    }
    ctx.stdout(`zip: wrote ${records.length} entries (${zipBytes.length} bytes) to ${archivePath}`);
    return 0;
  },
};

export const unzipSpec: CommandSpec = {
  name: 'unzip',
  summary: 'Extract a ZIP archive into the current directory tree',
  usage: 'unzip ARCHIVE.zip',
  async execute(ctx) {
    const positional = ctx.args.filter((a) => !a.startsWith('-'));
    if (positional.length !== 1) {
      ctx.stderr('unzip: usage: unzip ARCHIVE.zip');
      return 2;
    }
    const archivePath = resolvePath(ctx.cwd.value, positional[0]);
    const read = await ctx.vfs.readNodeBytes(archivePath);
    if (!read.ok) {
      ctx.stderr(`unzip: ${archivePath}: cannot open archive`);
      return 1;
    }
    const entries = parseZipDirectory(read.value.bytes);
    if (entries === null) {
      ctx.stderr('unzip: cannot parse central directory (not a ZIP archive)');
      return 1;
    }
    let extracted = 0;
    for (const entry of entries) {
      if (entry.name.endsWith('/')) continue;
      const target = resolvePath(ctx.cwd.value, `/${entry.name}`);
      const data = readZipEntryBytes(read.value.bytes, entry);
      if (data === null) {
        ctx.stderr(`unzip: bad entry ${entry.name}`);
        continue;
      }
      const wrote = await ctx.vfs.writeFile({ path: target, base64: Buffer.from(data).toString('base64') });
      if (wrote.ok) extracted += 1;
      else ctx.stderr(`unzip: cannot write ${target}: ${wrote.error.message}`);
    }
    ctx.stdout(`unzip: extracted ${extracted} file(s)`);
    return 0;
  },
};

// ---------------------------------------------------------------------------
// Integrity helper used by both commands for -v verbose listing
// ---------------------------------------------------------------------------

export function archiveSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
