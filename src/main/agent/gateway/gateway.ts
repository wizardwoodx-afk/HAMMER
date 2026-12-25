/**
 * Tool Execution Gateway for SelfImpulse.
 *
 * Coordinates:
 * 1. Authorization + Parameter Validation
 * 2. Guardrails Safety Checks
 * 3. Human Approval where required
 * 4. Idempotency & Resource-Version Verification
 * 5. Persistent Action Journaling
 */
import { guardrails } from '../guardrails'
import { idempotencyStore } from './idempotency'
import { resourceVersionGuard, type ResourceVersionCheck } from './versionLock'
import { actionJournal, ActionJournal } from './actionJournal'
import { passportManager } from '../../sphragis/passport'
import { capabilityForTool } from '../../nomos/policy'
import { quarantineService } from '../../selfimpulse/trust/quarantine'
import { costAccounting } from '../../selfimpulse/operations/costAccounting'
import { untrustedOutputSanitizer } from '../../selfimpulse/trust/untrustedOutput'
import { flightRecorder } from '../../selfimpulse/trust/flightRecorder'
import type { ActionIds } from '../../nomos'
import type { GovernedAction } from '@shared/enterprise'

export interface GatewayExecutionRequest {
  ids: ActionIds
  tool: {
    name: string
    sideEffect: GovernedAction['sideEffect']
    risk: GovernedAction['risk']
    approval: GovernedAction['approval']
  }
  args: Record<string, unknown>
  idempotencyKey?: string
  versionCheck?: ResourceVersionCheck
  execute: () => Promise<{ content: string; isError?: boolean }>
}

export interface GatewayExecutionResult {
  content: string
  isError: boolean
  cached?: boolean
  journalEntryId: string
}

export class ToolExecutionGateway {
  /** A denial must survive a broken journal: journaling it is best-effort so
   *  the refusal itself is always the caller-visible outcome. (The
   *  pre-execution `allowed` append below stays strict — an action with no
   *  durable pre-record must not run.) */
  private async appendDeniedBestEffort(record: Parameters<typeof actionJournal.append>[0]): Promise<void> {
    try {
      await actionJournal.append(record)
    } catch (error) {
      console.warn('[gateway] could not journal a denial (denial still returned):', error)
    }
  }

