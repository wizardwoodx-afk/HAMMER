/**
 * Discord slash-command interaction handling (personal connector): the
 * INTERACTION_CREATE flow — ACK first (Discord enforces a 3s callback window)
 * then follow up through the application webhook. Apps register handlers via
 * `DiscordConnector.onSlashCommand`; an unregistered command is ACKed
 * deferred + followed up with a help message so the interaction never
 * errors out at the platform.
 */
import type { PlatformClient } from '../platform-client.js';
import { InteractionEndpoint, type InteractionMessageBody } from './rest.js';
import type { DiscordInteraction } from './schemas.js';

/** A parsed slash-command invocation (options flattened). */
export interface SlashCommandInvocation {
  /** Command name, e.g. 'summarize'. */
  name: string;
  /** Ordered options name → value. */
  options: ReadonlyMap<string, string>;
  channelId: string | null;
  guildId: string | null;
  userId: string;
  username: string | null;
  at: number;
}

/** Handler result: reply immediately, defer, or defer + followup. */
export type SlashCommandResult =
  | { mode: 'reply'; text: string; ephemeral?: boolean }
  | { mode: 'defer' }
  | { mode: 'defer-followup'; text: string; ephemeral?: boolean };

/** Handler contract. */
export type SlashCommandHandler = (command: SlashCommandInvocation) => Promise<SlashCommandResult> | SlashCommandResult;

/** Built-in help text when a command has no registered handler. */
const UNKNOWN_COMMAND_HELP = "Unknown command. I'm the RSIRALS assistant — try a registered command.";

/**
 * InteractionDispatcher — owns the ACK → followup choreography for one
 * interaction. The dispatcher itself is stateless per interaction; handlers
 * are registered on the connector.
 */
export class InteractionDispatcher {
  private readonly handlers = new Map<string, SlashCommandHandler>();

  constructor(private readonly http: PlatformClient) {}

  /** Register (or replace) a slash-command handler by command name. */
  register(name: string, handler: SlashCommandHandler): void {
    this.handlers.set(name, handler);
  }

  /** Remove a handler. */
  unregister(name: string): boolean {
    return this.handlers.delete(name);
  }

  /** Registered command names. */
  commands(): string[] {
    return [...this.handlers.keys()];
  }

  /** Parse the gateway payload into an invocation (null when not a command). */
  parseInvocation(interaction: DiscordInteraction, at: number): SlashCommandInvocation | null {
    if (interaction.type !== 2 || interaction.data === null) return null;
    const options = new Map<string, string>();
    for (const opt of interaction.data.options) {
      if (opt.value !== null) options.set(opt.name, opt.value);
    }
    const user = interaction.user ?? interaction.member?.user ?? null;
    return {
      name: interaction.data.name,
      options,
      channelId: interaction.channel_id,
      guildId: interaction.guild_id,
      userId: user?.id ?? 'unknown',
      username: user?.username ?? null,
      at,
    };
  }

  /**
   * Handle one INTERACTION_CREATE: ACK within the window, then run the
   * handler. 'defer' handlers are followed up with their text once ready;
   * unknown commands get the help followup.
   */
  async handle(interaction: DiscordInteraction, at: number, signal?: AbortSignal): Promise<void> {
    const invocation = this.parseInvocation(interaction, at);
    if (invocation === null) return;
    const endpoint = new InteractionEndpoint(this.http, {
      id: interaction.id,
      token: interaction.token,
      applicationId: interaction.application_id,
    });
    const handler = this.handlers.get(invocation.name);
    if (handler === undefined) {
      await endpoint.ack(null, signal);
      await endpoint.followup({ content: UNKNOWN_COMMAND_HELP, ephemeral: true }, signal);
      return;
    }
    let result: SlashCommandResult;
    try {
      result = await handler(invocation);
    } catch (e) {
      // fail-safe: ACK deferred, then surface the error text as the followup
      await endpoint.ack(null, signal);
      const message = e instanceof Error ? e.message : String(e);
      const body: InteractionMessageBody = { content: `command failed: ${message}`, ephemeral: true };
      await endpoint.followup(body, signal);
      return;
    }
    switch (result.mode) {
      case 'reply':
        await endpoint.ack({ content: result.text, ephemeral: result.ephemeral }, signal);
        return;
      case 'defer':
        await endpoint.ack(null, signal);
        return;
      case 'defer-followup':
        await endpoint.ack(null, signal);
        await endpoint.followup({ content: result.text, ephemeral: result.ephemeral }, signal);
        return;
    }
  }
}
