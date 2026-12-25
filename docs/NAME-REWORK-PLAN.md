# Name rework plan

Status: proposed, with a few items since completed. The safe, high-confidence
identity fixes (duplicate `APP_NAME`, mojibake, fleet headers, truncated seat names,
brand-doc paths) are done, item 03 is reduced to one avatar component (the
`chat/agent-avatar.tsx` copy is gone), and item 08's duplicate fleet roster was
renamed `FLEET_ROSTER` in `src/main/coworkers/fleet/crossindustry.ts` while the
dead fleet barrel was archived. The remaining items change user-visible labels,
on-disk names, or public exports and therefore need one owner decision each.

The rule that judges every item is the constitution's naming law (AGENTS.md):
**feature-related names only** - no external product or system names in source,
tests, UI, or docs - and one vocabulary, not several spellings of the same thing.

## Decision table

| # | Item | Where it lives now | Proposal | Blast radius |
|---|---|---|---|---|
| 02 | Primary agent name | `DEFAULT_AGENT_NAME = 'SelfImpulse'` (`src/shared/identity.ts`), `'Captain'` (`src/main/agent/*`), `'knight'`/`'impulse'` (`src/main/backend/runner.ts`) | Pick one primary name and derive the rest | Prompt text, runtime ids, audit records |
| 03 | Three `AgentAvatar` components | `app/components/chat/agent-avatar.tsx`, `app/components/os/modules/agents/agent-avatar.tsx`, `app/components/os/primitives/index.tsx:186` | Keep one primitive, make the two rich ones wrappers | Renderer only |
| 05 | CoWork identity inside Co-Think | `.cowork-staging`, `.cowork-backups`, `.cowork-capsules`, `.cowork-undo-*` under `src/main/cothink/**` | Rename the on-disk prefixes to the product's own vocabulary | Disk format - needs a migration |
| 06 | Provider naming policies | `src/shared/providerPresets.ts`, `src/shared/modelCatalog.ts`, `src/main/backend/provider.ts` | One provider-id policy: internal ids neutral, display names in one table | Settings, stored provider ids |
| 07 | DepartmentId flattening | branded `DepartmentId` (`src/shared/contracts/ids.ts:49`) vs literal union (`src/renderer/.../lib/types/selfimpulse.ts:158`) | Renderer reads the shared branded type | Types only |
| 08 | Rival org charts | `COMPANY_ROSTER` in `src/main/services/companyRoster.ts` and again in `src/main/coworkers/fleet/crossindustry.ts:175` | One roster authority; the fleet roster derives from it | Company bootstrap, fleet |
| 09 | Agent-name split-brain | `agentName` in `src/shared/types.ts:618,650,2740,2753` plus `DEFAULT_AGENT_NAME` | One resolver (`resolveAgentName`) for every surface | Prompts, UI |
| 10 | Knight leftovers | `x-knight-token` (`channels.ts:657`), `persist:knight-browser` (`browser.ts:2039`), `'knight'` provider id (`facade.ts:41`, `work.ts:115`, `provider.ts:209`, `backend/index.ts:426`), `agentId === 'knight'` (`runner.ts:159,746`) | Keep legacy wire/partition strings as aliases; remove the name from new code | Stored sessions, credentials |
| 15 | Tier vocabularies | fleet `tier: "frontier"`, `RoutingTier`, `PrivacyTier`, `LicenseTier`, browser `BrowserTier`, risk tiers | One tier word per axis; document the axes | Many modules |
| 16 | Captain | `src/main/agent/engine.ts` (`CaptainState`), tests, `sphragis/passport.ts:40` | Decide whether Captain is the primary agent's public name | Runtime ids, tests |
| 18 | Theme drift | brand doc says six themes `jet/eclipse/onyx/salt/mist/chalk`; `app/lib/themes.ts` ships 22 ids (`graphite`, `paper`, `obsidian`, ...) | Brand doc references the real theme ids or stops naming them | Docs + theme picker |
| 19 | Skill id conventions | `SkillId` brand (`shared/contracts/ids.ts:51`), `skl` prefix (`shared/sovereign.ts:621`), kebab-case slugs in `teammate-skills/**` | One id grammar: branded prefix for records, kebab slug for folders | Skill storage |
| 21 | Space / workspace overload | "Personal Space"/"Work Space" (engines) vs a task's workspace folder | Reserve "Space" for engines, "workspace" for folders | UI copy |
| 22 | Chief of Staff | `companyRoster.ts:52`, `fleet/dept-strategy.ts:13`, `agent/subagents/roles.ts:195`, `enterprise/agents/templates/meeting-chief-of-staff.ts`, `team-stack.ts:109` ("Life Chief of Staff") | One seat named Chief of Staff; role labels are "lead", not a second seat | Org chart, prompts |

