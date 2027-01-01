# Markdown-defined enterprise agents

The main agent's delegate tool can now target the enterprise roster from the
SelfImpulse Enterprise Agents Platform. The roster lives as Markdown so the
governed roles are reviewable, diffable, and editable without touching code.

## Source and generation

`scripts/gen-enterprise-agent-specs.mjs` reads the platform zip's
`src/agents/roles.ts` (54 roles) and `src/core/task-decomposer.ts` (5 workflow
templates) and writes:

- `agents/<role-id>.md` — one governed role per file
- `workflows/<template-id>.md` — one delegation plan per template
- `system/chief-of-staff.md` — the main agent's root spec
- `roster.generated.json` — the catalog snapshot the tests check against

Regenerate after pulling a newer zip:

```bash
node scripts/gen-enterprise-agent-specs.mjs \
  --zip /path/to/SelfImpulse_Enterprise_Agents_Platform.zip \
  --out src/main/agent/markdown
```

The zip is extracted to a temp directory and removed; only the generated files
are committed. The snapshot records the zip as the provenance.

## Spec format

```md
---
id: ceo
title: Chief Executive Agent
department: Executive
reportsTo: board
autonomy: L2-batched
riskCeiling: critical
kind: role
tools:
  - "*"
mission: Own the company objective...
successCriteria:
  - Every executed action carries a policy decision id
---

# Chief Executive Agent

<body>
```

The parser supports a small YAML subset: scalars, inline `[a, b]` lists, and
block lists. It rejects missing ids, missing missions, empty tool lists on
roles, duplicate ids, and malformed frontmatter. Workflows may have an empty
tool list and no success criteria.

## Runtime

- `loader.ts` imports every spec with Vite's `import.meta.glob` at build time
  (`?raw`), parses it, and caches the roster. The `.md` files remain the
  source; the bundle carries their text.
- `definition.ts` maps a spec to the app's `SubagentRoleDefinition`, mapping
  connector tool patterns to read-only categories (`read`, `web`, `documents`,
  `workspace`; never shell unless a tool name says so).
- `runner.ts` `resolveRunRole` files a markdown role under the `research` staff
  role for the typed handoff contract, runs the markdown system prompt and tool
  scope, and records `markdownRole` on the run. Existing app staff roles and
  old run records keep working unchanged.
- `list_markdown_agents` exposes the roster to the model; `delegate_to_subagent`
  accepts either a staff role or a markdown role id.

## Tests

```bash
npx vitest run src/main/agent/markdown src/main/agent/subagents src/main/agent/tools/subagentTool.test.ts --maxWorkers=2
```

The roster test checks the 54 generated roles and the snapshot, the root spec,
the workflow count, definition mapping, and the unknown-id fallback.