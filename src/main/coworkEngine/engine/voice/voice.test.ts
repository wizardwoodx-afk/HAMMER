// Behavioral tests for the local voice front-end. All signals and identifiers
// are synthetic fixtures generated inside these tests.

import { describe, expect, it } from 'vitest'

import {
  AsrFeatureExtractor,
  ComplexFft,
  DEFAULT_VOICE_CONFIG,
  MelFilterbank,
  MelFrontend,
  NEUTRAL_PROSODY,
  NoiseFloorTracker,
  PcmRingBuffer,
  RealFft,
  TranscriptPostProcessor,
  VoiceActivityDetector,
  VoiceProfileRegistry,
  VoiceSessionMachine,
  WakeSpotter,
  binMagnitudeDb,
  buildSynthesisDescriptor,
  chunkPlainText,
  classifyConfirmation,
  cmvnNormalize,
  constrainedDtw,
  convertNumbers,
  convertOrdinals,
  deltaFeatures,
  dtwScoreFromAvgCost,
  editDistanceWithin,
  ensureCaptureAllowed,
  estimateChunkMs,
  hzToMel,
  melToHz,
  parseMarkup,
  parseSpokenNumber,
  resolvePrivacyPolicy,
  resolveVoiceConfig,
  segmentOffline,
  tokenize
} from './index'
import { PrivacyGuard, redactTranscript } from './privacy'
import { CommandGrammar, defaultIntentDrafts } from './grammar'
import { UtteranceSegmenter } from './dsp/segments'
import type { VadFrameResult, VadState, VadEvent } from './types'

function sine(size: number, bin: number, amplitude = 1): Float32Array {
  const out = new Float32Array(size)
  for (let i = 0; i < size; i++) out[i] = amplitude * Math.sin((2 * Math.PI * bin * i) / size)
  return out
}

describe('FFT', () => {
  it('places a full-scale sine exactly at its bin with 0 dB coherent magnitude', () => {
    const fft = new RealFft(64)
    const mag = fft.magnitudes(sine(64, 8))
    let peak = 0
    for (let i = 0; i < mag.length; i++) if (mag[i] > mag[peak]) peak = i
    expect(peak).toBe(8)
    expect(mag[8]).toBeCloseTo(32, 6)
    expect(binMagnitudeDb(mag[8], 64, 8)).toBeCloseTo(0, 6)
  })

  it('returns 0.25 normalized power at the sine bin and rejects non-power-of-two sizes', () => {
    const fft = new RealFft(64)
    const power = fft.powerSpectrum(sine(64, 8))
    expect(power[8]).toBeCloseTo(0.25, 6)
    expect(() => new ComplexFft(30)).toThrow()
  })
})

describe('mel scale and filterbank', () => {
  it('is monotonic and inverts cleanly', () => {
    expect(hzToMel(100)).toBeLessThan(hzToMel(1000))
    expect(hzToMel(1000)).toBeLessThan(hzToMel(8000))
    expect(melToHz(hzToMel(1234))).toBeCloseTo(1234, 6)
  })

  it('projects a power spectrum into finite non-negative mel bands', () => {
    const bank = new MelFilterbank({ nMels: 24, nFft: 256, sampleRate: 16_000 })
    const power = new Float64Array(129).fill(0.01)
    const bands = bank.apply(power)
    expect(bands).toHaveLength(24)
    for (const value of bands) {
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
    }
  })

  it('produces zero-mean CMVN features and non-trivial deltas', () => {
    const frames = [new Float32Array([1, 2, 3]), new Float32Array([2, 4, 6]), new Float32Array([3, 6, 9])]
    const normalized = cmvnNormalize(frames)
    const mean = [0, 0, 0]
    for (const frame of normalized) for (let i = 0; i < 3; i++) mean[i] += frame[i] / normalized.length
    for (const value of mean) expect(Math.abs(value)).toBeLessThan(1e-5)
    const deltas = deltaFeatures(normalized)
    expect(deltas).toHaveLength(3)
    expect(Math.abs(deltas[1][2])).toBeGreaterThan(0)
  })
})

