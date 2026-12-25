/**
 * SelfImpulse merged-platform bridge.
 *
 * Read-only status door reporting the live `cothink`, `coworkEngine`, and
 * `skills` trees available on disk.
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

type TreeInfo = {
  namespace: string
  root: string
  available: boolean
  files: number
}

function countFiles(dir: string): number {
  let total = 0
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) total += countFiles(full)
      else if (statSync(full).isFile()) total += 1
    }
  } catch {
    /* A missing tree reports zero rather than taking the app down. */
  }
  return total
}

// In an unpackaged build __dirname is <project>/out/main; in a packaged build
// the source trees are not shipped, and the status correctly reports them absent.
const projectRoot = join(__dirname, '..', '..')
const TREES: Array<[string, string]> = [
  ['cothink', join(projectRoot, 'src', 'main', 'cothink')],
  ['cowork', join(projectRoot, 'src', 'main', 'coworkEngine')],
  ['skills', join(projectRoot, 'resources', 'skills')],
]

export type MergedPlatformStatus = {
  product: 'SelfImpulse'
  namespaces: TreeInfo[]
  totalFiles: number
}

export function mergedPlatformStatus(): MergedPlatformStatus {
  const namespaces = TREES.map(([namespace, root]) => ({
    namespace,
    root,
    available: existsSync(root),
    files: countFiles(root),
  }))
  return {
    product: 'SelfImpulse',
    namespaces,
    totalFiles: namespaces.reduce((sum, tree) => sum + tree.files, 0),
  }
}
