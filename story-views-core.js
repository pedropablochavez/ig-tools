// Story views: counting logic, without DOM or browser APIs (tested in Node).
// Instagram shows each viewer once: those who liked the story first, then the rest with the most
// recent view first. Comparing two snapshots of that second part shows who watched again in
// between; every count is therefore "at least". Likers are kept apart: their order says nothing.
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
  // Instagram ids carry their creation time: (ms since 2011-08-24 21:07:01.721 UTC) << 23.
  const IG_EPOCH = 1314220021721;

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

  function emptyState() { return { v: 1, query: null, stories: {} }; }

  // Keeps only well-formed data from storage.
  function cleanState(raw) {
    const state = emptyState();
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return state;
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
          last: num(v.last), base: Number.isSafeInteger(v.base) ? v.base : -1, ...(isPic(v.p) ? { p: v.p } : {}) };
      }
      const w = s.watch && typeof s.watch === 'object' ? s.watch : {};
      state.stories[pk] = {
        pk, owner: s.owner, takenAt: num(s.takenAt), expiresAt: num(s.expiresAt), total: Number.isSafeInteger(s.total) ? s.total : null,
        firstAt: num(s.firstAt), checks: Number.isSafeInteger(s.checks) ? s.checks : 0, rev: Number.isSafeInteger(s.rev) ? s.rev : 0,
        snapshot: Array.isArray(s.snapshot) ? s.snapshot.filter((x) => isPk(x) && viewers[x]).slice(0, MAX_VIEWERS) : [],
        snapshotAt: num(s.snapshotAt), complete: s.complete === true, deep: s.deep === true, viewers,
        fresh: Number.isSafeInteger(s.fresh) && s.fresh >= 0 ? s.fresh : 0,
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
        rev: 0, snapshot: [], snapshotAt: null, complete: false, deep: false, fresh: 0, likers: 0, viewers: {}, gaps: [],
        watch: { on: false, since: null, lastCheckAt: null, nextAt: null, stopped: null, stoppedAt: null, retryAt: null, skips: 0, skipped: null } };
    } else if (Number.isFinite(page?.takenAt) && s.takenAt !== page.takenAt) {
      s.takenAt = page.takenAt;
      s.expiresAt = page.takenAt + DAY;
    }
    return s;
  }

  // Accounts of `prev` that must have watched again, given the top part `cur` of the current list.
  // The first `prevFresh` accounts of `prev` were the top of the list when it was last read; the
  // rest keep an older order and were all below them then. In a most-recent-first list:
  // - an account now above someone who was above it before watched later (counted, even when the
  //   order it overtook is an older one: that view was never counted);
  // - "watched since the last reading" is certain for an account above one of those top accounts
  //   that was above it then (or that it was not among), for a new viewer when `prev` was the whole
  //   list, and for every account above one of those (it watched even later).
  // Every account of `prev` that watched since the last reading is counted. `unordered`: accounts
  // seen before outside the compared order (a former liker): their place proves nothing.
  // Observed 2026-11-30: a reading of only the first page could not prove a repeat view without the
  // top-part rule; 2026-12-02: an account staying above one that overtook was missed.
  function detectRepeats(cur, prev, prevComplete, prevFresh = 0, unordered = null) {
    const index = new Map(prev.map((pk, i) => [pk, i]));
    const out = [];
    let minBelow = Infinity, minFreshBelow = Infinity, watchedBelow = false;
    for (let i = cur.length - 1; i >= 0; i--) {
      const pk = cur[i];
      const j = index.get(pk);
      if (j === undefined && unordered?.has(pk)) continue;
      const watched = watchedBelow || (j === undefined ? prevComplete || minFreshBelow < Infinity : j > minFreshBelow);
      if (j !== undefined && (watched || j > minBelow)) out.push(pk);
      if (watched) watchedBelow = true;
      if (j !== undefined) {
        if (j < minBelow) minBelow = j;
        if (j < prevFresh && j < minFreshBelow) minFreshBelow = j;
      }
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
    const base = story.snapshot.slice(), inBase = new Set(base);
    return { origin, at, base, baseComplete: story.complete, baseDeep: story.complete || story.deep, baseAt: story.snapshotAt,
      baseFresh: Math.min(story.fresh || 0, base.length), baseTotal: story.total,
      unordered: new Set(Object.keys(story.viewers).filter((pk) => !inBase.has(pk))),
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
    if (!session.pages) story.checks++;
    session.pages++;
    for (const u of page.users || []) {
      if (!isPk(u?.pk) || !isName(u.username) || session.seen.has(u.pk)) continue;
      session.seen.add(u.pk);
      if (isPic(u.pic)) session.pics.set(u.pk, u.pic);
      const liked = u.liked === true;
      // Likers are listed first whatever their last view: only the others are compared.
      if (liked) session.likers.add(u.pk); else session.list.push(u.pk);
      const v = story.viewers[u.pk];
      if (v) { v.u = u.username; v.f = String(u.fullName || '').slice(0, 100); v.l = liked; if (v.views > 1 && isPic(u.pic)) v.p = u.pic; }
      else story.viewers[u.pk] = { u: u.username, f: String(u.fullName || '').slice(0, 100), first: session.at, views: 1, gap: 0, last: null, base: -1, l: liked };
    }
    story.likers = Math.max(session.likers.size, session.pages > 1 ? story.likers : 0);
    session.next = page.next || null;
    if (Number.isSafeInteger(page.total)) story.total = page.total;
    const counted = [];
    if (session.baseAt != null && session.base.length) {
      const acrossGap = session.at - session.baseAt > GAP_MS;
      if (acrossGap && !session.gapNoted) { addGap(story, session.baseAt, session.at); session.gapNoted = true; }
      for (const pk of detectRepeats(session.list, session.base, session.baseComplete, session.baseFresh, session.unordered)) {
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
    story.fresh = session.list.length; // the top of the snapshot read at snapshotAt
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

  root.IGTStoryViews = { GAP_MS, DAY, FULL_PAGES, TOP_PAGES, takenFromPk, emptyState, cleanState, ensureStory, detectRepeats, mergeSnapshot,
    startSession, applyPage, needMorePages, prune, repeatViewers, allStories };
})(typeof globalThis !== 'undefined' ? globalThis : this);
