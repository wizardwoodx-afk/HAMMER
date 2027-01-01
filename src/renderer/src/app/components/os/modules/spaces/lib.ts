/* ============================================================================
   SPACES & DOCUMENTS — tree model helpers
   ----------------------------------------------------------------------------
   The library bridge returns a flat page list; everything the surface shows
   is derived here: the nested tree, a page's ancestor chain for breadcrumbs
   and parent labels, and the one honest error string. Pure functions only.
   ========================================================================= */

import type { LibraryPage } from "@shared/library";

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

export function indexPages(pages: LibraryPage[]): Map<string, LibraryPage> {
  const byId = new Map<string, LibraryPage>();
  for (const page of pages) byId.set(page.id, page);
  return byId;
}

/** The page's ancestors, root first. Cycle-safe against damaged data. */
export function pageAncestors(
  page: LibraryPage,
  byId: ReadonlyMap<string, LibraryPage>,
): LibraryPage[] {
  const chain: LibraryPage[] = [];
  const seen = new Set<string>([page.id]);
  let cursor = page.parentId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    chain.unshift(parent);
    cursor = parent.parentId;
  }
  return chain;
}

/** "Space / Parent / Child" — used by breadcrumbs and parent pickers. */
export function pagePathLabel(
  page: LibraryPage,
  byId: ReadonlyMap<string, LibraryPage>,
): string {
  return [...pageAncestors(page, byId).map((item) => item.title), page.title].join(" / ");
}

export interface TreeRow {
  page: LibraryPage;
  depth: number;
  hasChildren: boolean;
}

function siblingOrder(a: LibraryPage, b: LibraryPage): number {
  const byUpdated = b.updatedAt.localeCompare(a.updatedAt);
  return byUpdated !== 0 ? byUpdated : a.title.localeCompare(b.title);
}

/**
 * Flatten the page forest into the rows currently visible, honouring the
 * expanded set. Children are grouped under their parent; pages whose parent
 * is missing (or outside the collection) surface at the root so nothing is
 * ever silently lost.
 */
export function buildVisibleTree(
  pages: LibraryPage[],
  expanded: ReadonlySet<string>,
): TreeRow[] {
  const ids = new Set(pages.map((page) => page.id));
  const children = new Map<string | null, LibraryPage[]>();
  for (const page of pages) {
    const parent = page.parentId && ids.has(page.parentId) ? page.parentId : null;
    const bucket = children.get(parent);
    if (bucket) bucket.push(page);
    else children.set(parent, [page]);
  }
  for (const bucket of children.values()) bucket.sort(siblingOrder);

  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null, depth: number): void => {
    for (const page of children.get(parentId) ?? []) {
      if (seen.has(page.id)) continue;
      seen.add(page.id);
      const hasChildren = (children.get(page.id) ?? []).length > 0;
      rows.push({ page, depth, hasChildren });
      if (hasChildren && expanded.has(page.id)) walk(page.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** Every page that must be open for `pageId` to be visible in the tree. */
export function ancestorsToExpand(
  pageId: string,
  byId: ReadonlyMap<string, LibraryPage>,
): string[] {
  const page = byId.get(pageId);
  if (!page) return [];
  return pageAncestors(page, byId).map((item) => item.id);
}
