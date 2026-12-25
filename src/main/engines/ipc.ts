/**
 * Engine IPC: the small surface the renderer needs to ask the core what an
 * engine allows. The answers come from the same resolver the backend
 * enforces with (`resolveEngine`, `effectiveTools`, `checkSettingsPatch`,
 * `checkModelChoice`), so the UI can never offer what the core would refuse.
 */
import { z } from 'zod'
import { handleValidated } from '../ipcValidate'
import { ENGINE_IPC } from '@shared/ipc'
import {
  resolveEngine,
  EngineIdSchema,
  engineSummaries,
  type EngineEffectiveToolsView,
  type EnginePolicyCheckView,
  type EngineSummaryView
} from '@shared/engines'
import { isScopeGroupId } from '@shared/engines/scope'
import { engineScopes } from './scopeResolver'
import { checkModelChoiceFor, checkSettingsPatchFor, dataLeavesDevice } from './policy'
import { actionClassOf, packOf } from './toolPacks'
import { engineToolsReport } from '../agent/tools'

const EngineArgs = z.object({ engineId: EngineIdSchema })

/** A no-argument call: the renderer may send nothing, null, or an empty object. */
const NoPayload = z.union([z.undefined(), z.null(), z.object({})])

export function registerEngineIpc(): void {
  handleValidated(ENGINE_IPC.list, NoPayload, (): EngineSummaryView[] => engineSummaries())

  handleValidated(
    ENGINE_IPC.effectiveTools,
    EngineArgs.extend({ enabledTools: z.array(z.string().max(200)).max(500).optional() }),
    (_event, input): EngineEffectiveToolsView => {
      /* The same computation dispatch uses: the engine's packs, the
       * coworker's own list and the engine's runtime capabilities. */
      const report = engineToolsReport(input.engineId, { enabledTools: input.enabledTools })
      return {
        engineId: input.engineId,
        tools: report.tools.map((tool) => ({
          id: tool.name,
          pack: packOf(tool.name),
          actionClass: actionClassOf(tool.name)
        })),
        refused: report.refused
      }
    }
  )

  handleValidated(
    ENGINE_IPC.checkSettings,
    EngineArgs.extend({ patch: z.record(z.string(), z.unknown()) }),
    (_event, input): EnginePolicyCheckView => {
      checkSettingsPatchFor(input.engineId, input.patch)
      return { ok: true }
    }
  )

  handleValidated(
    ENGINE_IPC.checkModel,
    EngineArgs.extend({
      model: z.string().max(200).nullable().optional(),
      facts: z
        .object({ id: z.string().max(200), freeTier: z.boolean().optional(), cloud: z.boolean().optional() })
        .optional()
    }),
    (_event, input): EnginePolicyCheckView => {
      checkModelChoiceFor(input.engineId, { model: input.model, facts: input.facts })
      return { ok: true, dataLeavesDevice: dataLeavesDevice(resolveEngine(input.engineId), input.facts) }
    }
  )

  /* Settings scope: which engine a settings group belongs to, or one shared
   * value for both. The resolver is the enforcement copy - the renderer's
   * store mirrors it so the UI can never offer a scope the core refuses. */
  const ScopeGroupArgs = z.object({
    group: z.string().max(40).refine(isScopeGroupId, { message: 'unknown settings group' })
  })

  handleValidated(ENGINE_IPC.scopeGet, NoPayload, () => engineScopes.current())

  handleValidated(
    ENGINE_IPC.scopeSet,
    ScopeGroupArgs.extend({ scope: z.enum(['personal', 'work', 'shared']) }),
    (_event, input) => engineScopes.setScope(input.group, input.scope)
  )

  handleValidated(
    ENGINE_IPC.scopeSeed,
    ScopeGroupArgs.extend({ engineId: EngineIdSchema, value: z.unknown() }),
    (_event, input) =>
      /* the seeded value is the same object for both engines: whichever one
         the operator was viewing, that value becomes the shared one */
      engineScopes.seedSharedFrom(input.group, input.engineId, {
        personal: input.value,
        work: input.value
      })
  )
}
