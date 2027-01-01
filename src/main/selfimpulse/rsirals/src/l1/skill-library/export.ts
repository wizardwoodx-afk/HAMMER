/**
 * Skill library export/import (SAGE portability): serialize skills to
 * skill.md-style bundles (frontmatter + body), import them back with conflict
 * resolution, and snapshot/restore whole libraries for migration between
 * environments (e.g. dev → packaged Electron app).
 */
import { contentDigest, nowIso } from '../utils.js';
import { SkillValidationFailedError } from '../errors.js';
import type { SkillEntry, SkillStatus } from '../schemas/skill.js';
import type { SkillRegistry } from './registry.js';

export interface ExportedSkill {
  /** skill.md bundle: YAML-ish frontmatter + markdown body. */
  document: string;
  id: string;
  name: string;
  version: number;
  status: SkillStatus;
}

export interface LibrarySnapshot {
  format: 'rsirals-skills-v1';
  exportedAt: string;
  skills: Array<Omit<SkillEntry, 'embedding'>>;
}

// ---- export -----------------------------------------------------------------

/** Serialize one skill to a skill.md-style document with frontmatter. */
export function exportSkill(entry: SkillEntry): ExportedSkill {
  const active = entry.versions.find((v) => v.version === entry.version) ?? entry.versions[entry.versions.length - 1];
  const fm = [
    '---',
    `id: ${entry.id}`,
    `name: ${entry.metadata.name}`,
    `version: ${entry.version}`,
    `status: ${entry.status}`,
    `origin: ${entry.metadata.origin}`,
    `taskType: ${entry.metadata.taskType ?? ''}`,
    `tags: ${entry.metadata.tags.join(',')}`,
    `subskills: ${entry.metadata.subskillIds.join(',')}`,
    `retrievals: ${entry.usage.retrievals}`,
    `applications: ${entry.usage.applications}`,
    `successes: ${entry.usage.successes}`,
    `failures: ${entry.usage.failures}`,
    `createdAt: ${entry.createdAt}`,
    `updatedAt: ${entry.updatedAt}`,
    `digest: ${active.digest}`,
    '---',
  ].join('\n');
  const document = `${fm}\n\n${active.body}`;
  return { document, id: entry.id, name: entry.metadata.name, version: entry.version, status: entry.status };
}

/** Snapshot the whole library (embeddings stripped for portability). */
export async function snapshotLibrary(registry: SkillRegistry, signal?: AbortSignal): Promise<LibrarySnapshot> {
  const all = await registry.list(signal);
  return {
    format: 'rsirals-skills-v1',
    exportedAt: nowIso(),
    skills: all.map((e) => {
      const { embedding: _embedding, ...rest } = e;
      return rest;
    }),
  };
}

/** Serialize a snapshot to a portable JSON string. */
export function serializeSnapshot(snapshot: LibrarySnapshot): string {
  return JSON.stringify(snapshot, null, 2);
}

// ---- import -----------------------------------------------------------------

