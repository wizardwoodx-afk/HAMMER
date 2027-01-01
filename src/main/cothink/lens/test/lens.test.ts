import { describe, expect, it } from 'vitest';
import {
  LENS_BRIDGE_COUNT,
  LENS_GATE_COUNT,
  LENS_GATHER_COUNT,
  LENS_PACK_COUNT,
  LENS_READER_COUNT,
  LENS_SAFE_COUNT,
  LENS_SESSION_COUNT,
  LENS_SITE_PACKS,
  LENS_URL_RULE_COUNT,
  LENS_VERSION,
  LENS_WATCH_COUNT,
  LensEngine,
  checkUrl,
  gateForKind,
  packForHost,
  ruleReasonById,
  screenUrl,
  type LensPort,
} from '@co-think/lens';
import { emptyLensCounters } from '../src/types';
import { urlNormalizeExamples } from '../src/pages/url-normalize';
import { countWords, guessViewTitle, readingMinutes, wordsForMinutes } from '../src/reader/reading-time';
import { computeDiff, diffChangeKind, diffIsNoChange } from '../src/watch/change-diff';
import { bookmarkPolicyExamples, researchBookmarkPolicy, standardBookmarkPolicy } from '../src/bookmarks/bookmark-policies';
import { POLITE_PACE_SLOT_MS, politePacingPlan } from '../src/gather/polite-pacing';
import { FailureKind } from '../src/gather/failure-taxonomy';
import { screenBridgeUrl, truncateToByteBudget, utf8ByteLength } from '../src/bridge/fetch-pipeline';

const AT = 1_760_000_000_000;

function boundPort(text = 'hello world'): LensPort {
  return {
    fetch: async (url) => ({ status: 200, text, finalUrl: url }),
    size: async () => text.length,
  };
}

describe('lens facade lifecycle', () => {
  it('is offline-honest until booted, then restores a snapshot faithfully', () => {
    const engine = new LensEngine({ now: () => AT });
    expect(engine.health().healthy).toBe(false);
    expect(engine.getCounterValues()).toEqual(emptyLensCounters());

    engine.boot(AT);
    expect(engine.health().healthy).toBe(true);
    const session = engine.openSession('morning', AT, 40);
    expect(session.state).toBe('active');
    const opened = engine.openTabIn(session.id, 'https://example.com/a', AT);
    expect(opened.result.ok).toBe(true);

    const snapshot = engine.snapshot();
    expect(snapshot.sessions).toHaveLength(1);
    expect(snapshot.counters.sessionsOpened).toBe(1);
    expect(snapshot.counters.navigations).toBe(1);

    engine.stop();
    expect(engine.health().healthy).toBe(false);
    expect(engine.allSessions()[0].state).toBe('suspended');
    expect(engine.resume(session.id, AT)?.state).toBe('active');

    const restored = new LensEngine({ now: () => AT });
    restored.restore(snapshot);
    expect(restored.allSessions()).toHaveLength(1);
    expect(restored.getCounterValues().sessionsOpened).toBe(1);
    expect(restored.getCounterValues().navigations).toBe(1);
  });

  it('charges the first load to the budget and refuses a denied destination', () => {
    const engine = new LensEngine({ now: () => AT });
    const session = engine.openSession('s', AT, 1);
    const first = engine.openTabIn(session.id, 'example.com/start', AT);
    expect(first.result.ok).toBe(true);
    expect(first.session.tabs[0].url).toBe('https://example.com/start');
    expect(first.session.fetchUsed).toBe(1);

    const overBudget = engine.openTabIn(session.id, 'https://example.com/second', AT);
    expect(overBudget.result.ok).toBe(false);
    expect(overBudget.result.blocked).toContain('Fetch budget spent');

    const denied = engine.openTabIn(session.id, 'javascript:alert(1)', AT);
    expect(denied.result.ok).toBe(false);
    expect(denied.result.blocked).toContain('denied by url rule');
    expect(engine.getCounterValues().denials).toBe(1);
  });
});

describe('lens session history', () => {
  it('navigates, walks back and forward, and keeps history deterministic', () => {
    const engine = new LensEngine({ now: () => AT });
    const session = engine.openSession('nav', AT);
    const opened = engine.openTabIn(session.id, 'example.com/start', AT);
    const tabId = opened.result.tabId;

    const navigated = engine.navigateTab(session.id, tabId, 'https://example.com/next', AT + 1_000);
    expect(navigated.result.ok).toBe(true);
    expect(navigated.tab?.history).toHaveLength(2);
    expect(navigated.tab?.historyIndex).toBe(1);
    expect(engine.allSessions()[0].tabs[0].historyIndex).toBe(1);

    const back = engine.back(session.id, tabId, AT + 2_000);
    expect(back.tab?.url).toBe('https://example.com/start');
    expect(back.tab?.historyIndex).toBe(0);
    const forward = engine.forward(session.id, tabId, AT + 3_000);
    expect(forward.tab?.url).toBe('https://example.com/next');
    expect(forward.tab?.historyIndex).toBe(1);
    expect(engine.stats(session.id)).not.toBeNull();
  });
});

