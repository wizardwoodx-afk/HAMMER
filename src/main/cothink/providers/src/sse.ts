/**
 * Incremental Server-Sent Events parser (blueprint §16.3).
 *
 * Handles `event:`, `data:` (multi-line), `id:`, `retry:`, CRLF, comments,
 * and BOM. Adapters consume parsed events; a broken stream mid-tool-call
 * must surface as an error upstream — never as an executed partial call.
 */

export interface SseEvent {
  readonly event: string | null;
  readonly data: string;
  readonly id: string | null;
  readonly retryMs: number | null;
}

export class SseParser {
  private buffer = "";
  private eventName: string | null = null;
  private dataLines: string[] = [];
  private lastEventId: string | null = null;
  private retryMs: number | null = null;

  /** Feed raw bytes; returns any complete events. */
  push(chunk: string): readonly SseEvent[] {
    this.buffer += chunk;
    const events: SseEvent[] = [];
    let boundary = this.findBoundary();
    while (boundary !== null) {
      const block = this.buffer.slice(0, boundary.index);
      this.buffer = this.buffer.slice(boundary.index + boundary.length);
      const event = this.parseBlock(block);
      if (event !== null) {
        events.push(event);
      }
      boundary = this.findBoundary();
    }
    if (this.buffer.length > 2_097_152) {
      // Guard against a stream that never terminates lines.
      this.reset();
    }
    return events;
  }

  /** Flush any buffered partial event (call on stream end). */
  finish(): readonly SseEvent[] {
    const remaining = this.buffer;
    this.buffer = "";
    if (remaining.length === 0) {
      return [];
    }
    const event = this.parseBlock(remaining);
    return event === null ? [] : [event];
  }

  reset(): void {
    this.buffer = "";
    this.eventName = null;
    this.dataLines = [];
  }

  private findBoundary(): { index: number; length: number } | null {
    const lf = this.buffer.indexOf("\n");
    if (lf >= 0) {
      if (this.buffer[lf + 1] === "\n") {
        return { index: lf, length: 2 };
      }
      const crlf = this.buffer.indexOf("\r\n");
      if (crlf >= 0 && this.buffer[crlf + 2] === "\n") {
        return { index: crlf + 1, length: 2 };
      }
      // Single \n boundary only ends a line; a blank line (two \n in a row
      // with nothing between) ends an event — handled by the first branch.
      return null;
    }
    return null;
  }

  private parseBlock(block: string): SseEvent | null {
    const normalized = block.replace(/\r\n/gu, "\n").replace(/\r/gu, "\n");
    for (const line of normalized.split("\n")) {
      if (line === "") {
        continue;
      }
      if (line.startsWith(":")) {
        continue; // comment
      }
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
      switch (field) {
        case "event":
          this.eventName = value;
          break;
        case "data":
          this.dataLines.push(value);
          break;
        case "id":
          this.lastEventId = value;
          break;
        case "retry": {
          const parsed = Number(value);
          this.retryMs = Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
          break;
        }
        default:
          break;
      }
    }
    if (this.dataLines.length === 0 && this.eventName === null) {
      return null;
    }
    const event: SseEvent = {
      event: this.eventName,
      data: this.dataLines.join("\n"),
      id: this.lastEventId,
      retryMs: this.retryMs,
    };
    this.eventName = null;
    this.dataLines = [];
    return event;
  }
}

export function parseSseDataJson<T>(event: SseEvent): T | null {
  if (event.data === "[DONE]") {
    return null;
  }
  try {
    return JSON.parse(event.data) as T;
  } catch {
    return null;
  }
}