  async execute(req: GatewayExecutionRequest): Promise<GatewayExecutionResult> {
    const started = Date.now()
    const idempotencyKey = req.idempotencyKey ?? idempotencyStore.generateKey(req.ids.agentId, req.tool.name, req.args)

    // -1. Quarantine & System Kill Switch Verification
    const quarantineCheck = quarantineService.canExecute(req.ids.agentId)
    if (!quarantineCheck.allowed) {
      await this.appendDeniedBestEffort({
        actionId: req.ids.actionId,
        agentId: req.ids.agentId,
        tool: req.tool.name,
        timestamp: new Date().toISOString(),
        idempotencyKey,
        argsDigest: ActionJournal.digest(req.args),
        status: 'denied',
        error: quarantineCheck.reason ?? 'Execution halted by Quarantine/Kill Switch'
      })
      return {
        content: `Error: Execution halted by Quarantine/Kill Switch: ${quarantineCheck.reason}`,
        isError: true,
        journalEntryId: req.ids.actionId
      }
    }

    // -0.5 Infinite Loop & Runaway Action Detection
    const loopCheck = costAccounting.checkAndRecordAction(req.ids.taskId, req.tool.name, req.args)
    if (loopCheck.loopDetected) {
      await this.appendDeniedBestEffort({
        actionId: req.ids.actionId,
        agentId: req.ids.agentId,
        tool: req.tool.name,
        timestamp: new Date().toISOString(),
        idempotencyKey,
        argsDigest: ActionJournal.digest(req.args),
        status: 'denied',
        error: `Infinite action loop detected (${loopCheck.count} repeated consecutive calls)`
      })
      return {
        content: `Error: Infinite action loop detected (${loopCheck.count} repeated consecutive calls). Execution halted to protect system resources.`,
        isError: true,
        journalEntryId: req.ids.actionId
      }
    }

    // 0. Diabaterion Agent Passport Authority & Revocation Verification
    const capability = capabilityForTool(req.tool.name, req.tool.sideEffect)
    const passportCheck = await passportManager.checkAuthority(req.ids.agentId, capability)
    if (!passportCheck.allowed) {
      await actionJournal.append({
        actionId: req.ids.actionId,
        agentId: req.ids.agentId,
        tool: req.tool.name,
        timestamp: new Date().toISOString(),
        idempotencyKey,
        argsDigest: ActionJournal.digest(req.args),
        status: 'denied',
        error: passportCheck.reason ?? 'The agent credential check rejected this action'
      })
      return {
        content: `Error: the agent credential check rejected execution: ${passportCheck.reason}`,
        isError: true,
        journalEntryId: req.ids.actionId
      }
    }

    // 1. Guardrails Safety Checks
    const guardrailCheck = guardrails.screenToolCall(req.tool.name, req.args)
    if (!guardrailCheck.allowed) {
      const reason = guardrailCheck.violations.map((v) => v.message).join('; ')
      await actionJournal.append({
        actionId: req.ids.actionId,
        agentId: req.ids.agentId,
        tool: req.tool.name,
        timestamp: new Date().toISOString(),
        idempotencyKey,
        argsDigest: ActionJournal.digest(req.args),
        status: 'denied',
        error: `Safety check violation: ${reason}`
      })
      return {
        content: `Tool execution blocked by safety guardrails: ${reason}`,
        isError: true,
        journalEntryId: req.ids.actionId
      }
    }

    /* An idempotency key is a promise from the caller that this exact action
     * must be performed at most once - sending an email, submitting a form. It
     * used to be invented here for every call by hashing the tool and its
     * arguments, which turned a duplicate-action guard into a general result
     * cache: a repeated read or command answered from a 30-minute-old stored
     * answer while the journal said it had run. The lookup also sat ahead of the
     * guardrails above, so the repeat skipped the safety screen too. Only a key
     * the caller actually supplied deduplicates, and only after the screen. */
    const idempotent = req.idempotencyKey !== undefined
    if (idempotent) {
      const cached = idempotencyStore.get(idempotencyKey)
      if (cached) {
        /* A key is a promise that THIS action ran once. Reusing it for a
         * different tool or different arguments must never serve the first
         * action's result as if it were this one's — refuse instead, so the
         * caller can mint a correct key rather than act on a wrong answer. */
        const argsDigest = ActionJournal.digest(req.args)
        if (cached.tool !== req.tool.name || (cached.argsDigest && cached.argsDigest !== argsDigest)) {
          return {
            content: `Error: this idempotency key was already used for a different action (${cached.tool}); refusing to serve its cached result for ${req.tool.name}.`,
            isError: true,
            journalEntryId: req.ids.actionId
          }
        }
        return {
          content: cached.result.content,
          isError: Boolean(cached.result.isError),
          cached: true,
          journalEntryId: cached.actionId
        }
      }
    }

    // 3. Resource Version Verification (Optimistic Concurrency)
    if (req.versionCheck) {
      const versionResult = await resourceVersionGuard.verifyVersion(req.versionCheck)
      if (!versionResult.valid) {
        await actionJournal.append({
          actionId: req.ids.actionId,
          agentId: req.ids.agentId,
          tool: req.tool.name,
          timestamp: new Date().toISOString(),
          idempotencyKey,
          resourceVersion: req.versionCheck.expectedVersion,
          argsDigest: ActionJournal.digest(req.args),
          status: 'denied',
          error: versionResult.error
        })
        return {
          content: `Execution aborted: ${versionResult.error}`,
          isError: true,
          journalEntryId: req.ids.actionId
        }
      }
    }

    // 4. Pre-execution Journal Append (Write-Ahead Log)
    await actionJournal.append({
      actionId: req.ids.actionId,
      agentId: req.ids.agentId,
      tool: req.tool.name,
      timestamp: new Date().toISOString(),
      idempotencyKey,
      resourceVersion: req.versionCheck?.expectedVersion,
      argsDigest: ActionJournal.digest(req.args),
      status: 'allowed'
    })

    // 5. Execute Tool — exactly once, and only this step may fail the call.
    let outcome: { content: string; isError?: boolean }
    try {
      outcome = await req.execute()
    } catch (err) {
      const durationMs = Date.now() - started
      const errorMsg = err instanceof Error ? err.message : String(err)

      await this.appendDeniedBestEffort({
        actionId: req.ids.actionId,
        agentId: req.ids.agentId,
        tool: req.tool.name,
        timestamp: new Date().toISOString(),
        idempotencyKey,
        argsDigest: ActionJournal.digest(req.args),
        status: 'failed',
        error: errorMsg,
        durationMs
      })

      return {
        content: `Tool execution failed: ${errorMsg}`,
        isError: true,
        journalEntryId: req.ids.actionId
      }
    }

    /* Post-execution recording is observational from here on: the effect has
     * ALREADY run, so a sanitizer, flight-recorder or journal failure must
     * never rewrite a completed action as "Tool execution failed" — that
     * shape invites a duplicate retry of a side effect that happened. Log
     * the recording failure and return the real outcome. */
    const durationMs = Date.now() - started
    let finalContent = outcome.content
    try {
      // Sanitize untrusted tool return against indirect prompt injection
      finalContent = untrustedOutputSanitizer.sanitizeToolOutput(req.tool.name, outcome.content).sanitizedContent
    } catch (error) {
      console.warn('[gateway] output sanitizer failed after execution; returning the tool outcome unmodified:', error)
    }

    try {
      // Record step into Flight Recorder
      flightRecorder.recordStep(req.ids.taskId, req.tool.name, req.args, finalContent)
    } catch (error) {
      console.warn('[gateway] flight record failed after execution; outcome unchanged:', error)
    }

    // Record the outcome only for the consequential calls this guards
    if (idempotent && !outcome.isError) {
      idempotencyStore.set(
        idempotencyKey,
        req.tool.name,
        req.ids.actionId,
        { ...outcome, content: finalContent },
        ActionJournal.digest(req.args)
      )
    }

    try {
      // Post-execution Journal Record
      await actionJournal.append({
        actionId: req.ids.actionId,
        agentId: req.ids.agentId,
        tool: req.tool.name,
        timestamp: new Date().toISOString(),
        idempotencyKey,
        argsDigest: ActionJournal.digest(req.args),
        status: outcome.isError ? 'failed' : 'executed',
        resultDigest: ActionJournal.digest(finalContent),
        durationMs
      })
    } catch (error) {
      console.warn('[gateway] post-execution journal failed; outcome unchanged:', error)
    }

    return {
      content: finalContent,
      isError: Boolean(outcome.isError),
      journalEntryId: req.ids.actionId
    }
  }
}

export const toolExecutionGateway = new ToolExecutionGateway()
