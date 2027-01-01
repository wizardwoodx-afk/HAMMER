/**
 * Skills persistence (structurally satisfies the skills package's SkillStore
 * interface; the composition root wires them together). Skill content hashes
 * are recorded so provenance can reference exact skill versions.
 */

import {
  contentHashOfUtf8,
  type SkillDescriptor,
} from "@co-think/contracts";
import { rowString, rowNullableString, rowInt, rowBool, type SqliteDatabase } from "./db.js";

export class SqliteSkillStore {
  private readonly db: SqliteDatabase;

  constructor(db: SqliteDatabase) {
    this.db = db;
  }

  upsert(descriptor: SkillDescriptor): void {
    this.db
      .prepare(
        `INSERT INTO skills (id, dir_name, name, description, version, allowed_tools_json, source, content_hash,
                            metadata_bytes, body_bytes, installed_at, enabled, scripts_json, asset_count, warnings_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           version = excluded.version,
           allowed_tools_json = excluded.allowed_tools_json,
           source = excluded.source,
           content_hash = excluded.content_hash,
           metadata_bytes = excluded.metadata_bytes,
           body_bytes = excluded.body_bytes,
           installed_at = excluded.installed_at,
           enabled = excluded.enabled,
           scripts_json = excluded.scripts_json,
           asset_count = excluded.asset_count,
           warnings_json = excluded.warnings_json`,
      )
      .run(
        descriptor.id,
        descriptor.dirName,
        descriptor.name,
        descriptor.description,
        descriptor.version,
        JSON.stringify(descriptor.allowedTools),
        descriptor.source,
        descriptor.contentHash,
        descriptor.metadataBytes,
        descriptor.bodyBytes,
        descriptor.installedAt,
        descriptor.enabled ? 1 : 0,
        JSON.stringify(descriptor.scripts),
        descriptor.assetCount,
        JSON.stringify(descriptor.warnings),
      );
  }

  get(skillId: string): SkillDescriptor | null {
    const row = this.db.prepare(`SELECT * FROM skills WHERE id = ?`).get(skillId) as Record<string, unknown> | undefined;
    return row === undefined ? null : this.rowToDescriptor(row);
  }

  list(): readonly SkillDescriptor[] {
    const rows = this.db.prepare(`SELECT * FROM skills ORDER BY dir_name ASC`).all() as Record<string, unknown>[];
    return rows.map((row) => this.rowToDescriptor(row));
  }

  setEnabled(skillId: string, enabled: boolean): void {
    this.db.prepare(`UPDATE skills SET enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, skillId);
  }

  remove(skillId: string): void {
    this.db.prepare(`DELETE FROM skills WHERE id = ?`).run(skillId);
  }

  /** Content hash of the stored description text for provenance notes. */
  descriptionHash(skillId: string): string | null {
    const descriptor = this.get(skillId);
    return descriptor === null ? null : contentHashOfUtf8(descriptor.description);
  }

  private rowToDescriptor(row: Record<string, unknown>): SkillDescriptor {
    return {
      id: rowString(row, "id"),
      dirName: rowString(row, "dir_name"),
      name: rowString(row, "name"),
      description: rowString(row, "description"),
      version: rowNullableString(row, "version"),
      allowedTools: JSON.parse(rowString(row, "allowed_tools_json")) as string[],
      source: rowString(row, "source") as SkillDescriptor["source"],
      contentHash: rowString(row, "content_hash"),
      metadataBytes: rowInt(row, "metadata_bytes"),
      bodyBytes: rowInt(row, "body_bytes"),
      installedAt: rowString(row, "installed_at"),
      enabled: rowBool(row, "enabled"),
      scripts: JSON.parse(rowString(row, "scripts_json")) as string[],
      assetCount: rowInt(row, "asset_count"),
      warnings: JSON.parse(rowString(row, "warnings_json")) as string[],
    };
  }
}
