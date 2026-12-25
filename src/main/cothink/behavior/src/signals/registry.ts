import { sentenceLengthSpec, sentenceLengthExtract, sentenceLengthNote } from './sentence-length';
import { exclaimMarkersSpec, exclaimMarkersExtract, exclaimMarkersNote } from './exclaim-markers';
import { questionMarkersSpec, questionMarkersExtract, questionMarkersNote } from './question-markers';
import { ellipsisDashSpec, ellipsisDashExtract, ellipsisDashNote } from './ellipsis-dash';
import { emojiMarkersSpec, emojiMarkersExtract, emojiMarkersNote } from './emoji-markers';
import { capsMarkersSpec, capsMarkersExtract, capsMarkersNote } from './caps-markers';
import { formalMarkersSpec, formalMarkersExtract, formalMarkersNote } from './formal-markers';
import { casualMarkersSpec, casualMarkersExtract, casualMarkersNote } from './casual-markers';
import { warmMarkersSpec, warmMarkersExtract, warmMarkersNote } from './warm-markers';
import { bluntMarkersSpec, bluntMarkersExtract, bluntMarkersNote } from './blunt-markers';
import { intenseMarkersSpec, intenseMarkersExtract, intenseMarkersNote } from './intense-markers';
import { playfulMarkersSpec, playfulMarkersExtract, playfulMarkersNote } from './playful-markers';
import { preciseMarkersSpec, preciseMarkersExtract, preciseMarkersNote } from './precise-markers';
import { fillerMarkersSpec, fillerMarkersExtract, fillerMarkersNote } from './filler-markers';
import { firstPersonSpec, firstPersonExtract, firstPersonNote } from './first-person';
import { connectorUsageSpec, connectorUsageExtract, connectorUsageNote } from './connector-usage';
import { greetingOpenSpec, greetingOpenExtract, greetingOpenNote } from './greeting-open';
import { closingSignSpec, closingSignExtract, closingSignNote } from './closing-sign';
import { paragraphLengthSpec, paragraphLengthExtract, paragraphLengthNote } from './paragraph-length';
import { listUsageSpec, listUsageExtract, listUsageNote } from './list-usage';
import { boldUsageSpec, boldUsageExtract, boldUsageNote } from './bold-usage';
import { sentenceOpenersSpec, sentenceOpenersExtract, sentenceOpenersNote } from './sentence-openers';
import { numberUsageSpec, numberUsageExtract, numberUsageNote } from './number-usage';
import { negationRateSpec, negationRateExtract, negationRateNote } from './negation-rate';
import { ellipsisEndingsSpec, ellipsisEndingsExtract, ellipsisEndingsNote } from './ellipsis-endings';
import { greetingNameUseSpec, greetingNameUseExtract, greetingNameUseNote } from './greeting-name-use';
import { apologyFrequencySpec, apologyFrequencyExtract, apologyFrequencyNote } from './apology-frequency';
import { hedgedAsksSpec, hedgedAsksExtract, hedgedAsksNote } from './hedged-asks';
import { directQuestionsSpec, directQuestionsExtract, directQuestionsNote } from './direct-questions';
import { exclamationClustersSpec, exclamationClustersExtract, exclamationClustersNote } from './exclamation-clusters';
import { commitmentLanguageSpec, commitmentLanguageExtract, commitmentLanguageNote } from './commitment-language';
import { gratitudeVerbsSpec, gratitudeVerbsExtract, gratitudeVerbsNote } from './gratitude-verbs';
import { passiveVoiceSpec, passiveVoiceExtract, passiveVoiceNote } from './passive-voice';
import { urlShareRateSpec, urlShareRateExtract, urlShareRateNote } from './url-share-rate';
import { sarcasmMarkersSpec, sarcasmMarkersExtract, sarcasmMarkersNote } from './sarcasm-markers';
import { formalityClosingsSpec, formalityClosingsExtract, formalityClosingsNote } from './formality-closings';
import { emojiVariantsSpec, emojiVariantsExtract, emojiVariantsNote } from './emoji-variants';
import { sentenceStartersSpec, sentenceStartersExtract, sentenceStartersNote } from './sentence-starters';
import { urgencyPrefixesSpec, urgencyPrefixesExtract, urgencyPrefixesNote } from './urgency-prefixes';
import { numericPrecisionSpec, numericPrecisionExtract, numericPrecisionNote } from './numeric-precision';
import { questionDepthSpec, questionDepthExtract, questionDepthNote } from './question-depth';
import { listNestingSpec, listNestingExtract, listNestingNote } from './list-nesting';
import { secondPersonSpec, secondPersonExtract, secondPersonNote } from './second-person';
import { attachmentVerbsSpec, attachmentVerbsExtract, attachmentVerbsNote } from './attachment-verbs';
import { timeMentionsSpec, timeMentionsExtract, timeMentionsNote } from './time-mentions';
import { abbreviationUseSpec, abbreviationUseExtract, abbreviationUseNote } from './abbreviation-use';