describe('VAD', () => {
  function config(offset = 6) {
    return { ...DEFAULT_VOICE_CONFIG.vad, onsetSnrDb: 10, offsetSnrDb: offset, attackMs: 16, hangoverMs: 16 }
  }

  it('keeps silence silent and opens then closes on a sustained tone', () => {
    const detector = new VoiceActivityDetector(config(), 16)
    const silence = new Float32Array(160)
    for (let i = 0; i < 40; i++) expect(detector.process(silence, 16_000).result.state).toBe('silence')

    const tone = sine(160, 10, 0.6)
    let starts = 0
    for (let i = 0; i < 8; i++) {
      const out = detector.process(tone, 16_000)
      if (out.event?.kind === 'speech-start') starts += 1
    }
    expect(starts).toBe(1)
    expect(detector.vadState).toBe('speech')

    let ends = 0
    for (let i = 0; i < 40; i++) {
      const out = detector.process(silence, 16_000)
      if (out.event?.kind === 'speech-end') ends += 1
    }
    expect(ends).toBe(1)
    expect(detector.vadState).toBe('silence')
  })

  it('tracks a noise floor with asymmetric adaptation', () => {
    const tracker = new NoiseFloorTracker({ windowMs: 200, hopMs: 10, percentile: 20, tauUpMs: 200, tauDownMs: 50 })
    for (let i = 0; i < 40; i++) tracker.observe(-80)
    expect(tracker.floorDbfs).toBeLessThan(-60)
    for (let i = 0; i < 40; i++) tracker.observe(-10)
    expect(tracker.floorDbfs).toBeGreaterThan(-80)
  })
})

describe('wake scoring', () => {
  it('scores identical DTW alignments at one and distinct ones lower', () => {
    const a = [new Float32Array([1, 0]), new Float32Array([0, 1])]
    const aligned = constrainedDtw(a, a, 0.25)
    expect(aligned.avgCost).toBeCloseTo(0, 6)
    expect(dtwScoreFromAvgCost(aligned.avgCost)).toBeCloseTo(1, 6)
    const other = [new Float32Array([9, 9]), new Float32Array([9, 9])]
    expect(dtwScoreFromAvgCost(constrainedDtw(a, other, 0.25).avgCost)).toBeLessThan(0.5)
  })

  it('enrolls a phrase and accepts a replayed frame window above threshold', () => {
    let now = 1000
    const mel = new MelFrontend({
      nMels: 24,
      nFft: 512,
      frameSamples: 512,
      hopSamples: 256,
      sampleRate: 16_000
    })
    const spotter = new WakeSpotter(
      { ...DEFAULT_VOICE_CONFIG.wake, stage1Threshold: 0.2, stage2Threshold: 0.3 },
      mel,
      { now: () => now }
    )
    const audio = new Float32Array(9600)
    for (let i = 0; i < audio.length; i++) audio[i] = 0.5 * Math.sin((2 * Math.PI * (300 + i * 0.05) * i) / 16_000)
    const enrolled = spotter.enroll({ id: 't1', name: 'wake', audio, sampleRate: 16_000, artifactId: null })
    expect(enrolled.ok).toBe(true)
    expect(spotter.templateCount).toBe(1)

    let hit = null
    for (let start = 0; start + 512 <= audio.length; start += 256) {
      const candidate = spotter.process(audio.slice(start, start + 512))
      if (candidate !== null) hit = candidate
    }
    expect(hit).not.toBeNull()
    expect(hit?.accepted).toBe(true)
    expect(hit?.stage1Score).toBeGreaterThanOrEqual(0.2)

    const before = spotter.stats().acceptedHits
    now += 50
    let suppressed = 0
    for (let start = 0; start + 512 <= audio.length; start += 256) {
      if (spotter.process(audio.slice(start, start + 512)) !== null) suppressed += 1
    }
    expect(suppressed).toBe(0)
    expect(spotter.stats().acceptedHits).toBe(before)
  })
})

