import type { ArtifactKind } from './types'

/**
 * The one file classifier, shared by main and renderer.
 *
 * WHY THIS IS ISOMORPHIC. The main process had this table in
 * `src/main/services/fileKinds.ts` and the renderer carried a second copy in
 * `motion/ComposerAttachments.tsx`, because the renderer is sandboxed with no
 * Node in it and cannot import `node:path`. The two copies drifted: a phone photo
 * (`.heic`) or an OpenDocument file (`.odt`) read as an image or a document in
 * the composer chip and fell back to `other` on the agent's side. A file that
 * classifies two ways is worse than a file that classifies one way conservatively.
 *
 * So the rule is: no `node:path` here. The extension is taken from the string,
 * which is all either side actually needs, and both sides import this file.
 *
 * Markdown stays in the `text` kind on purpose. The preview pane keys inline text
 * rendering off `text`/`code`, so promoting `.md` to its own kind would drop every
 * markdown artifact to "No preview available".
 */
export type FileKind = ArtifactKind

/**
 * Extension -> kind. The empty list for `other` is the catch-all: a dotfile with
 * no extension (`.gitignore`) has no extension and falls through to `other`.
 *
 * RECONCILED 2026-11-11. This is the union of the two tables that had drifted:
 * the renderer's extra entries were adopted into the one table rather than
 * dropped, so a format the UI recognises is a format the agent recognises.
 */
export const EXTENSIONS: Record<FileKind, readonly string[]> = {
  document: ['.doc', '.docx', '.rtf', '.odt', '.pages'],
  spreadsheet: ['.xls', '.xlsx', '.xlsm', '.ods', '.csv', '.numbers'],
  presentation: ['.ppt', '.pptx', '.odp', '.key'],
  pdf: ['.pdf'],
  image: [
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico',
    '.avif', '.tif', '.tiff', '.heic', '.heif', '.apng', '.jxl'
  ],
  audio: ['.mp3', '.wav', '.ogg', '.oga', '.opus', '.flac', '.aac', '.m4a', '.weba', '.aiff', '.mid', '.midi'],
  video: ['.mp4', '.m4v', '.mov', '.avi', '.mkv', '.webm', '.ogv', '.mpeg', '.mpg', '.wmv', '.flv'],
  archive: ['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.bz', '.zst'],
  notebook: ['.ipynb'],
  text: ['.txt', '.md', '.markdown', '.mdx', '.log', '.rst', '.yaml', '.yml', '.xml', '.toml', '.ini', '.cfg', '.conf'],
  code: [
    '.ts', '.tsx', '.mts', '.cts',
    '.js', '.jsx', '.mjs', '.cjs',
    '.py', '.json', '.jsonl', '.html', '.htm', '.css', '.scss', '.sass', '.less',
    '.go', '.rs', '.rb', '.java', '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.swift', '.kt',
    '.sh', '.bash', '.zsh', '.ps1', '.sql'
  ],
  other: []
}

/**
 * Extension -> MIME. Covers every extension `EXTENSIONS` lists, so a path that
 * classifies to a real kind always resolves a type here too. The regression test
 * enforces that invariant rather than trusting it.
 */
export const MIME_BY_EXT: Record<string, string> = {
  // Documents / office
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.rtf': 'application/rtf',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.pages': 'application/vnd.apple.pages',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.numbers': 'application/vnd.apple.numbers',
  '.csv': 'text/csv',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.key': 'application/vnd.apple.keynote',
  '.pdf': 'application/pdf',

  // Images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.apng': 'image/apng',
  '.jxl': 'image/jxl',

  // Audio
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  '.weba': 'audio/webm',
  '.aiff': 'audio/aiff',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',

  // Video
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',

  // Archives
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.bz2': 'application/x-bzip2',
  '.xz': 'application/x-xz',
  '.bz': 'application/x-bzip',
  '.zst': 'application/zstd',

  // Notebook
  '.ipynb': 'application/x-ipynb+json',

  // Plain text / markup / config
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.mdx': 'text/mdx',
  '.log': 'text/plain',
  '.rst': 'text/x-rst',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.xml': 'application/xml',
  '.toml': 'application/toml',
  '.ini': 'text/plain',
  '.cfg': 'text/plain',
  '.conf': 'text/plain',

  // Source code
  '.ts': 'text/typescript',
  '.tsx': 'text/tsx',
  '.mts': 'text/typescript',
  '.cts': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/jsx',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.py': 'text/x-python',
  '.json': 'application/json',
  '.jsonl': 'application/jsonl',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.scss': 'text/x-scss',
  '.sass': 'text/x-sass',
  '.less': 'text/x-less',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.rb': 'text/x-ruby',
  '.java': 'text/x-java-source',
  '.c': 'text/x-c',
  '.h': 'text/x-c',
  '.cpp': 'text/x-c',
  '.hpp': 'text/x-c',
  '.cs': 'text/x-csharp',
  '.php': 'text/x-php',
  '.swift': 'text/x-swift',
  '.kt': 'text/x-kotlin',
  '.sh': 'application/x-sh',
  '.bash': 'application/x-sh',
  '.zsh': 'application/x-sh',
  '.ps1': 'text/plain',
  '.sql': 'text/x-sql'
}

/** Every kind in the union, so callers can iterate without re-listing them. */
export const KIND_ORDER: readonly FileKind[] = [
  'document',
  'spreadsheet',
  'presentation',
  'pdf',
  'image',
  'audio',
  'video',
  'archive',
  'notebook',
  'text',
  'code',
  'other'
]

/** Reverse of `EXTENSIONS`. Built once; collisions would be a data bug. */
const EXTENSION_TO_KIND: Record<string, FileKind> = (() => {
  const table: Record<string, FileKind> = {}
  for (const kind of KIND_ORDER) {
    for (const ext of EXTENSIONS[kind]) {
      table[ext] = kind
    }
  }
  return table
})()

/**
 * The extension of `filePath`, lowercased, without Node's `path` module.
 *
 * Reads the substring after the final dot of the final path segment. A dotfile
 * such as `.gitignore` has no extension (its leading dot is not a separator), and
 * a trailing dot yields the empty string — both fall through to `other`, matching
 * what `node:path.extname` produces for the same inputs.
 */
export function extensionOf(filePath: string): string {
  const base = filePath.slice(filePath.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return ''
  return base.slice(dot).toLowerCase()
}

/** A path's kind from its extension; unknown or extensionless paths are `other`. */
export function classifyPath(filePath: string): FileKind {
  return EXTENSION_TO_KIND[extensionOf(filePath)] ?? 'other'
}

/** A path's MIME type from its extension; `undefined` when the type is unknown. */
export function mimeForPath(filePath: string): string | undefined {
  return MIME_BY_EXT[extensionOf(filePath)]
}