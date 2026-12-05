const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const path = require('node:path');

const read = (name) => readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = (v) => JSON.parse(JSON.stringify(v));
const tick = () => new Promise((r) => setImmediate(r));
async function until(fn, what) {
  for (let i = 0; i < 500; i++) { if (fn()) return; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}

const ME = '44042210968';
const MIN = 60000;
// A story pk made 2 hours ago (Instagram ids carry their creation time).
const storyPk = (msAgo = 2 * 3600000) => String((BigInt(Date.now() - msAgo - 1314220021721) << 23n) + 1234n);
const STORY = storyPk();
const viewer = (n) => ({ pk: String(1000 + n), username: `friend${n}`, fullName: `Friend ${n}`, pic: '' });
const people = (...ns) => ns.map(viewer);
const pks = (...ns) => ns.map((n) => String(1000 + n));

function core() {
  const ctx = vm.createContext({});
  vm.runInContext(read('story-views-core.js'), ctx);
  return ctx.IGTStoryViews;
}

// ---------- Counting logic ----------

test('a viewer who overtakes someone watched again; nothing else proves a view (2026-12-04)', () => {
  const SV = core();
  // C overtook A and B; D did not move.
  assert.deepEqual(plain(SV.detectRepeats(pks(3, 1, 2, 4), pks(1, 2, 3, 4))), pks(3));
  // N (5) is new and below A: N may have watched before the last reading and reached the list late
  // (observed 2026-12-04), so A above N proves nothing.
  assert.deepEqual(plain(SV.detectRepeats(pks(1, 5, 2, 3), pks(1, 2, 3))), []);
  // The account already at the top watching again changes nothing: it cannot be detected.
  assert.deepEqual(plain(SV.detectRepeats(pks(1, 2, 3), pks(1, 2, 3))), []);
  // Only the top part read now: the rest of the earlier order is kept below it.
  assert.deepEqual(plain(SV.mergeSnapshot(pks(3, 1), pks(1, 2, 3, 4))), pks(3, 1, 2, 4));
});

test('a reading of only the top of the list still proves a repeat view (observed 2026-11-30)', () => {
  const SV = core();
  // 12:43: your tab loaded only the first page (20 of 408): 1–20 in that order.
  const top20 = Array.from({ length: 20 }, (_, i) => i + 1);
  // 12:58: 8 is now above 1–7: it watched again. 30, 31 and 50 are new; 60 is an old viewer from
  // further down that did not move.
  const cur = pks(30, 31, 8, 50, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 60);
  assert.deepEqual(plain(SV.detectRepeats(cur, pks(...top20))), pks(8));
  // An account from below the earlier top that stays below all of it proves nothing.
  assert.deepEqual(plain(SV.detectRepeats(pks(1, 2, 3, 60), pks(1, 2, 3))), []);

  const state = SV.emptyState();
  const story = SV.ensureStory(state, STORY, ME, null, Date.now());
  const t = Date.now() - 20 * MIN;
  const site = SV.startSession(story, 'site', t);
  SV.applyPage(state, site, STORY, { users: people(...top20), total: 408, next: '20', ownerPk: ME }, t);
  assert.equal(story.complete, false);
  const watch = SV.startSession(story, 'watch', Date.now());
  assert.deepEqual(plain(SV.applyPage(state, watch, STORY, { users: people(...cur.map((pk) => Number(pk) - 1000)),
    total: 409, next: '20', ownerPk: ME })), pks(8));
  assert.equal(story.viewers[pks(8)[0]].views, 2);
  assert.equal(SV.needMorePages(watch, story, 10), true, 'reads the whole list once after a partial reading');
});

test('viewers who liked are listed first and kept out of the comparison (observed 2026-11-30)', () => {
  const SV = core();
  const state = SV.emptyState();
  const story = SV.ensureStory(state, STORY, ME, null, Date.now());
  const liker = (n) => ({ ...viewer(n), liked: true });
  const read = (users, at) => SV.applyPage(state, SV.startSession(story, 'watch', at), STORY,
    { users, total: users.length, next: null, ownerPk: ME }, at);
  const t = Date.now() - 30 * MIN;
  read([liker(90), liker(91), ...people(1, 2, 3, 4)], t);
  assert.deepEqual(plain(story.snapshot), pks(1, 2, 3, 4), 'likers are not part of the compared order');
  assert.equal(story.likers, 2);
  // 3 watched again: first after the likers. Likers changing places proves nothing.
  assert.deepEqual(plain(read([liker(91), liker(90), ...people(3, 1, 2, 4)], t + 12 * MIN)), pks(3));
  // 2 liked the story since: it moves into the likers block, which is not a view.
  assert.deepEqual(plain(read([liker(2), liker(91), liker(90), ...people(3, 1, 4)], t + 24 * MIN)), []);
  assert.equal(story.viewers[pks(2)[0]].views, 1);
  assert.equal(story.likers, 3);
});

test('viewers who reacted are listed first too: never counted for staying above newer viewers (2026-12-03)', () => {
  const SV = core();
  const state = SV.emptyState();
  const story = SV.ensureStory(state, STORY, ME, null, Date.now());
  const liker = (n) => ({ ...viewer(n), liked: true });
  const reactor = (n) => ({ ...viewer(n), reacted: true });
  const read = (users, at) => SV.applyPage(state, SV.startSession(story, 'watch', at), STORY,
    { users, total: users.length, next: null, ownerPk: ME }, at);
  const t = Date.now() - 30 * MIN;
  // Observed: likers, then the account that reacted, then everyone else by most recent view.
  read([liker(90), reactor(5), ...people(1, 2, 3)], t);
  assert.deepEqual(plain(story.snapshot), pks(1, 2, 3), 'the reactor is not part of the compared order');
  const fresh = [];
  for (let i = 1; i <= 5; i++) {
    fresh.unshift(10 + i);
    assert.deepEqual(plain(read([liker(90), reactor(5), ...people(...fresh, 1, 2, 3)], t + i * 2 * MIN)), []);
  }
  assert.equal(story.viewers[pks(5)[0]].views, 1);
  assert.equal(story.viewers[pks(5)[0]].x, true);
  assert.equal(story.likers, 2, 'likers and reactors together');
  // An account that reacted later leaves the order, like a new liker: not a view.
  assert.deepEqual(plain(read([liker(90), reactor(5), reactor(3), ...people(20, ...fresh, 1, 2)], t + 14 * MIN)), []);
  assert.equal(story.viewers[pks(3)[0]].views, 1);
});

test('stories counted with the earlier rules keep their counts; new readings use the current rules (2026-12-04)', () => {
  const SV = core();
  const t = Date.now() - 30 * MIN;
  const saved = { v: 1, speed: 'auto', stories: { [STORY]: { pk: STORY, owner: ME, takenAt: t, snapshot: pks(1, 2, 3), snapshotAt: t,
    complete: true, deep: true, checks: 3, rev: 3, gaps: [], watch: {},
    viewers: { [pks(1)[0]]: { u: 'friend1', f: '', first: t, views: 2, gap: 0, last: t, base: 2, p: 'https://x.cdninstagram.com/1.jpg' },
      [pks(2)[0]]: { u: 'friend2', f: '', first: t, views: 31, gap: 1, last: t, base: 2 },
      [pks(3)[0]]: { u: 'friend3', f: '', first: t, views: 1, gap: 0, last: null, base: -1 } } } } };
  const state = SV.cleanState(saved);
  const story = state.stories[STORY];
  assert.equal(story.rules, 1);
  // The first reading with the new rules: earlier counts stay (owner: resetting them lost data), and
  // this reading's own repeat view (3 overtook 1 and 2) is counted.
  assert.deepEqual(plain(SV.applyPage(state, SV.startSession(story, 'watch', t + 2 * MIN), STORY,
    { users: people(3, 1, 2), total: 3, next: null, ownerPk: ME }, t + 2 * MIN)), pks(3));
  assert.deepEqual(plain(Object.values(story.viewers).map((v) => [v.u, v.views, v.gap])), [['friend1', 2, 0], ['friend2', 31, 1], ['friend3', 2, 0]]);
  assert.equal(story.viewers[pks(1)[0]].p, 'https://x.cdninstagram.com/1.jpg');
  assert.equal(story.rules, 2);
  assert.equal(SV.cleanState(JSON.parse(JSON.stringify(state))).stories[STORY].rules, 2, 'kept after saving');
  // A new story uses the current rules from the start.
  assert.equal(SV.ensureStory(SV.emptyState(), STORY, ME, null, Date.now()).rules, 2);
});

test('readings count repeat views once per change and mark readings after a gap', () => {
  const SV = core();
  const state = SV.emptyState();
  const t0 = Date.now() - 4 * 3600000;
  const read = (users, at, next = null) => {
    const story = SV.ensureStory(state, STORY, ME, null, at);
    const session = SV.startSession(story, 'watch', at);
    return [session, SV.applyPage(state, session, STORY, { users: people(...users), total: users.length, next, ownerPk: ME }, at)];
  };
  read([1, 2, 3, 4], t0);
  const story = state.stories[STORY];
  assert.equal(Object.keys(story.viewers).length, 4);
  assert.ok(Math.abs(story.takenAt - (Date.now() - 2 * 3600000)) < 5000, 'posting time from the story id');

  assert.deepEqual(plain(read([3, 1, 2, 4], t0 + 12 * MIN)[1]), pks(3));
  assert.equal(story.viewers[pks(3)[0]].views, 2);
  assert.equal(story.viewers[pks(3)[0]].gap, 0);
  // Two readings that start from the same snapshot (you open "Seen by" during a check) count once.
  const sameBaseA = SV.startSession(story, 'site', t0 + 20 * MIN);
  const sameBaseB = SV.startSession(story, 'watch', t0 + 20 * MIN);
  const page = { users: people(1, 3, 2, 4), total: 4, next: null, ownerPk: ME };
  assert.deepEqual(plain(SV.applyPage(state, sameBaseA, STORY, page, t0 + 20 * MIN)), pks(1));
  assert.deepEqual(plain(SV.applyPage(state, sameBaseB, STORY, page, t0 + 20 * MIN)), []);
  assert.equal(story.viewers[pks(1)[0]].views, 2);

  // Computer off for 3 hours: D (4) watched again at least once in that time.
  assert.deepEqual(plain(read([4, 1, 3, 2], t0 + 200 * MIN)[1]), pks(4));
  assert.equal(story.viewers[pks(4)[0]].views, 2);
  assert.equal(story.viewers[pks(4)[0]].gap, 1, 'counted across a gap: could be more');
  assert.deepEqual(plain(story.gaps), [{ from: t0 + 20 * MIN, to: t0 + 200 * MIN }]);
  assert.deepEqual(plain(SV.repeatViewers(story).map((v) => [v.username, v.views, v.gap])),
    [['friend4', 2, 1], ['friend1', 2, 0], ['friend3', 2, 0]]);
  // Stories of another account are never mixed in.
  const other = { users: people(9), total: 1, ownerPk: '999' };
  assert.deepEqual(plain(SV.applyPage(state, SV.startSession(story, 'site', Date.now()), STORY, other)), []);
});

test('watch checks stop reading pages once the list below is unchanged', () => {
  const SV = core();
  const state = SV.emptyState();
  const story = SV.ensureStory(state, STORY, ME, null, Date.now());
  const all = Array.from({ length: 30 }, (_, i) => i + 1);
  let s = SV.startSession(story, 'watch', Date.now() - 20 * MIN);
  SV.applyPage(state, s, STORY, { users: people(...all), total: 30, ownerPk: ME }, Date.now() - 20 * MIN);
  s = SV.startSession(story, 'watch', Date.now());
  // New viewer 31 and repeat viewer 7 on top, then the old order: no second page needed.
  SV.applyPage(state, s, STORY, { users: people(31, 7, 1, 2, 3, 4, 5, 6, 8, 9), total: 31, next: 'c1', ownerPk: ME });
  assert.equal(SV.needMorePages(s, story, 4), false);
  // Still unsettled (the page ends with accounts out of their earlier order): read on.
  s = SV.startSession(story, 'watch', Date.now());
  SV.applyPage(state, s, STORY, { users: people(12, 20, 1, 15, 2), total: 31, next: 'c2', ownerPk: ME });
  assert.equal(SV.needMorePages(s, story, 4), true);
  assert.equal(SV.needMorePages(s, story, 1), false, 'page cap');
  // Five re-viewers in their earlier order, with unread accounts between them: not the unchanged
  // part yet, so it reads on. One account missing in between (deactivated, for example) is tolerated.
  const fresh = () => {
    const st = SV.emptyState(), sto = SV.ensureStory(st, STORY, ME, null, Date.now());
    SV.applyPage(st, SV.startSession(sto, 'watch', Date.now() - 20 * MIN), STORY, { users: people(...all), total: 30, ownerPk: ME }, Date.now() - 20 * MIN);
    return (users) => { const ses = SV.startSession(sto, 'watch', Date.now());
      SV.applyPage(st, ses, STORY, { users: people(...users), total: 31, next: 'c3', ownerPk: ME }); return SV.needMorePages(ses, sto, 6); };
  };
  assert.equal(fresh()([31, 3, 9, 14, 20, 25]), true);
  assert.equal(fresh()([31, 1, 2, 4, 5, 6]), false);
  assert.equal(fresh()([31, 1, 2, 5, 6, 8]), true, 'two missing');
});

test('only overtakes count, even across an older order or a former liker (2026-12-04)', () => {
  const SV = core();
  // D (4) overtook B and C. A stayed on top: it may or may not have watched again, so no claim.
  assert.deepEqual(plain(SV.detectRepeats(pks(1, 4, 2, 3), pks(1, 2, 3, 4))), pks(4));
  // An overtake within an older order (5 and 6 were not read last time) is still a repeat view.
  assert.deepEqual(plain(SV.detectRepeats(pks(1, 2, 6, 5), pks(1, 2, 5, 6))), pks(6));
  // A former liker back in the order: its place says nothing, about itself or the accounts above it.
  assert.deepEqual(plain(SV.detectRepeats(pks(1, 9, 2, 3), pks(1, 2, 3))), []);

  const state = SV.emptyState();
  const story = SV.ensureStory(state, STORY, ME, null, Date.now());
  const liker = (n) => ({ ...viewer(n), liked: true });
  const read = (users, at) => SV.applyPage(state, SV.startSession(story, 'watch', at), STORY,
    { users, total: users.length, next: null, ownerPk: ME }, at);
  const t = Date.now() - 40 * MIN;
  read([liker(9), ...people(1, 2, 3, 4)], t);
  // 9 removed its like: it is back in the order, above 2 and 3, without proving a view.
  assert.deepEqual(plain(read(people(1, 9, 2, 3, 4), t + 12 * MIN)), []);
  // 4 overtook 9, 2 and 3; 9 is in the compared order now, so overtaking it counts later.
  assert.deepEqual(plain(read(people(1, 4, 9, 2, 3), t + 24 * MIN)), pks(4));
  assert.deepEqual(plain(read(people(3, 1, 4, 9, 2), t + 36 * MIN)), pks(3));
});

test('random readings count every repeat view the lists prove, and never too many', () => {
  const { simulate } = require('./story-views-sim.js');
  const modes = [{}, { fans: 3 }, { fans: 3, maxNew: 1, maxRepeat: 2, firstViewers: 300 }, { likeRate: 0.2 },
    { gapEvery: 7 }, { maxNew: 120, maxRepeat: 40, audience: 1200, readings: 25 },
    // Views that reach the list late (observed 2026-12-04): never counted when they did not happen.
    { late: 0.3, minutes: [1, 2] }, { late: 0.3, lateMin: 10 }, { late: 0.1, fans: 3, minutes: [1, 2] }];
  for (const mode of modes) {
    for (let seed = 1; seed <= 12; seed++) {
      const r = simulate({ seed, ...mode });
      assert.deepEqual(r.problems, [], `${JSON.stringify(mode)} seed ${seed}`);
      assert.ok(r.provableTotal > 0);
      assert.ok(r.countedTotal <= r.trueTotal);
    }
  }
});

test('saved data is validated and kept for 7 days', () => {
  const SV = core();
  const old = storyPk(8 * 24 * 3600000);
  const state = SV.cleanState({ v: 1, query: { count: '50', 'bad key': 'x', max_id: 'drop' }, stories: {
    [STORY]: { owner: ME, takenAt: Date.now(), viewers: { 1001: { u: 'friend1', views: 3, gap: 9 }, x: { u: 'bad', views: 2 }, 1002: { u: '<b>', views: 2 } },
      snapshot: ['1001', '1002', 'nope'], watch: { on: true, nextAt: 5 } },
    [old]: { owner: ME, takenAt: Date.now() - 8 * 24 * 3600000, viewers: {} },
    bad: { owner: ME } } });
  assert.deepEqual(Object.keys(state.query), ['count', 'max_id']);
  assert.deepEqual(Object.keys(state.stories[STORY].viewers), ['1001']);
  assert.equal(state.stories[STORY].viewers[1001].gap, 2, 'gap views never exceed repeat views');
  assert.deepEqual(plain(state.stories[STORY].snapshot), ['1001']);
  SV.prune(state);
  assert.deepEqual(Object.keys(state.stories), [STORY]);
});

// ---------- intercept.js ----------

function interceptor(respond) {
  const messages = [], listeners = [], requests = [];
  class XHR {
    constructor() { this.loads = []; this.responseType = ''; this.status = 200; }
    addEventListener(type, fn) { if (type === 'load') this.loads.push(fn); }
    open() {} setRequestHeader() {} send() {}
  }
  const window = {
    fetch: async (url, init) => {
      requests.push({ url: String(url), init });
      return respond ? respond(String(url)) : new Response('{}');
    },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (msg) => messages.push(msg)
  };
  const context = vm.createContext({ window, XMLHttpRequest: XHR, URL, Request, Response, Headers, URLSearchParams,
    TextDecoder, AbortController, DOMException, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms === 8000 ? 2 ** 31 - 1 : 0),
    navigator: { userActivation: { isActive: false } },
    document: { readyState: 'loading', cookie: `csrftoken=tok; ds_user_id=${ME}`, addEventListener() {}, querySelectorAll: () => [] },
    sessionStorage: { getItem: () => null }, console: { log() {}, table() {} },
    location: { origin: 'https://www.instagram.com', href: 'https://www.instagram.com/', pathname: '/' } });
  vm.runInContext(read('intercept.js'), context);
  const post = (data) => listeners.forEach((fn) => fn({ source: window, origin: 'https://www.instagram.com', data }));
  // The site's own request, as observed on 2026-11-30: XHR POST with a form body.
  const siteXhr = (url, body, answer, status = 200) => {
    const xhr = new XHR();
    xhr.open('POST', url);
    xhr.send(body);
    xhr.status = status;
    xhr.responseText = answer;
    xhr.loads.forEach((fn) => fn());
  };
  return { window, messages, requests, post, siteXhr, of: (source) => plain(messages.filter((m) => m.source === source)) };
}
const SITE_URL = `https://www.instagram.com/api/v1/media/${STORY}/list_reel_media_viewer/`;
const siteBody = (maxId) => `include_blacklist_sample=true${maxId ? `&max_id=${maxId}` : ''}&jazoest=2999&fb_dtsg=SECRET-TOKEN`;
const listJson = (users, extra = {}) => JSON.stringify({ users, viewers: users.map((user) => ({ user, has_liked: false })),
  next_max_id: null, user_count: users.length, total_viewer_count: users.length, status: 'ok', ...extra });