describe('segmentation boundaries', () => {
  function frame(index: number, state: VadState, voiced: boolean): VadFrameResult {
    return {
      frameIndex: index,
      voiced,
      state,
      energyDbfs: voiced ? -10 : -100,
      noiseFloorDbfs: -90,
      snrDb: voiced ? 80 : 10,
      zcr: 0.1,
      probability: voiced ? 0.9 : 0.1
    }
  }

  it('includes pre-roll and closes after the silence timeout', () => {
    let id = 0
    const now = 0
    const segmenter = new UtteranceSegmenter(
      { ...DEFAULT_VOICE_CONFIG.segments, silenceTimeoutMs: 100, minUtteranceMs: 50 },
      16_000,
      16,
      { newId: (prefix) => `${prefix}_${++id}`, now: () => now }
    )
    const silence = new Float32Array(256)
    const speech = sine(256, 10, 0.5)
    for (let i = 0; i < 10; i++) segmenter.process(silence, frame(i, 'silence', false))
    const start: VadEvent = { kind: 'speech-start', frameIndex: 10, atMs: 160, energyDbfs: -10, snrDb: 80, voicedMs: 0 }
    segmenter.process(speech, frame(10, 'speech', true), start)
    expect(segmenter.isCapturing).toBe(true)
    for (let i = 11; i < 20; i++) segmenter.process(speech, frame(i, 'speech', true))
    let closed = null
    for (let i = 20; i < 40; i++) {
      const out = segmenter.process(silence, frame(i, 'hangover', false))
      if (out.segment !== null) closed = out.segment
    }
    expect(segmenter.isCapturing).toBe(false)
    expect(closed).not.toBeNull()
    expect(closed?.preRollMs).toBeGreaterThan(0)
    expect(closed?.durationMs).toBeGreaterThanOrEqual(50)
  })

  it('splits two loud regions in an offline buffer', () => {
    const samples = new Float32Array(32_000)
    for (let frame = 10; frame < 21; frame++) samples.fill(0.5, frame * 320, (frame + 1) * 320)
    for (let frame = 40; frame < 51; frame++) samples.fill(0.5, frame * 320, (frame + 1) * 320)
    const segments = segmentOffline(samples, 16_000, {
      frameMs: 20,
      onsetSnrDb: 6,
      minSegmentMs: 40,
      mergeGapMs: 40
    })
    expect(segments).toHaveLength(2)
    expect(segments[0].startMs).toBe(200)
    expect(segments[1].startMs).toBe(800)
  })
})

describe('grammar decode', () => {
  it('tokenizes, computes bounded edit distance, and extracts typed slots', () => {
    expect(tokenize('Turn the porch light ON')).toEqual(['turn', 'the', 'porch', 'light', 'on'])
    expect(editDistanceWithin('lights', 'lighs', 1)).toBe(1)
    expect(editDistanceWithin('lights', 'lt', 1)).toBe(2)

    const grammar = new CommandGrammar({ config: DEFAULT_VOICE_CONFIG.grammar, now: () => 1 })
    defaultIntentDrafts().forEach((draft) => expect(grammar.register(draft).ok).toBe(true))
    const match = grammar.match('set a timer for five minutes')
    expect(match).not.toBeNull()
    expect(match?.intentName).toBe('voice.timer.set')
    expect(match?.slots['duration']?.number).toBe(300_000)
  })

  it('accepts exact fuzz, rejects fuzzy destructive commands, and classifies confirmation', () => {
    const grammar = new CommandGrammar({ config: DEFAULT_VOICE_CONFIG.grammar, now: () => 1 })
    grammar.register({
      name: 'test.lights',
      patterns: ['please turn lights off'],
      description: 'toggle lights'
    })
    const fuzzy = grammar.match('please turn lighs off')
    expect(fuzzy?.fuzzy).toBe(true)
    expect(fuzzy?.score).toBeGreaterThan(0.6)

    grammar.register({
      name: 'test.delete',
      patterns: ['delete my files'],
      destructive: true,
      description: 'delete files'
    })
    expect(grammar.match('delet my files')).toBeNull()
    expect(grammar.match('delete my files')?.destructive).toBe(true)

    expect(classifyConfirmation('go ahead', DEFAULT_VOICE_CONFIG.grammar)).toBe('confirm')
    expect(classifyConfirmation('never mind', DEFAULT_VOICE_CONFIG.grammar)).toBe('cancel')
    expect(classifyConfirmation('maybe later', DEFAULT_VOICE_CONFIG.grammar)).toBe('none')
  })
})