import type { SignalSpec } from '../types';

/** Every signal extractor, in registry order. */
export const BEHAVIOR_SIGNALS: readonly SignalSpec[] = [
  sentenceLengthSpec,
  exclaimMarkersSpec,
  questionMarkersSpec,
  ellipsisDashSpec,
  emojiMarkersSpec,
  capsMarkersSpec,
  formalMarkersSpec,
  casualMarkersSpec,
  warmMarkersSpec,
  bluntMarkersSpec,
  intenseMarkersSpec,
  playfulMarkersSpec,
  preciseMarkersSpec,
  fillerMarkersSpec,
  firstPersonSpec,
  connectorUsageSpec,
  greetingOpenSpec,
  closingSignSpec,
  paragraphLengthSpec,
  listUsageSpec,
  boldUsageSpec,
  sentenceOpenersSpec,
  numberUsageSpec,
  negationRateSpec,
  ellipsisEndingsSpec,
  greetingNameUseSpec,
  apologyFrequencySpec,
  hedgedAsksSpec,
  directQuestionsSpec,
  exclamationClustersSpec,
  commitmentLanguageSpec,
  gratitudeVerbsSpec,
  passiveVoiceSpec,
  urlShareRateSpec,
  sarcasmMarkersSpec,
  formalityClosingsSpec,
  emojiVariantsSpec,
  sentenceStartersSpec,
  urgencyPrefixesSpec,
  numericPrecisionSpec,
  questionDepthSpec,
  listNestingSpec,
  secondPersonSpec,
  attachmentVerbsSpec,
  timeMentionsSpec,
  abbreviationUseSpec,
];

export const SIGNAL_COUNT = BEHAVIOR_SIGNALS.length;

/** Run every extractor over a text sample; returns featureKey → detail. */
export function extractAllSignals(texts: readonly string[]): Readonly<Record<string, { raw: number; value: number; samples: number; confidence: number }>> {
  const out: Record<string, { raw: number; value: number; samples: number; confidence: number }> = {};
  const runs = [
    ['Sentence Length Signal', sentenceLengthExtract] as const,
    ['Exclamation Signal', exclaimMarkersExtract] as const,
    ['Question Signal', questionMarkersExtract] as const,
    ['Trailing Thought Signal', ellipsisDashExtract] as const,
    ['Emoji Signal', emojiMarkersExtract] as const,
    ['Capitalization Signal', capsMarkersExtract] as const,
    ['Formality Signal', formalMarkersExtract] as const,
    ['Casualness Signal', casualMarkersExtract] as const,
    ['Warmth Signal', warmMarkersExtract] as const,
    ['Bluntness Signal', bluntMarkersExtract] as const,
    ['Intensity Signal', intenseMarkersExtract] as const,
    ['Playfulness Signal', playfulMarkersExtract] as const,
    ['Precision Signal', preciseMarkersExtract] as const,
    ['Filler Signal', fillerMarkersExtract] as const,
    ['First Person Signal', firstPersonExtract] as const,
    ['Connector Signal', connectorUsageExtract] as const,
    ['Greeting Open Signal', greetingOpenExtract] as const,
    ['Sign-off Signal', closingSignExtract] as const,
    ['Paragraph Length Signal', paragraphLengthExtract] as const,
    ['List Usage Signal', listUsageExtract] as const,
    ['Emphasis Marker Signal', boldUsageExtract] as const,
    ['Sentence Opener Signal', sentenceOpenersExtract] as const,
    ['Number Usage Signal', numberUsageExtract] as const,
    ['Negation Signal', negationRateExtract] as const,
    ['Trailing Ellipsis Signal', ellipsisEndingsExtract] as const,
    ['Group Greeting Signal', greetingNameUseExtract] as const,
    ['Apology Frequency Signal', apologyFrequencyExtract] as const,
    ['Hedged Ask Signal', hedgedAsksExtract] as const,
    ['Direct Question Signal', directQuestionsExtract] as const,
    ['Exclamation Cluster Signal', exclamationClustersExtract] as const,
    ['Commitment Language Signal', commitmentLanguageExtract] as const,
    ['Gratitude Verb Signal', gratitudeVerbsExtract] as const,
    ['Passive Voice Signal', passiveVoiceExtract] as const,
    ['URL Share Signal', urlShareRateExtract] as const,
    ['Sarcasm Signal', sarcasmMarkersExtract] as const,
    ['Formal Closing Signal', formalityClosingsExtract] as const,
    ['Emoji Variant Signal', emojiVariantsExtract] as const,
    ['Sentence Starter Signal', sentenceStartersExtract] as const,
    ['Urgency Prefix Signal', urgencyPrefixesExtract] as const,
    ['Numeric Precision Signal', numericPrecisionExtract] as const,
    ['Question Depth Signal', questionDepthExtract] as const,
    ['List Nesting Signal', listNestingExtract] as const,
    ['Second Person Signal', secondPersonExtract] as const,
    ['Attachment Mention Signal', attachmentVerbsExtract] as const,
    ['Time Reference Signal', timeMentionsExtract] as const,
    ['Abbreviation Signal', abbreviationUseExtract] as const,
  ] as const;
  for (const [, run] of runs) {
    const detail = run(texts);
    out[run.name] = detail;
  }
  return out;
}

