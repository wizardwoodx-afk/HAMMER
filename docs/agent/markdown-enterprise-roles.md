# Markdown-defined enterprise roles

The main agent's delegate tool can target the governed enterprise roster from
the SelfImpulse Enterprise Agents Platform. The roles are Markdown files, so
their scope, autonomy, risk ceiling, mission, and success criteria are reviewable
in a diff instead of buried in a TypeScript object.

## Source

`scripts/gen-enterprise-agent-specs.mjs` reads the platform zip's:

- `src/agents/roles.ts` — 54 governed roles
- `src/core/task-decomposer.ts` — 5 delegation plan templates

and writes the roster under `src/main/agent/markdown/`:

| Path | Contents |
| --- | --- |
| `agents/<role-id>.md` | One role per file: frontmatter contract + role body |
| `workflows/<template-id>.md` | One delegation plan per template |
| `system/chief-of-staff.md` | The main agent's root orchestration spec |
| `roster.generated.json` | The catalog snapshot used by the tests |

The zip is extracted to a temp directory and deleted; only generated files are
committed. The snapshot names the zip as provenance.

## Use

The agent already has the tools:

- `list_markdown_agents` — list ids, titles, departments, autonomy, risk
  ceilings, tool scopes, and missions.
- `delegate_to_subagent` — pass a staff role (`research`, `verify`, `analyze`,
  `lead`, `engineering`, `security`, `finance`, `legal`, `product`,
  `operations`, `design`) **or** a markdown enterprise role id such as `ceo`,
  `ap-specialist`, or `soc-analyst`.

The runner maps a markdown role onto the `research` staff role for the typed
handoff contract, then runs the markdown system prompt and tool scope. The run
record keeps `role` (valid for old rail/guard consumers) and `markdownRole`
(the spec id). Markdown roles are read-only, bounded, and non-delegating like
every other sub-agent; the tool mapping never grants shell or browser control
unless a tool name explicitly says so.

## Format

```md
---
id: ap-specialist
title: Accounts Payable Specialist
department: Finance
reportsTo: finance-controller
autonomy: L1-supervised
riskCeiling: high
kind: role
tools:
  - sap.*
  - netsuite.*
  - dynamics365.*
mission: Match supplier invoices, manage payment runs and supplier queries.
successCriteria:
  - Every executed action carries a policy decision id
  - No policy violations recorded
  - Structured observation returned to the parent
---

# Accounts Payable Specialist

<body>
```

The parser supports scalars, inline `[a, b]` lists, and block lists. It rejects
missing ids/missions, empty tool lists on roles, duplicate ids, and malformed
frontmatter. Workflows may omit tools and success criteria.

## Regenerate

```bash
npm run gen:agent-roster -- \
  --zip "D:\path\to\SelfImpulse_Enterprise_Agents_Platform.zip" \
  --out src/main/agent/markdown
```

Hand-edits are allowed; the snapshot test checks that every zip-derived entry is
present and matches, so regenerating after a new zip is the way to pick up new
roles.

## Verify

```bash
npm run verify:agent-roster
```

This runs the roster parser/loader tests, the enterprise-role resolution tests,
the handoff-mapping tests, the full runner integration test, and the
delegate-tool contract tests (41 tests).