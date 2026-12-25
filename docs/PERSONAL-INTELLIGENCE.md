# Personal Intelligence

**Personal mode** is SelfImpulse's space for one individual - their life, their
knowledge, their ambitions - as distinct from an organization's operations. A
Coworker in it is bound to the `personal` engine (`src/shared/engines/personal.ts`)
and shown as **Personal Space · Personal Space · Personal life** (`ENGINE_REGISTRY` in
`src/shared/engines/index.ts`). The binding is permanent: the engine is chosen at
creation and never changes (`assertEngineUnchanged`,
`src/main/engines/policy.ts`), and the legacy `chat` task mode is only a
compatibility spelling that resolves to this engine (`engineForMode`).

Everything below is read from the current tree. What the runtime actually
enforces versus what the definition only declares is stated in
[docs/ENGINES.md](ENGINES.md) and repeated where it matters here.

## What it is for

The engine's own tagline is the shortest statement: *"Personal Space for personal
life: schedule, inbox, habits, travel, personal finances, and private
reasoning"* (`personal.ts`). In practice that means:

- **Life** - the person's own calendar, reminders, routines, errands, travel
  planning, personal documents and photos.
- **Knowledge** - private memory, notes, Library pages, saved research
  findings, skills and reference material the person curates for themselves.
- **Ambitions** - goals and plans (`goal_graph`, `update_plan`), routines and
  reminders, research trails, drafts and creative work.
- **Private reasoning** - thinking that uses the person's own memory,
  credentials and workspace, with no background path into or out of the Work
  Space.