const listAnswer = (users, extra = {}) => new Response(JSON.stringify({ users, next_max_id: null, user_count: users.length,
  total_viewer_count: users.length, status: 'ok', ...extra }), { status: 200 });
const raw = (n) => ({ pk: String(1000 + n), username: `friend${n}`, full_name: `Friend ${n}`, profile_pic_url: `https://x.cdninstagram.com/${n}.jpg` });

test('the site\'s own viewer list (POST, cursor in the body) is read without any request of ours', () => {
  const h = interceptor();
  h.siteXhr(SITE_URL, siteBody(), listJson([raw(2), raw(1)], { next_max_id: '20',
    updated_media: { taken_at: 1764400000, user: { pk: ME }, owner: { pk: ME } } }));
  h.siteXhr(SITE_URL, siteBody('20'), listJson([raw(3)], { next_max_id: null }));
  const pages = h.of('ighd-sv-page');
  assert.equal(h.requests.length, 0, 'no request of ours');
  assert.equal(pages.length, 2);
  assert.equal(pages[0].storyPk, STORY);
  assert.equal(pages[0].maxId, null, 'first page');
  assert.equal(pages[1].maxId, '20', 'the next page is recognized from the body');
  assert.deepEqual(pages[0].query, { include_blacklist_sample: 'true' }, 'never the session token or cursor');
  assert.ok(!JSON.stringify(h.messages).includes('SECRET-TOKEN'), 'the token never leaves intercept.js');
  assert.deepEqual(pages[0].users.map((u) => u.username), ['friend2', 'friend1']);
  assert.equal(pages[0].next, '20');
  assert.equal(pages[1].next, null);
  assert.equal(pages[0].takenAt, 1764400000000);

  // Likes, emoji reactions and replies are marked; the emoji and the reply text never leave intercept.js.
  const r = interceptor();
  r.siteXhr(SITE_URL, siteBody(), JSON.stringify({ users: [raw(1), raw(2), raw(3), raw(4)], viewers: [
    { user: raw(1), has_liked: true, reply_text: '' },
    { user: raw(2), has_liked: false, reply_text: '', emoji_reaction: { unicode: 'SMILE-X' }, emoji_reactions: [{ unicode: 'SMILE-X' }] },
    { user: raw(3), has_liked: false, reply_text: 'REPLY-X' },
    { user: raw(4), has_liked: false, reply_text: '', emoji_reactions: [] }], next_max_id: null, user_count: 4, status: 'ok' }));
  const rp = r.of('ighd-sv-page')[0];
  assert.deepEqual(rp.users.map((u) => [u.liked, u.reacted]), [[true, false], [false, true], [false, true], [false, false]]);
  assert.ok(!/SMILE-X|REPLY-X/.test(JSON.stringify(r.messages)));

  const other = interceptor();
  other.siteXhr(SITE_URL, siteBody(), listJson([raw(1)], { updated_media: { user: { pk: '777' } } }));
  assert.equal(other.of('ighd-sv-page').length, 0, 'someone else\'s story is ignored');
});

