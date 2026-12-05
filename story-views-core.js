// Story views: counting logic, without DOM or browser APIs (tested in Node).
// Instagram shows each viewer once: those who liked the story first, then the rest with the most
// recent view first. Comparing two snapshots of that second part shows who watched again in
// between; every count is therefore "at least". Likers are kept apart: their order says nothing.
// So are viewers who reacted with an emoji (listed up there too, observed 2026-12-03) or replied.
(function (root) {
  'use strict';

  const HOUR = 3600000, DAY = 24 * HOUR;
  // Longer than this between two snapshots = a gap (computer off, Brave closed, not watching).
  const GAP_MS = 35 * 60000;
  const RETAIN_MS = 7 * DAY;
  const MAX_STORIES = 30;
  const MAX_VIEWERS = 3000;
  const MAX_GAPS = 40;
  // Pages per watch check: the whole list (up to 20 pages, ~970 viewers) until one reading covered
  // it, and after a gap; otherwise the top, reading on only while the order still changes.
  const FULL_PAGES = 20, TOP_PAGES = 6;
  // Minutes between two watch checks of a story, chosen in the panel (random within the range).
  // `auto` depends on the story (see paceFor).
  const SPEEDS = { auto: null, fast: [2, 4], normal: [5, 8], careful: [10, 15] };
  // Auto: most new viewers come in a story's first hours, and a repeat view only shows once the
  // person was in an earlier reading, so checks are closest together then (owner, 2026-12-03:
  // the first 4 hours), slower later and at night (1–8 a.m. on this computer's clock).
  const AUTO = { firstHours: 4, first: [1, 2], night: [10, 15], nightFrom: 1, nightTo: 8, middleHours: 8, middle: [3, 5], late: [5, 8] };
  function paceFor(speed, takenAt, now, hour = new Date(now).getHours()) {
    if (SPEEDS[speed]) return SPEEDS[speed];
    const age = Number.isFinite(takenAt) ? now - takenAt : Infinity;
    if (age < AUTO.firstHours * HOUR) return AUTO.first;
    if (hour >= AUTO.nightFrom && hour < AUTO.nightTo) return AUTO.night;
    return age < AUTO.middleHours * HOUR ? AUTO.middle : AUTO.late;
  }
  // Instagram ids carry their creation time: (ms since 2011-08-24 21:07:01.721 UTC) << 23.
  const IG_EPOCH = 1314220021721;

  // Version of the counting rules: stories counted with older ones start their counts again.
  const RULES = 2;

  const isPk = (v) => typeof v === 'string' && /^\d{1,32}$/.test(v);
  const isName = (v) => typeof v === 'string' && /^[a-z0-9._]{1,30}$/.test(v);
  // Profile photo address on Instagram's image servers (only kept for repeat viewers).
  const isPic = (v) => typeof v === 'string' && v.length <= 1000 && /^https:\/\/[^/?#]*(cdninstagram\.com|fbcdn\.net)\//.test(v);

  function takenFromPk(pk, now = Date.now()) {
    try {
      const ms = Number(BigInt(pk) >> 23n) + IG_EPOCH;
      return ms > 1.4e12 && ms <= now + HOUR ? ms : null;
    } catch (_) { return null; }
  }

  function emptyState() { return { v: 1, query: null, speed: 'auto', stories: {} }; }

  // Keeps only well-formed data from storage.
  function cleanState(raw) {
    const state = emptyState();
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return state;
    if (typeof raw.speed === 'string' && Object.prototype.hasOwnProperty.call(SPEEDS, raw.speed)) state.speed = raw.speed;
    if (raw.query && typeof raw.query === 'object') {
      const q = {};
      for (const [k, v] of Object.entries(raw.query).slice(0, 12)) if (/^[a-z_]{1,40}$/.test(k) && typeof v === 'string' && v.length <= 500) q[k] = v;
      state.query = q;
    }
    const num = (v) => (Number.isFinite(v) ? v : null);
    for (const [pk, s] of Object.entries(raw.stories || {})) {
      if (!isPk(pk) || !s || typeof s !== 'object' || !isPk(s.owner)) continue;
      const viewers = {};
      for (const [vpk, v] of Object.entries(s.viewers || {})) {
        if (!isPk(vpk) || !v || !isName(v.u) || !Number.isSafeInteger(v.views) || v.views < 1) continue;
        viewers[vpk] = { u: v.u, f: typeof v.f === 'string' ? v.f.slice(0, 100) : '', first: num(v.first),
          views: v.views, gap: Number.isSafeInteger(v.gap) && v.gap >= 0 ? Math.min(v.gap, v.views - 1) : 0, l: v.l === true,
          last: num(v.last), base: Number.isSafeInteger(v.base) ? v.base : -1, ...(v.x === true ? { x: true } : {}), ...(isPic(v.p) ? { p: v.p } : {}) };
      }
      const w = s.watch && typeof s.watch === 'object' ? s.watch : {};
      state.stories[pk] = {
        pk, owner: s.owner, takenAt: num(s.takenAt), expiresAt: num(s.expiresAt), total: Number.isSafeInteger(s.total) ? s.total : null,
        firstAt: num(s.firstAt), checks: Number.isSafeInteger(s.checks) ? s.checks : 0, rev: Number.isSafeInteger(s.rev) ? s.rev : 0,
        snapshot: Array.isArray(s.snapshot) ? s.snapshot.filter((x) => isPk(x) && viewers[x]).slice(0, MAX_VIEWERS) : [],
        snapshotAt: num(s.snapshotAt), complete: s.complete === true, deep: s.deep === true, rules: s.rules === RULES ? RULES : 1, viewers,
        likers: Number.isSafeInteger(s.likers) && s.likers >= 0 ? s.likers : 0,
        gaps: Array.isArray(s.gaps) ? s.gaps.filter((g) => Number.isFinite(g?.from) && Number.isFinite(g?.to) && g.to > g.from).slice(-MAX_GAPS) : [],
        watch: { on: w.on === true, since: num(w.since), lastCheckAt: num(w.lastCheckAt), nextAt: num(w.nextAt),
          stopped: typeof w.stopped === 'string' ? w.stopped.slice(0, 40) : null, stoppedAt: num(w.stoppedAt), retryAt: num(w.retryAt),
          skips: Number.isSafeInteger(w.skips) && w.skips >= 0 ? w.skips : 0, skipped: typeof w.skipped === 'string' ? w.skipped.slice(0, 40) : null }
      };
    }
    return state;
  }

  function ensureStory(state, pk, owner, page, now) {
    let s = state.stories[pk];
    if (!s) {
      const takenAt = Number.isFinite(page?.takenAt) ? page.takenAt : takenFromPk(pk);
      s = state.stories[pk] = { pk, owner, takenAt, expiresAt: (takenAt ?? now) + DAY, total: null, firstAt: now, checks: 0,
        rev: 0, snapshot: [], snapshotAt: null, complete: false, deep: false, rules: RULES, likers: 0, viewers: {}, gaps: [],
        watch: { on: false, since: null, lastCheckAt: null, nextAt: null, stopped: null, stoppedAt: null, retryAt: null, skips: 0, skipped: null } };
    } else if (Number.isFinite(page?.takenAt) && s.takenAt !== page.takenAt) {
      s.takenAt = page.takenAt;
      s.expiresAt = page.takenAt + DAY;
    }
    return s;
  }

  // Accounts of `prev` that must have watched again, given the top part `cur` of the current list:
  // those now above someone who was above them. In a most-recent-first list that is certain even when
  // views reach the list late (Instagram orders them by when they were watched): the one overtaken
  // has not lost its latest view, so the account above it has a newer one. Nothing else is: on
  // 2026-12-04 new viewers appeared below accounts already listed, so "above a new viewer" or "above
  // one that watched since" (2026-12-02 rules) counted views that never happened (11 at once on a
  // story 3 minutes old). Accounts outside `prev` (new, former likers) prove nothing.
  function detectRepeats(cur, prev) {
    const index = new Map(prev.map((pk, i) => [pk, i]));
    const out = [];
    let minBelow = Infinity;
    for (let i = cur.length - 1; i >= 0; i--) {
      const j = index.get(cur[i]);
      if (j === undefined) continue;
      if (j > minBelow) out.push(cur[i]);
      if (j < minBelow) minBelow = j;
    }
    return out.reverse();
  }

  // Everything below the part read now keeps its earlier order.
  function mergeSnapshot(cur, prev) {
    const inCur = new Set(cur);
    return cur.concat(prev.filter((pk) => !inCur.has(pk))).slice(0, MAX_VIEWERS);
  }

  // A reading of the list: the site's own (you opened "Seen by") or a watch check.
  function startSession(story, origin, at) {
    const base = story.snapshot.slice();
    return { origin, at, base, baseDeep: story.complete || story.deep, baseAt: story.snapshotAt, baseTotal: story.total,
      baseRev: story.rev, list: [], seen: new Set(), likers: new Set(), pics: new Map(), next: null, pages: 0, gapNoted: false };
  }

  function addGap(story, from, to) {
    const last = story.gaps[story.gaps.length - 1];
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else story.gaps.push({ from, to });
    if (story.gaps.length > MAX_GAPS) story.gaps.splice(0, story.gaps.length - MAX_GAPS);
  }

  // Adds one page to a session and updates the story. Returns the accounts counted again.
  function applyPage(state, session, storyPk, page, now = Date.now()) {
    const story = ensureStory(state, storyPk, page.ownerPk, page, now);
    if (story.owner !== page.ownerPk) return [];
    // Counts made with earlier rules are kept as they are (owner, 2026-12-04: resetting them lost
    // data); only new readings use the current rules.
    if (story.rules !== RULES) story.rules = RULES;
    if (!session.pages) story.checks++;
    session.pages++;
    for (const u of page.users || []) {
      if (!isPk(u?.pk) || !isName(u.username) || session.seen.has(u.pk)) continue;
      session.seen.add(u.pk);
      if (isPic(u.pic)) session.pics.set(u.pk, u.pic);
      const liked = u.liked === true, reacted = u.reacted === true;
      // Likers and those who reacted are listed first whatever their last view: only the others
      // are compared.
      if (liked || reacted) session.likers.add(u.pk); else session.list.push(u.pk);
      let v = story.viewers[u.pk];
      if (v) { v.u = u.username; v.f = String(u.fullName || '').slice(0, 100); v.l = liked; if (v.views > 1 && isPic(u.pic)) v.p = u.pic; }
      else v = story.viewers[u.pk] = { u: u.username, f: String(u.fullName || '').slice(0, 100), first: session.at, views: 1, gap: 0, last: null, base: -1, l: liked };
      if (reacted) v.x = true;
    }
    story.likers = Math.max(session.likers.size, session.pages > 1 ? story.likers : 0);
    session.next = page.next || null;
    if (Number.isSafeInteger(page.total)) story.total = page.total;
    const counted = [];
    if (session.baseAt != null && session.base.length) {
      const acrossGap = session.at - session.baseAt > GAP_MS;
      if (acrossGap && !session.gapNoted) { addGap(story, session.baseAt, session.at); session.gapNoted = true; }
      for (const pk of detectRepeats(session.list, session.base)) {
        const v = story.viewers[pk];
        // Two readings that started from the same snapshot see the same new view: count it once.
        if (!v || v.base >= session.baseRev) continue;
        v.base = session.baseRev;
        v.views++;
        if (acrossGap) v.gap++;
        v.last = session.at;
        if (session.pics.has(pk)) v.p = session.pics.get(pk);
        counted.push(pk);
      }
    }
    story.snapshot = mergeSnapshot(session.list, story.snapshot).filter((pk) => !session.likers.has(pk));
    story.snapshotAt = Math.max(story.snapshotAt ?? 0, session.at);
    story.complete = !session.next || (story.total != null && story.snapshot.length + story.likers >= story.total);
    if (story.complete || session.pages >= FULL_PAGES) story.deep = true;
    story.rev++;
    trimViewers(story);
    return counted;
  }

  function trimViewers(story) {
    const pks = Object.keys(story.viewers);
    if (pks.length <= MAX_VIEWERS) return;
    const keep = new Set(story.snapshot);
    for (const pk of pks.sort((a, b) => (story.viewers[a].first ?? 0) - (story.viewers[b].first ?? 0))) {
      if (Object.keys(story.viewers).length <= MAX_VIEWERS) break;
      if (!keep.has(pk) && story.viewers[pk].views < 2) delete story.viewers[pk];
    }
  }

  // Whether a watch check should read the next page. Until one reading covered the whole list (or
  // as much as a check reads), read on. Then re-viewers rise to the top and everyone else keeps their
  // earlier order, so the page must end in five accounts of the last snapshot in that order, with
  // nobody missing between them (everyone in between moved up and was already read; one missing
  // account is tolerated, such as a deactivated one), and the growth of the viewer count must be
  // accounted for. Five re-viewers in their old order cannot pass this by chance.
  function needMorePages(session, story, maxPages) {
    if (!session.next || session.pages >= maxPages) return false;
    if (!session.base.length || !session.baseDeep) return true;
    const index = new Map(session.base.map((pk, i) => [pk, i]));
    const tail = session.list.slice(-5);
    if (tail.length < 5 || !tail.every((pk) => index.has(pk))) return true;
    let missing = 0;
    for (let t = 1; t < tail.length; t++) {
      const a = index.get(tail[t - 1]), b = index.get(tail[t]);
      if (b <= a) return true;
      for (let k = a + 1; k < b; k++) if (!session.seen.has(session.base[k])) missing++;
    }
    if (missing > 1) return true;
    const fresh = [...session.seen].filter((pk) => !index.has(pk)).length; // includes new likers
    const expected = story.total != null && session.baseTotal != null ? Math.max(0, story.total - session.baseTotal) : 0;
    return fresh < expected;
  }

  function prune(state, now = Date.now()) {
    for (const [pk, s] of Object.entries(state.stories)) {
      if ((s.takenAt ?? s.firstAt ?? 0) + RETAIN_MS < now) delete state.stories[pk];
    }
    const pks = Object.keys(state.stories).sort((a, b) => (state.stories[b].takenAt ?? 0) - (state.stories[a].takenAt ?? 0));
    for (const pk of pks.slice(MAX_STORIES)) delete state.stories[pk];
    return state;
  }

  // Accounts that watched a story more than once, most views first.
  function repeatViewers(story) {
    return Object.entries(story.viewers).filter(([, v]) => v.views > 1)
      .map(([pk, v]) => ({ pk, username: v.u, fullName: v.f, views: v.views, gap: v.gap, last: v.last, liked: v.l, pic: v.p || null }))
      .sort((a, b) => b.views - a.views || (b.last ?? 0) - (a.last ?? 0));
  }

  // Over all stored stories of one account owner.
  function allStories(state, owner) {
    const by = new Map();
    for (const s of Object.values(state.stories)) {
      if (s.owner !== owner) continue;
      for (const [pk, v] of Object.entries(s.viewers)) {
        const a = by.get(pk) || { pk, username: v.u, fullName: v.f, stories: 0, repeated: 0, views: 0, gap: 0, pic: null };
        a.username = v.u;
        if (v.p && (!a.pic || (s.snapshotAt ?? 0) >= (a.picAt ?? 0))) { a.pic = v.p; a.picAt = s.snapshotAt ?? 0; }
        a.stories++;
        a.views += v.views;
        a.gap += v.gap;
        if (v.views > 1) a.repeated++;
        by.set(pk, a);
      }
    }
    return [...by.values()].filter((a) => a.repeated).sort((a, b) => b.repeated - a.repeated || b.views - a.views);
  }

  root.IGTStoryViews = { GAP_MS, DAY, FULL_PAGES, TOP_PAGES, SPEEDS, AUTO, paceFor, takenFromPk, emptyState, cleanState, ensureStory, detectRepeats, mergeSnapshot,
    startSession, applyPage, needMorePages, prune, repeatViewers, allStories };
})(typeof globalThis !== 'undefined' ? globalThis : this);
