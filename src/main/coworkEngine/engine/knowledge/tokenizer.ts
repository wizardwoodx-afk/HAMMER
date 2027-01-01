/**
 * Tokenizer and light stemmer. Every lexical surface of the retrieval stack
 * is built here: segmentation, stopword filtering, stemming, n-grams and the
 * frequency/similarity primitives shared by indexing and querying.
 */

// ---------------------------------------------------------------------------
// Word segmentation
// ---------------------------------------------------------------------------

/**
 * Letter/number runs with interior apostrophes kept: "don't", "isn't",
 * "user's" survive as single tokens. Unicode properties keep accented and
 * non-Latin prose in the same pipeline as English.
 */
const TOKEN_RUN = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu;

/** Tokens shorter than 2 or longer than 40 chars are noise (ids, urls, glues). */
const MIN_TOKEN_LEN = 2;
const MAX_TOKEN_LEN = 40;

/** Segment text into lowercase word tokens, preserving duplicates. */
export function tokenize(text: string): string[] {
  if (text.length === 0) return [];
  const lowered = text.toLowerCase();
  const tokens: string[] = [];
  for (const match of lowered.matchAll(TOKEN_RUN)) {
    const token = match[0];
    if (token.length < MIN_TOKEN_LEN || token.length > MAX_TOKEN_LEN) continue;
    tokens.push(token);
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Stopwords
// ---------------------------------------------------------------------------

/**
 * English stopwords, including contraction forms that tokenize as one word,
 * discourse connectives and list/heading glue.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
  // Core function words
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and',
  'any', 'are', 'aren', "aren't", 'as', 'at', 'be', 'because', 'been', 'before',
  'being', 'below', 'between', 'both', 'but', 'by', 'can', 'cannot', 'could',
  'couldn', "couldn't", 'did', 'didn', "didn't", 'do', 'does', 'doesn',
  "doesn't", 'doing', 'don', "don't", 'down', 'during', 'each', 'few', 'for',
  'from', 'further', 'had', 'hadn', "hadn't", 'has', 'hasn', "hasn't", 'have',
  'haven', "haven't", 'having', 'he', 'her', 'here', 'hers', 'herself', 'him',
  'himself', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'isn', "isn't", 'it',
  'its', 'itself', 'just', 'me', 'more', 'most', 'mustn', "mustn't", 'my',
  'myself', 'no', 'nor', 'not', 'of', 'off', 'on', 'once', 'only', 'or',
  'other', 'ought', 'our', 'ours', 'ourselves', 'out', 'over', 'own', 'same',
  'shan', "shan't", 'she', 'should', 'shouldn', "shouldn't", 'so', 'some',
  'such', 'than', 'that', 'the', 'their', 'theirs', 'them', 'themselves',
  'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 'very', 'was', 'wasn', "wasn't", 'we', 'were',
  'weren', "weren't", 'what', 'when', 'where', 'which', 'while', 'who', 'whom',
  'why', 'will', 'with', 'won', "won't", 'would', 'wouldn', "wouldn't", 'you',
  'your', 'yours', 'yourself', 'yourselves',
  // Contractions that tokenize as single words with an interior apostrophe
  "it's", "that's", "there's", "we're", "they're", "you're", "who's",
  "what's", "let's", "he's", 'she\'s', "i'm", "i've", "i'll", "i'd", "we've",
  "we'll", "we'd", "you've", "you'll", "you'd", "they've", "they'll",
  "they'd", "he'll", "he'd", "she'll", "she'd", "it'll", "that'll", "ain't",
  // Common discourse glue with no topical value
  'also', 'however', 'therefore', 'thus', 'hence', 'moreover', 'furthermore',
  'meanwhile', 'nevertheless', 'nonetheless', 'otherwise', 'instead',
  'regarding', 'concerning', 'despite', 'unless', 'whereas', 'whereby', 'upon',
  'amongst', 'among', 'toward', 'towards', 'via', 'per', 'within', 'without',
  'across', 'along', 'alongside', 'behind', 'beside', 'besides', 'beyond',
  'near', 'onto', 'past', 'round', 'since', 'till', 'unto', 'attribution',
  // Abbreviation glue frequently seen in docs
  'etc', 'eg', 'ie', 'viz', 'versus', 'vs', 'cf', 'approx', 'ca',
  // Filler verbs and prompts common in chat corpora
  'please', 'thanks', 'thank', 'okay', 'ok', 'yes', 'yeah', 'nah', 'hello',
  'hi', 'hey', 'dear', 'regards', 'sincerely',
]);

/** Tokenize and drop stopwords — the indexing vocabulary. */
export function contentTokens(text: string): string[] {
  const raw = tokenize(text);
  const kept: string[] = [];
  for (const token of raw) {
    if (STOPWORDS.has(token)) continue;
    kept.push(token);
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Light stemmer (Porter-lite)
// ---------------------------------------------------------------------------

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);

function hasVowel(word: string): boolean {
  for (const ch of word) {
    if (VOWELS.has(ch)) return true;
  }
  return false;
}

function isConsonant(ch: string): boolean {
  return !VOWELS.has(ch);
}

/** Collapse doubled consonants left by -ed / -ing removal, except l/s/z. */
function repairDoubled(word: string): string {
  if (word.length < 4) return word;
  const last = word[word.length - 1];
  const secondLast = word[word.length - 2];
  if (last !== secondLast) return word;
  if (last === 'l' || last === 's' || last === 'z') return word;
  return word.slice(0, -1);
}

/** Strip plural suffixes with guards for ss/us/is and short stems. */
function stemPlural(word: string): string {
  if (word.length >= 5 && word.endsWith('sses')) return word.slice(0, -2);
  if (word.length >= 5 && word.endsWith('ies')) return `${word.slice(0, -3)}i`;
  if (word.endsWith('ss') || word.endsWith('us') || word.endsWith('is')) return word;
  if (word.length >= 4 && word.endsWith('s')) {
    const stem = word.slice(0, -1);
    if (stem.length >= 3 && hasVowel(stem)) return stem;
  }
  return word;
}

/** Strip tense suffixes, repairing doubled consonants afterwards. */
function stemTense(word: string): string {
  if (word.length >= 5 && word.endsWith('ied')) return `${word.slice(0, -3)}i`;
  if (word.length >= 5 && word.endsWith('ed')) {
    const stem = word.slice(0, -2);
    if (stem.length >= 3 && hasVowel(stem)) return repairDoubled(stem);
  }
  if (word.length >= 5 && word.endsWith('ing')) {
    const stem = word.slice(0, -3);
    if (stem.length >= 3 && hasVowel(stem)) return repairDoubled(stem);
  }
  return word;
}

/** Strip derivational suffixes, most specific first. */
function stemDerivational(word: string): string {
  const trySuffix = (suffix: string, replacement: string, minStem: number): string | null => {
    if (!word.endsWith(suffix)) return null;
    const bare = word.slice(0, word.length - suffix.length);
    if (bare.length < minStem) return null;
    if (!hasVowel(bare)) return null;
    return `${bare}${replacement}`;
  };

  const ness = trySuffix('ness', '', 3);
  if (ness !== null) return ness;
  const ment = trySuffix('ment', '', 3);
  if (ment !== null) return ment;
  const ation = trySuffix('ation', 'ate', 3);
  if (ation !== null) return ation;
  const tion = trySuffix('tion', 't', 3);
  if (tion !== null) return tion;
  const ly = trySuffix('ly', '', 3);
  if (ly !== null) return ly;
  const est = trySuffix('est', '', 3);
  if (est !== null) return est;

  if (word.endsWith('er')) {
    const bare = word.slice(0, -2);
    if (bare.length >= 3 && hasVowel(bare)) {
      const lastTwo = bare.slice(-2);
      const protectedEnding = lastTwo === 'ee' || lastTwo === 'ie' || lastTwo === 'oe';
      if (!protectedEnding) return bare;
    }
  }
  return word;
}

/** Drop a trailing silent-e when the remaining stem is long enough. */
function stripTrailingE(word: string): string {
  if (word.length >= 5 && word.endsWith('e') && isConsonant(word[word.length - 2])) {
    return word.slice(0, -1);
  }
  return word;
}

/** Deterministic Porter-lite stemmer; never returns a fragment shorter than 2. */
export function stem(token: string): string {
  const word = token.toLowerCase();
  if (word.length < 3) return word;
  const stepped = stripTrailingE(
    stemDerivational(stemTense(stemPlural(word))),
  );
  if (stepped.length < 2) return word;
  return stepped;
}

/** Apply the stemmer across a token list, preserving order and duplicates. */
export function stemAll(tokens: readonly string[]): string[] {
  const out: string[] = [];
  for (const token of tokens) out.push(stem(token));
  return out;
}

/** Full lexical pipeline shared by index-time and query-time. */
export function analyze(text: string): string[] {
  return stemAll(contentTokens(text));
}

// ---------------------------------------------------------------------------
// Phrase n-grams
// ---------------------------------------------------------------------------

/** Position-joined n-grams ("word1_word2") for phrase features. */
export function ngrams(tokens: readonly string[], n: 2 | 3): string[] {
  if (n < 2 || tokens.length < n) return [];
  const out: string[] = [];
  for (let i = 0; i + n <= tokens.length; i += 1) {
    out.push(tokens.slice(i, i + n).join('_'));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Frequency and similarity primitives
// ---------------------------------------------------------------------------

/** Raw term frequency map (token -> count). */
export function termFrequency(tokens: readonly string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const token of tokens) {
    tf.set(token, (tf.get(token) ?? 0) + 1);
  }
  return tf;
}

/** Jaccard overlap of two token sets; two empty sets score 0. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const value of a) {
    if (b.has(value)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  if (union === 0) return 0;
  return intersection / union;
}