test('a watch check repeats the site\'s POST; limits and errors stop without retrying', async () => {
  let answer = () => new Response(listJson([raw(1)]));
  const h = interceptor((url) => answer(url));
  // Before the site's list was seen there is no session token: nothing is sent.
  h.post({ source: 'ighd-sv-check', id: 'c0', storyPk: STORY, query: { include_blacklist_sample: 'true' }, maxId: null });
  await until(() => h.of('ighd-sv-result').length === 1, 'no token');
  assert.equal(h.of('ighd-sv-result')[0].reason, 'session-unavailable');
  assert.equal(h.requests.length, 0);

  h.siteXhr(SITE_URL, siteBody(), listJson([raw(1)], { updated_media: { user: { pk: ME } } }));
  h.post({ source: 'ighd-sv-check', id: 'c1', storyPk: STORY, query: { include_blacklist_sample: 'true', fb_dtsg: 'injected' }, maxId: null });
  await until(() => h.of('ighd-sv-result').length === 2, 'first check');
  assert.equal(h.of('ighd-sv-result')[1].ok, true);
  assert.equal(h.requests[0].url, SITE_URL);
  assert.equal(h.requests[0].init.method, 'POST');
  const body = new URLSearchParams(h.requests[0].init.body);
  assert.deepEqual([...body.keys()], ['include_blacklist_sample', 'jazoest', 'fb_dtsg']);
  assert.equal(body.get('fb_dtsg'), 'SECRET-TOKEN', 'the page\'s token, not one sent by content');
  assert.equal(h.requests[0].init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(h.requests[0].init.headers['x-csrftoken'], 'tok');

  // The next page of the same check is allowed; another first page within 90 seconds is not.
  h.post({ source: 'ighd-sv-check', id: 'c2', storyPk: STORY, query: { include_blacklist_sample: 'true', max_id: 'injected' }, maxId: '20' });
  await until(() => h.of('ighd-sv-result').length === 3, 'next page');
  assert.equal(new URLSearchParams(h.requests[1].init.body).get('max_id'), '20');
  h.post({ source: 'ighd-sv-check', id: 'c3', storyPk: STORY, query: {}, maxId: null });
  assert.equal(h.of('ighd-sv-result')[3].reason, 'busy');

  const other = storyPk(3600000);
  answer = () => new Response('{"message":"Please wait a few minutes"}', { status: 429, headers: { 'retry-after': '120' } });
  h.post({ source: 'ighd-sv-check', id: 'c4', storyPk: other, query: {}, maxId: null });
  await until(() => h.of('ighd-sv-result').length === 5, '429');
  assert.equal(h.of('ighd-sv-result')[4].reason, 'rate-limit');
  const before = h.requests.length;
  h.post({ source: 'ighd-sv-check', id: 'c5', storyPk: storyPk(1800000), query: {}, maxId: null });
  assert.equal(h.of('ighd-sv-result')[5].reason, 'cooldown');
  assert.equal(h.of('ighd-sv-result')[5].serious, true, 'the pause comes from a 429');
  h.post({ source: 'ighd-load-post', code: 'Cabc12345' });
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(h.requests.length, before, 'the cooldown also holds back other own requests');

  const blocked = interceptor(() => new Response('{"message":"checkpoint_required","status":"fail"}', { status: 400 }));
  blocked.siteXhr(SITE_URL, siteBody(), listJson([raw(1)]));
  blocked.post({ source: 'ighd-sv-check', id: 'b1', storyPk: STORY, query: {}, maxId: null });
  await until(() => blocked.of('ighd-sv-result').length, 'block');
  assert.equal(blocked.of('ighd-sv-result')[0].reason, 'blocked');
  assert.equal(blocked.requests.length, 1);

  // No answer at all (offline): a short pause, which a later check may tell apart from a 429.
  const offline = interceptor(() => { throw new TypeError('Failed to fetch'); });
  offline.siteXhr(SITE_URL, siteBody(), listJson([raw(1)]));
  offline.post({ source: 'ighd-sv-check', id: 'n1', storyPk: STORY, query: {}, maxId: null });
  await until(() => offline.of('ighd-sv-result').length, 'network');
  assert.equal(offline.of('ighd-sv-result')[0].reason, 'network');
  offline.post({ source: 'ighd-sv-check', id: 'n2', storyPk: storyPk(1800000), query: {}, maxId: null });
  assert.equal(offline.of('ighd-sv-result')[1].reason, 'cooldown');
  assert.equal(offline.of('ighd-sv-result')[1].serious, false);
  assert.equal(offline.requests.length, 1);
});

// ---------- story-views.js ----------

class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.dataset = {}; this.parent = null; this._text = ''; this.listeners = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); if (k === 'class') this.className = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  click(e = { isTrusted: true }) { (this.listeners.click || []).forEach((fn) => fn(e)); }
  append(...kids) { for (const k of kids) { if (typeof k === 'string') { const t = new El('#text'); t._text = k; k = t; } k.remove(); k.parent = this; this.children.push(k); } }
  appendChild(k) { this.append(k); return k; }
  replaceChildren(...kids) { for (const c of this.children) c.parent = null; this.children = []; this.append(...kids); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
  get isConnected() { let n = this; while (n.parent) n = n.parent; return n.isRoot === true; }
  set textContent(v) { this.children = []; this._text = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(' '); }
  get classList() { return { contains: (c) => (this.className || '').split(' ').includes(c), add() {}, remove() {} }; }
  get nextElementSibling() { return null; }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
  querySelectorAll() { return []; }
  find(text) { return this.all().find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === text); }
}

