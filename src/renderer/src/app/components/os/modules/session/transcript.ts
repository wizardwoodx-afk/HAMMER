import { toolCallInput } from "@/lib/tool-call-facts";
import { lookupAgent } from "./local-agent";
import type { LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE — transcript export
   ----------------------------------------------------------------------------
   Builds the markdown artifact behind the header's "copy transcript" and
   "export .md" actions. Pure string work — no DOM, no state.
   ========================================================================= */

function formatMs(ms: number): string {
  if (ms >= 60_000) return `${Math.round(ms / 60_000)}m`;
  if (ms >= 1_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function agentName(agentId?: string): string {
  return (agentId && lookupAgent(agentId)?.name) || "Agent";
}

/** The full session as a clean markdown document. */
export function buildTranscriptMarkdown(
  title: string,
  turns: LiveTurn[],
): string {
  const out: string[] = [
    `# ${title}`,
    "",
    `- **Exported:** ${new Date().toISOString()}`,
    `- **Turns:** ${turns.length}`,
    "",
    "---",
    "",
  ];

  for (const turn of turns) {
    if (turn.role === "user") {
      out.push("## You", "", turn.content, "");
      continue;
    }

    if (turn.role === "agent") {
      const who = agentName(turn.agentId);
      const model = turn.model ? ` (${turn.model})` : "";
      out.push(`## ${who}${model}`, "");

      if (turn.thinking) {
        const seconds = formatMs(turn.thinkingMs ?? turn.durationMs);
        out.push(
          `<details><summary>Thought for ${seconds}</summary>`,
          "",
          turn.thinking,
          "",
          "</details>",
          "",
        );
      }

      for (const call of turn.toolCalls ?? []) {
        out.push(
          `**Tool \`${call.tool}\`** — \`${toolCallInput(call.input)}\` · ${call.status}` +
            ((call.durationMs ?? 0) > 0 ? ` · ${formatMs(call.durationMs ?? 0)}` : ""),
          "",
          "```text",
          call.output || "(no output)",
          "```",
          "",
        );
      }

      out.push(turn.content || "_(no output)_", "");
      continue;
    }

    /* system / tool rows — rare, but the log stays honest */
    out.push(`## ${turn.role}`, "", turn.content, "");
  }

  return out.join("\n");
}

/** A safe filename for the .md download. */
export function transcriptFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 64);
  return `${slug || "session"}.md`;
}

/** Copies text to the clipboard, with a legacy textarea fallback. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** Triggers a .md file download from the markdown transcript. */
export function downloadTranscript(title: string, markdown: string): void {
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = transcriptFilename(title);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
