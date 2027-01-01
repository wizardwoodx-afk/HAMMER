"use client";

/* ============================================================================
   SETTINGS · MCP SERVER DIALOG
   ----------------------------------------------------------------------------
   Add or edit one MCP server through the real `mcpUpsert` bridge (the main
   process validates, persists and reconnects it). Header/env values are
   write-only credentials: the settings projection only carries their names,
   a blank value keeps the stored secret, and nothing here ever echoes one
   back. Removing and restarting stay with the row that owns the server.
   ========================================================================= */

import { useEffect, useState } from "react";
import type { McpServerConfig, McpTransport } from "@shared/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { FieldLabel, GhostButton, PrimaryButton, TextInput } from "./shared";

const TRANSPORTS: McpTransport[] = ["stdio", "http", "sse"];

interface Draft {
  name: string;
  transport: McpTransport;
  command: string;
  args: string;
  url: string;
  env: string;
  headers: string;
  enabled: boolean;
}

function pairsToText(pairs: Record<string, string> | undefined): string {
  return Object.entries(pairs ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function draftOf(server: McpServerConfig | null): Draft {
  return {
    name: server?.name ?? "",
    transport: server?.transport ?? "stdio",
    command: server?.command ?? "",
    args: (server?.args ?? []).join(" "),
    url: server?.url ?? "",
    env: pairsToText(server?.env),
    headers: pairsToText(server?.headers),
    enabled: server?.enabled ?? true,
  };
}

/** KEY=value lines → record. Throws a plain sentence on a malformed line. */
function parsePairs(text: string, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) throw new Error(`${what}: “${trimmed}” is not KEY=value.`);
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) {
      throw new Error(`${what}: “${key}” is not a valid name.`);
    }
    out[key] = value;
  }
  return out;
}

