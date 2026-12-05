// Randomized check of the story views counting (story-views-core.js) against a simulated list.
// The simulated Instagram list: viewers who liked first, then the others, most recent view first.
// `late`: the share of views the app reports late (up to `lateMin` minutes); the list orders them
// by when they were watched, so a late view can land below views reported earlier (2026-12-04).
// Readings use the same page sizes (20, then 50) and page rules as watch checks.
// Checks: never more views than really happened, and every repeat view provable from the complete
// lists at two consecutive readings is counted (`provable`; with late views, `missed` reports the few
// counted only at a later reading or not at all). Used by story-views.test.js.
'use strict';
require('../story-views-core.js');

function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

// Repeat views certain from two complete non-liker lists, whatever the reporting delays: an account
// now above one that was above it watched after that one's last view, so it watched again. Nothing
// else is certain: a new viewer or an account that moved up may have been reported late.
function provable(prev, cur) {
  const at = new Map(prev.map((pk, i) => [pk, i]));
  const out = [];
  let minBelow = Infinity;
  for (let i = cur.length - 1; i >= 0; i--) {
    const j = at.get(cur[i]);
    if (j === undefined) continue;
    if (j > minBelow) out.push(cur[i]);
    minBelow = Math.min(minBelow, j);
  }
  return out.reverse();
}

function simulate({ seed, readings = 40, audience = 300, maxNew = 30, maxRepeat = 8, likeRate = 0.05,
  full = false, firstViewers = 120, gapEvery = 0, fans = 0, minutes = [2, 4], late = 0, lateMin = 3 }) {
  const SV = globalThis.IGTStoryViews; // read per run, so a test can load another copy
  const rand = rng(seed);
  const pick = (n) => Math.floor(rand() * n);
  const OWNER = '999';
  const STORY = '3000000000000000001';
  const state = SV.emptyState();
  const likers = [], liked = new Set(), views = new Map();
  const watchedAt = new Map(); // latest reported view of each account
  const pending = []; // views watched but not reported yet
  let nextUser = 1, t = Date.UTC(2026, 11, 1, 10), prevT = t - 60000;
  const report = (pk, when) => {
    if (!(watchedAt.get(pk) >= when)) watchedAt.set(pk, when);
    if (!liked.has(pk) && rand() < likeRate) { liked.add(pk); likers.unshift(pk); }
  };
  // A view at a random moment since the last reading; some are reported late.
  const view = (pk) => {
    views.set(pk, (views.get(pk) || 0) + 1);
    const when = prevT + rand() * (t - prevT);
    const due = late && rand() < late ? when + rand() * lateMin * 60000 : when;
    pending.push({ pk, when, due });
  };
  const newViewer = () => { const pk = String(1000 + nextUser++); view(pk); };
  const deliver = () => {
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].due <= t) { report(pending[i].pk, pending[i].when); pending.splice(i, 1); }
  };
  // Non-likers, most recent (reported) view first.
  const ordered = () => [...watchedAt.keys()].filter((pk) => !liked.has(pk)).sort((a, b) => watchedAt.get(b) - watchedAt.get(a));
  for (let i = 0; i < firstViewers; i++) newViewer();

  const user = (pk) => ({ pk, username: `u${pk}`, fullName: '', liked: liked.has(pk) });
  const pageAt = (all, maxId) => {
    const start = maxId ? Number(maxId) : 0, size = start ? 50 : 20;
    const users = all.slice(start, start + size).map(user);
    const end = start + users.length;
    return { users, next: end < all.length ? String(end) : null, total: all.length, ownerPk: OWNER, takenAt: t - 3600000 };
  };

  let provableTotal = 0, missed = 0, pagesTotal = 0, lastOrder = null;
  const problems = [];
  for (let r = 0; r < readings; r++) {
    // Time between readings: the chosen check pace (2–4 minutes by default), or a 3-hour gap.
    prevT = t;
    t += gapEvery && r % gapEvery === 0 ? 3 * 3600000 : (minutes[0] + pick(minutes[1] - minutes[0] + 1)) * 60000;
    // Views between two readings.
    if (r) {
      const fresh = pick(maxNew + 1), again = pick(maxRepeat + 1);
      for (let i = 0; i < fresh + again; i++) {
        const known = [...views.keys()];
        // `fans`: a few accounts make most repeat views (closer to real life).
        if (i < again && known.length) view(fans && rand() < 0.7 ? String(1001 + pick(fans)) : known[pick(known.length)]);
        else if (nextUser <= audience) newViewer();
      }
    }
    deliver();
    const order = ordered();
    const all = [...likers.filter((pk) => watchedAt.has(pk)), ...order];
    const story = state.stories[STORY];
    const maxPages = full ? 1000 : !story?.deep || (story.snapshotAt != null && t - story.snapshotAt > SV.GAP_MS) ? SV.FULL_PAGES : SV.TOP_PAGES;
    const session = SV.startSession(SV.ensureStory(state, STORY, OWNER, null, t), 'watch', t);
    let maxId = null;
    const counted = new Set();
    do {
      const page = pageAt(all, maxId);
      for (const pk of SV.applyPage(state, session, STORY, page, t)) counted.add(pk);
      maxId = session.next;
      pagesTotal++;
    } while (SV.needMorePages(session, state.stories[STORY], maxPages));
    if (lastOrder) {
      const nowLiked = new Set(likers);
      const should = provable(lastOrder.filter((pk) => !nowLiked.has(pk)), order);
      provableTotal += should.length;
      // A late view can land just below the part a check reads; it is counted once read.
      for (const pk of should) if (!counted.has(pk)) { missed++; if (!late) problems.push(`reading ${r}: missed ${pk}`); }
    }
    lastOrder = order.slice();
    for (const [pk, v] of Object.entries(state.stories[STORY].viewers)) {
      if (v.views > (views.get(pk) || 0)) problems.push(`reading ${r}: ${pk} counted ${v.views}, watched ${views.get(pk)}`);
    }
  }
  const countedTotal = Object.values(state.stories[STORY].viewers).reduce((n, v) => n + v.views - 1, 0);
  const trueTotal = [...views.values()].reduce((n, v) => n + v - 1, 0);
  return { provableTotal, missed, countedTotal, trueTotal, pagesPerReading: pagesTotal / readings, problems };
}

module.exports = { simulate, provable };

if (require.main === module) {
  let sum = { provable: 0, missed: 0, counted: 0, truth: 0, problems: 0 };
  for (const mode of [{}, { full: true }, { fans: 3 }, { fans: 3, maxNew: 1, maxRepeat: 2, firstViewers: 300 }, { likeRate: 0.2 },
    { maxNew: 120, maxRepeat: 40, audience: 1200 }, { gapEvery: 7 }, { minutes: [1, 2] }, { minutes: [10, 15] }, { minutes: [10, 15], gapEvery: 7 },
    { late: 0.3, minutes: [1, 2] }, { late: 0.3, lateMin: 10 }, { late: 0.1, fans: 3, minutes: [1, 2] }]) {
    for (let seed = 1; seed <= 60; seed++) {
      const r = simulate({ seed, ...mode });
      sum.provable += r.provableTotal; sum.missed += r.missed; sum.counted += r.countedTotal; sum.truth += r.trueTotal;
      sum.problems += r.problems.length;
      if (r.problems.length && sum.problems <= r.problems.length) console.log(JSON.stringify(mode), seed, r.problems.slice(0, 5));
    }
    console.log(JSON.stringify(mode), JSON.stringify(sum));
    sum = { provable: 0, missed: 0, counted: 0, truth: 0, problems: 0 };
  }
}
