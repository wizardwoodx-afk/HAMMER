/**
 * SelfImpulse OS — tools/desk/external
 *
 * The external-effects cluster: tools whose effects would leave the desk
 * space — `file_share`, `slack_post`, `github_push`, `deploy_or_sign`.
 * Every one of them sits at `confirm` (or `unlock` for deploy/sign) and
 * REFUSES to run unless a live connector session is available.
 *
 * The connector seam is a stub hook, deliberately: a connectors module
 * (src/os/connectors) can install a provider-aware implementation with
 * `setDeskConnectorHook((tool, args) => ToolResult | null)`. The hook
 * returns a ToolResult when it handled the call, or null to decline —
 * null (the default, no hook installed) means the no-op refusal below with
 * a clear summary. Nothing ever leaves the space through this module alone.
 */

import { z } from "zod";
import type { ToolDef, ToolResult } from "../types";
import { errDesk } from "./support";

/* ---------------------------------------------------------------- */
/* Connector hook (documented for the connectors module)             */
/* ---------------------------------------------------------------- */

/**
 * A provider registry seam for external tools. The connectors module
 * implements this to route an external tool call through a live
 * ConnectorSession; returning null declines (the tool then refuses).
 */
export type DeskConnectorHook = (tool: string, args: unknown) => ToolResult | null;

let deskConnectorHook: DeskConnectorHook | null = null;

/**
 * Install (or clear, with null) the connector hook for external Desk tools.
 * The connectors module calls this once its sessions are live; until then
 * every external tool refuses with 'awaiting connector'.
 */
export function setDeskConnectorHook(hook: DeskConnectorHook | null): void {
  deskConnectorHook = hook;
}

/** Consult the installed hook; null when absent or when it declines. */
export function callDeskConnector(tool: string, args: unknown): ToolResult | null {
  return deskConnectorHook !== null ? deskConnectorHook(tool, args) : null;
}

/** The default no-op refusal: nothing left the desk space. */
export function deskConnectorRefusal(tool: string, provider: string, detail: string): ToolResult {
  return errDesk("policy_denied", `${detail} (${tool}/${provider})`, { tool });
}

/* ---------------------------------------------------------------- */
/* file_share                                                         */
/* ---------------------------------------------------------------- */

const FileShareInput = z
  .object({
    docId: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    to: z.string().min(1).optional(),
    expiresInDays: z.number().int().min(1).max(30).optional(),
  })
  .passthrough();
type FileShareArgs = z.infer<typeof FileShareInput>;

/**
 * `file_share` — share a workspace file externally. Level `confirm` (seed),
 * irreversible, external. Refuses without a connector session — nothing is
 * shared until one is installed.
 */
const fileShare: ToolDef<FileShareArgs> = {
  name: "file_share",
  title: "File share",
  description: "Share a document/file with an external recipient — needs a live connector session; refuses otherwise.",
  space: "desk",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: FileShareInput,
  preview: (args) => ({
    headline: `Share ${args.path ?? args.docId ?? "a file"}${args.to !== undefined ? ` with ${args.to}` : ""} (external)`,
    recipient: args.to ?? null,
    amountOrCount: "1 file",
    reversible: false,
    dataDestination: "file-sharing connector (outside the desk space)",
  }),
  run: (args) => {
    void args;
    const viaConnector = callDeskConnector("file_share", args);
    if (viaConnector !== null) return Promise.resolve(viaConnector);
    return Promise.resolve(
      deskConnectorRefusal(
        "file_share",
        "file-sharing",
        "awaiting connector: no file-sharing session is connected — nothing left the desk space"
      )
    );
  },
};

/* ---------------------------------------------------------------- */
/* slack_post                                                         */
/* ---------------------------------------------------------------- */

const SlackPostInput = z
  .object({
    channel: z.string().min(1).optional(),
    message: z.string().min(1).optional(),
    threadTs: z.string().min(1).optional(),
  })
  .passthrough();
type SlackPostArgs = z.infer<typeof SlackPostInput>;

/**
 * `slack_post` — post a message to a Slack channel. Level `confirm` (seed),
 * irreversible, external. Refuses without a Slack connector session.
 */
