/* What the "@" list says about each thing. Skills are described for the model
   that uses them, often at paragraph length; a person choosing one needs the
   first sentence. The full text stays on the Skills page. */

export function firstSentence(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const end = line.search(/[。！？]|[.!?](?=\s)/);
  return end < 0 ? line : line.slice(0, end + 1);
}

const ORDER = { agent: 0, session: 1, skill: 2 } as const;

/** People first, then chats, then skills. Order inside each kind is kept. */
export function peopleFirst<T extends { icon: keyof typeof ORDER }>(hints: readonly T[]): T[] {
  return [...hints].sort((a, b) => ORDER[a.icon] - ORDER[b.icon]);
}
