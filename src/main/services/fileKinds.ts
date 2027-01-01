/**
 * Main-process entry point for the file classifier.
 *
 * The table itself lives in `@shared/fileKinds`, which is isomorphic: the
 * renderer imports the same module instead of carrying a second copy that
 * drifts. This file stays because `fileExplorer.ts` and `documents.ts` import
 * `./fileKinds` by path, and because a Node-side caller may want the
 * `node:path`-backed helpers.
 *
 * Nothing is redefined here. A second table is exactly the bug this re-export
 * exists to prevent.
 */
import { extname } from 'node:path'
import {
  EXTENSIONS,
  KIND_ORDER,
  MIME_BY_EXT,
  classifyPath as classifyShared,
  extensionOf,
  mimeForPath as mimeForShared
} from '@shared/fileKinds'
import type { FileKind } from '@shared/fileKinds'

export type { FileKind }
export { EXTENSIONS, KIND_ORDER, MIME_BY_EXT, extensionOf }

/** A path's kind from its extension; unknown or extensionless paths are `other`. */
export function classifyPath(filePath: string): FileKind {
  return classifyShared(filePath)
}

/** A path's MIME type from its extension; `undefined` when the type is unknown. */
export function mimeForPath(filePath: string): string | undefined {
  return mimeForShared(filePath)
}

/**
 * Node's own `extname`, kept for callers that need the raw extension including
 * its leading dot and original case. `extensionOf` is the shared, lowercased
 * form the classifier uses.
 */
export function rawExtension(filePath: string): string {
  return extname(filePath)
}