function storyViews({ storage = {}, reply = () => ({ ok: false, reason: 'error' }), path = `/stories/me.user/${STORY}/` } = {}) {
  const listeners = [], checks = [], changed = [];
  const body = new El('body');
  body.isRoot = true;
  const local = {
    get: (key, cb) => setImmediate(() => cb(key in storage ? { [key]: plain(storage[key]) } : {})),
    set: (obj, cb) => setImmediate(() => { Object.assign(storage, plain(obj)); changed.push(Object.keys(obj)); cb?.(); }),
    remove: (key) => { delete storage[key]; }
  };
  const window = {
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (msg) => {
      if (msg.source === 'ighd-sv-check') {
        checks.push(plain(msg));
        const r = reply(msg, checks.length); // null: the answer is delivered by the test itself
        if (r) setImmediate(() => deliver({ source: 'ighd-sv-result', id: msg.id, storyPk: msg.storyPk, ...r }));
      }
    }
  };
  const deliver = (data) => listeners.forEach((fn) => fn({ source: window, origin: 'https://www.instagram.com', data }));
  const context = vm.createContext({ window, URL, URLSearchParams, Date, Math, JSON, BigInt, Promise, console,
    crypto: { randomUUID: (() => { let n = 0; return () => `id-${++n}`; })() },
    setTimeout: (fn, ms) => setTimeout(fn, ms >= 30000 ? 2 ** 31 - 1 : 0), clearTimeout, setInterval: () => 0,
    chrome: { storage: { local, onChanged: { addListener() {} } }, runtime: { sendMessage() {} } },
    document: { cookie: `ds_user_id=${ME}`, hidden: false, body, createElement: (t) => new El(t), getElementById: () => null, querySelectorAll: () => [] },
    location: { origin: 'https://www.instagram.com', pathname: path }, __igtStoryViewsTest: true });
  context.globalThis = context;
  vm.runInContext(read('story-views-core.js'), context);
  vm.runInContext(read('story-views.js'), context);
  deliver({ source: 'ighd-viewer', username: 'me.user' });
  return { t: context.__igtStoryViewsTest, storage, checks, deliver, body };
}
const ok = (users, at = Date.now(), next = null) => ({ ok: true, page: { users: people(...users), total: users.length, next, ownerPk: ME, at } });