## 02 - The primary agent's name

**Collision.** The lead agent answers to at least four names: `SelfImpulse`
(`DEFAULT_AGENT_NAME`), `Captain` (`CaptainState` in `src/main/agent/engine.ts`,
`agentId: 'Captain'` in `src/main/sphragis/passport.ts:40`), and the legacy
`knight`/`impulse`/`selfimpulse` ids accepted in `src/main/backend/runner.ts:159,746`.

**Direction.** Decide one of two shapes:

1. **Product-named**: the lead agent is "SelfImpulse"; `Captain` becomes an internal
   constant (or is retired to a role label).
2. **Role-named**: the lead agent is "Captain" in UI and prompts; `SelfImpulse` is only
   the product.

Shape 1 matches `identity.ts` and the prompt tests (`src/main/agent/prompt.test.ts`
asserts no "Knight" in a default prompt). Shape 2 matches the runtime ids already in
tests and audit records.

**Do not** rename both at once. Pick one, keep the other as an alias, and let stored
records resolve through the alias.

**Proof.** `prompt.test.ts`, `runtime.test.ts`, `sphragis.test.ts`, plus an audit-ledger
fixture that still resolves old `Captain` records.

## 03 - Three AgentAvatar components

**Collision.** `AgentAvatar` is exported three times with different props:
`app/components/chat/agent-avatar.tsx:94`,
`app/components/os/modules/agents/agent-avatar.tsx:94`, and
`app/components/os/primitives/index.tsx:186`. `agent-face.tsx` already aliases one as
`GlyphAvatar`.

**Direction.** Keep the primitive (`os/primitives`) as the only drawing layer. The two
domain avatars keep their presence/status logic but render through the primitive. No
component gets deleted; the duplicates become thin wrappers.

**Proof.** `agent-avatar.test.tsx`, plus a visual pass over the sidebar and agent detail.

## 05 - CoWork identity inside Co-Think

**Collision.** The personal engine's tooling writes Work-named internal directories:
`.cowork-staging`, `.cowork-backups`, `.cowork-capsules` (`src/main/cothink/policy/src/path-policy.ts:17-19`),
`.cowork-undo-*` (`storage/src/undo-ledger.ts:146`), and the `cowork-tools-1.0.0` provenance
version (`tools/src/fs/fs-tools.ts:24`).

**Direction.** Rename to neutral, product-owned names (for example `.si-staging`,
`.si-backups`, `.si-capsules`). This is a **disk-format change**: every ignore list
(`fs-capability.ts`, `storage/src/indexer.ts`, `storage/src/watch.ts`), the path policy,
and any existing workspace on disk must keep working. Write a migration that recognises
the old names on read and writes the new ones, and keep the old names in the ignore
lists forever (an old workspace must never leak its staging dir into the index).

**Proof.** `path-policy.test.ts`, `diff-writer.test.ts`, `policy-engine.test.ts`, plus a
fixture workspace containing old `.cowork-*` directories.

## 06 - Provider naming policies

**Collision.** Provider ids mix styles: bare ids (`deepseek` in `providerPresets.ts:31`),
hyphenated (`github-models`:175), vendor names in `modelCatalog.ts`, and Copilot-shaped
headers still sent under the `knight` integration id (`backend/provider.ts:209`,
`backend/work.ts:115`, `backend/index.ts:426`).

**Direction.** One policy, written down: internal provider ids are neutral lowercase
kebab; a vendor's own name may appear only in the display-name table and in credential
labels. Wire headers that a third-party service requires stay as they are (they are
protocol, not branding) but get a comment saying so.

**Proof.** `providerPresets` tests, a settings round-trip, and a grep that the vendor
name appears only in the display table.

## 07 - DepartmentId flattening

**Collision.** Two type definitions: the branded `DepartmentId` in
`src/shared/contracts/ids.ts:49` and a ten-member literal union in
`src/renderer/src/app/lib/types/selfimpulse.ts:158` (engineering, product, design,
growth, sales, support, operations, finance, legal, people). The company charter has
thirteen departments; the renderer union knows ten.

