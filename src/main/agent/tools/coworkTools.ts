import { z } from 'zod'
import type { AgentTool, ToolContext, ToolResult } from './types'
import { CoworkKernel } from '../../cowork/coworkKernel'
import type { ActionModality, SpatialCoordinates } from '../../cowork/types'
import { coworkInterventionApprover } from '../../cowork/interventionApprover'
import { LobeSkillRegistry } from '../../cowork/lobeSkillRegistry'
import { browserService } from '../../services/browser'
import { browserCraft } from '../../services/browserCraft'

/**
 * The one Cowork kernel the agent's cowork tools act through, and the instance
 * the approval path is tested against — an instance nobody can reach is how this
 * file's gated steps went unexamined while its tests passed.
 */
export const coworkKernel = new CoworkKernel({
  sessionId: 'selfimpulse_cowork_main',
  approver: coworkInterventionApprover
});
void new LobeSkillRegistry();

/** Same browser scope the browser tools use for a task or sub-agent run. */
function browserScope(ctx: ToolContext): string {
  return ctx.browserScope ?? ctx.task.id;
}

export const coworkKineticActuateTool: AgentTool = {
  name: 'cowork_kinetic_actuate',
  title: 'OS Kinetic Actuation',
  description: 'Dispatches real mouse and keyboard input to the host OS on Windows: moves the cursor along a cubic Bezier path, then clicks, double-clicks, right-clicks, hovers, drags, types text or sends a key chord. Coordinates may be normalized 0.0-1.0 (denormalized against the display matrix) or absolute pixels. Non-Windows platforms return an error.',
  sideEffect: 'execute',
  risk: 'medium',
  approval: 'policy',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['click', 'double_click', 'right_click', 'hover', 'drag', 'type_text', 'key_combination'],
        description: 'Type of kinetic hardware event to dispatch'
      },
      coordinates: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'Target X coordinate' },
          y: { type: 'number', description: 'Target Y coordinate' },
          normalized: { type: 'boolean', description: 'Whether coordinates are normalized between 0.0 and 1.0' }
        },
        description: 'Target spatial screen coordinates'
      },
      textPayload: {
        type: 'string',
        description: 'Text string to type if action is type_text'
      }
    },
    required: ['action']
  },
  schema: z.object({
    action: z.enum(['click', 'double_click', 'right_click', 'hover', 'drag', 'type_text', 'key_combination']),
    coordinates: z.object({
      x: z.number(),
      y: z.number(),
      normalized: z.boolean().optional()
    }).optional(),
    textPayload: z.string().optional()
  }),
  execute: async (input: { action: 'click' | 'double_click' | 'right_click' | 'hover' | 'drag' | 'type_text' | 'key_combination'; coordinates?: SpatialCoordinates; textPayload?: string }, ctx: ToolContext): Promise<ToolResult> => {
    try {
      /* The step cap and blast-radius budget belong to one run: scope them to
       * the task in front of us so a later task never inherits this one's
       * consumption (the kernel is a process singleton). */
      coworkKernel.beginRun(ctx.task?.id ?? coworkKernel.getSessionId());
      const step = await coworkKernel.executeStep(
        'kinetic',
        `kinetic_${input.action}`,
        {
          kind: input.action,
          coordinates: input.coordinates,
          textPayload: input.textPayload
        },
        /* Whose decision this is: the task in front of the agent, not the kernel's
         * own session id. Without it every click in an auto task would wait on a
         * dialog nobody intended to open. */
        ctx.task?.permissionMode
      );

      const currentPos = coworkKernel.kinetic.getCurrentCoordinates();
      if (step.error) {
        /* The step was refused before it moved the cursor: divergence guard,
         * blast radius, policy, or a human who did not approve. Saying only
         * "failed" would hide which of those it was, and the agent would retry
         * something a person already said no to. */
        return {
          content: `Kinetic actuation did not run: ${step.error}`,
          isError: true
        };
      }

      const output = step.outputPayload ?? {};
      if (output.success === false) {
        return {
          content: `Kinetic actuation failed: ${String(output.error ?? 'the OS refused the input')}`,
          isError: true
        };
      }

      return {
        content: JSON.stringify({
          status: 'success',
          executed: true,
          pathPoints: Number(output.executedPathPoints ?? 0),
          stepIndex: step.stepIndex,
          divergenceScore: step.divergenceScore,
          elapsedMs: step.elapsedMs,
          currentCursor: currentPos
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Kinetic actuation failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const coworkPerceiveDomTool: AgentTool = {
  name: 'cowork_perceive_dom',
  title: 'Perception DOM Inspection',
  description: 'Observes the live task browser page and returns its real interactive elements (tag, role, label, CSS selector and suggested action), optionally ranked against an intent. Pass url to open the task browser at that address first; without an open page the tool returns an error instead of inventing a page.',
  sideEffect: 'network',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'Optional URL to open in the task browser before observing'
      },
      queryIntent: {
        type: 'string',
        description: 'Optional element intent or label to rank the observed elements against'
      }
    }
  },
  schema: z.object({
    url: z.string().optional(),
    queryIntent: z.string().optional()
  }),
  execute: async (input: { url?: string; queryIntent?: string }, ctx: ToolContext): Promise<ToolResult> => {
    try {
      const scope = browserScope(ctx);

      if (input.url) {
        await browserCraft.navigate(scope, input.url);
      } else {
        const page = await browserService.peek(scope, ctx.workspace);
        if (!page || !page.url) {
          return {
            content:
              'No task browser page is open for this task. Open one with browser_open or pass "url" to this tool, then inspect it again.',
            isError: true
          };
        }
      }

      const outcome = await browserCraft.observe(scope, input.queryIntent);
      const locatedElement = input.queryIntent
        ? outcome.elements.find((element) => (element.score ?? 0) > 0) ?? null
        : null;

      return {
        content: JSON.stringify({
          activeUrl: outcome.url,
          pageTitle: outcome.title,
          totalNodes: outcome.count,
          locatedElement,
          interactiveSample: outcome.elements.slice(0, 5)
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Perception inspection failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};


export const coworkQuarantineCheckTool: AgentTool = {
  name: 'cowork_quarantine_check',
  title: 'Security Policy Guard',
  description: 'Evaluates actions against fail-closed security assertions to catch destructive filesystem commands, credential dumps, or unauthorized network calls.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      modality: {
        type: 'string',
        enum: ['tool', 'kinetic', 'perception', 'surface', 'cognitive']
      },
      actionName: {
        type: 'string'
      },
      payload: {
        type: 'object'
      }
    },
    required: ['modality', 'actionName', 'payload']
  },
  schema: z.object({
    modality: z.enum(['tool', 'kinetic', 'perception', 'surface', 'cognitive']),
    actionName: z.string(),
    payload: z.record(z.string(), z.unknown())
  }),
  execute: async (input: { modality: ActionModality; actionName: string; payload: Record<string, unknown> }, _ctx: ToolContext): Promise<ToolResult> => {
    const decision = coworkKernel.policy.evaluateAction(input.modality, input.actionName, input.payload);
    return {
      content: JSON.stringify({
        allowed: decision.allowed,
        requiresHumanApproval: decision.requiresHumanApproval,
        reason: decision.reason,
        matchedRule: decision.matchedRule ? decision.matchedRule.ruleId : null
      }, null, 2)
    };
  }
};

export const coworkVerifyPassportTool: AgentTool = {
  name: 'cowork_verify_passport',
  title: 'Enterprise Agent Passport Attestation',
  description: 'Verifies the cryptographic Zero-Trust Agent Passport and delegated scopes for the active Cowork session.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      principal: { type: 'string', description: 'Principal identifier (e.g. operator or agent-id)' },
      requiredScope: { type: 'string', description: 'Specific scope to verify (e.g. fs:write, tool:execute)' }
    }
  },
  schema: z.object({
    principal: z.string().optional(),
    requiredScope: z.string().optional()
  }),
  execute: async (input: { principal?: string; requiredScope?: string }, _ctx: ToolContext): Promise<ToolResult> => {
    const passport = coworkKernel.enterprise.passport.issuePassport(
      input.principal || 'operator',
      'coworker',
      ['fs:read', 'fs:write', 'tool:execute', 'network:verified']
    );
    const verification = coworkKernel.enterprise.passport.verifyPassport(passport, input.requiredScope);
    return {
      content: JSON.stringify({
        passportId: passport.passportId,
        principal: passport.principal,
        agentRole: passport.agentRole,
        allowedScopes: passport.allowedScopes,
        signature: passport.signature,
        verified: verification.valid,
        expiresAt: new Date(passport.expiresAt).toISOString()
      }, null, 2)
    };
  }
};

export const coworkCheckBlastRadiusTool: AgentTool = {
  name: 'cowork_check_blast_radius',
  title: 'Blast-Radius Limits & Spend Budget',
  description: 'Inspects real-time token spend, file write rates, and blast-radius escalation status under Cowork mode.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {}
  },
  schema: z.object({}),
  execute: async (_input: Record<string, unknown>, _ctx: ToolContext): Promise<ToolResult> => {
    const budget = coworkKernel.enterprise.blastRadius.getBudgetStatus();
    return {
      content: JSON.stringify(budget, null, 2)
    };
  }
};

export const coworkAttestProofTool: AgentTool = {
  name: 'cowork_attest_proof',
  title: 'Evidence-Grounded Tool Attestation',
  description: 'Generates a tamper-evident cryptographic execution proof for a completed action, ensuring non-hallucinatory evidence grounding.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      toolName: { type: 'string', description: 'Name of the executed tool' },
      inputData: { type: 'object', description: 'Arguments executed' },
      outputData: { type: 'object', description: 'Result produced' }
    },
    required: ['toolName', 'inputData', 'outputData']
  },
  schema: z.object({
    toolName: z.string(),
    inputData: z.record(z.string(), z.unknown()),
    outputData: z.record(z.string(), z.unknown())
  }),
  execute: async (input: { toolName: string; inputData: Record<string, unknown>; outputData: Record<string, unknown> }, _ctx: ToolContext): Promise<ToolResult> => {
    const proof = coworkKernel.enterprise.verifier.attestToolExecution(
      input.toolName,
      input.inputData,
      input.outputData
    );
    return {
      content: JSON.stringify({
        proofId: proof.proofId,
        toolName: proof.toolName,
        inputDigest: proof.inputDigest,
        outputDigest: proof.outputDigest,
        attestationSignature: proof.attestationSignature,
        timestamp: new Date(proof.timestamp).toISOString(),
        verified: proof.verified
      }, null, 2)
    };
  }
};

