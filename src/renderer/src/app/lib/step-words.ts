/* What a step did, in words a person would use. Tools name themselves by type
   ("Read file"); what matters on Live and Audit is which file. The backend's
   own summary carries it, so this only shortens paths and sets the tense. */

interface StepLike {
  tool: string;
  title?: string;
  detail?: string;
  status?: string;
  args?: unknown;
}

const VERBS: ReadonlyArray<[RegExp, string, string]> = [
  [/^read document\b/i, "Reading", "Read"],
  [/^create (?:document|spreadsheet|deck|pdf)\b/i, "Writing", "Wrote"],
  [/^read\b/i, "Reading", "Read"],
  [/^write\b/i, "Writing", "Wrote"],
  [/^edit\b/i, "Editing", "Edited"],
  [/^delete\b/i, "Deleting", "Deleted"],
  [/^move\b/i, "Moving", "Moved"],
  [/^list\b/i, "Looking in", "Looked in"],
  [/^search\b/i, "Searching for", "Searched for"],
  [/^convert\b/i, "Converting", "Converted"],
  [/^run\b/i, "Running", "Ran"],
];

/** Tools whose summary is a bare thing, with no verb in front of it. */
const BARE: Readonly<Record<string, [string, string]>> = {
  web_search: ["Looking up", "Looked up"],
  web_fetch: ["Opening", "Opened"],
  run_command: ["Running", "Ran"],
  ask_user: ["Asking:", "Asked:"],
  delegate_to_subagent: ["Handing over:", "Handed over:"],
};

const clip = (text: string, max = 110) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Full paths shrink to their last name; addresses to their site. */
export function shorten(text: string): string {
  return text
    .replace(/https?:\/\/(?:www\.)?([^/\s]+)\S*/g, "$1")
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\\/\s"“”→]+)+[\\/]([^\\/\s"“”→]+)[\\/]?/g, "$1");
}

/** The thing a step was given, for steps whose summary was replaced by an error. */
function givenIn(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const bag = args as Record<string, unknown>;
  for (const key of ["path", "filename", "url", "query", "command", "question", "instruction"]) {
    if (typeof bag[key] === "string" && bag[key]) return bag[key] as string;
  }
  return undefined;
}

export function stepWords(step: StepLike): string {
  const name = step.title || step.tool.replace(/_/g, " ");
  const going = step.status === "running" || step.status === "waiting";
  if (/plan/.test(step.tool)) return going ? "Making a plan" : name === "Update plan" ? "Made a plan" : name;

  if (step.status === "error") {
    const given = givenIn(step.args);
    return clip(given ? `${name}: ${shorten(given)}` : name);
  }
  const detail = step.detail?.trim().split(/\r?\n/)[0];
  if (!detail) return clip(name);

  const bare = BARE[step.tool];
  if (bare) {
    const said = step.tool === "delegate_to_subagent" ? detail.replace(/^\w+:\s*/, "") : detail;
    return clip(`${bare[going ? 0 : 1]} ${shorten(said)}`);
  }
  for (const [pattern, now, then] of VERBS) {
    if (pattern.test(detail)) return clip(shorten(detail.replace(pattern, going ? now : then)));
  }
  /* a summary this does not recognise may be raw JSON: the title is kinder */
  return clip(/^[[{]/.test(detail) ? name : name === detail ? name : `${name}: ${shorten(detail)}`);
}