**Direction.** The renderer re-exports the shared branded type (with a narrow literal
for the UI's known departments if it needs autocomplete). No value changes - `DepartmentId`
is a string brand.

**Proof.** `npm run typecheck` on both processes.

## 08 - Rival org charts

**Collision.** `COMPANY_ROSTER` is exported twice: `src/main/services/companyRoster.ts:29`
(validated `CompanyPosition[]`, 50+ seats, used by bootstrap and IPC) and
`src/main/coworkers/fleet/crossindustry.ts:175` (`FleetProfile[]`, re-exported by
`fleet/index.ts:480` with `COMPANY_ROSTER_SIZE`). Same name, different element type,
different org.

**Direction.** Rename the fleet one (`FLEET_ROSTER` / `FLEET_ROSTER_SIZE`) and say in its
header that it is the fleet catalogue, not the company charter. If the two are meant to be
the same org, that is a larger merge and needs its own decision - the plan's default is
"rename, then compare".

**Proof.** `companyCharter.test.ts`, `companyRoster.test.ts`, `fleet` boot validation.

## 09 - Agent-name split-brain

**Collision.** `agentName` is carried as a plain string in several contracts
(`src/shared/types.ts:618,650,2740,2753`) while the app also has
`DEFAULT_AGENT_NAME`/`resolveAgentName` (`identity.ts`). Some writers store the
configured name, some store the product name, some leave it empty.

**Direction.** Every writer goes through `resolveAgentName`; contracts keep
`agentName: string` (already resolved) and never `undefined` at rest. Add one test that a
record written without a name reads back as the default.

**Proof.** `identity` tests + a round-trip fixture per contract.

## 10 - Knight leftovers

**Collision.** The retired name survives in real interfaces:
`x-knight-token` header (`src/main/services/channels.ts:657`), Electron partition
`persist:knight-browser` (`src/main/services/browser.ts:2039`), provider id `'knight'`
(`src/main/selfimpulse/bridge/facade.ts:41`), `Copilot-Integration-Id: 'knight'`
(`backend/work.ts:115`, `backend/provider.ts:209`, `backend/index.ts:426`), and agent-id
checks (`backend/runner.ts:159,746`).

**Direction.** Split into four classes:

1. **Legacy persisted** (browser partition): keep reading the old partition, migrate
   cookies to the new one, never delete the old data silently.
2. **Legacy wire** (inbound header alias): accept both, emit only the new one.
3. **Third-party protocol** (`Copilot-Integration-Id`): leave the value, comment why.
4. Everything else: rename.

**Proof.** A browser-session fixture that still finds the old partition, a channel test
that accepts both headers, and `npm run typecheck`.

## 15 - Tier vocabularies

**Collision.** "Tier" means at least six different things: fleet seniority
(`tier: "frontier"` on a `FleetProfile` in `dept-*.ts`), model capability labels
(`frontier: 'Frontier'` in `src/shared/providerPresets.ts:213`), model routing
(`RoutingTier` in `src/shared/osContracts.ts:2`), privacy (`PrivacyTier`:3), licence
(`LicenseTier`, `src/main/antitamper/license.ts`), browser capability (`BrowserTier`),
and risk (`SelfImpulseRiskTier`, `src/shared/selfimpulseCowork/contracts.ts:20`).

**Direction.** Do not merge them - they are different axes. Give each a qualified name
(`ModelRoutingTier`, `PrivacyTier`, `LicenseTier`, `BrowserTier`, `RiskTier`,
`FleetSeniority`) and a one-line doc comment. Renaming a type is type-only; renaming a
stored string value is a migration and is out of scope here.

**Proof.** `npm run typecheck`; no stored values change.

## 16 - Captain

Covered by 02. If the owner picks the product-named shape, `CaptainState` becomes
`AgentTurnState` and `agentId: 'Captain'` becomes the resolved primary name, with the old
id kept as an alias in the ledger. If the owner picks the role-named shape, `identity.ts`
gains `PRIMARY_AGENT_NAME = 'Captain'` and the UI stops saying SelfImpulse for the agent.
This item is blocked on 02 - it is the same decision seen from the runtime side.

## 18 - Theme drift

**Collision.** `resources/brand/SELFIMPULSE_BRAND.md` says "the six themes - jet,
eclipse, onyx, salt, mist, chalk - are locked", but the renderer ships 22 themes in
`src/renderer/src/app/lib/themes.ts:34` (`graphite`, `paper`, `obsidian`, `amoled`,
`sepia`, `ember`, `evergreen`, `noir-rose`, `porcelain`, `oxblood`, `kyoto`, `glacier`,
`gilt`, `abyssal`, `mimosa`, `midnight-orchard`, `dragonfruit`, `aqua-splash`,
`french-press`, `copperstone`, `meadowland`, `chocolate-plum`). None of the six named
themes exist by those ids.

**Direction.** The brand doc is about achromatic identity, so it should stop enumerating
theme ids: say "every theme in `app/lib/themes.ts` is achromatic for brand purposes"
and keep the light/dark contrast tables. If the six names are real elsewhere, map them
to the real ids in one table. `themes.test.ts` already pins the id list.

**Proof.** `themes.test.ts`, and a read of the brand doc against it.

## 19 - Skill id conventions

**Collision.** Skills carry at least three id spellings: a branded `SkillId` (`skl`
prefix, `src/shared/contracts/ids.ts:51`, `src/shared/sovereign.ts:621`), kebab-case
directory slugs (`teammate-skills/<id>/<slug>/SKILL.md`), and display names in the
skills hub.

**Direction.** Write the grammar down: a record id is `skl_<ulid>` (branded); a
filesystem slug is lowercase kebab and is the only thing a path uses; a display name is
free text. Conversion functions live in one module. No stored id changes.

**Proof.** `manifest.test.ts`, `signing.test.ts`, plus a round-trip test slug ↔ record id.

## 21 - Space / workspace overload

**Collision.** "Space" is the engine's word ("Personal Space", "Work Space") and also
colloquially a folder ("workspace"). `ModeCapabilities.workspace` means a real folder on
disk; `workspace-badge.tsx` shows an engine name.

**Direction.** Reserve **Space** (capital S) for engines; use **workspace** only for the
folder a task runs in. Copy pass: engine pickers say "Personal Space"/"Work Space",
folder pickers say "workspace". No code identifiers change in this pass.

**Proof.** A grep of user-visible strings in the renderer.

## 22 - Chief of Staff

**Collision.** "Chief of Staff" is a company seat (`src/main/services/companyRoster.ts:52`,
`src/main/coworkers/fleet/dept-strategy.ts:13` - Cass Orchestrator), a sub-agent role
label (`src/main/agent/subagents/roles.ts:195`), an enterprise spawn template
(`src/main/enterprise/agents/templates/meeting-chief-of-staff.ts`), and a renderer label
("Life Chief of Staff", `assemblers/team-stack.ts:109`).

**Direction.** The company seat keeps the title. The sub-agent role label becomes
"lead" (the file already says `lead` is the chief-of-staff voice). The enterprise
template is a meeting role and should be named for the meeting, not the seat. The
team-stack label is a different product surface - either map it to the seat or name it
plainly ("Personal assistant"). One title, one owner.

**Proof.** `companyRoster.test.ts`, `runner.test.ts` (`chief-of-staff voice` assertion),
and a grep that "Chief of Staff" appears once as a seat title.

## Deferred part of the engine vocabulary fix (NAME-01)

The registry is now the single source for the full display names:
`src/shared/engines/index.ts` `ENGINE_REGISTRY`, `MODE_PRESENTATION` derives its
labels from it, and `engines-tab.tsx` reads `engineDisplayName` instead of repeating
"Personal Space"/"Work Space". Three renderer sites still hardcode **short** forms
that the registry does not have, and changing them would change what the person sees:

| Site | Current label | Why it is deferred |
|---|---|---|
| `app/components/os/modules/home/composer-controls.tsx:255-258` | `Think` / `Work` | Short verbs, not engine names. Needs a `shortLabel` on the registry, or stays a verb. |
| `app/components/os/modules/settings/engines-tab.tsx:257-261` | `Personal` / `Work` / `Shared` | Scope pills, intentionally short. Needs `shortLabel` or stays. |
| `app/components/os/modules/agents/agent-detail.tsx:173` | `Co-Work` / `Co-Think` | Role words from `ENGINE_REGISTRY.role`. Parsing the role string is worse than a field. |

**Proposed fix**: add `shortLabel` (for example "Personal"/"Work") and `roleLabel`
("Co-Think"/"Co-Work") to `EngineRegistryEntry`, then point all three sites at
`useEngines().engineFor(id)` through the existing bridge. That keeps every visible
label byte-identical while removing the last hardcoded copies. It is deferred because
it changes the registry's public shape (shared by main, preload and renderer) and
deserves its own review.

## Reported, not edited (owned elsewhere)

- `docs/ARCHITECTURE.md:33` and `README.md:23` say **ProceedWork** for what the code
  calls **Proceeder** (`src/main/services/proceeder.ts`). Both files belong to another
  agent in this pass; the rename is one word in each.
- `src/main/coworkEngine/engine/ops/system-report.ts:29` declares its own
  `APP_NAME = 'Co-Work Engine'`, a fourth app-name constant outside the identity
  module. It is engine-internal report text and was not touched here; it belongs to
  the CoWork identity item (05).
