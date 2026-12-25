/**
 * Chat-format export: records rendered as OpenAI-style message arrays
 * (system inside messages) and Anthropic-style (system separate, user +
 * assistant messages only). Both styles are derived deterministically from
 * the record, so regeneration is byte-identical.
 */
import {
  computeChatId,
  type ChatFormatRecord,
  type DatasetRecord,
} from '../schema.js';

export type ChatStyle = 'openai' | 'anthropic';

/** Build chat-format records for one source record in the given styles. */
export function toChatFormatRecords(
  record: DatasetRecord,
  styles: readonly ChatStyle[] = ['openai', 'anthropic'],
): ChatFormatRecord[] {
  const out: ChatFormatRecord[] = [];
  for (const style of styles) {
    const content = {
      sourceRecordId: record.id,
      category: record.category,
      style,
      system: record.scenario.system,
      messages: chatMessages(record),
    };
    out.push({ id: computeChatId(content), ...content });
  }
  return out;
}

/** Message bodies per style: user turns then the ideal assistant answer. */
function chatMessages(record: DatasetRecord): ChatFormatRecord['messages'] {
  const messages: ChatFormatRecord['messages'] = [];
  for (const turn of record.scenario.userTurns) messages.push({ role: 'user', content: turn.content });
  const assistantText = [record.idealResponse.turns.map((t) => t.text).join(' '), record.idealResponse.final]
    .filter((t) => t.length > 0)
    .join('\n\n');
  messages.push({ role: 'assistant', content: assistantText });
  return messages;
}

/**
 * Export line for a chat record: OpenAI style embeds the system turn as the
 * first message; Anthropic style keeps `system` as a separate field.
 */
export function renderChatExportLine(chat: ChatFormatRecord): Record<string, unknown> {
  if (chat.style === 'openai') {
    return {
      id: chat.id,
      messages: [{ role: 'system', content: chat.system }, ...chat.messages],
    };
  }
  return { id: chat.id, system: chat.system, messages: chat.messages };
}

/** Build chat-format records for a full record set. */
export function buildChatExport(
  records: readonly DatasetRecord[],
  styles: readonly ChatStyle[] = ['openai', 'anthropic'],
): readonly ChatFormatRecord[] {
  return records.flatMap((r) => toChatFormatRecords(r, styles));
}
