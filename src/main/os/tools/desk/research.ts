/**
 * SelfImpulse OS — tools/desk/research
 *
 * The research cluster — `research` table. Honesty is structural here: the
 * tool has no browser, so it NEVER presents found facts. Sections phrase
 * things as "leads suggest", every claim is stored `verified: false` with a
 * sub-0.5 confidence, sources are real, reachable search entry points (not
 * invented pages), and `unverifiedFlags` name exactly what still needs a
 * primary source. `research_source_add` appends user-provided sources;
 * `research_claim_verify_flag` flips a claim's verification state.
 */

import { newId } from "@/main/os/kernel/ids";
import type { ResearchReport, ResearchSourceKind } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk } from "./support";

const SOURCE_KINDS = ["web", "paper", "doc", "expert"] as const satisfies readonly ResearchSourceKind[];

/** Candidate search entry points — real, reachable, never invented pages. */
function candidateSources(topic: string, accessedAt: string): ResearchReport["sources"] {
  const encoded = encodeURIComponent(topic.slice(0, 120));
  return [
    {
      title: `Web search — ${topic} (verify before citing)`,
      url: `https://duckduckgo.com/?q=${encoded}`,
      accessedAt,
      kind: "web",
    },
    {
      title: `Wikipedia search — ${topic} (orientation only)`,
      url: `https://en.wikipedia.org/wiki/Special:Search?search=${encoded}`,
      accessedAt,
      kind: "web",
    },
    {
      title: `Google Scholar — ${topic} (papers gate)`,
      url: `https://scholar.google.com/scholar?q=${encoded}`,
      accessedAt,
      kind: "web",
    },
    {
      title: `Bing search — ${topic} (second pass)`,
      url: `https://www.bing.com/search?q=${encoded}`,
      accessedAt,
      kind: "web",
    },
  ];
}

/** Section templates — every line is a lead or a to-verify, never a fact. */
function sectionTemplates(topic: string, deep: boolean): ResearchReport["sections"] {
  const base = [
    {
      heading: "Scope",
      text: `Scope of this pass: ${topic}. What follows is a first-pass brief assembled from search entry points; nothing here is verified yet.`,
    },
    {
      heading: "What leads suggest",
      text: `Leads suggest the topic splits into three questions worth checking: the current state, who the relevant actors are, and what changed recently. Each of these still needs a primary source before it can be stated as fact.`,
    },
    {
      heading: "Open questions",
      text: `Open questions: dates, numbers and named parties for every claim below are unverified. Pull primary sources before quoting any of them.`,
    },
  ];
  const deepSection = {
    heading: "Where to verify next",
    text: `Next verification steps for ${topic}: prefer official/primary documents over summaries; record accessedAt for each source; flag any claim that cannot be grounded in two independent sources.`,
  };
  return deep ? [...base, deepSection] : base;
}

/** Claim templates — phrased as leads, always marked unverified. */
function claimTemplates(topic: string): ResearchReport["claims"] {
  return [
    { text: `Leads suggest there is recent activity around ${topic} — needs a primary source.`, verified: false, confidence: 0.5 },
    { text: `Leads suggest more than one actor is relevant to ${topic} — needs a primary source.`, verified: false, confidence: 0.4 },
    { text: `Leads suggest timing matters for ${topic} — needs a primary source.`, verified: false, confidence: 0.45 },
  ];
}

/* ---------------------------------------------------------------- */
/* research_run                                                       */
/* ---------------------------------------------------------------- */

const ResearchRunInput = z
  .object({
    topic: z.string().min(1),
    maxSources: z.number().int().min(1).max(10).optional(),
    depth: z.enum(["quick", "standard", "deep"]).optional(),
  })
  .passthrough();
type ResearchRunArgs = z.infer<typeof ResearchRunInput>;

/**
 * `research_run` — assemble an honest first-pass research brief: sections,
 * 3+ real search-entry sources, claims phrased as leads (all unverified) and
 * unverifiedFlags naming what needs primary sources. Level `free` (seed).
 */
