import { CognitiveLedger } from './cognitiveLedger'
import type {
  ActionModality,
  CoworkSessionStatus,
  CoworkStepResult,
  HumanInterventionRequest,
  KineticInputEvent
} from './types'
import { KineticActuator } from './kineticActuator'
import { BrowserLens } from './perceptionMatrix'
import { SurfaceStreamer } from './surfaceProtocol'
import { PolicyArbiter, QuarantineGate, type InterventionApprover } from './policyArbiter'
import { LobeSkillRegistry } from './lobeSkillRegistry'
import { CoworkEnterpriseSubsystem } from './enterprise'
import { computerHandoff, type ComputerHandoff } from '../services/computerHandoff'

export interface CoworkKernelConfig {
  sessionId: string;
  maxAutonomousSteps: number;
  approver?: InterventionApprover;
  /** Human-takeover machine; defaults to the shared desktop instance. */
  handoff?: ComputerHandoff;
}

export class CoworkKernel {
  private config: CoworkKernelConfig;
  private readonly handoff: ComputerHandoff;
  private status: CoworkSessionStatus = 'idle';
  /** Steps consumed in the current run scope (see beginRun), not the process lifetime. */
  private stepCount: number = 0;
  private runId: string | null = null;

  public readonly ledger: CognitiveLedger;
  public readonly kinetic: KineticActuator;
  public readonly lens: BrowserLens;
  public readonly surface: SurfaceStreamer;
  public readonly policy: PolicyArbiter;
  public readonly quarantine: QuarantineGate;
  public readonly registry: LobeSkillRegistry;
  public readonly enterprise: CoworkEnterpriseSubsystem;