const slackPost: ToolDef<SlackPostArgs> = {
  name: "slack_post",
  title: "Slack post",
  description: "Post a message to a Slack channel through the Slack connector; refuses without a session.",
  space: "desk",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: SlackPostInput,
  preview: (args) => ({
    headline: `Post to Slack${args.channel !== undefined ? ` channel ${args.channel}` : ""} (external)`,
    recipient: args.channel ?? null,
    amountOrCount: "1 message",
    reversible: false,
    dataDestination: "Slack connector (outside the desk space)",
  }),
  run: (args) => {
    const viaConnector = callDeskConnector("slack_post", args);
    if (viaConnector !== null) return Promise.resolve(viaConnector);
    return Promise.resolve(
      deskConnectorRefusal("slack_post", "slack", "awaiting connector: no Slack session is connected — nothing was posted")
    );
  },
};

/* ---------------------------------------------------------------- */
/* github_push                                                        */
/* ---------------------------------------------------------------- */

const GithubPushInput = z
  .object({
    repo: z.string().min(1).optional(),
    branch: z.string().min(1).optional(),
    commitMessage: z.string().min(1).optional(),
    files: z.array(z.string().min(1)).optional(),
  })
  .passthrough();
type GithubPushArgs = z.infer<typeof GithubPushInput>;

/**
 * `github_push` — push a commit to a repository. Level `confirm` (seed),
 * irreversible, external. Refuses without a GitHub connector session.
 */
const githubPush: ToolDef<GithubPushArgs> = {
  name: "github_push",
  title: "GitHub push",
  description: "Push a commit to a GitHub repository through the connector; refuses without a session.",
  space: "desk",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: GithubPushInput,
  preview: (args) => ({
    headline: `Push to ${args.repo ?? "a repository"}${args.branch !== undefined ? ` (${args.branch})` : ""} (external)`,
    recipient: args.repo ?? null,
    amountOrCount: "1 push",
    reversible: false,
    dataDestination: "GitHub connector (outside the desk space)",
  }),
  run: (args) => {
    const viaConnector = callDeskConnector("github_push", args);
    if (viaConnector !== null) return Promise.resolve(viaConnector);
    return Promise.resolve(
      deskConnectorRefusal("github_push", "github", "awaiting connector: no GitHub session is connected — nothing was pushed")
    );
  },
};

/* ---------------------------------------------------------------- */
/* deploy_or_sign                                                     */
/* ---------------------------------------------------------------- */

const DeployOrSignInput = z
  .object({
    /** What is being acted on (a target id, environment or document ref). */
    target: z.string().min(1).optional(),
    kind: z.enum(["deploy", "sign"]).optional(),
    environment: z.string().min(1).optional(),
  })
  .passthrough();
type DeployOrSignArgs = z.infer<typeof DeployOrSignInput>;

/**
 * `deploy_or_sign` — deploy to an environment or sign a document. Level
 * `unlock` (seed) — the strongest gate short of 'never'. Refuses without a
 * connector session AND the unlock confirmation flow.
 */
const deployOrSign: ToolDef<DeployOrSignArgs> = {
  name: "deploy_or_sign",
  title: "Deploy or sign",
  description:
    "Deploy to an environment or sign a document — unlock-level action; " +
    "refuses without a live connector session and the unlock confirmation.",
  space: "desk",
  level: "unlock",
  reversible: false,
  externalSideEffect: true,
  input: DeployOrSignInput,
  preview: (args) => ({
    headline: `${args.kind === "sign" ? "Sign" : "Deploy"} ${args.target ?? "the target"} (unlock + confirmation required)`,
    recipient: null,
    amountOrCount: "1 action",
    reversible: false,
    dataDestination: "deployment / signing connector (outside the desk space)",
  }),
  run: (args) => {
    const viaConnector = callDeskConnector("deploy_or_sign", args);
    if (viaConnector !== null) return Promise.resolve(viaConnector);
    return Promise.resolve(
      deskConnectorRefusal(
        "deploy_or_sign",
        "deploy-sign",
        "awaiting connector + unlock confirmation: no deploy/sign session is connected — nothing was deployed or signed"
      )
    );
  },
};

/** The external-effects cluster. */
export const EXTERNAL_TOOLS: readonly ToolDef[] = [fileShare, slackPost, githubPush, deployOrSign];