It is not a smaller Work Space. It has no shell, no real-folder workspace
writes, no hands-off runs and no work-email, data or briefing packs (see
[What Personal cannot do](#what-personal-cannot-do)).

## Capability families (tool packs)

`personal.ts` enables the pinned `core` pack and nine optional packs (each
`userCanDisable: true`), and refuses four:

| Pack | In Personal | What it carries on disk |
|---|---|---|
| `core` | on, pinned | File reads inside the boundary (`list_files`, `read_file`, `search_files`), planning (`update_plan`, `exit_plan_mode`), `ask_user`, teammate and mandate tools, agent IAM, vault logins, subagent doors and the native mechanism tools (`goal_graph`, `run_journal`, `wake_queue`, `rewind_guard`, `outcome_verify`, …) (`src/main/engines/toolPacks.ts`). |
| `messaging` | on | No tool in `TOOL_METADATA` is mapped to this pack today, so it grants nothing in this tree. |
| `calendar` | on | `schedule_reminder`, `autonomous_schedule_routine`, `autonomous_trigger_event`, `autonomous_list_routines`, `autonomous_cancel_routine`. |
| `research` | on | `web_search`, `web_fetch`, `save_research_finding`, `list_research_findings`, `context_spine_search`, `context_spine_verify_citation`, `firecrawl_scrape_docs`, `firecrawl_crawl_docs`, `firecrawl_map_docs`, `work_discovery_scan`, `work_discovery_propose`, `rook_synthesize_research`. |
| `travel_search` | on | No tool in `TOOL_METADATA` is mapped to this pack today, so it grants nothing in this tree. |
| `photos` | on | `studio_compose_image`, `studio_stage_scene`, `studio_design_vector`, `studio_sequence_video`, `studio_mix_audio`, `studio_draft_cad`, `opendesign_compile_tokens`, `opendesign_generate_prototype`. |
| `notes` | on | `remember`, `recall_memory`, `memory_reflect`, `forget_memory`, `secure_memory`, `list_library_pages`, `read_library_page`, `review_library_page`, skill read/list/auto-save, `marketspace_*`, `attendant_*`. |
| `reminders` | on | No tool in `TOOL_METADATA` is mapped to this pack today (`schedule_reminder` is classified under `calendar`), so it grants nothing in this tree. |
| `browser` | on | `browser_open`, `browser_click`, `browser_type`, `browser_extract`, `browser_capture`, `browser_open_authenticated`, `browser_parallel_act`, `stage_*`, `proceeder_browser_search`, `proceeder_browser_open`. |
| `documents` | on | `read_document`, `read_pdf`, `read_docx`, `read_xlsx`, `pdf_info`, `convert_document`, `create_document`, `create_spreadsheet`, `create_presentation`, `create_pdf`, `craft_app_*`, `craft_pdf`, `craft_image`. |
| `data` | off | Spreadsheet and compute-driver tools stay out. |
| `email_work` | off | Work connectors (ERP and the work-email tools) stay out. |
| `briefing` | off | No briefing tools. |
| `terminal` | off | No shell, terminal jobs or machine-driving tools. |

A pack can be on and still empty: the engine allows a pack, but the pack's
tools exist only if the tool registry maps something to it
(`TOOL_METADATA`, `src/main/engines/toolPacks.ts`). That is why `messaging`,
`travel_search` and `reminders` are documented by their current state rather
than by promises.

What a task actually reaches is `effectiveTools = tool registry ∩ engine
allowed packs ∩ coworker enabled list` (`src/main/engines/effective-tools.ts`),
then the engine's runtime capabilities (`engineToolsReport`,
`src/main/agent/tools/index.ts`). The Personal belt assembled in
`personalBelt` (`src/main/agent/tools/index.ts`) includes read-only file tools,
document and creative tools, web and browser tools, memory and notes tools,
governance and teammate tools, schedule and research tools, vault tools and
subagent doors; the intersection is what removes, for example, the work-email
tools that are assembled but whose pack is off.

## What Personal cannot do

- **No shell.** `runtime.shell` is `false`, the `terminal` pack is off, and the
  Personal belt assembles no shell tools. `run_command`, `run_checks`,
  `proceeder_run`, `rook_gui_actuate`, `computer_click` and the other terminal
  tools are refused by the pack check (`evaluateToolPolicy`,
  `src/main/engines/policy.ts`).
- **No real-folder workspace writes.** `runtime.workspace` is `false`, and every
  file-mutating tool (`write_file`, `edit_file`, `delete_path`,
  `apply_code_patch`, …) requires the `workspace` capability
  (`CAPABILITY_BY_TOOL`, `src/main/agent/tools/modeGate.ts`). Personal can read
  files inside its boundary and produce artifacts in the task workspace, but it
  cannot edit the person's folders.
- **No hands-off runs.** `runtime.handsOff` is `false`, so the long-horizon
  controller does not run a task to completion unattended.
- **No team orchestration by declaration.** `orchestration` is
  `{ mode: 'single', teamAllowed: false }`; this is declared engine data (see
  [docs/ENGINES.md](ENGINES.md) for what is enforced).
- **No Work packs.** `data`, `email_work`, `briefing` and `terminal` are off.

Browser, artifacts and coding remain on: Personal browses, creates documents
and images, and can use read-only coding tools (`read_file_chunk`,
`outline_symbols`); anything that would write to a real folder is still gated by
the missing `workspace` capability.

## Model policy

`personal.ts` declares `allowFreeTierModels: true`,
`requireExplicitModelChoice: false` and `showDataLeavesDeviceIndicator: false`.

- The policy is checked at the engine IPC surface the new-Coworker UI calls
  (`ENGINE_IPC.checkModel` → `checkModelChoiceFor` / `dataLeavesDevice`,
  `src/main/engines/ipc.ts` and `src/main/engines/policy.ts`), not inside tool
  dispatch. Model facts (free tier, cloud) are optional inputs; when they are
  absent, neither refusal nor indicator can be computed.
- **No data-leaves-device indicator is not a claim that data stays on the
  device.** It means Personal never shows the indicator, even for a cloud
  model. A cloud model still sends requests off the machine; choose a local
  model if that matters. The controls that actually govern data movement are
  elsewhere - the egress proxy, sensitivity routing and the credential proxy
  described in `AGENTS.md` and `docs/SECURITY.md`.

## Approvals

`personal.ts` declares `readOnly: 'auto'`, `localReversible: 'auto_notify'`,
`outboundOrIrreversible: 'always_ask'` and `allowAlwaysForIrreversible: true`.

- Reads run automatically; local reversible changes run and notify; outbound
  and irreversible actions ask first.
- "Allow always" **may be offered** for irreversible actions in Personal -
  deliberately unlike Work, where it never is. The runtime reads this when it
  builds an approval request (`allowAlways: tool.allowAlways !== false &&
  enginePermission.allowAlways`, `src/main/agent/runtime.ts`), and a tool that
  declares `allowAlways: false` still refuses it. Pending requests expire after
  a five-minute default TTL (`DEFAULT_TTL_MS`, `src/main/approvals.ts`);
  always-allowed grants are held by the same broker.
- The engine's posture sits on top of governance, not instead of it: Nomos
  policy, permission modes, the person's own rules, the kill switch and the
  dispatch gates can all still deny or force a human.

## Limits and logging

| Fact | Personal | Work |
|---|---|---|
| `limits.maxStepsPerTask` | 120 | 200 |
| `limits.maxSpendPerTaskUsd` | 50 | 100 |
| `logging` | light, `jsonl`, 30 days | full, `jsonl`, 365 days |

The per-task limits are enforced. At the dispatch seam the runtime resolves the
task's engine and hands its `limits` to `costGuardForRun`
(`src/main/agent/runtime.ts`; `costGuardLimitsForEngine` in
`src/main/services/agentSystems.ts`): the run's Cost Guard step ceiling is the
stricter of the 512 absolute backstop and the engine's `maxStepsPerTask` (120
for Personal), and USD 50 becomes its cost limit. Landing exactly on a ceiling
is allowed; exceeding it halts the next dispatch with a typed reason. An engine
that cannot be resolved keeps the conservative defaults (512 steps, USD 25).
`budgetIncidents.evaluateEngine` can also seed a Wake Queue spend budget from
the same cap (80% warn / 100% hard stop), but no production caller is wired yet.