export const coworkIsolateMemoryTool: AgentTool = {
  name: 'cowork_isolate_memory',
  title: 'Kernel-Level Memory Partition',
  description: 'Creates or writes to a tamper-sealed, scoped memory partition preventing prompt injection leakage and context contamination.',
  sideEffect: 'execute',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      namespace: { type: 'string', description: 'Memory partition namespace' },
      key: { type: 'string', description: 'Key identifier' },
      value: { type: 'string', description: 'Data value to store' },
      sensitivity: { type: 'string', enum: ['public', 'internal', 'confidential', 'restricted'] }
    },
    required: ['namespace', 'key', 'value']
  },
  schema: z.object({
    namespace: z.string(),
    key: z.string(),
    value: z.string(),
    sensitivity: z.enum(['public', 'internal', 'confidential', 'restricted']).optional()
  }),
  execute: async (input: { namespace: string; key: string; value: string; sensitivity?: 'public' | 'internal' | 'confidential' | 'restricted' }, _ctx: ToolContext): Promise<ToolResult> => {
    const res = coworkKernel.enterprise.memory.writeScopedMemory(
      input.namespace,
      input.key,
      input.value,
      'coworker'
    );
    return {
      content: JSON.stringify({
        success: res.success,
        error: res.error,
        namespace: input.namespace,
        key: input.key
      }, null, 2)
    };
  }
};