describe('lens url handling', () => {
  it('normalizes with the hosted example set', () => {
    const engine = new LensEngine({ now: () => AT });
    const noisy = urlNormalizeExamples[0];
    const form = engine.normalize(noisy.input);
    expect(form.ok).toBe(noisy.ok);
    expect(form.normalized).toBe(noisy.expectedNormalized);
    for (const code of noisy.expectedIssues) {
      expect(form.issues.some((issue) => issue.startsWith(code))).toBe(true);
    }

    const bare = engine.normalize('example.test/docs');
    expect(bare.normalized).toBe('https://example.test/docs');
    expect(bare.issues.some((issue) => issue.startsWith('no-scheme'))).toBe(true);
    expect(engine.normalize('https://').ok).toBe(false);
  });

  it('screens pages and safe-browse rules with the worst verdict winning', () => {
    expect(checkUrl('javascript:alert(1)').verdict).toBe('deny');
    expect(checkUrl('https://example.com/a').verdict).toBe('allow');
    const engine = new LensEngine({ now: () => AT });
    const screen = engine.screen('javascript:alert(1)', []);
    expect(screen.verdict).toBe('deny');
    expect(screen.denyRuleIds).toContain('scheme-lock');
    expect(ruleReasonById('scheme-lock')).toContain('scheme outside the web set');
    expect(screenUrl('https://example.com/a', []).verdict).toBe('allow');
  });
});

describe('lens bridge and fetch pipeline', () => {
  it('fails honestly with no port and serves from cache once a port is bound', async () => {
    const offline = new LensEngine({ now: () => AT });
    const refused = await offline.fetch('https://news.example.com/offline');
    expect(refused.ok).toBe(false);
    expect(refused.via).toBe('port');
    expect(refused.reason).toContain('offline honesty');

    const online = new LensEngine({ now: () => AT, port: boundPort() });
    const first = await online.fetch('https://news.example.com/a');
    expect(first.ok).toBe(true);
    expect(first.via).toBe('port');
    expect(first.text).toBe('hello world');
    const second = await online.fetch('https://news.example.com/a');
    expect(second.via).toBe('cache');
    expect(second.text).toBe('hello world');
    expect(online.getCounterValues().cacheHits).toBe(1);
    expect(online.fetchLines().length).toBeGreaterThan(0);
  });

  it('trims text at UTF-8 code-point boundaries and denies bridge traps', () => {
    expect(utf8ByteLength('a')).toBe(1);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('中')).toBe(3);
    const cut = truncateToByteBudget('aé中', 3);
    expect(cut.text).toBe('aé');
    expect(cut.truncated).toBe(true);
    expect(cut.originalBytes).toBe(6);
    expect(truncateToByteBudget('abc', 8).truncated).toBe(false);

    expect(screenBridgeUrl('file:///etc/passwd').verdict).toBe('deny');
    expect(screenBridgeUrl('http://localhost/admin').verdict).toBe('deny');
    expect(screenBridgeUrl('https://user:pw@example.com/').verdict).toBe('deny');
    expect(screenBridgeUrl('http://example.com/a').verdict).toBe('flag');
    expect(screenBridgeUrl('https://example.com/a').verdict).toBe('allow');
  });

  it('hands the scout desk a real fetch transport', async () => {
    const engine = new LensEngine({ now: () => AT, port: boundPort('scout text') });
    const transport = engine.scoutFetch();
    const result = await transport('https://news.example.com/scout');
    expect(result.status).toBe(200);
    expect(result.text).toBe('scout text');
  });
});

