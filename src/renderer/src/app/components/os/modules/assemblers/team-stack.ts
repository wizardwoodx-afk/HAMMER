/* ============================================================================
   ASSEMBLERS — Auto-Build Team Stack generator
   ----------------------------------------------------------------------------
   Turns a domain goal (e.g. "SaaS Growth & Support Team" or "Personal Life &
   Finance Stack") into a complete, left-to-right n8n-style workflow graph
   (Trigger -> Personal/Work Agents -> Tool / MCP -> Approval Gate -> Output).
   ========================================================================= */

import type { EngineId } from "@shared/engines";
import {
  addNode,
  connect,
  createGraph,
  type AssemblerGraph,
} from "./graph/model";

interface StackBlueprint {
  name: string;
  trigger: { label: string; trigger: string };
  agents: Array<{
    label: string;
    name: string;
    job: string;
    description: string;
    engineId: EngineId;
  }>;
  tool: { label: string; tool: string; action: string };
  approval: { label: string; condition: string; approver: string };
  output: { label: string; format: string };
}

function cleanGoal(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function buildBlueprint(goal: string): StackBlueprint {
  const lower = goal.toLowerCase();

  if (
    lower.includes("saas") ||
    lower.includes("growth") ||
    lower.includes("support") ||
    lower.includes("customer") ||
    lower.includes("marketing") ||
    lower.includes("sales")
  ) {
    return {
      name: goal,
      trigger: {
        label: "Growth & Ticket Signal",
        trigger: "New signup, churn risk, or support ticket",
      },
      agents: [
        {
          label: "Growth Strategist",
          name: "Growth Strategist",
          job: "Plans acquisition funnels, onboarding experiments, and retention campaigns",
          description: `Work specialist for ${goal}. Turns product metrics and user signals into growth experiments.`,
          engineId: "work",
        },
        {
          label: "Support Triage",
          name: "Support Triage",
          job: "Triages customer tickets, drafts empathetic replies, and escalates bugs",
          description: `Work specialist for ${goal}. Resolves routine customer issues and routes edge cases.`,
          engineId: "work",
        },
        {
          label: "Founder Brief",
          name: "Founder Brief",
          job: "Synthesizes private growth & support insights into daily decisions",
          description: `Home advisor for ${goal}. Keeps sensitive strategy and revenue context local.`,
          engineId: "personal",
        },
      ],
      tool: {
        label: "CRM & Helpdesk MCP",
        tool: "crm-helpdesk-mcp",
        action: "sync_leads_and_tickets",
      },
      approval: {
        label: "Outbound Sign-off",
        condition: "action.outbound === true || campaign.budgetCents > 2500",
        approver: "Owner",
      },
      output: {
        label: "Campaign & Reply Dispatch",
        format: "markdown",
      },
    };
  }

  if (
    lower.includes("personal") ||
    lower.includes("life") ||
    lower.includes("finance") ||
    lower.includes("budget") ||
    lower.includes("health") ||
    lower.includes("calendar")
  ) {
    return {
      name: goal,
      trigger: {
        label: "Morning & Ledger Pulse",
        trigger: "Daily 07:30 schedule or new transaction alert",
      },
      agents: [
        {
          label: "Life Chief of Staff",
          name: "Life Chief of Staff",
          job: "Organizes daily priorities, calendar commitments, and personal routines",
          description: `Personal coordinator for ${goal}. Operates privately in Home.`,
          engineId: "personal",
        },
        {
          label: "Finance Analyst",
          name: "Finance Analyst",
          job: "Tracks cashflow, recurring bills, and savings goals privately",
          description: `Home analyst for ${goal}. Audits spending and flags anomalies without cloud leakage.`,
          engineId: "personal",
        },
        {
          label: "Bill & Errand Runner",
          name: "Bill & Errand Runner",
          job: "Prepares vendor follow-ups, renewals, and external bookings",
          description: `Work executor for ${goal}. Handles external coordination after approval.`,
          engineId: "work",
        },
      ],
      tool: {
        label: "Calendar & Ledger MCP",
        tool: "calendar-ledger-mcp",
        action: "read_events_and_balances",
      },
      approval: {
        label: "Spend & Commit Gate",
        condition: "amountCents > 5000 || externalBooking === true",
        approver: "You",
      },
      output: {
        label: "Daily Brief & Action Plan",
        format: "markdown",
      },
    };
  }

  if (
    lower.includes("eng") ||
    lower.includes("code") ||
    lower.includes("dev") ||
    lower.includes("release") ||
    lower.includes("qa") ||
    lower.includes("security")
  ) {
    return {
      name: goal,
      trigger: {
        label: "PR & CI Signal",
        trigger: "Pull request opened or release tag pushed",
      },
      agents: [
        {
          label: "Architecture Reviewer",
          name: "Architecture Reviewer",
          job: "Reviews diffs for design clarity, regressions, and security risks",
          description: `Home reviewer for ${goal}.`,
          engineId: "personal",
        },
        {
          label: "Release Engineer",
          name: "Release Engineer",
          job: "Runs verification checks, changelogs, and deployment prep",
          description: `Work engineer for ${goal}.`,
          engineId: "work",
        },
        {
          label: "QA Verifier",
          name: "QA Verifier",
          job: "Validates test coverage, edge cases, and smoke checks",
          description: `Work QA specialist for ${goal}.`,
          engineId: "work",
        },
      ],
      tool: {
        label: "Git & CI MCP",
        tool: "github-ci-mcp",
        action: "inspect_diff_and_checks",
      },
      approval: {
        label: "Production Gate",
        condition: "env === 'production' && checksPassed === true",
        approver: "Tech Lead",
      },
      output: {
        label: "Release Notes & Status",
        format: "markdown",
      },
    };
  }

  const shortDomain = goal.length > 36 ? `${goal.slice(0, 33).trim()}…` : goal;
  return {
    name: goal,
    trigger: {
      label: `${shortDomain} Trigger`,
      trigger: `Incoming request for ${goal}`,
    },
    agents: [
      {
        label: "Strategy Lead",
        name: "Strategy Lead",
        job: `Plans priorities and private research for ${shortDomain}`,
        description: `Home strategist for ${goal}.`,
        engineId: "personal",
      },
      {
        label: "Operations Specialist",
        name: "Operations Specialist",
        job: `Executes workflows and external deliverables for ${shortDomain}`,
        description: `Work operator for ${goal}.`,
        engineId: "work",
      },
      {
        label: "Quality Analyst",
        name: "Quality Analyst",
        job: `Audits outputs, edge cases, and readiness for ${shortDomain}`,
        description: `Work analyst for ${goal}.`,
        engineId: "work",
      },
    ],
    tool: {
      label: "Domain Tools MCP",
      tool: "workspace-mcp",
      action: "run_domain_tools",
    },
    approval: {
      label: "Approval Gate",
      condition: "requiresHumanSignoff === true",
      approver: "Owner",
    },
    output: {
      label: "Final Deliverable",
      format: "markdown",
    },
  };
}

/**
 * Generate a full n8n-style multi-agent workflow graph for a domain goal.
 * Layout:
 *   Trigger (x=40, y=140)
 *     -> Agent 1 (x=310, y=60) & Agent 2 (x=310, y=220)
 *     -> Tool / MCP (x=590, y=140)
 *     -> Agent 3 (x=860, y=140)
 *     -> Approval Gate (x=1130, y=140)
 *     -> [true] Output (x=1410, y=140)
 */
export function buildTeamStackGraph(rawGoal: string): AssemblerGraph {
  const goal = cleanGoal(rawGoal) || "Team Stack";
  const bp = buildBlueprint(goal);

  let graph = createGraph(bp.name);

  const trig = addNode(graph, {
    kind: "trigger",
    label: bp.trigger.label,
    x: 40,
    y: 140,
    config: { trigger: bp.trigger.trigger },
  });
  graph = trig.graph;

  const [a1, a2, a3] = bp.agents;

  const agent1 = addNode(graph, {
    kind: "agent",
    label: a1.label,
    engineId: a1.engineId,
    x: 310,
    y: 60,
    config: { job: a1.job, description: a1.description },
  });
  graph = agent1.graph;

  const agent2 = addNode(graph, {
    kind: "agent",
    label: a2.label,
    engineId: a2.engineId,
    x: 310,
    y: 220,
    config: { job: a2.job, description: a2.description },
  });
  graph = agent2.graph;

  const tool = addNode(graph, {
    kind: "tool",
    label: bp.tool.label,
    x: 590,
    y: 140,
    config: { tool: bp.tool.tool, action: bp.tool.action },
  });
  graph = tool.graph;

  const agent3 = addNode(graph, {
    kind: "agent",
    label: a3.label,
    engineId: a3.engineId,
    x: 860,
    y: 140,
    config: { job: a3.job, description: a3.description },
  });
  graph = agent3.graph;

  const approval = addNode(graph, {
    kind: "approval",
    label: bp.approval.label,
    x: 1130,
    y: 140,
    config: {
      condition: bp.approval.condition,
      approver: bp.approval.approver,
    },
  });
  graph = approval.graph;

  const output = addNode(graph, {
    kind: "output",
    label: bp.output.label,
    x: 1410,
    y: 140,
    config: { format: bp.output.format },
  });
  graph = output.graph;

  graph = connect(graph, { nodeId: trig.nodeId, port: "out" }, agent1.nodeId).graph;
  graph = connect(graph, { nodeId: trig.nodeId, port: "out" }, agent2.nodeId).graph;
  graph = connect(graph, { nodeId: agent1.nodeId, port: "out" }, tool.nodeId).graph;
  graph = connect(graph, { nodeId: agent2.nodeId, port: "out" }, tool.nodeId).graph;
  graph = connect(graph, { nodeId: tool.nodeId, port: "out" }, agent3.nodeId).graph;
  graph = connect(graph, { nodeId: agent3.nodeId, port: "out" }, approval.nodeId).graph;
  graph = connect(graph, { nodeId: approval.nodeId, port: "true" }, output.nodeId).graph;

  return graph;
}
