/* Handing a line of the desk to an agent. The agent writes the message; the
   person sends it. The line then rests, and comes back if nothing moved. */

import { addDays, localDay, type DeskLine, type DeskRow, type DeskSettings } from "@shared/desk";
import { dayWords, money, onDesk } from "@/lib/stores/desk-store";
import { KIND } from "./kinds";

/** Days a line rests after someone followed it up. */
export const REST_DAYS = 3;

const ASK: Record<DeskLine["kind"], string> = {
  money: "Write a short, polite payment reminder to this customer. List each invoice with its number, amount and due day. Offer one easy next step, such as confirming a payment day.",
  order: "Write a short, honest update to this customer about the order. Leave a clear gap where the new day goes, and tell me what I must find out before it is sent.",
  quote: "Write a short, friendly note asking whether this customer has questions about the quote. Do not offer a discount.",
  stock: "Write a short message to the supplier asking for price and earliest delivery day for this item. Suggest a quantity and say how you worked it out.",
  machine: "Help me get this machine running. List the first checks to make from the reason given, what to ask the maintenance person, and which orders on the desk could be affected.",
  promise: "Write a short, friendly reminder to the person who promised this, asking where it stands.",
  renewal: "List what I should check before this renews, and write a short message to the supplier asking for their best renewal terms.",
};

function told(row: DeskRow, settings: DeskSettings): string {
  const parts = KIND[row.kind].fields.flatMap((field) => {
    const value = row[field.key];
    if (value === undefined) return [];
    const words =
      field.key === "amount" ? money(Number(value), settings.currency) : field.type === "day" ? dayWords(String(value)) : String(value);
    return [`${field.label}: ${words}`];
  });
  if (row.chase) parts.push(`Already followed up ${row.chase.count} ${row.chase.count === 1 ? "time" : "times"}, last on ${row.chase.lastAt.slice(0, 10)}`);
  return `- ${parts.join("; ")}`;
}

export function followUpText(line: DeskLine, rows: readonly DeskRow[], settings: DeskSettings): string {
  const about = line.rows.flatMap((id) => rows.find((row) => row.id === id) ?? []);
  return [
    ASK[line.kind],
    "",
    "What is on my desk about it:",
    ...about.map((row) => told(row, settings)),
    "",
    "Use only these facts. Show me the message here first. Do not send anything and do not change my files.",
  ].join("\n");
}

/** Starts the job and rests the line. Answers with the chat to open. */
export async function followUp(line: DeskLine, rows: readonly DeskRow[], settings: DeskSettings, agentId?: string): Promise<string> {
  const api = window.selfimpulse;
  if (!api?.createTask || !api.sendMessage) throw new Error("Agents work in the desktop app.");
  const text = followUpText(line, rows, settings);
  const task = await api.createTask({
    title: `Follow up: ${line.title}`,
    objective: text,
    mode: "chat",
    permissionMode: "manual",
    ...(agentId ? { agentId } : {}),
  });
  await onDesk((desk) => desk.chased({ ids: line.rows, nextOn: addDays(localDay(), REST_DAYS), taskId: task.id }));
  /* the answer arrives on its own; a failure to start is told by the chat */
  void api.sendMessage({ taskId: task.id, text }).catch(() => undefined);
  return task.id;
}