describe('lens reader and watching', () => {
  it('counts words, paces reading, and assembles a readable view', () => {
    expect(countWords('one two three four five')).toBe(5);
    expect(readingMinutes(0)).toBe(0);
    expect(readingMinutes(220)).toBe(1);
    expect(readingMinutes(2_000)).toBe(9.4);
    expect(wordsForMinutes(1)).toBe(220);
    expect(guessViewTitle('# The Harbor Guide\n\nSome prose.')).toBe('The Harbor Guide');

    const engine = new LensEngine({ now: () => AT });
    const raw =
      '# Harbor Rules\n\nThe harbor keeps a tide table for every vessel that enters the channel. ' +
      'Sailors read it before docking and compare the printed times with the water they can see, ' +
      'because the printed numbers are only a guide and the weather changes the real depth from one morning to the next.';
    const view = engine.read(raw, 'A title');
    expect(view.title).toBe('A title');
    expect(view.wordCount).toBeGreaterThan(0);
    expect(view.readingMinutes).toBeGreaterThanOrEqual(1);
    expect(view.blocks.length).toBeGreaterThan(0);
  });

  it('computes a figure diff and surfaces only real changes', () => {
    const engine = new LensEngine({ now: () => AT });
    const target = engine.watch('https://shop.example.com/item/42', 'Widget', 60, AT);
    expect(target).not.toBeNull();
    expect(engine.watchDue(AT)).toHaveLength(1);

    expect(engine.recordWatchCheck(target!.id, 'Widget price: 40\nIn stock', AT)).toBeNull();
    const diff = engine.recordWatchCheck(target!.id, 'Widget price: 45\nIn stock', AT + 1_000);
    expect(diff).not.toBeNull();
    expect(diff!.url).toBe('https://shop.example.com/item/42');
    expect(diff!.summary).toContain('figure');
    expect(diff!.addedLines).toContain('Widget price: 45');
    expect(engine.getCounterValues().changesSurfaced).toBe(1);

    const direct = computeDiff('price 40', 'price 45', 'https://shop.example.com/item/42', AT);
    expect(diffIsNoChange(direct)).toBe(false);
    expect(diffChangeKind(direct)).toBe('figure');
  });
});

describe('lens gates, ledger, and policies', () => {
  it('gates downloads by kind and quarantines denied executables', () => {
    const engine = new LensEngine({ now: () => AT });
    expect(gateForKind('.EXE')?.id).toBe('download-executable-gate');
    expect(gateForKind('pdf')?.id).toBe('download-document-gate');
    expect(gateForKind('zip')?.id).toBe('download-archive-gate');

    const ask = engine.proposeDownload('https://x.example/setup.exe', 'exe', 10, AT);
    expect(ask.action).toBe('ask');
    expect(ask.quarantined).toBe(false);
    const denied = engine.proposeDownload('https://x.example/setup.exe', 'exe', 250, AT);
    expect(denied.action).toBe('deny');
    expect(denied.quarantined).toBe(true);
    const allowed = engine.proposeDownload('https://x.example/a.pdf', 'pdf', 2, AT);
    expect(allowed.action).toBe('allow');
    expect(engine.getCounterValues().downloadsGated).toBe(3);
    expect(engine.downloadLines().some((line) => line.includes('denied'))).toBe(true);
  });

  it('stores bookmarks and applies the policy catalog', () => {
    const engine = new LensEngine({ now: () => AT });
    const bookmark = engine.addBookmark('https://example.com/a', 'A', ['reading'], AT);
    expect(bookmark.id).toBe('bookmark-1');
    expect(engine.snapshot().bookmarks).toHaveLength(1);
    expect(bookmarkStoreHas(engine, bookmark.id)).toBe(true);

    for (const example of bookmarkPolicyExamples) {
      expect(standardBookmarkPolicy.earnsPlace(example.record, Date.UTC(2025, 6, 1, 12, 0, 0))).toBe(example.standardEarns);
      expect(researchBookmarkPolicy.earnsPlace(example.record, Date.UTC(2025, 6, 1, 12, 0, 0))).toBe(example.researchEarns);
    }
  });

  it('classifies failures and plans polite fetches', () => {
    const engine = new LensEngine({ now: () => AT });
    expect(engine.failure(404, 'none').class).toBe('gone');
    expect(engine.failure(200, FailureKind.EmptyBody).class).toBe('empty-body');
    expect(engine.failure(503, 'none').class).toBe('server');

    const queue = ['https://a.example/1', 'https://b.example/2', 'https://a.example/3'];
    const plan = politePacingPlan(queue, '', AT, 3);
    expect(plan.candidates).toHaveLength(3);
    expect(plan.candidates[0].gapMs).toBeGreaterThanOrEqual(POLITE_PACE_SLOT_MS);
    expect(plan.hostOrder.length).toBeGreaterThan(0);
    expect(engine.pack('docs.example.com')?.id).toBe('docs-developer');
  });

  it('ships every family registry with derived counts', () => {
    expect(LENS_VERSION).toBe('9.0.0');
    expect(LENS_SESSION_COUNT).toBe(3);
    expect(LENS_URL_RULE_COUNT).toBe(3);
    expect(LENS_READER_COUNT).toBe(3);
    expect(LENS_GATHER_COUNT).toBe(3);
    expect(LENS_WATCH_COUNT).toBe(2);
    expect(LENS_SAFE_COUNT).toBe(6);
    expect(LENS_GATE_COUNT).toBe(3);
    expect(LENS_BRIDGE_COUNT).toBe(2);
    expect(LENS_PACK_COUNT).toBe(LENS_SITE_PACKS.length);
    expect(LENS_PACK_COUNT).toBeGreaterThan(0);
    expect(packForHost('docs.example.com')?.id).toBe('docs-developer');
  });
});

function bookmarkStoreHas(engine: LensEngine, id: string): boolean {
  return engine.snapshot().bookmarks.some((bookmark) => bookmark.id === id);
}