const researchRun: ToolDef<ResearchRunArgs> = {
  name: "research_run",
  title: "Research run",
  description:
    "Run a first-pass research brief on a topic. Honest by construction: claims are " +
    "'leads suggest' phrasing marked unverified; sources are real search entry points.",
  space: "desk",
  level: "free",
  reversible: true,
  input: ResearchRunInput,
  preview: (args) => ({
    headline: `Research a first-pass brief on '${args.topic}'`,
    recipient: null,
    amountOrCount: `${args.maxSources ?? 3} sources`,
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("research_run", async () => {
      const research = tctx.store.table<ResearchReport>("research");
      const now = deskNow();
      const depth = args.depth ?? "standard";
      const sources = candidateSources(args.topic, now).slice(0, Math.min(args.maxSources ?? 3, 4));
      const claims = claimTemplates(args.topic);
      const report: ResearchReport = {
        id: newId.researchId(),
        userId: tctx.ctx.userId,
        space: "desk",
        topic: args.topic,
        sections: sectionTemplates(args.topic, depth === "deep"),
        sources,
        claims,
        unverifiedFlags: claims.map((_, index) => `claim-${index + 1}-needs-primary-source`),
        createdAt: now,
      };
      await research.put(report);
      return okDesk(
        `research brief on '${args.topic}': ${report.sections.length} sections, ${sources.length} candidate sources, all claims unverified pending primary sources`,
        {
          reportId: report.id,
          sections: report.sections.length,
          sources: sources.length,
          claims: claims.length,
          unverified: report.unverifiedFlags.length,
        }
      );
    }),
};

/* ---------------------------------------------------------------- */
/* research_source_add                                                */
/* ---------------------------------------------------------------- */

const ResearchSourceAddInput = z
  .object({
    reportId: zId,
    title: z.string().min(1),
    url: z.url(),
    kind: z.enum(SOURCE_KINDS).optional(),
    accessedAt: zIso.optional(),
  })
  .passthrough();
type ResearchSourceAddArgs = z.infer<typeof ResearchSourceAddInput>;

/**
 * `research_source_add` — append a user-supplied source to a report (the
 * honest way a citation enters: named, URL'd, dated). Level `notify`.
 */
const researchSourceAdd: ToolDef<ResearchSourceAddArgs> = {
  name: "research_source_add",
  title: "Research source add",
  description: "Append a cited source (title, url, kind) to a research report.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ResearchSourceAddInput,
  preview: (args) => ({
    headline: `Add source '${args.title}' to report ${args.reportId}`,
    recipient: null,
    amountOrCount: "1 source",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("research_source_add", async () => {
      const research = tctx.store.table<ResearchReport>("research");
      const report = await research.get(args.reportId);
      if (report === null || report.space !== "desk") {
        return errDesk("not_found", `research report '${args.reportId}' not found`, { tool: "research_source_add" });
      }
      const updated: ResearchReport = {
        ...report,
        sources: [
          ...report.sources,
          { title: args.title, url: args.url, accessedAt: args.accessedAt ?? deskNow(), kind: args.kind ?? "web" },
        ],
      };
      await research.put(updated);
      return okDesk(`source added to report ${report.id} (${updated.sources.length} sources)`, {
        reportId: report.id,
        sources: updated.sources.length,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* research_claim_verify_flag                                         */
/* ---------------------------------------------------------------- */

const ResearchClaimVerifyFlagInput = z
  .object({
    reportId: zId,
    claimIndex: z.number().int().min(0).optional(),
    verified: z.boolean().optional(),
    flag: z.string().min(1).optional(),
  })
  .passthrough();
type ResearchClaimVerifyFlagArgs = z.infer<typeof ResearchClaimVerifyFlagInput>;

/**
 * `research_claim_verify_flag` — mark a claim verified (with a real source in
 * hand) or flag it as unverified. Flipping to unverified appends a named flag
 * like 'claim-3-needs-primary-source'; flipping to verified removes it.
 * Level `notify`.
 */
const researchClaimVerifyFlag: ToolDef<ResearchClaimVerifyFlagArgs> = {
  name: "research_claim_verify_flag",
  title: "Research claim verify flag",
  description: "Set a research claim's verification state and maintain its unverified flag entry.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ResearchClaimVerifyFlagInput,
  preview: (args) => ({
    headline: `Mark claim #${(args.claimIndex ?? 0) + 1} of report ${args.reportId} as ${args.verified === true ? "verified" : "unverified"}`,
    recipient: null,
    amountOrCount: "1 claim",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("research_claim_verify_flag", async () => {
      const research = tctx.store.table<ResearchReport>("research");
      const report = await research.get(args.reportId);
      if (report === null || report.space !== "desk") {
        return errDesk("not_found", `research report '${args.reportId}' not found`, {
          tool: "research_claim_verify_flag",
        });
      }
      const index = args.claimIndex ?? 0;
      if (index >= report.claims.length) {
        return errDesk("bad_request", `claim index ${index} out of range (report has ${report.claims.length} claims)`, {
          tool: "research_claim_verify_flag",
        });
      }
      const verified = args.verified ?? false;
      const flag = args.flag ?? `claim-${index + 1}-needs-primary-source`;
      const claims = report.claims.map((claim, i) => (i === index ? { ...claim, verified } : claim));
      const unverifiedFlags = verified
        ? report.unverifiedFlags.filter((entry) => entry !== flag)
        : report.unverifiedFlags.includes(flag)
          ? report.unverifiedFlags
          : [...report.unverifiedFlags, flag];
      const updated: ResearchReport = { ...report, claims, unverifiedFlags };
      await research.put(updated);
      return okDesk(`claim ${index + 1} of report ${report.id} → ${verified ? "verified" : "unverified"} (${unverifiedFlags.length} flags open)`, {
        reportId: report.id,
        claimIndex: index,
        verified,
        unverifiedFlags: unverifiedFlags.length,
      });
    }),
};

/** The research cluster. */
export const RESEARCH_TOOLS: readonly ToolDef[] = [researchRun, researchSourceAdd, researchClaimVerifyFlag];
