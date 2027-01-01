/**
 * Minimal SSE parser for the MCP HTTP transport (same semantics as the
 * providers parser, so the tools package stays self-contained).
 */

export interface SseEvent {
  readonly event: string | null;
  readonly data: string;
  readonly id: string | null;
}

export class SseParser {
  private buffer = "";
  private eventName: string | null = null;
  private dataLines: string[] = [];

  push(chunk: string): readonly SseEvent[] {
    this.buffer += chunk;
    const events: SseEvent[] = [];
    let boundary = this.buffer.indexOf("\n");
    while (boundary >= 0) {
      const block = this.buffer.slice(0, boundary + 1);
      this.buffer = this.buffer.slice(boundary + 1);
      const event = this.parseLine(block.replace(/\r?\n$/u, ""));
      if (event !== null) {
        events.push(event);
      }
      boundary = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > 1_048_576) {
      this.buffer = "";
      this.eventName = null;
      this.dataLines = [];
    }
    return events;
  }

  finish(): readonly SseEvent[] {
    const rest = this.buffer;
    this.buffer = "";
    if (rest.length === 0) {
      return [];
    }
    const event = this.parseLine(rest.replace(/\r?\n$/u, ""));
    return event === null ? [] : [event];
  }

  private parseLine(line: string): SseEvent | null {
    if (line === "") {
      // Empty line: dispatch accumulated event.
      if (this.dataLines.length === 0 && this.eventName === null) {
        return null;
      }
      const event: SseEvent = {
        event: this.eventName,
        data: this.dataLines.join("\n"),
        id: null,
      };
      this.eventName = null;
      this.dataLines = [];
      return event;
    }
    if (line.startsWith(":")) {
      return null;
    }
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      this.eventName = value;
    } else if (field === "data") {
      this.dataLines.push(value);
    }
    return null;
  }
}