test('watching counts repeat views, survives a restart and marks the time the computer was off', async () => {
  let answers = [];
  const sv = storyViews({ reply: (msg, n) => answers[n - 1] });
  // You open "Seen by": the first reading, which also teaches the request's query.
  sv.deliver({ source: 'ighd-sv-page', origin: 'site', storyPk: STORY, ownerPk: ME, maxId: null, query: { count: '50' },
    at: Date.now() - 20 * MIN, users: people(1, 2, 3, 4), total: 4, next: null });
  await until(() => sv.storage.storyViews?.stories?.[STORY], 'first reading saved');
  sv.t.startWatch({ isTrusted: false }, STORY);
  sv.t.startWatch({ isTrusted: true }, STORY);
  await until(() => sv.storage.storyViews.stories[STORY].watch.on, 'watch on');

  answers = [ok([3, 1, 2, 4])];
  await sv.t.runCheck(STORY);
  assert.deepEqual(sv.checks.map((c) => [c.storyPk, c.query.count, c.maxId]), [[STORY, '50', null]]);
  let saved = sv.storage.storyViews.stories[STORY];
  assert.equal(saved.viewers[pks(3)[0]].views, 2);
  const next = saved.watch.nextAt - Date.now();
  assert.ok(next >= 0.9 * MIN && next <= 2 * MIN, `next check in ${next / MIN} min (Auto, a 2-hour-old story: 1–2)`);

  // The computer was off for 3 hours. A new tab with the saved log resumes without an instant request.
  const later = storyViews({ storage: plain(sv.storage), reply: (msg, n) => answers[n - 1] });
  later.storage.storyViews.stories[STORY].snapshotAt = Date.now() - 3 * 3600000;
  later.storage.storyViews.stories[STORY].watch.nextAt = Date.now() - 2 * 3600000;
  await until(() => later.t.state.stories[STORY], 'loaded');
  // Loading the saved log runs the scheduler once by itself.
  await until(() => later.storage.storyViews.stories[STORY].watch.nextAt > Date.now(), 'rescheduled');
  assert.equal(later.checks.length, 0, 'waits 20–60 s after coming back');
  const due = later.storage.storyViews.stories[STORY].watch.nextAt - Date.now();
  assert.ok(due >= 15000 && due <= 60000, `resumes in ${due / 1000} s`);

  answers = [ok([4, 3, 1, 2])];
  await later.t.runCheck(STORY);
  saved = later.storage.storyViews.stories[STORY];
  assert.equal(saved.viewers[pks(4)[0]].views, 2);
  assert.equal(saved.viewers[pks(4)[0]].gap, 1);
  assert.equal(saved.gaps.length, 1);

  // The panel says the counts are minimums and that the gap may hide more views.
  later.t.ui.view = 'story';
  later.t.ui.story = STORY;
  later.body.appendChild(later.t.panel);
  later.t.render();
  const text = later.t.panel.textContent;
  assert.match(text, /2 people watched this story more than once/);
  assert.match(text, /@friend4 At least 2 views Could be more: seen again while there were no checks/);
  assert.match(text, /@friend3 At least 2 views(?! Could be more)/);
  assert.match(text, /Times without readings \(computer off, Brave closed or not watching\): .* – .*may have watched more often/);
});

