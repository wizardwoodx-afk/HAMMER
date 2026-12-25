// ============================================================================
// WORKSPACE LIFECYCLE — mounts, budgets, stats
// ----------------------------------------------------------------------------
// A Workspace is a capability-scoped virtual mount rooted at '/'. Creating
// one atomically provisions the Workspace row, its WorkspaceBudget circuit
// breaker and the root directory node. Summaries always carry live tree
// stats (node count + byte total) so the UI never needs a second round-trip.
//
// The stored VfsNode path for a workspace root is '/{workspaceId}' (see
// nodes.ts for the namespacing contract) — user-facing paths always begin
// at '/'.
// ============================================================================

import type { WorkspaceRow, WorkspaceBudgetRow, VfsRepository } from './types';
import { getVfsPorts, vfsNow } from './types';
function repo(): VfsRepository { return getVfsPorts().repo; }
import {
  ENFORCEMENT_MODES,
  WORKSPACE_ACCESS_MODES,
  type EnforcementMode,
  type WorkspaceAccessMode,
} from '../shared/domainConstants';
import type { WorkspaceSummary } from '../shared/apiContracts';
import { err, ok, type Result, Errors } from './types';
import { countTreeStats, guardVfs } from './nodes';

type DbClient = VfsRepository;

const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_SLUG_LENGTH = 64;

// ---------------------------------------------------------------------------
// Validation & mapping helpers
// ---------------------------------------------------------------------------

function isWorkspaceAccessMode(value: string): value is WorkspaceAccessMode {
  return (WORKSPACE_ACCESS_MODES as readonly string[]).includes(value);
}

function isEnforcementMode(value: string): value is EnforcementMode {
  return (ENFORCEMENT_MODES as readonly string[]).includes(value);
}

/** Project a Workspace row + tree stats into the wire-safe summary. */
export function toWorkspaceSummary(
  workspace: WorkspaceRow,
  stats: { nodeCount: number; totalBytes: number },
): WorkspaceSummary {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    description: workspace.description,
    accessMode: isWorkspaceAccessMode(workspace.accessMode) ? workspace.accessMode : 'read_write_snapshot',
    enforcementMode: isEnforcementMode(workspace.enforcementMode) ? workspace.enforcementMode : 'prompt_and_lint',
    isArchived: workspace.isArchived,
    nodeCount: stats.nodeCount,
    byteSize: stats.totalBytes,
    lastActiveAt: workspace.lastActiveAt.toISOString(),
    createdAt: workspace.createdAt.toISOString(),
  };
}

/** Lowercase, dasherized slug derived from a workspace name. */
export function slugifyName(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');
  return slug.length > 0 ? slug : 'workspace';
}