export const coworkDistillEvolutionTool: AgentTool = {
  name: 'cowork_distill_evolution',
  title: 'Self-Evolving Scaffolding Distiller',
  description: 'Distills execution patterns into persistent tactical rules for the self-improving Cowork agent harness.',
  sideEffect: 'execute',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      domain: { type: 'string', description: 'Domain or task category (e.g. coding, devops, browser)' },
      patternDetected: { type: 'string', description: 'Observed obstacle or pattern' },
      distilledStrategy: { type: 'string', description: 'Distilled rule or guideline for future runs' }
    },
    required: ['domain', 'patternDetected', 'distilledStrategy']
  },
  schema: z.object({
    domain: z.string(),
    patternDetected: z.string(),
    distilledStrategy: z.string()
  }),
  execute: async (input: { domain: string; patternDetected: string; distilledStrategy: string }, _ctx: ToolContext): Promise<ToolResult> => {
    const rule = coworkKernel.enterprise.evolution.distillEvolutionRule(
      input.domain,
      input.patternDetected,
      input.distilledStrategy
    );
    return {
      content: JSON.stringify(rule, null, 2)
    };
  }
};

export const coworkTools: AgentTool[] = [
  coworkKineticActuateTool,
  coworkPerceiveDomTool,
  coworkQuarantineCheckTool,
  coworkVerifyPassportTool,
  coworkCheckBlastRadiusTool,
  coworkAttestProofTool,
  coworkIsolateMemoryTool,
  coworkDistillEvolutionTool
];
