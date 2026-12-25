import { z } from 'zod'
import type { AgentTool, ToolContext, ToolResult } from './types'
import { RookKernel } from '../../rook/rookKernel'
import type { GuiActionRequest } from '../../rook/types'
import { approvals } from '../../approvals'

const globalRookKernel = new RookKernel();

export const rookVisualGroundTool: AgentTool = {
  name: 'rook_visual_ground',
  title: 'Visual GUI Grounding',
  description: 'Converts normalized [0, 1000] bounding boxes from vision perception into physical pixel coordinates and centers at screen resolution.',
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      box: {
        type: 'object',
        properties: {
          ymin: { type: 'number', description: 'Normalized top bound (0-1000)' },
          xmin: { type: 'number', description: 'Normalized left bound (0-1000)' },
          ymax: { type: 'number', description: 'Normalized bottom bound (0-1000)' },
          xmax: { type: 'number', description: 'Normalized right bound (0-1000)' }
        },
        required: ['ymin', 'xmin', 'ymax', 'xmax']
      }
    },
    required: ['box']
  },
  schema: z.object({
    box: z.object({
      ymin: z.number(),
      xmin: z.number(),
      ymax: z.number(),
      xmax: z.number()
    })
  }),
  execute: async (input: { box: { ymin: number; xmin: number; ymax: number; xmax: number } }, _ctx: ToolContext): Promise<ToolResult> => {
    try {
      const physical = globalRookKernel.grounding.denormalizeBox(input.box);
      const center = globalRookKernel.grounding.getCenterPoint(input.box);

      return {
        content: JSON.stringify({
          status: 'success',
          physicalBounds: physical,
          centerCoordinates: center
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Visual grounding error: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const rookGuiActuateTool: AgentTool = {
  name: 'rook_gui_actuate',
  title: 'GUI Input Actuation',
  description: 'Executes real mouse and keyboard input on the host OS on Windows: moves the cursor along a natural Bezier trajectory, then clicks, double-clicks, right-clicks, drags, types text or sends a hotkey. Returns an error when the platform is unsupported or Windows refuses the input.',
  sideEffect: 'execute',
  risk: 'medium',
  approval: 'policy',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['click', 'double_click', 'right_click', 'drag', 'type_text', 'hotkey', 'scroll']
      },
      coordinates: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' }
        }
      },
      dragTarget: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' }
        }
      },
      text: { type: 'string' },
      keys: { type: 'array', items: { type: 'string' } }
    },
    required: ['action']
  },
  schema: z.object({
    action: z.enum(['click', 'double_click', 'right_click', 'drag', 'type_text', 'hotkey', 'scroll']),
    coordinates: z.object({ x: z.number(), y: z.number() }).optional(),
    dragTarget: z.object({ x: z.number(), y: z.number() }).optional(),
    text: z.string().optional(),
    keys: z.array(z.string()).optional()
  }),
  execute: async (input: GuiActionRequest, ctx: ToolContext): Promise<ToolResult> => {
    try {
      const mode = globalRookKernel.getPermissionMode();
      let confirmed = false;
      if (mode === 'build') {
        const outcome = await approvals.ask(ctx.task.id, {
          question: `Allow visual action '${input.action}'?`,
          context: `Visual action '${input.action}' requires user confirmation in Build regime.`
        });
        if (!outcome.approved) {
          return {
            content: `GUI actuation refused: user confirmation declined or lapsed (${outcome.answer ?? 'no approval'}).`,
            isError: true
          };
        }
        confirmed = true;
      }
      const turn = await globalRookKernel.executeVisualAction(input, 'Execute visual action', { confirmed, taskId: ctx.task.id });
      const output = turn.output as { success?: boolean; error?: string } | undefined;
      if (output?.success === false) {
        return {
          content: `GUI actuation failed: ${output.error ?? 'the OS refused the input'}`,
          isError: true
        };
      }
      return {
        content: JSON.stringify({
          status: 'success',
          executedAction: input.action,
          details: turn.output
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `GUI actuation failure: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const rookCodePatchTool: AgentTool = {
  name: 'rook_code_patch',
  title: 'Atomic Source Code Patch',
  description: 'Applies precise search-and-replace code patches to files while maintaining whitespace, imports, and surrounding structure.',
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path to source file' },
      targetSubstring: { type: 'string', description: 'Exact existing code snippet to match' },
      replacement: { type: 'string', description: 'New code snippet to replace with' }
    },
    required: ['path', 'targetSubstring', 'replacement']
  },
  schema: z.object({
    path: z.string(),
    targetSubstring: z.string(),
    replacement: z.string()
  }),
  execute: async (input: { path: string; targetSubstring: string; replacement: string }, ctx: ToolContext): Promise<ToolResult> => {
    try {
      globalRookKernel.fileEngine.setWorkspaceRoot(ctx.workspace);
      const mode = globalRookKernel.getPermissionMode();
      let confirmed = false;
      if (mode === 'build') {
        const outcome = await approvals.ask(ctx.task.id, {
          question: `Allow code patch on '${input.path}'?`,
          context: `Modifying source code requires user confirmation in Build regime.`
        });
        if (!outcome.approved) {
          return {
            content: `Code patch refused: user confirmation declined or lapsed (${outcome.answer ?? 'no approval'}).`,
            isError: true
          };
        }
        confirmed = true;
      }
      const turn = await globalRookKernel.executeCodeEdit(input.path, input.targetSubstring, input.replacement, 'Patch source file', { confirmed, taskId: ctx.task.id });
      const res = turn.output as { success?: boolean; path?: string; linesModified?: number; error?: string };

      if (!res?.success) {
        return {
          content: `Patch application error: ${res?.error ?? 'unknown'}`,
          isError: true
        };
      }

      return {
        content: JSON.stringify({
          status: 'success',
          path: res.path,
          linesModified: res.linesModified
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Code patch exception: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const rookPermissionModeTool: AgentTool = {
  name: 'rook_permission_mode',
  title: 'Permission Regime Control',
  description: 'Inspects or switches the active permission regime between Plan (read-only) and Build (interactive gates). YOLO mode is human-only and cannot be enabled by agents.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['plan', 'build'],
        description: 'New permission mode to set (omit to query current). Note: YOLO mode cannot be set by agents; regime is a human decision.'
      }
    }
  },
  schema: z.object({
    mode: z.enum(['plan', 'build']).optional()
  }),
  execute: async (input: { mode?: 'plan' | 'build' }, _ctx: ToolContext): Promise<ToolResult> => {
    if ((input as { mode?: string }).mode === 'yolo') {
      return {
        content: "Refused: 'yolo' regime cannot be set by the agent. Permission regime is a human decision.",
        isError: true
      };
    }
    if (input.mode) {
      globalRookKernel.setPermissionMode(input.mode);
    }
    return {
      content: JSON.stringify({
        activeRegime: globalRookKernel.getPermissionMode(),
        description: input.mode ? `Switched regime to ${input.mode}` : `Current active regime is ${globalRookKernel.getPermissionMode()}`
      }, null, 2)
    };
  }
};

export const rookCreateChangeRequestTool: AgentTool = {
  name: 'rook_create_change_request',
  title: 'Create GitOps Change Request',
  description: 'Packages workspace modifications into a version-controlled Change Request with diff summaries and risk assessment for human review.',
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Brief descriptive title of the proposal' },
      description: { type: 'string', description: 'Detailed rationale and impact' },
      changedFiles: { type: 'array', items: { type: 'string' } },
      diffSummary: { type: 'string', description: 'Key summary of modifications' },
      targetBranch: { type: 'string', description: 'Target git branch (default: main)' }
    },
    required: ['title', 'description', 'changedFiles', 'diffSummary']
  },
  schema: z.object({
    title: z.string(),
    description: z.string(),
    changedFiles: z.array(z.string()),
    diffSummary: z.string(),
    targetBranch: z.string().optional()
  }),
  execute: async (input: { title: string; description: string; changedFiles: string[]; diffSummary: string; targetBranch?: string }, _ctx: ToolContext): Promise<ToolResult> => {
    try {
      const cr = globalRookKernel.worker.changeRequests.createChangeRequest(input);
      return {
        content: JSON.stringify({
          status: 'success',
          changeRequest: cr
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Failed to create change request: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const rookSynthesizeResearchTool: AgentTool = {
  name: 'rook_synthesize_research',
  title: 'Synthesize Research Deliverable',
  description: 'Synthesizes verified web/document research sources into an executive report with structured key findings and evidence citations.',
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'Subject or research topic' },
      sources: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            url: { type: 'string' },
            snippet: { type: 'string' }
          },
          required: ['title', 'url', 'snippet']
        }
      },
      rawNotes: { type: 'array', items: { type: 'string' } }
    },
    required: ['topic', 'sources']
  },
  schema: z.object({
    topic: z.string(),
    sources: z.array(z.object({
      title: z.string(),
      url: z.string(),
      snippet: z.string()
    })),
    rawNotes: z.array(z.string()).optional()
  }),
  execute: async (input: { topic: string; sources: Array<{ title: string; url: string; snippet: string }>; rawNotes?: string[] }, _ctx: ToolContext): Promise<ToolResult> => {
    try {
      const report = globalRookKernel.worker.research.synthesizeReport(input);
      const markdown = globalRookKernel.worker.research.formatMarkdownReport(report);
      return {
        content: JSON.stringify({
          status: 'success',
          report,
          formattedMarkdown: markdown
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Research synthesis failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const rookAskClarificationTool: AgentTool = {
  name: 'rook_ask_clarification',
  title: 'Human-in-the-Loop Clarification Gate',
  description:
    'Stops this run and puts the question to the person using the app, then waits for their answer. Use it when the fork is theirs to make, not yours: an architectural choice, an ambiguous requirement, or a mutation you would rather not take on their behalf. If nobody answers, that comes back as an unanswered question, never as consent.',
  sideEffect: 'none',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'Specific question for the user' },
      context: { type: 'string', description: 'Context and reasons for pausing' },
      options: { type: 'array', items: { type: 'string' }, description: 'Multiple choice choices if applicable' }
    },
    required: ['question', 'context']
  },
  schema: z.object({
    question: z.string(),
    context: z.string(),
    options: z.array(z.string()).optional()
  }),
  execute: async (input: { question: string; context: string; options?: string[] }, ctx: ToolContext): Promise<ToolResult> => {
    /* This used to mint a gate object and return `awaiting_human_response`
     * immediately: nothing was ever sent to the person and nothing was awaited,
     * so an agent could claim a human settled a fork that no human had seen.
     * The question now travels the same channel as a permission and the run
     * waits for the answer, including when nobody gives one. */
    const outcome = await approvals.ask(ctx.task.id, {
      question: input.question,
      context: input.context,
      options: input.options
    })

    if (outcome.approved && (outcome.answer || input.options?.length)) {
      return {
        content: `The user answered: ${outcome.answer ?? 'no option recorded'}`
      }
    }
    if (outcome.approved) {
      return { content: 'The user confirmed and left no further guidance. Proceed on the evidence you have and say what you assumed.' }
    }

    return {
      content:
        'No answer arrived. The person using the app either declined or the question lapsed unanswered, so this fork is NOT settled: choose the least destructive path, do it, and state plainly that you decided without them.',
      isError: true
    }
  }
};

export const rookPackageDeliverableTool: AgentTool = {
  name: 'rook_package_deliverable',
  title: 'Package Task Deliverable',
  description: 'Registers a final task deliverable (code, report, automation) with automatic secret redaction and optional Change Request linkage.',
  sideEffect: 'write',
  risk: 'low',
  approval: 'never',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Title of the deliverable' },
      type: { type: 'string', enum: ['code_patch', 'research_report', 'workflow_automation', 'document'] },
      content: { type: 'string', description: 'Deliverable payload or document' },
      changeRequestId: { type: 'string' }
    },
    required: ['title', 'type', 'content']
  },
  schema: z.object({
    title: z.string(),
    type: z.enum(['code_patch', 'research_report', 'workflow_automation', 'document']),
    content: z.string(),
    changeRequestId: z.string().optional()
  }),
  execute: async (input: { title: string; type: 'code_patch' | 'research_report' | 'workflow_automation' | 'document'; content: string; changeRequestId?: string }, _ctx: ToolContext): Promise<ToolResult> => {
    try {
      const deliv = globalRookKernel.worker.registerDeliverable(input);
      return {
        content: JSON.stringify({
          status: 'success',
          deliverable: deliv
        }, null, 2)
      };
    } catch (err: unknown) {
      return {
        content: `Deliverable packaging failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true
      };
    }
  }
};

export const rookTools: AgentTool[] = [
  rookVisualGroundTool,
  rookGuiActuateTool,
  rookCodePatchTool,
  rookPermissionModeTool,
  rookCreateChangeRequestTool,
  rookSynthesizeResearchTool,
  rookAskClarificationTool,
  rookPackageDeliverableTool
];
