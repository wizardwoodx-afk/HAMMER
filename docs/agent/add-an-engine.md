# Add an engine

An Engine is one validated `EngineDefinition` (`src/shared/engines/schema.ts`).
Two ship today: `personal` (Personal Space) and `work` (Work Space), defined
in `personal.ts` and `work.ts`. See `docs/ENGINES.md` for the model.

## Steps

1. **Schema** - add the id to `EngineIdSchema` and `ENGINE_IDS` in
   `src/shared/engines/schema.ts`. `ENGINE_IDS` order is the display order.
2. **Definition** - create `<id>.ts` beside `personal.ts` / `work.ts`, export a
   `parseEngineDefinition({...})` result. Every field is required: `tone`,
   `ui` (settings sections, hidden settings, new-coworker card), `toolPacks`
   (must enable `core`), `dataBoundary`, `runtime`, `modelPolicy`,
   `approvals`, `limits`, `orchestration`, `logging`. Use `extends: '<parent>'`
   only if the engine should inherit and override.
3. **Registry** - add the display name/role to `ENGINE_REGISTRY` and the
   definition to `DEFINITIONS` in `src/shared/engines/index.ts`. Display names
   live only there; never use them in logic or storage.
4. **Tool metadata** - any tool pack the engine uses must exist in
   `TOOL_PACK_IDS` and be mapped per tool in `src/main/engines/toolPacks.ts`.
5. **Tests and docs** - `src/shared/engines/engines.test.ts` pins the shipped
   id list (`['personal', 'work']`), so update it with the new engine; add the
   engine to `docs/ENGINES.md`, and to `AGENTS.md` if the model itself changed.
6. **Verify**:

       npm run typecheck
       npx vitest run src/shared/engines src/main/engines

   `engineDefinitionProblems` catches extends cycles, an unknown parent, a
   setting both hidden and visible, and a missing core pack.

## Rules

- The engine is chosen at creation and immutable after: never add an update
  path for `engineId`. `assertEngineUnchanged` is the guard.
- Never copy one engine's data into another: the boundary denies cross-engine
  access.
- A hidden setting is enforced server-side (`checkSettingsPatch` through
  `assertSettingsWriteAllowed`), not just hidden in the UI.