/** Minimal parse of a skill.md bundle back into fields + body. */
export function parseSkillDocument(document: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(document);
  if (!match) throw new SkillValidationFailedError('skill document missing frontmatter');
  const frontmatter: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    frontmatter[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return { frontmatter, body: match[2].replace(/^\n+/, '') };
}

export interface ImportConflict {
  name: string;
  importedVersion: number;
  existingVersion: number;
  resolution: 'kept_existing' | 'adopted_import' | 'imported_new_version';
}

export interface ImportReport {
  created: string[];
  updated: string[];
  conflicts: ImportConflict[];
  skipped: string[];
}

/**
 * Restore a snapshot into a registry. Conflict policy per skill:
 * - existing version >= imported version → keep existing (report conflict)
 * - otherwise adopt the imported entry (higher version wins).
 */
export async function restoreSnapshot(
  registry: SkillRegistry,
  snapshot: LibrarySnapshot,
  signal?: AbortSignal,
): Promise<ImportReport> {
  if (snapshot.format !== 'rsirals-skills-v1') {
    throw new SkillValidationFailedError(`unknown snapshot format '${snapshot.format}'`);
  }
  const report: ImportReport = { created: [], updated: [], conflicts: [], skipped: [] };
  for (const raw of snapshot.skills) {
    signal?.throwIfAborted();
    const existing = await registry.byName(raw.metadata.name, signal);
    if (!existing) {
      // Re-insert with the same identity where possible.
      const created = await registry.createManual(
        {
          name: raw.metadata.name,
          description: raw.metadata.description,
          trigger: raw.metadata.trigger,
          taskType: raw.metadata.taskType,
          tags: raw.metadata.tags,
          origin: raw.metadata.origin,
          subskillIds: raw.metadata.subskillIds,
          mergedFrom: raw.metadata.mergedFrom,
          isMeta: raw.metadata.isMeta,
          metaOperation: raw.metadata.metaOperation,
          author: raw.metadata.author,
        },
        raw.versions[raw.versions.length - 1]?.body ?? '',
        signal,
      );
      // Restore status and usage verbatim under the snapshot's identity.
      // createManual minted a fresh id, so that placeholder is removed first;
      // the restored entry is then inserted with its original id.
      const restored: SkillEntry = {
        ...created,
        id: raw.id,
        status: raw.status,
        usage: raw.usage,
        epoch: raw.epoch,
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt,
        supersededBy: raw.supersededBy,
      };
      await registry.delete(created.id, signal);
      await registry.restoreEntry(restored, signal);
      report.created.push(raw.metadata.name);
      continue;
    }
    if (raw.version <= existing.version) {
      report.conflicts.push({
        name: raw.metadata.name,
        importedVersion: raw.version,
        existingVersion: existing.version,
        resolution: 'kept_existing',
      });
      continue;
    }
    const activeBody = raw.versions[raw.versions.length - 1]?.body ?? '';
    await registry.addVersion(existing.id, activeBody, `imported v${raw.version} from snapshot`, [], existing.version, signal);
    report.conflicts.push({
      name: raw.metadata.name,
      importedVersion: raw.version,
      existingVersion: existing.version,
      resolution: 'imported_new_version',
    });
    report.updated.push(raw.metadata.name);
  }
  return report;
}

/** Import a single skill.md document as a new manual skill. */
export async function importSkillDocument(
  registry: SkillRegistry,
  document: string,
  signal?: AbortSignal,
): Promise<{ name: string; id: string }> {
  const { frontmatter, body } = parseSkillDocument(document);
  const name = frontmatter.name ?? '';
  if (!name) throw new SkillValidationFailedError('skill document missing name');
  if (body.length < 20) throw new SkillValidationFailedError('skill document body too short');
  const tags = (frontmatter.tags ?? '').split(',').filter(Boolean);
  const entry = await registry.createManual(
    {
      name,
      description: firstParagraph(body),
      trigger: frontmatter.trigger ?? firstParagraph(body),
      taskType: frontmatter.taskType || undefined,
      tags,
      subskillIds: (frontmatter.subskills ?? '').split(',').filter(Boolean),
      mergedFrom: [],
      isMeta: frontmatter.origin === 'meta',
      metaOperation: frontmatter.origin === 'meta' ? 'filter' : undefined,
      author: 'import',
    },
    body,
    signal,
  );
  const status = (frontmatter.status as SkillStatus | undefined) ?? 'active';
  if (status !== 'active') {
    await registry.setStatus(entry.id, status, frontmatter.supersededBy, signal);
  }
  return { name, id: entry.id };
}

/** Verify snapshot integrity: digests must match bodies. */
export function verifySnapshot(snapshot: LibrarySnapshot): { ok: boolean; broken: string[] } {
  const broken: string[] = [];
  for (const s of snapshot.skills) {
    const active = s.versions.find((v) => v.version === s.version) ?? s.versions[s.versions.length - 1];
    if (active && contentDigest(active.body) !== active.digest) broken.push(s.metadata.name);
  }
  return { ok: broken.length === 0, broken };
}

/** Extract the first non-heading paragraph as a description fallback. */
function firstParagraph(body: string): string {
  const lines = body.split('\n').filter((l) => l.trim().length > 0 && !l.startsWith('#'));
  const para = lines.slice(0, 2).join(' ');
  return para.slice(0, 200) || body.slice(0, 200);
}