/** Find a slug not yet taken, appending -2, -3, ... until unique. */
async function uniquifySlug(base: string, client: DbClient = repo()): Promise<string> {
  let candidate = base;
  for (let suffix = 2; suffix <= 1000; suffix += 1) {
    const existing = await client.workspace.findUnique({ where: { slug: candidate }, select: { id: true } });
    if (existing === null) return candidate;
    candidate = `${base}-${suffix}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function isUniqueViolation(thrown: unknown): boolean {
  return (
    typeof thrown === 'object' &&
    thrown !== null &&
    'code' in thrown &&
    (thrown as { code?: unknown }).code === 'P2002'
  );
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

export interface CreateWorkspaceInput {
  name: string;
  description?: string;
  accessMode?: WorkspaceAccessMode;
  enforcementMode?: EnforcementMode;
}

/**
 * Create a workspace: slug (dashed, uniquified), WorkspaceBudget row and
 * root directory node are provisioned atomically in one transaction.
 */
export async function createWorkspace(input: CreateWorkspaceInput): Promise<Result<WorkspaceSummary>> {
  const name = input.name.trim();
  if (name.length === 0) return err(Errors.invalidInput('Workspace name must be non-empty.', 'name'));
  if (name.length > MAX_NAME_LENGTH) {
    return err(Errors.invalidInput(`Workspace name exceeds ${MAX_NAME_LENGTH} characters.`, 'name'));
  }
  const description = input.description ?? '';
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return err(Errors.invalidInput(`Workspace description exceeds ${MAX_DESCRIPTION_LENGTH} characters.`, 'description'));
  }
  const accessMode: WorkspaceAccessMode =
    input.accessMode !== undefined && isWorkspaceAccessMode(input.accessMode)
      ? input.accessMode
      : 'read_write_snapshot';
  const enforcementMode: EnforcementMode =
    input.enforcementMode !== undefined && isEnforcementMode(input.enforcementMode)
      ? input.enforcementMode
      : 'prompt_and_lint';

  const baseSlug = slugifyName(name);
  return guardVfs(async () => {
    for (let attemptIndex = 0; attemptIndex < 3; attemptIndex += 1) {
      const slug = await uniquifySlug(baseSlug);
      try {
        const workspace = await repo().$transaction(async (tx) => {
          const created = await tx.workspace.create({
            data: { name, slug, description, accessMode, enforcementMode, isArchived: false },
          });
          await tx.workspaceBudget.create({ data: { workspaceId: created.id } });
          await tx.vfsNode.create({
            data: {
              workspaceId: created.id,
              parentId: null,
              name: '/',
              path: `/${created.id}`,
              isDirectory: true,
              byteSize: 0,
              origin: 'user_upload',
            },
          });
          return created;
        }, { timeout: 15_000 });
        return ok(toWorkspaceSummary(workspace, { nodeCount: 1, totalBytes: 0 }));
      } catch (thrown) {
        if (isUniqueViolation(thrown) && attemptIndex < 2) continue;
        throw thrown;
      }
    }
    return err(Errors.internal('Workspace creation failed: slug collision could not be resolved.'));
  });
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Fetch one workspace (with live tree stats) by id. */
export async function getWorkspace(id: string): Promise<Result<WorkspaceSummary>> {
  return guardVfs(async () => {
    const workspace = await repo().workspace.findUnique({ where: { id } });
    if (workspace === null) return err(Errors.notFound('Workspace', id));
    const stats = await countTreeStats(id);
    return ok(toWorkspaceSummary(workspace, stats));
  });
}

/**
 * List every workspace with live tree stats, non-archived first, then most
 * recently active. Uses a single node scan for stats so the listing stays at
 * two queries regardless of workspace count.
 */
export async function listWorkspaces(): Promise<Result<WorkspaceSummary[]>> {
  return guardVfs(async () => {
    const workspaces = await repo().workspace.findMany();
    const nodes = await repo().vfsNode.findMany();
    const statsByWorkspace = new Map<string, { nodeCount: number; totalBytes: number }>();
    for (const node of nodes) {
      const stats = statsByWorkspace.get(node.workspaceId) ?? { nodeCount: 0, totalBytes: 0 };
      stats.nodeCount += 1;
      stats.totalBytes += node.byteSize;
      statsByWorkspace.set(node.workspaceId, stats);
    }
    const summaries = workspaces.map((workspace) =>
      toWorkspaceSummary(workspace, statsByWorkspace.get(workspace.id) ?? { nodeCount: 0, totalBytes: 0 }),
    );
    summaries.sort((a, b) => {
      if (a.isArchived !== b.isArchived) return a.isArchived ? 1 : -1;
      return a.lastActiveAt < b.lastActiveAt ? 1 : a.lastActiveAt > b.lastActiveAt ? -1 : 0;
    });
    return ok(summaries);
  });
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------

export interface UpdateWorkspacePatch {
  name?: string;
  description?: string;
  accessMode?: WorkspaceAccessMode;
  enforcementMode?: EnforcementMode;
  isArchived?: boolean;
}

/** Patch a workspace's mutable metadata (name/description/access modes/archive). */
export async function updateWorkspace(
  id: string,
  patch: UpdateWorkspacePatch,
): Promise<Result<WorkspaceSummary>> {
  const validation = validateWorkspacePatch(patch);
  if (!validation.ok) return validation;
  const data = validation.value;
  return guardVfs(async () => {
    const existing = await repo().workspace.findUnique({ where: { id }, select: { id: true } });
    if (existing === null) return err(Errors.notFound('Workspace', id));
    const updated = await repo().workspace.update({ where: { id }, data });
    const stats = await countTreeStats(id);
    return ok(toWorkspaceSummary(updated, stats));
  });
}

function validateWorkspacePatch(patch: UpdateWorkspacePatch): Result<Partial<WorkspaceRow>> {
  const data: Partial<WorkspaceRow> = {};
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name.length === 0) return err(Errors.invalidInput('Workspace name must be non-empty.', 'name'));
    if (name.length > MAX_NAME_LENGTH) {
      return err(Errors.invalidInput(`Workspace name exceeds ${MAX_NAME_LENGTH} characters.`, 'name'));
    }
    data.name = name;
  }
  if (patch.description !== undefined) {
    if (patch.description.length > MAX_DESCRIPTION_LENGTH) {
      return err(Errors.invalidInput(`Workspace description exceeds ${MAX_DESCRIPTION_LENGTH} characters.`, 'description'));
    }
    data.description = patch.description;
  }
  if (patch.accessMode !== undefined) {
    if (!isWorkspaceAccessMode(patch.accessMode)) {
      return err(Errors.invalidInput(`Unknown workspace access mode '${String(patch.accessMode)}'.`, 'accessMode'));
    }
    data.accessMode = patch.accessMode;
  }
  if (patch.enforcementMode !== undefined) {
    if (!isEnforcementMode(patch.enforcementMode)) {
      return err(Errors.invalidInput(`Unknown enforcement mode '${String(patch.enforcementMode)}'.`, 'enforcementMode'));
    }
    data.enforcementMode = patch.enforcementMode;
  }
  if (patch.isArchived !== undefined) {
    data.isArchived = patch.isArchived;
  }
  return ok(data);
}

// ---------------------------------------------------------------------------
// Budgets & activity
// ---------------------------------------------------------------------------

/** Fetch (or lazily provision) the WorkspaceBudget row for a workspace. */
export async function ensureWorkspaceBudget(
  workspaceId: string,
  client: DbClient = repo(),
): Promise<WorkspaceBudgetRow> {
  const existing = await client.workspaceBudget.findUnique({ where: { workspaceId } });
  if (existing !== null) return existing;
  try {
    return await client.workspaceBudget.create({ data: { workspaceId } });
  } catch (thrown) {
    if (isUniqueViolation(thrown)) {
      const raced = await client.workspaceBudget.findUnique({ where: { workspaceId } });
      if (raced !== null) return raced;
    }
    throw thrown;
  }
}

/** Bump lastActiveAt (fire-and-forget semantics; false when the row is gone). */
export async function touchWorkspaceActivity(workspaceId: string, client: DbClient = repo()): Promise<boolean> {
  try {
    await client.workspace.update({ where: { id: workspaceId }, data: { lastActiveAt: vfsNow() } });
    return true;
  } catch {
    return false;
  }
}
