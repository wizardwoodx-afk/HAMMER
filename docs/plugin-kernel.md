# Plugin kernel

Status: **loaded at boot**. The kernel and its first-party plugins live in
`src/main/agent/plugins/` and are unit-tested. `startPluginHost()` loads the
builtin set at startup and `stopPluginHost()` disposes it on quit, and the
plugin tools join the built-in belt in `src/main/agent/tools/index.ts`.
`runtime.ts` does not call the kernel's policy gate yet, so the decision path
stays with Nomos until an integration change is made deliberately (see
[Adoption](#adoption-in-runtimets)).

## Why a kernel

SelfImpulse grows by attaching behavior to seams: tools, hooks, settings
surfaces. Without a kernel, each new attachment is another edit to a central
file, and there is no uniform answer to "what happens when this piece is
removed or fails to start?".

The plugin kernel makes three promises instead:

1. **A plugin is a unit of composition.** It declares an id, a version, what it
   depends on and what capabilities it provides/requires.
2. **Every registration is reversible.** `ctx.effect`, `ctx.hook` and
   `ctx.provide` all return a disposer, and the kernel owns them.
3. **Failure is contained.** A plugin that throws is rolled back and reported;
   a bad dependency graph is refused before anything runs.

This is a microkernel shape: plugins contribute services, typed events and
reversible effects to a shared context, and the agent loop itself is one of the
plugins. We implement the smallest useful version, in this
repository's style, as an independent implementation with no
microkernel dependency and no copied code. See [Design notes](#design-notes).

## Concepts

| Concept | Meaning here |
| --- | --- |
| **Manifest** | `{ id, version, dependencies?, provides?, requires? }`. Ids are namespaced strings (`selfimpulse.builtin.settings-panel`). |
| **Plugin** | A manifest plus `setup(ctx)`. Setup is the only entry point. |
| **Capability** | A named value in the kernel's table (`tools.registry`, `audit.trail`). Plugins read them with `ctx.require<T>(name)` instead of importing singletons. |
| **Effect** | Any registration with a disposer. The kernel unwinds effects in reverse.
| **Hook** | An ordered handler on a kernel event (`policy:decide`, `tool:before-execute`, `plugin:loaded`, ...). |
| **Seam** | A narrow interface a plugin attaches to. The kernel defines `PluginToolRegistry`, `PluginPanelRegistry` and `AuditTrail`; the host supplies the implementation as a capability. |

## API

```ts
import { PluginKernel, HookOrder, type Plugin } from './plugins'

const kernel = new PluginKernel({
  hostCapabilities: { 'tools.registry': toolRegistry },
  policyAuthorities: ['selfimpulse.builtin.event-hooks'],
  logger
})

kernel.register(plugin)          // duplicate/empty ids refused
const report = kernel.load()     // validates, then loads in dependency order

kernel.on('tool:after-execute', handler, { order: HookOrder.Observer })
kernel.decidePolicy({ tool, args, risk })       // monotonic policy fold
kernel.decideTool({ tool, args, risk })         // policy, then restrictions only
kernel.notifyToolResult(call, result)

kernel.dispose()                 // reverse load order, reverse effects
```

`PluginContext` given to `setup`:

| Member | Contract |
| --- | --- |
| `effect(setup)` | Runs `setup` now, owns its disposer. |
| `hook(event, handler, { order })` | Ordered handler; removed on unload. |
| `provide(capability, value)` | Publishes a capability; duplicates refused. |
| `require<T>(capability)` | Reads a capability or throws. |
| `log(level, message)` | Namespaced diagnostics; never throws. |

`load()` returns a `LoadReport` of `loaded`, `failed` and `skipped` ids.

## Lifecycle and failure semantics

Validation runs **before** any setup:

- duplicate plugin id, empty id/version, or a self-dependency: refused at
  `register()`;
- missing dependency, dependency cycle, missing capability, duplicate
  capability: refused by `load()` with a `PluginKernelError` carrying a stable
  `code` and nothing started. Cycles report the path (`a -> b -> a`).

During loading, in dependency order:

- a plugin whose `setup` throws is marked `failed`, **its effects are unwound
  in reverse**, and the error is reported in the load report;
- plugins that depend on a failed (or skipped) plugin are marked `skipped` and
  never run;
- independent plugins still load, so one bad subtree does not take the kernel
  down.

Disposal:

- `dispose()` unloads active plugins in **reverse load order**, and each
  plugin's effects in reverse registration order;
- every disposer is attempted even if one throws; failures are collected into
  one `AggregateError` afterwards;
- the hook bus and capability table are cleared, and a second `dispose()` is a
  no-op.

## Hook ordering and security authority

Hooks run by `(order, registration sequence)`. Bands:

| Band | Value | Who may use it |
| --- | --- | --- |
| `HookOrder.Security` | -1000 | host-trusted ids only |
| `HookOrder.Governance` | -500 | host-trusted ids only |
| `HookOrder.Default` | 0 | anyone |
| `HookOrder.Enrichment` | 500 | anyone |
| `HookOrder.Observer` | 1000 | anyone |

"Host-trusted" means listed in `PluginKernelOptions.policyAuthorities`. A
manifest claiming `provides: ['security.policy']` is a claim, not an
authority: the hook registration is refused unless the host granted the id.

Security decisions can never be overridden:

- `policy:decide` is dispatched only through `decidePolicy()`; `emit()` refuses
  it. Verdicts fold monotonically (`allow < escalate < deny`), so a handler
  returning `allow` after a `deny` changes nothing.
- `tool:before-execute` runs only when policy allowed the call. Its
  adjustments merge with AND/OR: a handler can deny or escalate further, but
  `allow: true` cannot lift a denial and `escalate: false` cannot clear an
  escalation.
- A throwing policy handler contributes a **denial** (fail closed).
- Dispatch payloads are frozen, so one handler cannot mutate what the next
  one sees.

This ordering layer is not a replacement for Nomos. The real gate remains
`src/main/agent/governed.ts` plus Nomos/Sphragis; the plugin policy fold only
decides what plugins may see and in which order. A future integration must
keep Nomos authoritative and treat this fold as pre-filtering.

## Seams and demo plugins

The kernel defines the narrow interfaces; the host supplies the objects:

- `PluginToolRegistry` (`tools.registry`) - wraps the tool array
  `getBuiltinTools()` already assembles in `src/main/agent/tools/index.ts`.
  Registration is reversible and refuses duplicate names, so a plugin cannot
  shadow a built-in.
- `PluginPanelRegistry` (`panels.registry`) - settings-panel descriptors as
  **data**. A plugin cannot inject UI code; the renderer decides how to draw a
  descriptor.
- `AuditTrail` (`audit.trail`) - published by the demo observer so another
  plugin can read activity without importing it.

Three first-party plugins prove the seams:

| Plugin | Depends on | Requires | Contributes |
| --- | --- | --- | --- |
| `selfimpulse.builtin.event-hooks` | - | - | `audit.trail`, `security.policy`; policy hook (high risk → escalate), tool and lifecycle observers |
| `selfimpulse.builtin.tool-contribution` | event-hooks | `tools.registry`, `audit.trail` | the read-only `plugin_surface_summary` tool |
| `selfimpulse.builtin.settings-panel` | - | `panels.registry` | the "Plugins" settings-panel descriptor |

`builtinPlugins()` returns them in an order that is deliberately **not** load
order; the kernel sorts by dependency.

## What this slice leaves out

The reference architecture goes further than this slice on purpose. Not
implemented here, and why:

- **Profiles and bundles** (named compositions layered over a base set). Our
  kernel takes one registered set; layering can be added as a `PluginKernel`
  input later without changing plugin contracts.
- **Hot reload / HMR.** `load()` is one-shot; a disposed kernel is finished.
- **Isolation realms** (per-scope service overrides). There is one capability
  table per kernel; a second kernel instance is the current isolation story.
- **Async effects.** Disposers are synchronous in this slice, matching the
  synchronous main-process registries they wrap. `dispose()` collects errors
  but does not await promises.
- **The agent loop as a plugin.** Once `runtime.ts` adopts the kernel, the loop
  is the natural next plugin. It is not part of this change.

## Adoption in `runtime.ts`

Not applied in this slice. The integration would be an adapter, not a rewrite:

```ts
// Sketch only - runtime.ts is unchanged.
const kernel = new PluginKernel({
  hostCapabilities: {
    'tools.registry': toolRegistryAdapter(assembledTools),
    'panels.registry': panelRegistry
  },
  policyAuthorities: [EVENT_HOOKS_PLUGIN_ID],
  logger
})
for (const plugin of builtinPlugins()) kernel.register(plugin)
kernel.load()
// per turn:
const gate = kernel.decideTool({ tool: tool.name, args: rawArgs, risk: tool.risk })
// tool execution remains in the existing governed path
// on app shutdown:
kernel.dispose()
```

Adoption requires: (1) a tool-registry adapter over the existing assembly,
(2) a decision how `decideTool` feeds `executeGovernedTool` without weakening
Nomos, (3) a renderer surface for panel descriptors. The kernel is now loaded
at boot (see Status), but `runtime.ts` still does not call `decideTool`; until
the adapter exists, the gate remains Nomos's.

## Tests

`npx vitest run src/main/agent/plugins` covers:

- `kernel.test.ts` - load order, duplicate ids, missing dependency, cycles,
  missing/duplicate capabilities, rollback on setup failure, dependent
  skipping, reverse disposal, no leaked registrations, aggregated disposal
  errors, post-load registration refusal, capability handoff, lifecycle
  events, frozen manifests.
- `events.test.ts` - band/registration ordering, idempotent removal, observer
  error isolation, secured-event refusal, policy monotonicity, fail-closed
  errors, tool-gate short-circuit and tightening, frozen payloads, disposal
  during dispatch.
- `builtin.test.ts` - dependency order, live tool read of registry + trail,
  escalation that an observer cannot clear, fail-closed load without policy
  authority, full cleanup on dispose.

## Design notes

The architecture uses established microkernel principles:
context/service injection by name, plugin manifests with dependency
declarations, reversible effects, ordered event handlers and profile-style
composition. This module is an independent implementation.
