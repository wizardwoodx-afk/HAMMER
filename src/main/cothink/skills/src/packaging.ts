/**
 * Skill packaging: build and validate distributable skill packages as
 * Co-THINK capsule-format ZIPs (reusing the hardened reader), plus plain
 * directory export. Packaging never bundles anything outside the skill's
 * own directory.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  CapsuleLimits,
  contentHashOfUtf8,
  nowIso,
  type SkillDescriptor,
} from "@co-think/contracts";
import { buildZip, readZip, ZipFormatError } from "./zip-container.js";
import type { SkillPackage } from "@co-think/contracts";

export const SKILL_PACKAGE_FORMAT = "co-think-skill/1";

export interface SkillPackageManifest {
  readonly format: string;
  readonly name: string;
  readonly version: string | null;
  readonly description: string;
  readonly allowedTools: readonly string[];
  readonly entryCount: number;
  readonly totalBytes: number;
  readonly skillMdHash: string;
  readonly createdAt: string;
}

export interface PackagedSkill {
  readonly manifest: SkillPackageManifest;
  readonly bytes: Uint8Array;
}

export class SkillPackagingError extends Error {
  constructor(message: string, readonly userSafeMessage: string) {
    super(message);
    this.name = "SkillPackagingError";
  }
}

/**
 * Package a skill directory into a zip archive containing SKILL.md at the
 * root plus its assets. Names are validated; traversal is rejected by the
 * zip guards.
 */
export function packageSkill(skillDir: string, descriptor: SkillDescriptor): PackagedSkill {
  const skillMdPath = nodePath.join(skillDir, "SKILL.md");
  if (!nodeFs.existsSync(skillMdPath)) {
    throw new SkillPackagingError(`SKILL.md missing in ${descriptor.dirName}`, "That skill folder has no SKILL.md.");
  }
  const raw = nodeFs.readFileSync(skillMdPath, "utf8");
  if (contentHashOfUtf8(raw) !== descriptor.contentHash) {
    throw new SkillPackagingError("SKILL.md changed since discovery", "The skill changed while packaging. Reload it and try again.");
  }

  const entries: { name: string; data: Uint8Array }[] = [{ name: "SKILL.md", data: new TextEncoder().encode(raw) }];
  let totalBytes = raw.length;

  const walk = (dir: string, prefix: string): void => {
    let dirents: nodeFs.Dirent[];
    try {
      dirents = nodeFs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (dirent.name === "SKILL.md" && prefix.length === 0) {
        continue;
      }
      const rel = prefix.length === 0 ? dirent.name : `${prefix}/${dirent.name}`;
      const full = nodePath.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!dirent.isFile()) {
        continue;
      }
      const data = new Uint8Array(nodeFs.readFileSync(full));
      if (totalBytes + data.length > CapsuleLimits.maxUncompressedBytes) {
        throw new SkillPackagingError(`skill exceeds ${CapsuleLimits.maxUncompressedBytes} bytes`, "That skill is too large to package.");
      }
      totalBytes += data.length;
      entries.push({ name: rel, data });
    }
  };
  walk(skillDir, "");

  const zip = buildZip(entries, new Date());
  const manifest: SkillPackageManifest = {
    format: SKILL_PACKAGE_FORMAT,
    name: descriptor.name,
    version: descriptor.version,
    description: descriptor.description,
    allowedTools: [...descriptor.allowedTools],
    entryCount: zip.entryCount,
    totalBytes: zip.totalUncompressed,
    skillMdHash: descriptor.contentHash,
    createdAt: nowIso(),
  };
  return { manifest, bytes: zip.bytes };
}

export interface UnpackedSkill {
  readonly dirName: string;
  readonly skillMd: string;
  readonly files: readonly { readonly name: string; readonly data: Uint8Array }[];
  readonly manifestEcho: SkillPackageManifest | null;
}

/**
 * Unpack a packaged skill for INSTALL REVIEW. Extraction writes nothing to
 * disk — the installer decides, after user review, where files land.
 */
export function unpackSkill(bytes: Uint8Array): UnpackedSkill {
  let entries;
  try {
    entries = readZip(bytes);
  } catch (error) {
    if (error instanceof ZipFormatError) {
      throw new SkillPackagingError(`archive rejected: ${error.message}`, error.userSafeMessage);
    }
    throw error;
  }
  const skillMdEntry = entries.find((entry) => entry.name === "SKILL.md");
  if (skillMdEntry === undefined) {
    throw new SkillPackagingError("SKILL.md missing from archive", "That package has no SKILL.md; refusing to install.");
  }
  if (!skillMdEntry.crcOk) {
    throw new SkillPackagingError("SKILL.md checksum mismatch", "That package is corrupted (checksum mismatch).");
  }
  const nameMatch = /^([a-z0-9][a-z0-9-]{0,63})$/u.exec(entries[0]?.name.split("/")[0] ?? "");
  const dirName = nameMatch !== null ? nameMatch[1]! : `imported-${Date.now().toString(36)}`;
  return {
    dirName,
    skillMd: new TextDecoder().decode(skillMdEntry.data),
    files: entries
      .filter((entry) => entry.name !== "SKILL.md" && entry.crcOk)
      .map((entry) => ({ name: entry.name, data: entry.data })),
    manifestEcho: null,
  };
}

/** Write an unpacked skill into a parent directory after user approval. */
export function installUnpacked(unpacked: UnpackedSkill, parentDir: string): string {
  const target = nodePath.join(parentDir, unpacked.dirName);
  nodeFs.mkdirSync(target, { recursive: true });
  nodeFs.writeFileSync(nodePath.join(target, "SKILL.md"), unpacked.skillMd, "utf8");
  for (const file of unpacked.files) {
    const filePath = nodePath.join(target, file.name);
    const parent = nodePath.dirname(filePath);
    nodeFs.mkdirSync(parent, { recursive: true });
    nodeFs.writeFileSync(filePath, file.data);
  }
  return target;
}

export function skillPackageFrom(pkg: SkillPackage): SkillDescriptor {
  return pkg.descriptor;
}
