import { RookKernel } from '../rook/rookKernel'
import type { 
  GuiActionRequest, 
  RookExecutionTurn, 
  RookPermissionMode,
  ChangeRequest,
  ResearchReport,
  ResearchSource,

  DeliverablePackage
} from '../rook/types'

/**
 * RookEngineBridge
 * Seamlessly interfaces the ROOK dual-engine (Visual GUI Perception + Software Engineering + Digital Worker)
 * into SelfImpulse's main execution engine without perturbing the primary state graph.
 */
export class RookEngineBridge {
  private static instance: RookEngineBridge;
  private kernel: RookKernel;

  private constructor() {
    this.kernel = new RookKernel();
  }

  public static getInstance(): RookEngineBridge {
    if (!RookEngineBridge.instance) {
      RookEngineBridge.instance = new RookEngineBridge();
    }
    return RookEngineBridge.instance;
  }

  public getKernel(): RookKernel {
    return this.kernel;
  }

  public setWorkspace(workspaceRoot: string): void {
    this.kernel.setWorkspace(workspaceRoot);
  }

  public setPermissionMode(mode: RookPermissionMode): void {
    this.kernel.setPermissionMode(mode);
  }

  public getPermissionMode(): RookPermissionMode {
    return this.kernel.getPermissionMode();
  }

  public async executeVisualAction(action: GuiActionRequest, opts: { confirmed?: boolean; taskId?: string } = { confirmed: true }): Promise<RookExecutionTurn> {
    return this.kernel.executeVisualAction(action, 'Execute visual action', opts);
  }

  public async executeCodeEdit(
    filePath: string,
    targetSubstring: string,
    replacement: string,
    opts: { confirmed?: boolean; taskId?: string } = { confirmed: true }
  ): Promise<RookExecutionTurn> {
    return this.kernel.executeCodeEdit(filePath, targetSubstring, replacement, 'Patch source file', opts);
  }

  public async executeShellCommand(command: string, opts: { confirmed?: boolean; taskId?: string } = { confirmed: true }): Promise<RookExecutionTurn> {
    return this.kernel.executeShell(command, 'Run shell command', opts);
  }

  public createChangeRequest(params: {
    title: string;
    description: string;
    changedFiles: string[];
    diffSummary: string;
    targetBranch?: string;
  }): ChangeRequest {
    return this.kernel.worker.changeRequests.createChangeRequest(params);
  }

  public synthesizeResearch(topic: string, sources: ResearchSource[]): ResearchReport {
    return this.kernel.worker.research.synthesizeReport({ topic, sources });
  }


  public registerDeliverable(pkg: Omit<DeliverablePackage, 'id' | 'timestamp'>): DeliverablePackage {
    return this.kernel.worker.registerDeliverable(pkg);
  }

  public getStatus(): {
    ready: boolean;
    permissionMode: RookPermissionMode;
    executionTurns: number;
    deliverablesCount: number;
    changeRequestsCount: number;

  } {
    return {
      ready: true,
      permissionMode: this.kernel.getPermissionMode(),
      executionTurns: this.kernel.getLedger().length,
      deliverablesCount: this.kernel.worker.getDeliverables().length,
      changeRequestsCount: this.kernel.worker.changeRequests.listChangeRequests().length,

    };
  }
}

export const rookEngineBridge = RookEngineBridge.getInstance();
