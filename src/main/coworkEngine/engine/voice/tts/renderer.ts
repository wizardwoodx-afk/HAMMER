/**
 * TTS synthesis planner.
 *
 * Builds a deterministic synthesis descriptor for one chunk: a timeline of
 * prosody events (break, rate, pitch, volume, emphasis) and an estimated
 * duration. The descriptor always carries `requiresProvider: true` so a plan
 * can never be mistaken for playable audio. No backend, file, or network I/O.
 */
import type {
  Prosody,
  SpeakChunk,
  SynthesisEvent,
  SynthesizedAudioDescriptor
} from '../types';

/** Geometry for the produced descriptor. */
export interface DescriptorOptions {
  readonly sampleRate?: number;
  readonly channels?: number;
}

/** Round to three decimals for stable event values. */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Build a synthesis plan for one chunk under a voice's base prosody.
 * Event order is fixed so identical inputs yield byte-identical descriptors.
 */
export function buildSynthesisDescriptor(
  chunk: SpeakChunk,
  voiceProsody: Prosody,
  voiceId: string,
  options: DescriptorOptions = {}
): SynthesizedAudioDescriptor {
  const events: SynthesisEvent[] = [];
  const rate = voiceProsody.rate * chunk.prosody.rate;
  const pitch = voiceProsody.pitchSemitones + chunk.prosody.pitchSemitones;
  const volume = voiceProsody.volumeDb + chunk.prosody.volumeDb;
  if (chunk.breakBeforeMs > 0) events.push({ kind: 'break', atMs: 0, value: `${chunk.breakBeforeMs}ms` });
  if (chunk.prosody.rate !== 1) events.push({ kind: 'rate-change', atMs: 0, value: `${round3(rate)}x` });
  if (chunk.prosody.pitchSemitones !== 0) events.push({ kind: 'pitch-change', atMs: 0, value: `${round3(pitch)}st` });
  if (chunk.prosody.volumeDb !== 0) events.push({ kind: 'volume-change', atMs: 0, value: `${round3(volume)}dB` });
  if (chunk.emphasis !== null) events.push({ kind: 'emphasis', atMs: 0, value: chunk.emphasis });
  const estimatedMs = Math.round(chunk.estimatedMs / Math.max(0.25, chunk.prosody.rate));
  return {
    requiresProvider: true,
    sampleRate: options.sampleRate ?? 22_050,
    channels: options.channels ?? 1,
    estimatedDurationMs: estimatedMs,
    chunks: [chunk],
    events,
    voiceId
  };
}

/** Deterministic offline planner exposing a small render surface. */
export class OfflineTtsRenderer {
  readonly id = 'offline';
  readonly description = 'Local synthesis planner: produces a prosody/timeline descriptor, not audio.';
  readonly canSynthesizeAudio = false;
  private readonly options: DescriptorOptions;

  /** Capture the descriptor geometry. */
  constructor(options: DescriptorOptions = {}) {
    this.options = options;
  }

  /** Render one chunk into a descriptor. */
  render(request: {
    readonly chunk: SpeakChunk;
    readonly profileId: string;
    readonly voiceProsody: Prosody;
  }): SynthesizedAudioDescriptor {
    return buildSynthesisDescriptor(request.chunk, request.voiceProsody, request.profileId, this.options);
  }
}

/** Registry of planners by id. */
export class TtsRendererRegistry {
  private readonly renderers = new Map<string, OfflineTtsRenderer>();

  /** Register a planner. */
  register(renderer: OfflineTtsRenderer): void {
    this.renderers.set(renderer.id, renderer);
  }

  /** Registered ids. */
  ids(): readonly string[] {
    return [...this.renderers.keys()];
  }

  /** Resolve a planner by id, or null. */
  get(id: string): OfflineTtsRenderer | null {
    return this.renderers.get(id) ?? null;
  }

  /** Pick the requested planner or the first available one. */
  pick(preferredId: string | null): OfflineTtsRenderer | null {
    if (preferredId !== null) {
      const preferred = this.renderers.get(preferredId);
      if (preferred !== undefined) return preferred;
    }
    for (const renderer of this.renderers.values()) return renderer;
    return null;
  }
}