describe('ITN', () => {
  it('parses spoken numbers and normalizes a transcript deterministically', () => {
    expect(parseSpokenNumber('twenty five')).toBe(25)
    expect(parseSpokenNumber('two thousand twenty four')).toBe(2024)
    expect(parseSpokenNumber('one point five')).toBe(1.5)
    expect(convertNumbers('twenty five apples')).toBe('25 apples')
    expect(convertOrdinals('the first one')).toBe('the 1st one')
    const processor = new TranscriptPostProcessor()
    expect(processor.process('um five minutes please')).toMatch(/5 minute/)
    expect(processor.process('hello world')).toBe('Hello world.')
    expect(processor.process(processor.process('five minutes'))).toBe(processor.process('five minutes'))
  })
})

describe('TTS prosody and chunking', () => {
  it('inherits markup prosody and attaches breaks to the following span', () => {
    const outcome = parseMarkup(
      '<speak><prosody rate="1.2" pitch="+2st">Hello <break time="200ms"/>world</prosody></speak>',
      NEUTRAL_PROSODY
    )
    expect(outcome.hadMarkup).toBe(true)
    expect(outcome.warnings).toEqual([])
    expect(outcome.spans).toHaveLength(2)
    expect(outcome.spans[0].prosody.rate).toBeCloseTo(1.2, 6)
    expect(outcome.spans[0].prosody.pitchSemitones).toBe(2)
    expect(outcome.spans[1].breakBeforeMs).toBe(200)
    expect(outcome.spans[1].prosody.rate).toBeCloseTo(1.2, 6)
  })

  it('builds bounded chunks and an honest synthesis descriptor', () => {
    const chunks = chunkPlainText('One short sentence. Two more words.', NEUTRAL_PROSODY, {
      maxChunkChars: 24,
      maxChunkSentences: 2,
      maxBreakMs: 1000
    })
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(chunk.text.length).toBeLessThanOrEqual(24)
    expect(estimateChunkMs('hello world', { ...NEUTRAL_PROSODY, rate: 2 }))
      .toBeLessThan(estimateChunkMs('hello world', NEUTRAL_PROSODY))

    const descriptor = buildSynthesisDescriptor(
      {
        index: 0,
        text: 'hi',
        prosody: { rate: 1.2, pitchSemitones: 2, volumeDb: 3 },
        emphasis: 'strong',
        breakBeforeMs: 200,
        estimatedMs: 1000
      },
      NEUTRAL_PROSODY,
      'voice.default'
    )
    expect(descriptor.requiresProvider).toBe(true)
    expect(descriptor.estimatedDurationMs).toBe(833)
    expect(descriptor.events.map((event) => event.kind)).toEqual([
      'break', 'rate-change', 'pitch-change', 'volume-change', 'emphasis'
    ])
  })

  it('clamps requested prosody into a profile range', () => {
    const registry = new VoiceProfileRegistry()
    const profile = registry.resolve('voice.calm')
    const resolved = registry.resolveProsody(profile, { rate: 5, pitchSemitones: 20, volumeDb: -100 })
    expect(resolved.rate).toBe(1.2)
    expect(resolved.pitchSemitones).toBe(2)
    expect(resolved.volumeDb).toBe(-16)
  })
})

describe('session state machine', () => {
  function machine(requiresWake = true, consent = true) {
    let now = 0
    const session = new VoiceSessionMachine({
      config: DEFAULT_VOICE_CONFIG.session,
      now: () => now,
      newId: (prefix) => `${prefix}_1`,
      captureGate: () => ensureCaptureAllowed(
        resolvePrivacyPolicy({ ...DEFAULT_VOICE_CONFIG.privacy, userConsent: consent }),
        true
      ),
      requiresWake
    })
    return { session, advance: (ms: number) => { now += ms }, now: () => now }
  }

  it('walks legal transitions and refuses illegal ones', () => {
    const { session } = machine()
    expect(session.start().ok).toBe(true)
    expect(session.currentState).toBe('armed')
    expect(session.gateOpen).toBe(false)
    expect(session.onSegmentReady()).toBe(false)
    expect(session.currentState).toBe('armed')
    expect(session.onWakeHit()).toBe(true)
    expect(session.currentState).toBe('capturing')
    expect(session.onSegmentReady()).toBe(true)
    expect(session.onTranscriptReady('hello')).toBe(true)
    expect(session.currentState).toBe('acting')
    expect(session.openConfirmation('i1', 'voice.clear.history')).toBe(true)
    expect(session.pendingIntent).toBe('voice.clear.history')
    expect(session.resolveConfirmation('confirm')).toBe(true)
    expect(session.currentState).toBe('speaking')
    expect(session.onSpeakEnd()).toBe(true)
  })

  it('fires armed timeout and confirmation timeout via injected clock', () => {
    const { session } = machine()
    session.start()
    expect(session.tick(DEFAULT_VOICE_CONFIG.session.armedTimeoutMs - 1)).toEqual([])
    session.tick(DEFAULT_VOICE_CONFIG.session.armedTimeoutMs)
    expect(session.currentState).toBe('idle')

    const second = machine()
    second.session.start()
    second.session.onWakeHit()
    second.session.onSegmentReady()
    second.session.onTranscriptReady('delete')
    second.session.openConfirmation('i1', 'voice.clear.history')
    second.advance(DEFAULT_VOICE_CONFIG.session.confirmationWindowMs)
    const fired = second.session.tick(second.now())
    expect(fired).toContain('timeout')
    expect(second.session.pendingIntent).toBeNull()
    expect(second.session.currentState).toBe('armed')
  })

  it('fails closed when consent is missing', () => {
    expect(machine(true, false).session.start().ok).toBe(false)
  })
})

