/* What each "/" command does, in words anyone reads once and understands, and
   the group it belongs to. Both composers read this; neither keeps its own. */

export type CommandGroup = "ask" | "chat" | "space" | "go";

export const COMMAND_GROUPS: ReadonlyArray<{ id: CommandGroup; label: string }> = [
  { id: "ask", label: "Ask for" },
  { id: "chat", label: "This chat" },
  { id: "space", label: "How it works" },
  { id: "go", label: "Go to" },
];

const WORDS: Readonly<Record<string, readonly [CommandGroup, string]>> = {
  "/plan": ["ask", "A plan first, with nothing changed until you agree"],
  "/goal": ["ask", "A goal it keeps working on until it is met"],
  "/target": ["ask", "An exact result it researches, builds and checks"],
  "/hands-off": ["ask", "Work it finishes alone, without stopping to ask"],
  "/search": ["ask", "An answer from the web, with its sources"],
  "/crew": ["ask", "Several helpers sharing one job"],
  "/ask": ["ask", "A quick answer to a question"],
  "/review": ["ask", "A check of recent changes, with the problems found"],
  "/file": ["ask", "A file from the folder you chose"],
  "/init": ["ask", "House rules for this folder, shown to you before saving"],
  "/new": ["chat", "Start a new one"],
  "/rename": ["chat", "Give it another name"],
  "/undo": ["chat", "Take back your last message and edit it"],
  "/compact": ["chat", "Shorten what it remembers, to make room"],
  "/fork": ["chat", "Carry on in a copy and keep this one as it is"],
  "/export": ["chat", "Save it as a file"],
  "/think": ["space", "Home — thinking and writing only"],
  "/work": ["space", "Work — files, commands and the browser too"],
  "/mode": ["space", "Change between Home and Work"],
  "/open": ["go", "Any file, command or chat, by name"],
  "/automation": ["go", "Automations"],
  "/skills": ["go", "Skills"],
  "/models": ["go", "Models"],
  "/profile": ["go", "Your profile"],
};

const ORDER = COMMAND_GROUPS.map((group) => group.id);

export const groupOfCommand = (cmd: string): CommandGroup => WORDS[cmd]?.[0] ?? "ask";

/** The same commands (with the older wording kept as `was`, so searching by it
 *  still finds them) with plain words, in the order the menu shows them.
 *  "/cowork" is the old name of "/work": it still works, but is not listed. */
export function inPlainWords<T extends { cmd: string; blurb: string }>(commands: readonly T[]): Array<T & { was: string }> {
  const place = Object.keys(WORDS);
  return commands
    .filter((command) => command.cmd !== "/cowork")
    .map((command) => ({ ...command, was: command.blurb, blurb: WORDS[command.cmd]?.[1] ?? command.blurb }))
    .sort((a, b) => ORDER.indexOf(groupOfCommand(a.cmd)) - ORDER.indexOf(groupOfCommand(b.cmd)) || place.indexOf(a.cmd) - place.indexOf(b.cmd));
}