Logging is different: `logging` (`light`, 30-day retention) is **declared engine
data** with no consumer in the tree at the time of writing - no engine-driven
retention sweep was found. Personal's lighter `activityLog` settings section
(`personal.ts`) is the surface where the person sees their activity; the
bounded task timeline lives in `task.steps` (`MAX_STEPS` in
`src/main/agent/runtime.ts`).

## Memory and knowledge

- Memory is **per Coworker**: `memoryStore: 'per_coworker'` is the only value
  the schema admits (`src/shared/engines/schema.ts`), and each Coworker owns
  `<dataRoot>/coworkers/<coworkerId>/{workspace,memory,logs,outbox}`
  (`src/main/engines/boundary.ts`).
- The `notes` pack is the person-facing knowledge surface: `remember`,
  `recall_memory`, `memory_reflect`, `forget_memory`, `secure_memory`, Library
  pages (list/read; drafts go through `review_library_page` for approval),
  skills, the marketplace and the attendant tools.
- Nothing carries memory across the engine boundary - a new Coworker on the
  other engine starts with its own memory tree.

## Data boundary and credentials

- **Explicit grants only.** Both engines declare `defaultRoots: []` and
  `rootsRequireExplicitGrant: true`; `engineWorkspaceRoots`
  (`src/main/engines/workspace.ts`) adds the task workspace plus granted
  folders, and nothing else.
- **Credentials are namespaced.** Personal vault keys are
  `personal:<coworkerId>:<name>` (`CoworkerBoundary.credentialKey`,
  `boundary.ts`); a Work Coworker's keys are `work:<coworkerId>:<name>`, so one
  space's secrets are not even addressable from the other.
- **Cross-engine access is denied.** `CoworkerBoundary.access` refuses a path
  under a folder granted to a coworker of the other engine, even when this
  coworker also lists it, and `engineWorkspaceRoots` drops overlapping grants.
- **Deliberate copying** is `CoworkerBoundary.copyTo`, which validates both
  ends through the same boundary first - so it cannot read from or write into a
  folder held by the other engine's coworker. It is implemented and tested
  (`boundary.test.ts`); no production caller was found in this tree
  (unverified as a shipped UI action).

## Cross-space contact: the Busy/Free bridge

The only automatic contact between the spaces is the **Busy/Free availability
bridge**: anonymous busy blocks (start, end, status) projected from one space to
the other - never titles, notes or contents. The wired implementation is the
persisted `busy_blocks` table behind `publishBusyBlock` /
`queryAnonymousAvailability` (`src/main/agent/os/modeController.ts`, schema in
`src/main/agent/os/vaultStore.ts`). An in-memory `BusyFreeBridge` class also
exists in `src/main/agent/os/dualCluster.ts`, but it is not wired outside tests.

## Choosing Personal or Work

The rule the two definitions imply is: **classify by whose interests and
resources are involved, not by the topic.** The subject can be identical while
the space differs:

- Learning accounting for yourself - a course, a household budget, understanding
  a tax rule - is **Personal**: the knowledge, the money and the consequences are
  the individual's.
- Keeping a company's books, filing its returns, answering its auditor - is
  **Work**: the organization owns the records, the liability and the deadlines.
- A family calendar is Personal; a team on-call rota is Work. A hobby robot is
  Personal; a production deployment is Work.

This is a product convention, not a classifier the code enforces. The only
deterministic helper in the tree is `interceptModeMismatch`
(`src/main/agent/os/dualCluster.ts`), which flags keyword markers before a
message is sent and suggests the other space - a heuristic that can misfire on
vocabulary alone.

## Where this lives

- `src/shared/engines/personal.ts` - the Personal definition (packs, runtime,
  model policy, approvals, limits, orchestration, logging).
- `src/shared/engines/schema.ts` - the definition schema and pack ids.
- `src/shared/engines/index.ts` - registry, display names, legacy-mode mapping.
- `src/main/engines/` - enforcement: `effective-tools.ts`, `toolPacks.ts`,
  `policy.ts`, `workspace.ts`, `boundary.ts`, `settingsGuard.ts`, `ipc.ts`.
- `src/main/agent/tools/index.ts` - the Personal belt (`personalBelt`) and the
  one effective-tool report.
- `src/main/agent/tools/modeGate.ts` - runtime-capability gating, including the
  execution-time check.