  constructor(config: Partial<CoworkKernelConfig> = {}) {
    this.config = {
      sessionId: config.sessionId || `cowork_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      maxAutonomousSteps: config.maxAutonomousSteps ?? 50,
      approver: config.approver,
      handoff: config.handoff
    };
    this.handoff = config.handoff ?? computerHandoff;

    this.ledger = new CognitiveLedger();
    this.kinetic = new KineticActuator(undefined, undefined, this.handoff);
    this.lens = new BrowserLens();
    this.surface = new SurfaceStreamer();
    this.policy = new PolicyArbiter();
    this.quarantine = new QuarantineGate(this.surface);
    if (this.config.approver) {
      this.quarantine.registerApprover(this.config.approver);
    }
    this.registry = new LobeSkillRegistry();
    this.enterprise = new CoworkEnterpriseSubsystem();
  }

  public getSessionId(): string {
    return this.config.sessionId;
  }

  public getStatus(): CoworkSessionStatus {
    return this.status;
  }

  /**
   * Enter a run scope. The step cap and the blast-radius budget bound one run,
   * not the process lifetime: a long-lived kernel that never resets would
   * eventually refuse every later call. Repeated calls for the same run id
   * keep the accumulated counts; a new id starts from zero.
   */
  public beginRun(runId: string): void {
    if (this.runId === runId) return;
    this.runId = runId;
    this.stepCount = 0;
    this.status = 'idle';
    this.enterprise.blastRadius.resetRunBudget();
  }

  public async executeStep(
    modality: ActionModality,
    actionName: string,
    payload: Record<string, unknown>,
    permissionMode?: HumanInterventionRequest['permissionMode']
  ): Promise<CoworkStepResult> {
    const startTime = Date.now();
    this.stepCount++;

    if (this.stepCount > this.config.maxAutonomousSteps) {
      this.status = 'faulted';
      throw new Error(`Execution halted: Reached max autonomous steps threshold (${this.config.maxAutonomousSteps})`);
    }

    /* Human takeover: a kinetic step never actuates while a person holds
     * the desktop — on this session's scope or the desktop scope itself
     * (one real machine, so the desktop handoff binds every session).
     * Reasoning and perception steps are unaffected; the kinetic actuator
     * repeats the desktop check at dispatch as a second seat. */
    if (modality === 'kinetic') {
      const takeover =
        this.handoff.blockReason(this.config.sessionId) ?? this.handoff.blockReason();
      if (takeover !== null) {
        this.status = 'awaiting_human';
        const result: CoworkStepResult = {
          stepIndex: this.stepCount,
          modality,
          actionName,
          inputPayload: payload,
          error: takeover,
          elapsedMs: Date.now() - startTime,
          divergenceScore: 0
        };
        this.enterprise.verifier.attestToolExecution(actionName, payload, { error: takeover });
        this.ledger.record(result);
        return result;
      }
    }

    const divergenceRisk = this.ledger.assessDivergenceRisk(actionName, payload);
    if (divergenceRisk >= 0.9) {
      this.status = 'faulted';
      const result: CoworkStepResult = {
        stepIndex: this.stepCount,
        modality,
        actionName,
        inputPayload: payload,
        error: 'Execution halted by DivergenceGuard: Redundant cycle pattern detected.',
        elapsedMs: Date.now() - startTime,
        divergenceScore: divergenceRisk
      };
      this.ledger.record(result);
      return result;
    }

    const blastCheck = this.enterprise.blastRadius.recordConsumption(100, 0.001, modality === 'tool' ? 1 : 0);
    if (!blastCheck.allowed) {
      this.status = 'quarantined';
      const result: CoworkStepResult = {
        stepIndex: this.stepCount,
        modality,
        actionName,
        inputPayload: payload,
        error: `Quarantined by BlastRadiusArbiter: ${blastCheck.reason}`,
        elapsedMs: Date.now() - startTime,
        divergenceScore: 1.0
      };
      this.ledger.record(result);
      return result;
    }

    const policyDecision = this.policy.evaluateAction(modality, actionName, payload);
    if (!policyDecision.allowed) {
      if (policyDecision.requiresHumanApproval) {
        this.status = 'awaiting_human';
        this.surface.emitStatus(this.config.sessionId, 'Awaiting Human Approval', 50, policyDecision.reason);

        const approval = await this.quarantine.holdForIntervention({
          sessionId: this.config.sessionId,
          actionName,
          reason: policyDecision.reason,
          permissionMode,
          riskScore: policyDecision.matchedRule?.riskScore ?? 0.8
        });

        if (!approval.approved) {
          this.status = 'quarantined';
          const result: CoworkStepResult = {
            stepIndex: this.stepCount,
            modality,
            actionName,
            inputPayload: payload,
            error: approval.reason ?? 'Action rejected during quarantine.',
            elapsedMs: Date.now() - startTime,
            divergenceScore: divergenceRisk
          };
          this.enterprise.verifier.attestToolExecution(actionName, payload, { error: result.error });
          this.ledger.record(result);
          return result;
        }
      } else {
        this.status = 'quarantined';
        const result: CoworkStepResult = {
          stepIndex: this.stepCount,
          modality,
          actionName,
          inputPayload: payload,
          error: policyDecision.reason,
          elapsedMs: Date.now() - startTime,
          divergenceScore: divergenceRisk
        };
        this.enterprise.verifier.attestToolExecution(actionName, payload, { error: result.error });
        this.ledger.record(result);
        return result;
      }
    }

    this.status = 'executing';
    let outputPayload: Record<string, unknown> = {};

    try {
      switch (modality) {
        case 'kinetic': {
          const kineticEvent = payload as unknown as KineticInputEvent;
          const res = await this.kinetic.dispatchKineticEvent(kineticEvent);
          outputPayload = { ...res };
          break;
        }
        case 'perception': {
          if (payload.action === 'navigate' && typeof payload.url === 'string') {
            const navRes = await this.lens.navigateTo(payload.url);
            outputPayload = { ...navRes };
          } else {
            const snapshot = this.lens.captureSnapshot();
            outputPayload = { nodeCount: snapshot.domTree.length, activeUrl: snapshot.activeUrl };
          }
          break;
        }
        case 'surface': {
          if (payload.action === 'thought' && typeof payload.text === 'string') {
            this.surface.streamThought(this.config.sessionId, payload.text);
            outputPayload = { streamed: true };
          }
          break;
        }
        case 'tool':
        case 'cognitive':
        default: {
          outputPayload = { acknowledged: true, processedAt: Date.now() };
          break;
        }
      }

      const result: CoworkStepResult = {
        stepIndex: this.stepCount,
        modality,
        actionName,
        inputPayload: payload,
        outputPayload,
        elapsedMs: Date.now() - startTime,
        divergenceScore: divergenceRisk
      };

      this.enterprise.verifier.attestToolExecution(actionName, payload, outputPayload || {});
      this.ledger.record(result);
      this.status = 'idle';
      return result;

    } catch (err: unknown) {
      this.status = 'faulted';
      const errMsg = err instanceof Error ? err.message : String(err);
      const result: CoworkStepResult = {
        stepIndex: this.stepCount,
        modality,
        actionName,
        inputPayload: payload,
        error: errMsg,
        elapsedMs: Date.now() - startTime,
        divergenceScore: divergenceRisk
      };
      this.ledger.record(result);
      return result;
    }
  }
}