test('a limit or error stops watching with no retry, and another tab holding the lease does not check', async () => {
  const sv = storyViews({ reply: () => ({ ok: false, reason: 'rate-limit', retryAt: Date.now() + 10 * MIN }) });
  sv.deliver({ source: 'ighd-sv-page', origin: 'site', storyPk: STORY, ownerPk: ME, maxId: null, query: {},
    at: Date.now() - 20 * MIN, users: people(1, 2), total: 2, next: null });
  await until(() => sv.storage.storyViews?.stories?.[STORY], 'reading');
  sv.t.startWatch({ isTrusted: true }, STORY);
  await until(() => sv.storage.storyViews.stories[STORY].watch.on, 'watch on');
  await sv.t.runCheck(STORY);
  const w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.on, false);
  assert.equal(w.stopped, 'rate-limit');
  await sv.t.tick();
  assert.equal(sv.checks.length, 1);

  const storage = plain(sv.storage);
  storage.storyViews.stories[STORY].watch = { on: true, nextAt: Date.now() - 1000 };
  storage.storyViewsLease = { tab: 'other-tab', until: Date.now() + 60000 };
  const second = storyViews({ storage, reply: () => ok([1, 2]) });
  await until(() => second.t.state.stories[STORY], 'loaded');
  for (let i = 0; i < 30; i++) await tick();
  await second.t.tick();
  for (let i = 0; i < 30; i++) await tick();
  assert.equal(second.checks.length, 0, 'only the tab holding the lease checks');
});

