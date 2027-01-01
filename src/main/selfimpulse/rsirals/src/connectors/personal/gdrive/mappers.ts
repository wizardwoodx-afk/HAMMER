/**
 * Google Drive file → NormalizedRecord mapping. Files surface as 'file'
 * records: title = name, labels = type hints (folder/shortcut/starred/trashed),
 * url = webViewLink, timing = created/modified, and the Drive-specific detail
 * (mimeType, parents, size, md5, shortcut target) in `fields`. Shortcut
 * resolution happens here: app-shortcuts dereference to their target file.
 */
import type { GdriveFile } from './client.js';
import { NormalizedRecordSchema, type NormalizedRecord } from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';

/** Well-known Drive mime types. */
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const DRIVE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

/** Gdrive fields payload. */
export interface GdriveRecordFields {
  mimeType: string;
  parents: string[];
  sizeBytes: number | null;
  md5Checksum: string | null;
  trashed: boolean;
  starred: boolean;
  isFolder: boolean;
  isShortcut: boolean;
  /** Target file id when this record is a shortcut (after resolution). */
  shortcutTargetId: string | null;
  shortcutTargetMime: string | null;
  iconLink: string | null;
  canDelete: boolean | null;
}

/** Map a Drive file resource into the unified record envelope. */
export function mapGdriveFile(file: GdriveFile, platform = 'gdrive'): NormalizedRecord {
  const created = Date.parse(file.createdTime) || 0;
  const modified = Date.parse(file.modifiedTime) || created;
  const isFolder = file.mimeType === DRIVE_FOLDER_MIME;
  const isShortcut = file.mimeType === DRIVE_SHORTCUT_MIME;
  const labels: string[] = [];
  if (isFolder) labels.push('folder');
  if (isShortcut) labels.push('shortcut');
  if (file.starred) labels.push('starred');
  labels.push(...file.mimeType.split('/'));
  const record: NormalizedRecord = {
    id: file.id,
    platform,
    kind: 'file',
    title: file.name,
    description: '',
    status: file.trashed ? 'cancelled' : 'open',
    priority: 'none',
    assignees: [],
    reporter: null,
    labels,
    parentId: file.parents[0] ?? null,
    url: file.webViewLink,
    attachments: [],
    timing: null,
    createdAt: created,
    updatedAt: modified,
    deletedAt: file.trashed ? modified : null,
    version: 1,
    fields: {
      mimeType: file.mimeType,
      parents: [...file.parents],
      sizeBytes: file.size !== null ? Number(file.size) : null,
      md5Checksum: file.md5Checksum,
      trashed: file.trashed,
      starred: file.starred,
      isFolder,
      isShortcut,
      shortcutTargetId: file.shortcutDetails?.targetId ?? null,
      shortcutTargetMime: file.shortcutDetails?.targetMimeType ?? null,
      iconLink: file.iconLink,
      canDelete: file.capabilities?.canDelete ?? null,
    } satisfies GdriveRecordFields,
  };
  const parsed = NormalizedRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('gdrive', parsed.error);
  }
  return parsed.data;
}

/**
 * Resolve a shortcut record to its target file record (returns the input
 * unchanged for non-shortcuts; null when the target is gone).
 */
export async function resolveShortcut(
  record: NormalizedRecord,
  getFile: (id: string) => Promise<GdriveFile | null>,
): Promise<NormalizedRecord> {
  const fields = record.fields as Partial<GdriveRecordFields>;
  const targetId = fields.shortcutTargetId;
  if (fields.isShortcut !== true || targetId === null || targetId === undefined) {
    return record;
  }
  const target = await getFile(targetId);
  if (target === null) return { ...record, labels: [...record.labels, 'shortcut-broken'] };
  return mapGdriveFile(target, record.platform);
}

/** Build a files.list `q` filter from a record query. */
export function buildDriveQuery(opts: {
  search?: string | null;
  updatedSince?: number | null;
  parentId?: string | null;
  sharedWithMe?: boolean;
  includeTrashed?: boolean;
}): string {
  const clauses: string[] = [];
  if (!opts.includeTrashed) clauses.push('trashed = false');
  if (opts.parentId !== undefined && opts.parentId !== null) {
    clauses.push(`"${opts.parentId}" in parents`);
  }
  if (opts.sharedWithMe) clauses.push('sharedWithMe');
  if (opts.search !== null && opts.search !== undefined && opts.search.length > 0) {
    clauses.push(`name contains "${opts.search.replaceAll('"', '\\"')}"`);
  }
  if (opts.updatedSince !== null && opts.updatedSince !== undefined && opts.updatedSince > 0) {
    const iso = new Date(opts.updatedSince).toISOString().replace(/\.\d{3}Z$/, '');
    clauses.push(`modifiedTime > "${iso}"`);
  }
  return clauses.join(' and ');
}
