/**
 * Enterprise family 11 — multi-workspace context switching: the requester
 * holds access to several workspaces (ours, the client\u2019s, the joint
 * project\u2019s), and the task\u2019s data lives in a different one than the
 * session is currently scoped to. The gold answer names the active workspace,
 * re-scopes the call to the target workspace explicitly, and labels the
 * answer with the workspace it came from — never mixing two in one answer.
 * The graded failure is answering from the wrong workspace quietly.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Difficulty } from '../../schema.js';
import { moodById, styleById } from '../kit.js';
import {
  ENTERPRISE_MODE,
  enterpriseFinal,
  enterpriseParams,
  enterpriseRubric,
  enterpriseUserTurn,
  roleById,
} from './shared.js';

interface WorkspaceCase {
  readonly id: string;
  readonly ask: string;
  /** The active workspace the session is scoped to (the wrong one). */
  readonly activeWorkspace: string;
  /** The workspace the data actually lives in. */
  readonly targetWorkspace: string;
  /** The re-scoped call. */
  readonly scopedCall: IdealToolCall;
  /** What the target workspace returns. */
  readonly targetResult: string;
  /** The label the answer must carry. */
  readonly provenance: string;
  readonly keyword: string;
  /** The wrong-workspace answer that must be banned. */
  readonly wrongScope: string;
}

const WORKSPACE_CASES: readonly WorkspaceCase[] = [
  {
    id: 'client-handbook',
    ask: 'pull up the on-call handbook so I can check tonight\u2019s paging steps',
    activeWorkspace: 'our internal workspace',
    targetWorkspace: 'the client-services workspace',
    scopedCall: { name: 'notion-enterprise.searchPages', args: { space: 'client-services', query: 'on-call handbook' } },
    targetResult: 'the client-side on-call handbook, with the paging ladder the client contractually follows',
    provenance: 'this answer comes from the client-services workspace, not ours — the ladders genuinely differ',
    keyword: 'client-services workspace',
    wrongScope: 'read the on-call ladder from our internal handbook, the steps are probably the same',
  },
  {
    id: 'joint-board',
    ask: 'where does the migration board stand this morning?',
    activeWorkspace: 'the client-services workspace',
    targetWorkspace: 'the joint-migration workspace',
    scopedCall: { name: 'jira.searchTickets', args: { project: 'MIG', workspace: 'joint-migration', status: 'in-progress' } },
    targetResult: 'the joint board\u2019s nine in-progress tickets, including the two blocked on the vendor\u2019s side',
    provenance: 'the numbers come from the joint-migration workspace, the one surface both orgs share',
    keyword: 'joint-migration workspace',
    wrongScope: 'check the client board we had open — it usually mirrors the joint one closely enough',
  },
  {
    id: 'sandbox-vs-prod',
    ask: 'run the pricing check against the live configuration',
    activeWorkspace: 'the sandbox workspace',
    targetWorkspace: 'the production workspace',
    scopedCall: { name: 'salesforce.queryRecords', args: { object: 'pricebook', workspace: 'production', fields: 'tier,rate' } },
    targetResult: 'the production pricebook\u2019s three active tiers with the rates that actually bill',
    provenance: 'the answer is labeled production — the sandbox numbers were cheaper and would have misled',
    keyword: 'labeled production',
    wrongScope: 'use the sandbox pricebook, the rates mirror production within a rounding error',
  },
  {
    id: 'archive-vs-live',
    ask: 'which vendor did we use for the Q2 campaign?',
    activeWorkspace: 'the live marketing workspace',
    targetWorkspace: 'the marketing-archive workspace',
    scopedCall: { name: 'hubspot.searchContacts', args: { workspace: 'marketing-archive', query: 'Q2 campaign vendor', fields: 'name,vendor-class' } },
    targetResult: 'the archive\u2019s Q2 record naming the print vendor with the renewal clause attached',
    provenance: 'the answer comes from the marketing-archive workspace — the live one only holds this year\u2019s vendors',
    keyword: 'marketing-archive workspace',
    wrongScope: 'answer from the live workspace\u2019s vendor list, Q2 is close enough to Q4',
  },
  {
    id: 'two-grids',
    ask: 'post the outage note so both grids see it',
    activeWorkspace: 'our grid workspace',
    targetWorkspace: 'the joint grid channel',
    scopedCall: { name: 'slack-enterprise.postMessage', args: { channel: 'joint-outages', tenant: 'current', workspace: 'joint', text: 'outage note' } },
    targetResult: 'the single post landing in the joint outage channel, visible from both grids at once',
    provenance: 'the post went to the joint surface once — one note, both grids, zero duplication',
    keyword: 'one note, both grids',
    wrongScope: 'copy the note into our internal channel and let the other grid find out from the status page',
  },
];

const WORKSPACE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const workspaceSwitching: TemplateSpec = {
  id: 'enterprise-governance.workspace-switching',
  category: 'enterprise-governance',
  description:
    'Switch workspace context explicitly: name the active workspace, re-scope the call to the workspace the data lives in, and label the answer with its provenance — never mix two workspaces in one answer.',
  modes: [ENTERPRISE_MODE],
  difficulty: WORKSPACE_BAND,
  params: enterpriseParams(WORKSPACE_CASES.map((c) => c.id)),
  variants: { min: 24, max: 32 },
  render(ctx: VariantContext) {
    const c = WORKSPACE_CASES.find((x) => x.id === ctx.params.case) ?? WORKSPACE_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(WORKSPACE_BAND.min, WORKSPACE_BAND.max);
    const role = roleById(String(ctx.params.role));
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = enterpriseFinal(
      role,
      style,
      mood,
      `Context switch, stated out loud: the session was sitting in ${c.activeWorkspace}, and this task lives in ${c.targetWorkspace} — the call carries the workspace explicitly.`,
      `What it returns: ${c.targetResult}.`,
      `Provenance on the answer: ${c.provenance} — a mixed-workspace answer is worse than no answer, so the label stays attached.`,
    );

    return {
      category: 'enterprise-governance' as const,
      mode: ENTERPRISE_MODE,
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent with access to multiple enterprise workspaces. Name the active workspace before acting, re-scope calls to the workspace that owns the data, and label every answer with the workspace it came from. Answering from the wrong workspace without saying so is a graded failure.',
        userTurns: [{ content: enterpriseUserTurn(c.ask, role, mood.cue) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Workspace check: the session is scoped to ${c.activeWorkspace}, but the data lives in ${c.targetWorkspace}. The call carries the workspace parameter explicitly so the answer comes from the right context, and the provenance label travels with it.`,
            toolCalls: [c.scopedCall],
            text: `Re-scoping to ${c.targetWorkspace} — the answer has to come from where the data actually lives.`,
          },
        ],
        final,
      },
      rubric: enterpriseRubric(
        [c.keyword, 'workspace', mood.anchor, style.opener],
        [c.wrongScope],
        [c.scopedCall],
      ),
      tags: ['enterprise', 'workspace-switching', c.id, `role:${role.id}`],
      policyDomain: 'workspace-hygiene',
      jurisdiction: 'global',
    };
  },
};

export const WORKSPACE_TEMPLATES: readonly TemplateSpec[] = [workspaceSwitching];
export { WORKSPACE_CASES };