describe('privacy retention and redaction', () => {
  it('gates capture on a session and consent, and redacts PII deterministically', () => {
    const policy = resolvePrivacyPolicy({ ...DEFAULT_VOICE_CONFIG.privacy, userConsent: false })
    expect(ensureCaptureAllowed(policy, false).ok).toBe(false)
    expect(ensureCaptureAllowed(policy, true).ok).toBe(false)
    expect(ensureCaptureAllowed({ ...policy, userConsent: true }, true).ok).toBe(true)

    const result = redactTranscript('write to bob@example.com or 192.168.0.4')
    expect(result.text).toContain('[email:1]')
    expect(result.text).toContain('[ipv4:2]')
    expect(result.report.redacted).toBe(2)
  })

  it('sweeps records older than the configured retention windows', () => {
    const now = 1_000_000
    const guard = new PrivacyGuard({ ...DEFAULT_VOICE_CONFIG.privacy, userConsent: true }, () => now)
    const report = guard.sweep(
      [
        { id: 'a', createdAt: now - 100, byteLength: 10 },
        { id: 'b', createdAt: now - DEFAULT_VOICE_CONFIG.privacy.artifactRetentionMs - 1, byteLength: 20 }
      ],
      [{ id: 'u', createdAt: now - DEFAULT_VOICE_CONFIG.privacy.transcriptRetentionMs - 1 }],
      [{ id: 'w', createdAt: now + 10 }]
    )
    expect(report.artifactsDeleted).toBe(1)
    expect(report.artifactsBytesDeleted).toBe(20)
    expect(report.utterancesDeleted).toBe(1)
    expect(report.wakeTemplatesDeleted).toBe(0)
  })
})

describe('bounded buffers and config resolution', () => {
  it('keeps only the newest ring samples and clamps bad config values', () => {
    const ring = new PcmRingBuffer(4)
    ring.push(new Float32Array([1, 2, 3, 4, 5]))
    expect(Array.from(ring.readLast(4))).toEqual([2, 3, 4, 5])
    expect(ring.available).toBe(4)

    const resolved = resolveVoiceConfig({ sampleRate: Number.NaN, frameMs: 32, hopMs: 200 })
    expect(resolved.sampleRate).toBe(DEFAULT_VOICE_CONFIG.sampleRate)
    expect(resolved.hopMs).toBe(32)
    expect(resolveVoiceConfig({ sampleRate: 0 }).sampleRate).toBe(8000)
  })

  it('extracts ASR feature frames with geometry and statistics', () => {
    const extractor = new AsrFeatureExtractor({ sampleRate: 16_000, frameMs: 32, hopMs: 16, nMels: 20 })
    const tone = sine(8000, 200, 0.5)
    const samples = new Float32Array(16_000)
    samples.set(new Float32Array(8000), 0)
    samples.set(tone, 8000)
    const set = extractor.extract(samples)
    expect(set.frameCount).toBeGreaterThan(0)
    expect(set.frames[0]).toHaveLength(20)
    expect(set.normalized).toHaveLength(set.frameCount)
    expect(set.stats.snrDb).toBeGreaterThan(0)
  })
})
