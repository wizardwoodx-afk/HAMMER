# The control plane

The control plane is the durable management layer for agents in an
installation. It answers *what should exist, who may change it and what
happened*: namespaces, agent definitions, immutable revisions, deployments,
service principals, role bindings and the audit trail. It never answers *what
the agent does*. That belongs to the data plane.

This document describes the bounded first slice in
`src/main/enterprise/controlPlane/`. It is a library with tests, wired to a
validated IPC surface and preload bridge (ten methods in `preload/index.ts`
and the matching handlers in `ipc.ts`, registered from `src/main/ipc.ts`),
with no renderer page and no CLI command tree yet.

## Control plane, data plane, compute driver

Three layers, three jobs:

| Layer | Job | This slice |
| --- | --- | --- |
| Control plane | Record intent, admit revisions, authorize, audit | Implemented locally |
| Compute driver | Validate a placement target and plan what a deployment would do | Dry-run implemented; Kubernetes/SSH contracts only |
| Data plane | Run the workload, serve the gateway, execute the harness and its tools | Interface only, no implementation |

The control plane records a `Deployment` and, if a `DataPlanePort` is
attached, hands it the exact intent after the record is durable. It does not
start processes, open sockets, call models or run tools. There is no tool in
this module that an agent could execute, which is the point: management
authority and execution authority stay separate.

The compute driver is not the data plane either. A driver only describes
where a deployment is admitted to run (`local://...` for dry-run, a Kubernetes
workload name, an SSH slot) and what would be done there. Planning is pure:
no filesystem, network or process side effects.

## Records

Every record is zod-validated (`schemas.ts`) and carries `installationId` and
`namespaceId` (except `Installation` itself and the `Namespace` record, whose
id is the namespace).

| Record | Meaning |
| --- | --- |
| `Installation` | The outermost tenant, one per profile. Its id is the only installation id this profile accepts. |
| `Namespace` | A tenant boundary inside the installation. Status is `active` or `archived` (archiving is not exposed yet). |
| `ServicePrincipal` | A named identity in one namespace: a human, a service or an agent. Authority comes only from bindings. |
| `RoleBinding` | Grants one of `owner`, `admin`, `operator`, `viewer` to one principal in one namespace. |
| `AgentDefinition` | The agent's identity and metadata, plus `latestRevision` and `currentDeploymentId` pointers. |
| `AgentRevision` | An immutable snapshot: revision number, spec (instructions, model, tools, execution mode), content hash, author, time. |
| `Deployment` | A durable request to run one exact revision with one compute driver at one target. |
| `AuditRecord` | One append-only success record per mutation, written atomically with the mutation. |

Revisions are never edited. Changing an agent appends revision `N+1`, moves
`latestRevision`, and leaves every earlier revision byte-for-byte intact. Each
revision stores the SHA-256 of its canonical spec; the hash is recomputed on
every load, so a revision edited on disk after admission is refused as
corrupt rather than served.

## Storage and tenancy

Under the app profile:

```
<profile>/enterprise/control-plane/
  installation.json
  namespaces/<namespaceId>.json
```

`getPaths().root` is resolved only by `index.ts`; the store takes an injected
directory and is pure filesystem code. Writes use the app's atomic JSON writer
(unique temp file, fsync, rename with bounded Windows retry) and are serialized
per namespace, so concurrent read-modify-write sequences cannot interleave.

One file per namespace is the isolation boundary. A service operation:

1. resolves the installation and refuses any id that is not this profile's;
2. opens only the requested namespace file;
3. re-checks the document's `installationId` and `namespaceId` before deciding;
4. resolves the actor's principals and bindings inside that document.

A valid id from tenant A is therefore useless against tenant B: the actor has
no identity in B's document, and the operation is refused. Ids double as file
names, so they are restricted to one path-safe segment; traversal is rejected
before the filesystem is touched.

At rest, `invariants.ts` rejects a document whose records disagree with each
other or with the file: wrong tenant, duplicate ids or names, a revision gap,
a hash mismatch, a deployment pointing at the wrong revision, two current
deployments, a dangling principal or binding, no owner, or an audit trail that
went backwards.

## Roles and permissions

Roles are ordered `viewer < operator < admin < owner`. Effective authority is
the union of all roles bound to one principal.

| Permission | viewer | operator | admin | owner |
| --- | :-: | :-: | :-: | :-: |
| `namespace.read` | ✓ | ✓ | ✓ | ✓ |
| `agent.read`, `revision.read`, `deployment.read` | ✓ | ✓ | ✓ | ✓ |
| `principal.read`, `role.read`, `audit.read` | ✓ | ✓ | ✓ | ✓ |
| `agent.deploy` | | ✓ | ✓ | ✓ |
| `revision.rollback` | | ✓ | ✓ | ✓ |
| `agent.write` | | | ✓ | ✓ |
| `principal.manage` | | | ✓ | ✓ |
| `namespace.manage` | | | | ✓ |
| `role.manage` | | | | ✓ |

`createNamespace` is the one operation with no prior role: it creates the
namespace, its first principal and an owner binding in a single atomic write.
After that, every operation requires a permission in this table. A role can
never be granted above the actor's own highest role, so a bounded role cannot
be used to mint a wider one.

Role checks also cover reads: a viewer may read the audit trail, but a
principal with no binding cannot even confirm what a namespace contains.

## Deployment lifecycle

1. `defineAgent` creates an agent and revision 1.
2. `updateAgent` merges a partial spec over the latest revision and appends the
   next revision. An update that changes nothing is refused instead of
   creating a duplicate revision.