/** Notes keyed by signal id. */
export const SIGNAL_NOTES: Readonly<Record<string, string>> = {
  'sentence-length': sentenceLengthNote,
  'exclaim-markers': exclaimMarkersNote,
  'question-markers': questionMarkersNote,
  'ellipsis-dash': ellipsisDashNote,
  'emoji-markers': emojiMarkersNote,
  'caps-markers': capsMarkersNote,
  'formal-markers': formalMarkersNote,
  'casual-markers': casualMarkersNote,
  'warm-markers': warmMarkersNote,
  'blunt-markers': bluntMarkersNote,
  'intense-markers': intenseMarkersNote,
  'playful-markers': playfulMarkersNote,
  'precise-markers': preciseMarkersNote,
  'filler-markers': fillerMarkersNote,
  'first-person': firstPersonNote,
  'connector-usage': connectorUsageNote,
  'greeting-open': greetingOpenNote,
  'closing-sign': closingSignNote,
  'paragraph-length': paragraphLengthNote,
  'list-usage': listUsageNote,
  'bold-usage': boldUsageNote,
  'sentence-openers': sentenceOpenersNote,
  'number-usage': numberUsageNote,
  'negation-rate': negationRateNote,
  'ellipsis-endings': ellipsisEndingsNote,
  'greeting-name-use': greetingNameUseNote,
  'apology-frequency': apologyFrequencyNote,
  'hedged-asks': hedgedAsksNote,
  'direct-questions': directQuestionsNote,
  'exclamation-clusters': exclamationClustersNote,
  'commitment-language': commitmentLanguageNote,
  'gratitude-verbs': gratitudeVerbsNote,
  'passive-voice': passiveVoiceNote,
  'url-share-rate': urlShareRateNote,
  'sarcasm-markers': sarcasmMarkersNote,
  'formality-closings': formalityClosingsNote,
  'emoji-variants': emojiVariantsNote,
  'sentence-starters': sentenceStartersNote,
  'urgency-prefixes': urgencyPrefixesNote,
  'numeric-precision': numericPrecisionNote,
  'question-depth': questionDepthNote,
  'list-nesting': listNestingNote,
  'second-person': secondPersonNote,
  'attachment-verbs': attachmentVerbsNote,
  'time-mentions': timeMentionsNote,
  'abbreviation-use': abbreviationUseNote,
};

/** Minimum samples across all signals — the profile bootstrap floor. */
export const PROFILE_BOOTSTRAP_FLOOR = Math.max(...BEHAVIOR_SIGNALS.map((s) => s.minSamples));
