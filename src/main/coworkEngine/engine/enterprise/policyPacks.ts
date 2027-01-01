/**
 * Enterprise policy packs.
 *
 * A pack is a named bundle of real Work policy DSL documents. Applying one
 * upserts the documents into the policy store, validates them through the
 * policy engine, and records the pack in enterprise state. Nothing here is a
 * dashboard badge: an applied pack changes the gate's decisions immediately.
 */

export interface EnterprisePackPolicy {
  name: string;
  source: string;
}

export interface EnterprisePackDefinition {
  id: string;
  name: string;
  description: string;
  version: string;
  policies: EnterprisePackPolicy[];
}

export const ENTERPRISE_POLICY_PACKS: readonly EnterprisePackDefinition[] = [
  {
    id: "least-privilege",
    name: "Least privilege",
    description:
      "Confines file mutation to the run workspace and blocks high-risk shell commands without an explicit policy override.",
    version: "1.0.0",
    policies: [
      {
        name: "ent-least-privilege-workspace",
        source: `// Enterprise pack: least privilege - workspace confinement.
policy ent-least-privilege-workspace version 1 scope org
{
  forbid (tool == "fs.write") when path outside workspace;
  forbid (tool == "fs.patch") when path outside workspace;
  forbid (tool == "fs.remove") when path outside workspace;
  forbid (tool == "fs.move") when path outside workspace;
  forbid (tool == "fs.move") when args.to outside workspace;
  forbid (tool == "fs.mkdir") when path outside workspace;
}`,
      },
      {
        name: "ent-least-privilege-shell",
        source: `// Enterprise pack: high-risk shell execution must not run unattended.
policy ent-least-privilege-shell version 1 scope org
{
  forbid (tool matches "shell\\\\..*") when risk == high;
}`,
      },
    ],
  },
  {
    id: "production-change-control",
    name: "Production change control",
    description:
      "Requires a human decision for deployment, infrastructure and git operations, and keeps shell authority narrow.",
    version: "1.0.0",
    policies: [
      {
        name: "ent-production-deploy",
        source: `// Enterprise pack: production changes require a human decision.
policy ent-production-deploy version 1 scope org
{
  consult (tool matches "shell\\\\..*") when command has "deploy";
  consult (tool matches "shell\\\\..*") when command has "terraform";
  consult (tool matches "shell\\\\..*") when command has "kubectl";
  consult (tool matches "shell\\\\..*") when command has "helm";
  consult (tool matches "git\\\\..*");
}`,
      },
    ],
  },
  {
    id: "data-protection",
    name: "Data protection",
    description:
      "Prevents the agent from writing or moving credential-shaped files such as .env, private keys and credential stores.",
    version: "1.0.0",
    policies: [
      {
        name: "ent-secret-file-writes",
        source: `// Enterprise pack: credential-shaped files are not agent writable.
policy ent-secret-file-writes version 1 scope org
{
  forbid (tool == "fs.write") when path matches ".*(\\\\.env|\\\\.pem|\\\\.key|id_rsa|credentials).*";
  forbid (tool == "fs.patch") when path matches ".*(\\\\.env|\\\\.pem|\\\\.key|id_rsa|credentials).*";
  forbid (tool == "fs.move") when path matches ".*(\\\\.env|\\\\.pem|\\\\.key|id_rsa|credentials).*";
}`,
      },
    ],
  },
  {
    id: "external-tool-control",
    name: "External tool control",
    description:
      "Makes every MCP and third-party tool a consult and hard-denies principals without the mcp:write scope.",
    version: "1.0.0",
    policies: [
      {
        name: "ent-external-tool-scope",
        source: `// Enterprise pack: third-party tools need a scoped principal.
policy ent-external-tool-scope version 1 scope org
{
  consult (tool matches "mcp\\\\..*");
  forbid (tool matches "mcp\\\\..*") when principal.scope != "mcp:write";
}`,
      },
    ],
  },
  {
    id: "audit-backstop",
    name: "Audit backstop",
    description:
      "Requires a human decision for every high-risk action and keeps a second confinement rule for destructive file operations.",
    version: "1.0.0",
    policies: [
      {
        name: "ent-audit-high-risk",
        source: `// Enterprise pack: high-risk actions always surface to a human.
policy ent-audit-high-risk version 1 scope org
{
  consult (risk == high);
  forbid (tool == "fs.remove") when path outside workspace;
}`,
      },
    ],
  },
];

export function enterprisePack(id: string): EnterprisePackDefinition | undefined {
  return ENTERPRISE_POLICY_PACKS.find((pack) => pack.id === id);
}