3. `deployRevision` accepts only the agent's **latest** revision. A missing
   revision is `revision/not-found`; an older one is `revision/stale` and must
   go through rollback. The driver normalizes the target and returns a plan
   before anything is written.
4. The deployment is recorded, any previous current deployment becomes
   `superseded`, and the agent's `currentDeploymentId` moves to the new record.
5. If a data plane is attached, it receives the exact intent and the outcome is
   recorded (`active` on acceptance, `failed` and a cleared pointer on
   refusal). Without one, the deployment stays `pending`: honest intent, no
   claimed execution.
6. `rollbackRevision` deploys an older revision as a **new** deployment, with
   its own permission and audit action. History is never rewritten.

## Audit

Every successful mutation appends exactly one `AuditRecord` in the same
atomic document write as the change it describes. A persisted mutation
without its audit entry is therefore impossible, and the trail is never
rewritten. Refused operations change nothing and append nothing; they are
returned as typed failures. The audit trail is bounded by
`CONTROL_PLANE_LIMITS.audit` per namespace.

## Compute drivers

| Driver | Target grammar | State |
| --- | --- | --- |
| `dry-run` | `local://<slot>`, lowercase, ≤63 chars | Implemented: returns a plan, starts nothing, stops nothing |
| `kubernetes` | DNS-1123 workload name | Contract only: typed config (`apiServer`, `namespace`, `serviceAccount`), target validation, then `ComputeDriverUnavailableError` |
| `ssh` | lowercase slot, ≤64 chars | Contract only: typed config (`host`, `port`, `user`, `installRoot`), target validation, then `ComputeDriverUnavailableError` |

The Kubernetes and SSH drivers validate everything they can without a
cluster or host and then refuse; they never fall back to a silent no-op that
could be mistaken for success.

## API surface

All methods return `ControlPlaneResult<T>` (`{ ok: true, value }` or
`{ ok: false, code, message }`) and validate their input with the exported zod
schemas.

```ts
const service = new ControlPlaneService({
  store: new ControlPlaneStore({ dir: controlPlaneDirectory() })
})

await service.openInstallation({ name: 'Impulse Labs' })
await service.getInstallation(installationId)

await service.createNamespace(installationId, { name, owner: { name, kind } })
await service.listNamespaces(installationId, actorId)
await service.getNamespace(installationId, namespaceId, actorId)

await service.defineAgent(installationId, namespaceId, actorId, { name, spec })
await service.updateAgent(installationId, namespaceId, actorId, { agentId, spec })
await service.getAgent(installationId, namespaceId, actorId, agentId)
await service.listRevisions(installationId, namespaceId, actorId, agentId)

await service.deployRevision(installationId, namespaceId, actorId, {
  agentId, revision, driver, target
})
await service.rollbackRevision(installationId, namespaceId, actorId, {
  agentId, toRevision, driver, target
})
await service.listDeployments(installationId, namespaceId, actorId, agentId?)

await service.createServicePrincipal(installationId, namespaceId, actorId, { name, kind })
await service.bindRole(installationId, namespaceId, actorId, { principalId, role })
await service.listRoleBindings(installationId, namespaceId, actorId)
await service.checkPermission(installationId, namespaceId, actorId, { principalId, permission })

await service.listAudit(installationId, namespaceId, actorId, limit?)
```

The production singleton is `controlPlaneService()`; tests inject a store
rooted at a temporary directory.

## Intended CLI

Not wired in this slice. The command tree would be a thin argument parser over
the same service calls:

```
selfimpulse control-plane install open --name "Impulse Labs"

selfimpulse control-plane namespace create --name Engineering --owner Ada
selfimpulse control-plane namespace list --actor sp_...
selfimpulse control-plane namespace show ns_...

selfimpulse control-plane agent define --namespace ns_... --name Reviewer --spec spec.json
selfimpulse control-plane agent update --namespace ns_... --agent agt_... --spec patch.json
selfimpulse control-plane agent show --namespace ns_... --agent agt_...

selfimpulse control-plane revision list --namespace ns_... --agent agt_...
selfimpulse control-plane deploy --namespace ns_... --agent agt_... --revision 2 \
  --driver dry-run --target local://slot-a
selfimpulse control-plane rollback --namespace ns_... --agent agt_... --to 1 \
  --driver dry-run --target local://slot-a
selfimpulse control-plane deployment list --namespace ns_... --agent agt_...

selfimpulse control-plane principal create --namespace ns_... --name deploy-bot
selfimpulse control-plane role bind --namespace ns_... --principal sp_... --role operator
selfimpulse control-plane role check --namespace ns_... --principal sp_... --permission agent.deploy
selfimpulse control-plane audit list --namespace ns_... --limit 50
```

Every command that acts inside an existing namespace takes `--actor`, which
must be a principal in that namespace. There is no global "skip RBAC" flag.

## Deliberately out of scope

- No renderer work and no agent execution: the validated IPC/preload surface
  exists (nine channels), but no page consumes it yet.
- No real Kubernetes or SSH access, and no data-plane implementation.
- No HTTP API, CLI parser or long-running control-plane daemon.
- No PostgreSQL store. A desktop profile is a single-user, single-process
  filesystem; the store interface is small enough that a server deployment
  could back it with PostgreSQL later without changing the service semantics.
- No namespace archive/delete, principal disable, role unbind or installation
  reconfiguration yet; the records carry the fields so the operations can be
  added without a migration.
- Denied operations are not audited (only successful mutations are). A future
  security pass may add a separate denial trail; it must not write into a
  namespace the actor has no identity in.
- No secrets in control-plane records: revisions carry instructions and tool
  names, compute targets are identifiers, and credentials stay outside this
  layer.