test('a check without an answer is skipped, three in a row or a 429 pause stop watching', async () => {
  let answer = { ok: false, reason: 'network' };
  const sv = storyViews({ reply: () => answer });
  sv.deliver({ source: 'ighd-sv-page', origin: 'site', storyPk: STORY, ownerPk: ME, maxId: null, query: {},
    at: Date.now() - 20 * MIN, users: people(1, 2, 3), total: 3, next: null });
  await until(() => sv.storage.storyViews?.stories?.[STORY], 'reading');
  sv.t.startWatch({ isTrusted: true }, STORY);
  await until(() => sv.storage.storyViews.stories[STORY].watch.on, 'watch on');
  await sv.t.runCheck(STORY);
  let w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.on, true, 'still watching');
  assert.equal(w.skipped, 'network');
  const next = w.nextAt - Date.now();
  assert.ok(next >= 0.9 * MIN && next <= 2 * MIN, `next check at the usual time (${next / MIN} min)`);
  sv.body.appendChild(sv.t.panel);
  sv.t.render();
  assert.match(sv.t.panel.textContent, /Watching · next check .* · last check skipped: no answer from Instagram/);

  // An answer resets the count; a pause after an unrelated error waits past it.
  answer = ok([2, 1, 3]);
  await sv.t.runCheck(STORY);
  w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.skips, 0);
  assert.equal(w.skipped, null);
  assert.equal(sv.storage.storyViews.stories[STORY].viewers[pks(2)[0]].views, 2);
  answer = { ok: false, reason: 'cooldown', retryAt: Date.now() + 14.5 * MIN, serious: false };
  await sv.t.runCheck(STORY);
  w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.on, true);
  assert.ok(w.nextAt >= Date.now() + 15 * MIN, 'after the pause ends');

  answer = { ok: false, reason: 'timeout' };
  await sv.t.runCheck(STORY);
  assert.equal(sv.storage.storyViews.stories[STORY].watch.on, true);
  await sv.t.runCheck(STORY);
  w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.on, false, 'three skipped checks in a row stop watching');
  assert.equal(w.stopped, 'timeout');

  // A pause caused by a 429 or a block (from any IG Tools request) stops watching at once.
  sv.t.startWatch({ isTrusted: true }, STORY);
  await until(() => sv.storage.storyViews.stories[STORY].watch.on, 'watch on again');
  answer = { ok: false, reason: 'cooldown', retryAt: Date.now() + 5 * MIN, serious: true };
  await sv.t.runCheck(STORY);
  w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.on, false);
  assert.equal(w.stopped, 'rate-limit');
});

