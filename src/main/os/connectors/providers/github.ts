/**
 * SelfImpulse OS — connectors/providers/github
 *
 * GitHub adapter (provider 'github'). Sandbox: `GithubMockServer` with
 * repos_list and pr_list (realistic canned repositories/pull requests) and
 * the push tool that REFUSES without approval — `push_commit` always
 * answers `status:'refused'` + `code:'approval_required'`: the connector
 * layer never pushes code to a remote without an approved approval record
 * (product law #4: nothing irreversible without confirmation). Live mode:
 * GitHub's MCP endpoint (2026 preview `https://api.githubcopilot.com/mcp/`,
 * env override `SELFIMPULSE_OS_GITHUB_MCP_URL`). Scopes: repo read + pull
 * request read; write via the approvals API only. Every response carries
 * meta.derivedUntil = now + 30d; derivedMarkers() feeds the sweep.
 */

import type { Clock } from "@/main/os/kernel/clock";
import { BaseProviderAdapter, MockMcpServer, type MockTool } from "./support";
import type { McpServerHandler } from "../mcp/transport";

/** GitHub's 2026 minimum scopes for an agent client (read + PR read). */
export const GITHUB_DEFAULT_SCOPES: readonly string[] = [
  "repo:status",
  "repo_deployment",
  "read:pull_requests",
  "read:org",
] as const;

/** Sandbox GitHub "server": canned repos/PRs + the approval-gated push. */
export class GithubMockServer implements McpServerHandler {
  private readonly server: MockMcpServer;
  /** push attempts recorded by the mock (all refused without approval). */
  readonly pushAttempts: { repo: string; ref: string }[] = [];

  constructor(opts: { clock?: Clock } = {}) {
    this.server = new MockMcpServer({
      provider: "github",
      serverInfo: { name: "github-mock", version: "2026.1" },
      clock: opts.clock,
      tools: this.tools(),
    });
  }

  async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    return await this.server.handle(method, params);
  }

  private tools(): MockTool[] {
    return [
      {
        name: "repos_list",
        title: "List repositories",
        description: "Repositories the linked installation can read.",
        parameters: { type: "object", properties: { limit: { type: "number" } } },
        run: () => ({
          repos: [
            { id: 4101, name: "studiomara-retainer", private: true, language: "TypeScript" },
            { id: 4102, name: "kyoto-itinerary-scripts", private: true, language: "Python" },
            { id: 4103, name: "selfimpulse-os", private: true, language: "TypeScript" },
          ],
        }),
      },
      {
        name: "pr_list",
        title: "List pull requests",
        description: "Open pull requests on one repository.",
        parameters: { type: "object", properties: { repo: { type: "string" } } },
        run: (args) => ({
          repo: String(args.repo ?? "unknown"),
          pulls: [
            { number: 412, title: "Fix vault envelope migration on reopen", author: "mara-dev", draft: false },
            { number: 413, title: "Add half-day grain to bridge busy windows", author: "the-user", draft: true },
          ],
        }),
      },
      {
        name: "push_commit",
        title: "Push commits to a ref",
        description:
          "Refused by the connector without an approved approval record — this mock never pushes.",
        parameters: {
          type: "object",
          properties: { repo: { type: "string" }, ref: { type: "string" } },
          required: ["repo", "ref"],
        },
        run: (args) => {
          this.pushAttempts.push({ repo: String(args.repo ?? ""), ref: String(args.ref ?? "") });
          return {
            status: "refused",
            code: "approval_required",
            note: "push is an irreversible remote write; requires an approved approval upstream",
          };
        },
      },
    ];
  }
}

/** Options for the adapter (clock injectable for deterministic tests). */
export interface GithubAdapterOpts {
  clock?: Clock;
}

/** The GitHub provider adapter (sandbox-capable; see file header). */
export class GithubAdapter extends BaseProviderAdapter {
  readonly mockServer: GithubMockServer;

  constructor(opts: GithubAdapterOpts = {}) {
    const mockServer = new GithubMockServer({ clock: opts.clock });
    super({
      provider: "github",
      title: "GitHub",
      defaultScopes: GITHUB_DEFAULT_SCOPES,
      authorizeBaseUrl: "https://github.com/login/oauth/authorize",
      mcpUrlEnv: "SELFIMPULSE_OS_GITHUB_MCP_URL",
      mcpUrlDefault: "https://api.githubcopilot.com/mcp/",
      mockServer: () => mockServer,
      clock: opts.clock,
    });
    this.mockServer = mockServer;
  }
}