export function McpServerDialog({
  server,
  onClose,
  onSaved,
}: {
  /** null → adding a new server; a row → editing it */
  server: McpServerConfig | null;
  onClose: () => void;
  /** the bridge's fresh status list after a successful upsert */
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(server));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(draftOf(server));
    setError(null);
  }, [server]);

  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const remote = draft.transport !== "stdio";
  const editing = server !== null;

  const submit = async () => {
    setError(null);
    const name = draft.name.trim();
    if (!name) {
      setError("Name the server first — the name is what the tool list shows.");
      return;
    }
    let url: string | undefined;
    if (remote) {
      const raw = draft.url.trim();
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("scheme");
        url = raw;
      } catch {
        setError("Enter a valid http(s) URL for a remote server.");
        return;
      }
    } else if (!draft.command.trim()) {
      setError("Enter the command a stdio server starts from.");
      return;
    }

    let env: Record<string, string>;
    let headers: Record<string, string>;
    try {
      env = remote ? {} : parsePairs(draft.env, "Environment");
      headers = remote ? parsePairs(draft.headers, "Headers") : {};
    } catch (err) {
      setError(err instanceof Error ? err.message : "The key/value lines could not be read.");
      return;
    }

    const config: McpServerConfig = {
      id: server?.id ?? `mcp-${crypto.randomUUID()}`,
      name,
      transport: draft.transport,
      command: remote ? "" : draft.command.trim(),
      args: remote ? [] : draft.args.trim().split(/\s+/).filter(Boolean),
      ...(remote && url ? { url } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      enabled: draft.enabled,
      source: server?.source ?? "manual",
      ...(server?.preset ? { preset: server.preset } : {}),
      ...(server?.toolAllowlist ? { toolAllowlist: server.toolAllowlist } : {}),
      ...(server?.sourceUrl ? { sourceUrl: server.sourceUrl } : {}),
    };

    const upsert = window.selfimpulse?.upsertMcp;
    if (!upsert) {
      setError("The desktop bridge is unavailable, so the server was not saved.");
      return;
    }
    setSaving(true);
    try {
      await upsert(config);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The desktop app refused the server.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-[length:var(--t-15)]">
            {editing ? `Edit ${server?.name ?? "server"}` : "Add an MCP server"}
          </DialogTitle>
          <DialogDescription className="text-[length:var(--t-13)] leading-relaxed">
            {editing
              ? "Changes are saved to this workspace and the server reconnects with them."
              : "A stdio server runs a local command; an http or sse server is reached by URL."}{" "}
            Header and environment values are stored by the main process and never shown again.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="mcp-dialog-name">Name</FieldLabel>
              <TextInput
                id="mcp-dialog-name"
                value={draft.name}
                onChange={(event) => patch({ name: event.target.value })}
                placeholder="Filesystem tools"
                disabled={saving}
              />
            </div>
            <div>
              <FieldLabel htmlFor="mcp-dialog-transport">Transport</FieldLabel>
              <select
                id="mcp-dialog-transport"
                value={draft.transport}
                onChange={(event) => patch({ transport: event.target.value as McpTransport })}
                disabled={saving}
                className="h-9 w-full rounded-lg border border-border bg-secondary/50 px-3 text-[length:var(--t-13)] text-foreground focus:border-ring/40 focus:outline-none disabled:opacity-60"
              >
                {TRANSPORTS.map((transport) => (
                  <option key={transport} value={transport}>
                    {transport}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {remote ? (
            <>
              <div>
                <FieldLabel htmlFor="mcp-dialog-url">Server URL</FieldLabel>
                <TextInput
                  id="mcp-dialog-url"
                  mono
                  value={draft.url}
                  onChange={(event) => patch({ url: event.target.value })}
                  placeholder="https://mcp.example.com/mcp"
                  disabled={saving}
                />
              </div>
              <div>
                <FieldLabel htmlFor="mcp-dialog-headers" hint="one KEY=value per line">
                  Headers
                </FieldLabel>
                <textarea
                  id="mcp-dialog-headers"
                  rows={3}
                  value={draft.headers}
                  onChange={(event) => patch({ headers: event.target.value })}
                  placeholder={"Authorization=Bearer …"}
                  disabled={saving}
                  spellCheck={false}
                  className="w-full resize-y rounded-lg border border-border bg-secondary/50 px-3 py-2 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus:border-ring/40 focus:outline-none disabled:opacity-60"
                />
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <FieldLabel htmlFor="mcp-dialog-command">Command</FieldLabel>
                  <TextInput
                    id="mcp-dialog-command"
                    mono
                    value={draft.command}
                    onChange={(event) => patch({ command: event.target.value })}
                    placeholder="npx"
                    disabled={saving}
                  />
                </div>
                <div>
                  <FieldLabel htmlFor="mcp-dialog-args" hint="space separated">
                    Arguments
                  </FieldLabel>
                  <TextInput
                    id="mcp-dialog-args"
                    mono
                    value={draft.args}
                    onChange={(event) => patch({ args: event.target.value })}
                    placeholder="-y @modelcontextprotocol/server-filesystem"
                    disabled={saving}
                  />
                </div>
              </div>
              <div>
                <FieldLabel htmlFor="mcp-dialog-env" hint="one KEY=value per line">
                  Environment
                </FieldLabel>
                <textarea
                  id="mcp-dialog-env"
                  rows={3}
                  value={draft.env}
                  onChange={(event) => patch({ env: event.target.value })}
                  placeholder={"API_KEY=…"}
                  disabled={saving}
                  spellCheck={false}
                  className="w-full resize-y rounded-lg border border-border bg-secondary/50 px-3 py-2 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus:border-ring/40 focus:outline-none disabled:opacity-60"
                />
              </div>
            </>
          )}

          <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Stored values are never shown. A blank value keeps the saved secret; type a new one
            to replace it. Changing the endpoint or command of a server that has saved secrets
            requires re-entering them.
          </p>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-secondary/30 px-3 py-2">
            <span className="text-[length:var(--t-13)] text-foreground">
              {draft.enabled ? "Enabled — starts with the app" : "Paused — saved, not started"}
            </span>
            <Switch
              checked={draft.enabled}
              onCheckedChange={(enabled) => patch({ enabled })}
              disabled={saving}
              aria-label="Enable this server"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-destructive"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <GhostButton onClick={onClose} disabled={saving}>
              Cancel
            </GhostButton>
            <PrimaryButton onClick={() => void submit()} disabled={saving} spinning={saving}>
              {saving ? "Saving…" : editing ? "Save server" : "Add server"}
            </PrimaryButton>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