test('Check every sets the pace, moves planned checks, and the hourly limit only postpones a check', async () => {
  let answer = ok([1, 2, 3]);
  const sv = storyViews({ reply: () => answer });
  sv.deliver({ source: 'ighd-sv-page', origin: 'site', storyPk: STORY, ownerPk: ME, maxId: null, query: {},
    at: Date.now() - 20 * MIN, users: people(1, 2, 3), total: 3, next: null });
  await until(() => sv.storage.storyViews?.stories?.[STORY], 'reading');
  assert.equal(sv.t.state.speed, 'auto', 'Auto by default');
  sv.body.appendChild(sv.t.panel);
  sv.t.render();
  assert.match(sv.t.panel.textContent, /Check every faster while a story is new Auto 2–4 min 5–8 min 10–15 min Auto: every 1–2 min in a story's first 4 hours/);
  sv.t.startWatch({ isTrusted: true }, STORY);
  await until(() => sv.storage.storyViews.stories[STORY].watch.on, 'watch on');
  await sv.t.runCheck(STORY);
  assert.match(sv.t.panel.textContent, /Check every now every 1–2 min Auto/, 'the story is 2 hours old');
  sv.t.setSpeed({ isTrusted: true }, 'fast');
  await until(() => sv.storage.storyViews.speed === 'fast', '2–4');
  assert.match(sv.t.panel.textContent, /Check every about 20 checks an hour/);
  await sv.t.runCheck(STORY);
  let next = sv.storage.storyViews.stories[STORY].watch.nextAt - Date.now();
  assert.ok(next >= 1.9 * MIN && next <= 4 * MIN, `2–4: next check in ${next / MIN} min`);

  sv.t.setSpeed({ isTrusted: false }, 'careful');
  sv.t.setSpeed({ isTrusted: true }, 'sometimes');
  await tick();
  assert.equal(sv.storage.storyViews.speed, 'fast', 'only a real click with a known pace');
  sv.t.setSpeed({ isTrusted: true }, 'careful');
  await until(() => sv.storage.storyViews.speed === 'careful', 'saved');
  next = sv.storage.storyViews.stories[STORY].watch.nextAt - Date.now();
  assert.ok(next >= 9.9 * MIN && next <= 15 * MIN, `planned check moved to ${next / MIN} min`);
  await sv.t.runCheck(STORY);
  next = sv.storage.storyViews.stories[STORY].watch.nextAt - Date.now();
  assert.ok(next >= 9.9 * MIN && next <= 15 * MIN, `next check in ${next / MIN} min`);
  sv.t.setSpeed({ isTrusted: true }, 'fast');
  await until(() => sv.storage.storyViews.speed === 'fast', 'back to fast');
  next = sv.storage.storyViews.stories[STORY].watch.nextAt - Date.now();
  assert.ok(next >= 4000 && next <= 4 * MIN, `sooner after choosing a shorter wait (${next / MIN} min)`);

  // IG Tools' own hourly limit: wait until it allows a request again, never stop or count as skipped.
  for (let i = 0; i < 4; i++) {
    answer = { ok: false, reason: 'limit', retryAt: Date.now() + 20 * MIN };
    await sv.t.runCheck(STORY);
  }
  const w = sv.storage.storyViews.stories[STORY].watch;
  assert.equal(w.on, true);
  assert.equal(w.skips, 0);
  assert.equal(w.skipped, 'limit');
  assert.ok(w.nextAt >= Date.now() + 20 * MIN, 'after the limit allows it');
  const SV = core();
  assert.equal(SV.cleanState({ v: 1, speed: 'nope', stories: {} }).speed, 'auto');
  assert.equal(SV.cleanState({ v: 1, speed: 'normal', stories: {} }).speed, 'normal');
  assert.equal(SV.cleanState({ v: 1, speed: 'auto', stories: {} }).speed, 'auto');

  // Auto: 1–2 minutes in the first 4 hours (night too), then slower, and slowest from 1 to 8 a.m.
  const H = 3600000, at = Date.UTC(2026, 11, 3, 12);
  const pace = (ageH, hour) => SV.paceFor('auto', at - ageH * H, at, hour).join('–');
  assert.equal(pace(0.1, 14), '1–2');
  assert.equal(pace(3.9, 3), '1–2', 'a new story at night still gets the first hours');
  assert.equal(pace(4.1, 14), '3–5');
  assert.equal(pace(7.9, 23), '3–5');
  assert.equal(pace(9, 14), '5–8');
  assert.equal(pace(5, 1), '10–15');
  assert.equal(pace(12, 7), '10–15');
  assert.equal(pace(12, 8), '5–8');
  assert.equal(SV.paceFor('auto', null, at, 14).join('–'), '5–8', 'unknown posting time: not treated as new');
  assert.equal(SV.paceFor('fast', at, at, 3).join('–'), '2–4', 'a fixed choice ignores age and night');
});

test('Remove deletes one story after a second click, and a check in flight does not bring it back', async () => {
  const sv = storyViews({ reply: () => null });
  const other = storyPk(3 * 3600000);
  for (const pk of [STORY, other]) {
    sv.deliver({ source: 'ighd-sv-page', origin: 'site', storyPk: pk, ownerPk: ME, maxId: null, query: {},
      at: Date.now() - 20 * MIN, users: people(1, 2, 3), total: 3, next: null });
  }
  await until(() => Object.keys(sv.storage.storyViews?.stories || {}).length === 2, 'two stories');
  sv.t.startWatch({ isTrusted: true }, STORY);
  await until(() => sv.storage.storyViews.stories[STORY].watch.on, 'watch on');

  sv.t.btn.click();
  const remove = () => sv.t.panel.all().filter((e) => e.tagName === 'BUTTON' && /^(Remove|Click again to remove)$/.test(e.textContent.trim()));
  assert.equal(remove().length, 2, 'one Remove button per story');
  remove()[0].click();
  assert.equal(remove()[0].textContent.trim(), 'Click again to remove');
  assert.equal(remove()[1].textContent.trim(), 'Remove', 'only that story is armed');
  assert.ok(sv.storage.storyViews.stories[STORY], 'nothing deleted after one click');

  // A watch check is waiting for Instagram's answer when the story is removed.
  const check = sv.t.runCheck(STORY);
  await until(() => sv.checks.length === 1, 'check sent');
  remove()[0].click();
  await until(() => !sv.storage.storyViews.stories[STORY], 'removed');
  assert.ok(sv.storage.storyViews.stories[other], 'the other story is kept');
  sv.deliver({ source: 'ighd-sv-result', id: sv.checks[0].id, storyPk: STORY, ...ok([2, 1, 3]) });
  await check;
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(sv.storage.storyViews.stories[STORY], undefined, 'the late answer does not recreate it');
  assert.equal(sv.checks.length, 1, 'no further page requested');
  assert.match(sv.t.btn.textContent, /^Story views$/, 'no story watched any more');
});

test('repeat viewers keep their profile photo (saved, refreshed, validated)', () => {
  const SV = core();
  const state = SV.emptyState();
  const story = SV.ensureStory(state, STORY, ME, null, Date.now());
  const pic = (n, v = 1) => `https://scontent.cdninstagram.com/v/t51/${n}_${v}.jpg?oe=AB`;
  const users = (order, v) => order.map((n) => ({ ...viewer(n), pic: pic(n, v) }));
  const read = (order, at, v) => SV.applyPage(state, SV.startSession(story, 'watch', at), STORY,
    { users: users(order, v), total: order.length, next: null, ownerPk: ME }, at);
  const t = Date.now() - 40 * MIN;
  read([1, 2, 3], t, 1);
  assert.equal(story.viewers[pks(1)[0]].p, undefined, 'not saved for single views');
  read([3, 1, 2], t + 12 * MIN, 1);
  assert.equal(story.viewers[pks(3)[0]].p, pic(3, 1));
  read([3, 1, 2], t + 24 * MIN, 2);
  assert.equal(story.viewers[pks(3)[0]].p, pic(3, 2), 'a newer address replaces the old one');
  assert.equal(plain(SV.repeatViewers(story))[0].pic, pic(3, 2));
  assert.equal(plain(SV.allStories(state, ME))[0].pic, pic(3, 2));
  const saved = plain(state);
  saved.stories[STORY].viewers[pks(3)[0]].p = 'https://evil.example/x.jpg';
  assert.equal(SV.cleanState(saved).stories[STORY].viewers[pks(3)[0]].p, undefined, 'only Instagram image servers');
});

test('the steps show by themselves until there is a story, then behind the ? button', async () => {
  const sv = storyViews({ path: '/me.user/' });
  await tick();
  sv.t.btn.click();
  assert.match(sv.t.panel.textContent, /1 Open your story and tap "Seen by"/);
  assert.match(sv.t.panel.textContent, /2 Press Watch here/);
  sv.deliver({ source: 'ighd-sv-page', origin: 'site', storyPk: STORY, ownerPk: ME, maxId: null, query: {},
    at: Date.now() - 20 * MIN, users: people(1, 2), total: 2, next: null });
  await until(() => sv.storage.storyViews?.stories?.[STORY], 'reading');
  await until(() => !/Press Watch here/.test(sv.t.panel.textContent), 'steps hidden');
  assert.match(sv.t.panel.textContent, /Not watching · last check .* · press Watch to keep counting/);
  sv.t.panel.all().find((e) => e.tagName === 'BUTTON' && e.textContent === '?').click();
  assert.match(sv.t.panel.textContent, /Press Watch here/);
});
