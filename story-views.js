// Story views: who watched your story more than once, and at least how many times.
// Readings of the viewer list come from intercept.js: the site's own list when you open
// "Seen by", and, for stories you chose to watch, a paced check every few minutes from an open
// Instagram tab (Auto by default: every 1–2 minutes in a story's first 4 hours, slower later and at
// night; or a fixed 2–4, 5–8 or 10–15 minutes chosen in the panel). Counts and the last reading are saved in the extension's own storage on this
// computer, so a restart resumes from them; time without readings is recorded as a gap.
(() => {
  'use strict';
  const SV = globalThis.IGTStoryViews;
  if (!SV) return;

  const KEY = 'storyViews', LEASE = 'storyViewsLease';
  const MIN = 60000;
  const speedOf = (s = state) => (Object.prototype.hasOwnProperty.call(SV.SPEEDS, s.speed) ? s.speed : 'auto');
  // Wait before the next check of `story`, in ms (random within the pace).
  const wait = (s, story, now = Date.now()) => { const [lo, hi] = SV.paceFor(speedOf(s), story.takenAt, now); return rand(lo * MIN, hi * MIN); };
  const range = ([lo, hi]) => `${lo}–${hi} min`;
  const SPEED_LABEL = { auto: 'Auto', fast: '2–4 min', normal: '5–8 min', careful: '10–15 min' };
  const fromPage = (e) => e.source === window && e.origin === location.origin;
  const me = () => /(?:^|;\s*)ds_user_id=(\d+)/.exec(document.cookie)?.[1] || '';
  const rand = (a, b) => Math.round(a + Math.random() * (b - a));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const tabId = crypto.randomUUID();

  let state = SV.emptyState();
  let viewerName = null;
  let checking = null;
  let lastSitePk = null; // the own story whose list the site loaded last in this tab
  const pics = new Map(); // avatars seen in this tab (newest address); repeat viewers' are also saved
  const siteSessions = new Map(); // story pk → the reading in progress while you scroll "Seen by"
  const pending = new Map(); // request id → resolve
  const ui = { view: 'list', story: null, clearArmed: false, removeArmed: null, help: false };

  // ---------- Storage ----------
  // Every change re-reads storage first, so two Instagram tabs do not overwrite each other.
  let chain = Promise.resolve();
  function mutate(fn) {
    const job = chain.then(() => new Promise((resolve) => {
      try {
        chrome.storage.local.get(KEY, (data) => {
          const next = SV.prune(SV.cleanState(data?.[KEY]));
          let result;
          try { result = fn(next); } catch (e) { console.warn('IG Tools story views:', e); }
          state = next;
          chrome.storage.local.set({ [KEY]: next }, () => { render(); resolve(result); });
        });
      } catch (_) { resolve(undefined); } // The extension was reloaded; this page stops saving.
    }));
    chain = job.catch(() => {});
    return job;
  }
  function load() {
    try {
      chrome.storage.local.get(KEY, (data) => { state = SV.prune(SV.cleanState(data?.[KEY])); render(); tick(); });
    } catch (_) {}
  }
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && KEY in changes) { state = SV.cleanState(changes[KEY].newValue); render(); }
    });
  } catch (_) {}

  const ownStories = () => Object.values(state.stories).filter((s) => s.owner === me())
    .sort((a, b) => (b.takenAt ?? b.firstAt ?? 0) - (a.takenAt ?? a.firstAt ?? 0));
  const watched = () => ownStories().filter((s) => s.watch.on);

  // ---------- Readings ----------
  function rememberPics(users) {
    for (const u of users || []) {
      if (typeof u?.pic !== 'string' || !/^https:\/\/[^/]*(cdninstagram\.com|fbcdn\.net)\//.test(u.pic)) continue;
      pics.delete(u.pk);
      pics.set(u.pk, u.pic);
      if (pics.size > 2000) pics.delete(pics.keys().next().value);
    }
  }

  // The site's own list: the first page starts a reading, later pages continue it.
  function onSitePage(d) {
    if (typeof d.storyPk !== 'string' || !/^\d{5,32}$/.test(d.storyPk) || d.ownerPk !== me() || !Array.isArray(d.users)) return;
    rememberPics(d.users);
    lastSitePk = d.storyPk;
    // The story page of your own story: its address names you, even before your profile loaded.
    const r = route();
    if (!viewerName && r[0] === 'stories' && /^[A-Za-z0-9._]{1,30}$/.test(r[1] || '')) viewerName = r[1].toLowerCase();
    const page = { users: d.users, total: d.total, next: d.next, ownerPk: d.ownerPk, takenAt: d.takenAt };
    const at = Number.isFinite(d.at) ? d.at : Date.now();
    mutate((s) => {
      if (d.query && typeof d.query === 'object') s.query = SV.cleanState({ v: 1, query: d.query }).query;
      let session = siteSessions.get(d.storyPk);
      if (d.maxId == null) {
        session = SV.startSession(SV.ensureStory(s, d.storyPk, d.ownerPk, page, at), 'site', at);
        siteSessions.set(d.storyPk, session);
      } else if (!session || session.next !== d.maxId || at - session.at > 30 * MIN) {
        return; // a page we did not see start
      }
      SV.applyPage(s, session, d.storyPk, page, at);
    });
  }

  function requestPage(storyPk, query, maxId) {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, reason: 'timeout' }); }, 30000);
      pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      window.postMessage({ source: 'ighd-sv-check', id, storyPk, query, maxId }, location.origin);
    });
  }

  function stopWatch(s, pk, reason, retryAt = null) {
    const story = s.stories[pk];
    if (!story) return;
    story.watch.on = false;
    story.watch.nextAt = null;
    story.watch.stopped = reason;
    story.watch.stoppedAt = Date.now();
    story.watch.retryAt = Number.isFinite(retryAt) ? retryAt : null;
    story.watch.skips = 0;
    story.watch.skipped = null;
  }

  const REASONS = {
    'rate-limit': 'Instagram answered "too many requests" (HTTP 429).',
    blocked: 'Instagram reported a block or a verification request.',
    network: 'A request failed or took too long.',
    timeout: 'A check took too long.',
    error: 'Instagram sent an unexpected answer.',
    cooldown: 'IG Tools was waiting after an earlier Instagram limit or error.',
    limit: 'The hourly safety limit of checks was reached.',
    'not-own': 'This story belongs to another account.',
    'logged-out': 'You are logged out.',
    'no-query': 'Open "Seen by" on one of your stories once, then start watching again.',
    invalid: 'The check could not be prepared.',
    'session-unavailable': 'The page session data is unavailable. Reload Instagram and start watching again.',
    expired: 'The story expired.',
    user: 'You stopped it.'
  };

  // Problems that skip one check (the next one comes at the usual time) instead of stopping:
  // no answer from Instagram (offline, sleep, slow network) or a short pause after an unrelated
  // error. Three skipped checks in a row stop watching. IG Tools' own hourly limit only moves the
  // check to when the limit allows it again. A rate limit, a block, or an unexpected answer from
  // Instagram stops it at once, without retrying.
  const SKIP = new Set(['network', 'timeout', 'cooldown']);
  const MAX_SKIPS = 3;

  // One watch check: the top of the list, a few more pages only while it still changes.
  async function runCheck(pk) {
    const query = state.query;
    if (!query) { await mutate((s) => stopWatch(s, pk, 'no-query')); return; }
    checking = pk;
    let session = null, result = null, maxId = null;
    try {
      // The whole list until one reading covered it, and after a time without readings; else the top.
      const st = state.stories[pk];
      const maxPages = !st?.deep || (st.snapshotAt != null && Date.now() - st.snapshotAt > SV.GAP_MS) ? SV.FULL_PAGES : SV.TOP_PAGES;
      do {
        if (session) await sleep(rand(1500, 3000));
        if (!state.stories[pk]?.watch.on) return;
        result = await requestPage(pk, query, maxId);
        if (!result.ok) break;
        rememberPics(result.page.users);
        await mutate((s) => {
          if (!s.stories[pk]) return; // removed from the panel during the check
          const story = SV.ensureStory(s, pk, me(), result.page, result.page.at);
          session ||= SV.startSession(story, 'watch', result.page.at);
          SV.applyPage(s, session, pk, { ...result.page, ownerPk: me() }, result.page.at);
        });
        if (!session) return;
        maxId = session.next;
      } while (state.stories[pk] && SV.needMorePages(session, state.stories[pk], maxPages));
      const now = Date.now();
      await mutate((s) => {
        const story = s.stories[pk];
        if (!story?.watch.on) return;
        if (result && !result.ok && result.reason === 'busy') { story.watch.nextAt = now + rand(MIN, 2 * MIN); return; }
        if (result && !result.ok && result.reason === 'limit') {
          story.watch.skipped = 'limit';
          story.watch.nextAt = Math.max(now + wait(s, story, now), Number.isFinite(result.retryAt) ? result.retryAt + rand(5000, 60000) : 0);
          return;
        }
        if (result && !result.ok && SKIP.has(result.reason) && !result.serious && (story.watch.skips || 0) < MAX_SKIPS - 1) {
          story.watch.skips = (story.watch.skips || 0) + 1;
          story.watch.skipped = result.reason;
          story.watch.nextAt = Math.max(now + wait(s, story, now), Number.isFinite(result.retryAt) ? result.retryAt + rand(MIN, 2 * MIN) : 0);
          return;
        }
        if (result && !result.ok) { stopWatch(s, pk, result.serious ? 'rate-limit' : result.reason || 'error', result.retryAt); return; }
        story.watch.lastCheckAt = now;
        story.watch.skips = 0;
        story.watch.skipped = null;
        story.watch.nextAt = now + wait(s, story, now);
      });
      if (result && !result.ok && result.reason !== 'busy' && !state.stories[pk]?.watch.on) {
        toast(`Story watching stopped. ${REASONS[result.reason] || 'Unknown error.'} It does not retry by itself.`, 9000);
      }
    } finally { checking = null; }
  }

  // Only one Instagram tab checks; it renews a short lease in extension storage.
  function takeLease() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(LEASE, (d) => {
          const lease = d?.[LEASE], now = Date.now();
          if (lease && lease.tab !== tabId && lease.until > now) return resolve(false);
          chrome.storage.local.set({ [LEASE]: { tab: tabId, until: now + 90000 } }, () => {
            chrome.storage.local.get(LEASE, (again) => resolve(again?.[LEASE]?.tab === tabId));
          });
        });
      } catch (_) { resolve(false); }
    });
  }
  function releaseLease() {
    try {
      chrome.storage.local.get(LEASE, (d) => { if (d?.[LEASE]?.tab === tabId) chrome.storage.local.remove(LEASE); });
    } catch (_) {}
  }
  window.addEventListener('pagehide', releaseLease);

  let ticking = false;
  async function tick() {
    if (ticking || checking) return;
    ticking = true;
    try {
      const list = watched();
      if (!list.length) return;
      if (!(await takeLease())) return;
      const now = Date.now();
      for (const s of list) {
        if (now > s.expiresAt + 10 * MIN) { await mutate((st) => stopWatch(st, s.pk, 'expired')); continue; }
        // Missed while the computer was off or Brave closed: check shortly after coming back.
        if (s.watch.nextAt == null || s.watch.nextAt < now - MIN) {
          await mutate((st) => { if (st.stories[s.pk]?.watch.on) st.stories[s.pk].watch.nextAt = now + rand(20000, 60000); });
          continue;
        }
        if (s.watch.nextAt <= now) { runCheck(s.pk); break; }
      }
    } finally { ticking = false; }
  }
  setInterval(tick, 30000);

  function startWatch(e, pk) {
    if (!e?.isTrusted || !/^\d{5,32}$/.test(pk)) return;
    const now = Date.now();
    mutate((s) => {
      const story = SV.ensureStory(s, pk, me(), null, now);
      if (story.owner !== me() || now > story.expiresAt) return;
      const fresh = story.snapshotAt != null && now - story.snapshotAt < 5 * MIN;
      story.watch = { on: true, since: now, lastCheckAt: story.watch.lastCheckAt,
        nextAt: fresh ? Math.max(now + 5000, story.snapshotAt + wait(s, story, now)) : now + rand(5000, 15000), stopped: null, stoppedAt: null, retryAt: null };
    }).then(() => setTimeout(tick, 1000));
  }
  // How often watched stories are checked; checks already planned move to the new pace.
  function setSpeed(e, speed) {
    if (!e?.isTrusted || !Object.prototype.hasOwnProperty.call(SV.SPEEDS, speed)) return;
    mutate((s) => {
      if (s.speed === speed) return;
      s.speed = speed;
      const now = Date.now();
      for (const story of Object.values(s.stories)) {
        if (!story.watch.on || story.owner !== me()) continue;
        const from = story.snapshotAt ?? now;
        story.watch.nextAt = Math.max(now + rand(5000, 20000), from + wait(s, story, now));
      }
    }).then(() => setTimeout(tick, 1000));
  }
  function stopWatchClick(pk) { mutate((s) => stopWatch(s, pk, 'user')); }

  window.addEventListener('message', (e) => {
    if (!fromPage(e)) return;
    const d = e.data;
    if (d?.source === 'ighd-sv-page' && d.origin === 'site') onSitePage(d);
    else if (d?.source === 'ighd-sv-result' && pending.has(d.id)) {
      const done = pending.get(d.id);
      pending.delete(d.id);
      const page = d.ok && d.page && Array.isArray(d.page.users) ? d.page : null;
      done(page ? { ok: true, page: { ...page, at: Number.isFinite(page.at) ? page.at : Date.now() } }
        : { ok: false, reason: typeof d.reason === 'string' ? d.reason : 'error', retryAt: d.retryAt, serious: d.serious === true });
    } else if (d?.source === 'ighd-viewer' && typeof d.username === 'string') {
      viewerName = d.username.toLowerCase();
    }
  });
  window.postMessage({ source: 'ighd-viewer-request' }, location.origin);

  // ---------- UI ----------
  let toastTimer = null;
  function toast(text, duration = 3000) {
    let el = document.getElementById('ighd-toast');
    if (!el) { el = document.createElement('div'); el.id = 'ighd-toast'; document.body.appendChild(el); }
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), duration);
  }

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') el.textContent = v;
      else if (k === 'on') el.addEventListener('click', v);
      else el.setAttribute(k, v);
    }
    el.append(...kids.filter(Boolean));
    return el;
  }

  const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const when = (ts) => new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  function ago(ts) {
    const m = Math.max(0, Math.round((Date.now() - ts) / MIN));
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  }

  const route = () => location.pathname.split('/').filter(Boolean);
  const onOwnProfile = () => !!viewerName && (route()[0] || '').toLowerCase() === viewerName && route().length === 1;
  const onOwnStory = () => { const r = route(); return r[0] === 'stories' && !!viewerName && (r[1] || '').toLowerCase() === viewerName; };
  // Instagram shows /stories/<you>/ (no id) for your own stories; then the list loaded last is the one on screen.
  function ownStoryPk() {
    if (!onOwnStory()) return null;
    const id = route()[2];
    return /^\d{5,32}$/.test(id || '') ? id : lastSitePk;
  }

  const btn = h('button', { id: 'ighd-sv-btn', type: 'button', text: 'Story views' });
  btn.addEventListener('click', () => {
    if (panel.isConnected) return panel.remove();
    document.getElementById('ighd-nf')?.remove();
    ui.view = 'list';
    ui.clearArmed = false;
    ui.removeArmed = null;
    document.body.appendChild(panel);
    render();
  });
  const panel = h('div', { id: 'ighd-sv', role: 'dialog', 'aria-label': 'Story views' });
  const body = h('div', { class: 'ighd-nf-body' });
  let renderedView = null;

  function render() {
    const watching = watched();
    btn.textContent = watching.length ? `Watching ${watching.length === 1 ? 'story' : `${watching.length} stories`}` : 'Story views';
    btn.dataset.watching = String(!!watching.length);
    if (!panel.isConnected) return;
    const key = `${ui.view}:${ui.story}:${ui.help}`;
    const scrollTop = key === renderedView ? body.scrollTop : 0;
    renderedView = key;
    const stories = ownStories();
    const parts = [], actions = [];
    const story = ui.story && state.stories[ui.story]?.owner === me() ? state.stories[ui.story] : null;
    let title = 'Story views', back = null;
    if (ui.view === 'story' && story) {
      title = storyTitle(story);
      back = () => { ui.view = 'list'; render(); };
      renderStory(story, parts, actions);
    } else if (ui.view === 'all') {
      title = 'All stories';
      back = () => { ui.view = 'list'; render(); };
      const all = SV.allStories(state, me());
      parts.push(h('p', { class: 'ighd-sv-lead', text: all.length
        ? `${fmt(all.length)} ${all.length === 1 ? 'person' : 'people'} watched one of your stories more than once`
        : 'Nobody has watched a story more than once yet.' }),
      h('p', { class: 'ighd-nf-meta', text: `Over the ${fmt(stories.length)} ${stories.length === 1 ? 'story' : 'stories'} kept (up to 7 days).` }));
      if (all.length) {
        parts.push(h('ul', { class: 'ighd-nf-list ighd-sv-people' }, ...all.map((a) => row(a,
          `More than once on ${a.repeated} of ${a.stories} ${a.stories === 1 ? 'story' : 'stories'}`, null, `${fmt(a.views)} views`))));
      }
    } else {
      ui.view = 'list';
      const current = ownStoryPk();
      // First time, or asked for: the steps. Otherwise behind the "?" button.
      if (ui.help || (!stories.length && !watching.length)) parts.push(howTo());
      if (current && !state.stories[current]) {
        parts.push(h('div', { class: 'ighd-sv-story ighd-sv-new' }, h('strong', { text: 'This story is not counted yet' }),
          h('p', { class: 'ighd-nf-meta', text: 'Tap "Seen by" ("Visto por") at the bottom left of the story. Once the list has '
            + 'loaded, close it and press Watch here.' }),
          state.query ? h('div', { class: 'ighd-sv-row' }, h('button', { type: 'button', class: 'ighd-sv-btn-primary', text: 'Watch', on: (e) => startWatch(e, current) })) : null));
      }
      for (const s of stories) parts.push(storyCard(s));
      if (stories.length) {
        parts.push(speedPicker());
        parts.push(h('p', { class: 'ighd-sv-foot', text: 'Checks are automatic requests to Instagram, which may limit them: IG Tools then stops '
          + 'watching by itself. Saved only on this computer for 7 days.' }));
        actions.push(h('button', { type: 'button', text: 'All stories', on: () => { ui.view = 'all'; render(); } }),
          h('button', { type: 'button', text: 'Export CSV', on: () => exportCsv(stories) }),
          h('button', { type: 'button', class: `ighd-sv-quiet${ui.clearArmed ? ' ighd-nf-danger' : ''}`, text: ui.clearArmed ? 'Click again to delete all' : 'Clear data', on: clearData }));
      }
    }
    body.replaceChildren(...parts);
    panel.replaceChildren(
      h('div', { class: 'ighd-nf-head' },
        back ? h('button', { type: 'button', class: 'ighd-sv-back', 'aria-label': 'Back', text: '‹', on: back }) : null,
        h('strong', { text: title }),
        ui.view === 'list' ? h('button', { type: 'button', class: `ighd-sv-help${ui.help ? ' on' : ''}`, 'aria-label': 'How it works', title: 'How it works', text: '?',
          on: () => { ui.help = !ui.help; render(); } }) : null,
        h('button', { type: 'button', class: 'ighd-nf-close', 'aria-label': 'Close', text: '✕', on: () => panel.remove() })),
      ...[body, actions.filter(Boolean).length ? h('div', { class: 'ighd-nf-actions' }, ...actions) : null].filter(Boolean));
    body.scrollTop = scrollTop;
  }

  // The steps, in the words of the site's own buttons.
  function howTo() {
    const step = (n, strong, text) => h('li', {}, h('span', { class: 'ighd-sv-num', text: String(n) }),
      h('div', {}, h('strong', { text: strong }), h('span', { text })));
    return h('div', { class: 'ighd-sv-howto' },
      h('strong', { class: 'ighd-sv-howto-title', text: 'See who watches your story more than once' }),
      h('ol', {},
        step(1, 'Open your story and tap "Seen by"', ' ("Visto por", bottom left). IG Tools notes who watched. Close the list once it has loaded.'),
        step(2, 'Press Watch here', '. Every few minutes (Auto: every 1–2 minutes while the story is new, see "Check every") IG Tools checks that list again by itself, while an Instagram tab is open (it can be in the background) and the computer is on.'),
        step(3, 'See who came back', '. Instagram moves people who watch again to the top of the list. IG Tools notices it and shows them here, and a ×2 label in "Seen by".')),
      h('p', { class: 'ighd-nf-meta', text: 'Counts are minimums ("at least"): two views between checks look like one, and people who liked '
        + 'the story or reacted to it are always listed first, so their repeat views cannot be seen. Views while the computer was off count once and say "could be more".' }));
  }

  const SKIPPED = { network: 'no answer from Instagram', timeout: 'no answer from Instagram',
    limit: 'hourly safety limit', cooldown: 'pause after an earlier error' };
  const expired = (s) => Date.now() > s.expiresAt;
  const storyTitle = (s) => (s.takenAt ? `Story from ${when(s.takenAt)}` : 'Story');

  // A short state for the card's label, and one line with the details.
  function status(s) {
    const w = s.watch;
    if (w.on) return w.skipped ? ['Watching', 'warn'] : ['Watching', 'on'];
    if (expired(s)) return ['Expired', 'off'];
    if (w.stopped && w.stopped !== 'user') return ['Stopped', 'warn'];
    return ['Not watching', 'off'];
  }
  function watchLine(s) {
    const w = s.watch;
    const last = s.snapshotAt ? `last check ${ago(s.snapshotAt)}` : '';
    if (w.on) {
      if (checking === s.pk) return 'Checking now…';
      const skipped = w.skipped ? ` · last check skipped: ${SKIPPED[w.skipped] || 'a temporary problem'}` : '';
      return `Watching · next check ${w.nextAt ? time(w.nextAt) : 'soon'}${skipped}`;
    }
    if (w.stopped && w.stopped !== 'user' && w.stopped !== 'expired' && !expired(s)) {
      const retry = w.retryAt > Date.now() ? ` You can press Watch again after ${time(w.retryAt)}.` : '';
      return `Watching stopped${w.stoppedAt ? ` at ${time(w.stoppedAt)}` : ''}: ${REASONS[w.stopped] || 'unknown error.'}${retry}`;
    }
    if (expired(s)) return `The story expired${last ? ` · ${last}` : ''}`;
    return `Not watching${last ? ` · ${last}` : ''} · press Watch to keep counting`;
  }
  function watchButton(s) {
    if (expired(s)) return null;
    return s.watch.on ? h('button', { type: 'button', class: 'ighd-sv-btn', text: 'Stop', title: 'Stop the automatic checks', on: () => stopWatchClick(s.pk) })
      : state.query ? h('button', { type: 'button', class: 'ighd-sv-btn-primary', text: 'Watch', title: `Check the viewer list every ${range(SV.paceFor(speedOf(), s.takenAt, Date.now()))}`, on: (e) => startWatch(e, s.pk) }) : null;
  }

  // "Check every": shorter waits catch more repeat views (two views between checks count once),
  // at the cost of more requests to Instagram.
  function speedPicker() {
    const cur = speedOf();
    const list = watched();
    const now = Date.now();
    const perHour = ([lo, hi]) => Math.round(60 / ((lo + hi) / 2));
    let head;
    if (cur !== 'auto') head = `about ${perHour(SV.SPEEDS[cur])} checks an hour${list.length > 1 ? ' per story' : ''}`;
    else if (list.length) head = `now every ${range(SV.paceFor('auto', list[0].takenAt, now))}${list.length > 1 ? ' (newest story)' : ''}`;
    else head = 'faster while a story is new';
    const A = SV.AUTO;
    return h('div', { class: 'ighd-sv-speed' },
      h('div', { class: 'ighd-sv-speed-head' }, h('strong', { text: 'Check every' }), h('span', { text: head })),
      h('div', { class: 'ighd-sv-seg', role: 'group', 'aria-label': 'Check every' },
        ...Object.keys(SV.SPEEDS).map((k) => h('button', { type: 'button', class: k === cur ? 'on' : '', 'aria-pressed': String(k === cur),
          text: SPEED_LABEL[k], on: (e) => setSpeed(e, k) }))),
      h('p', { class: 'ighd-nf-meta', text: cur === 'auto'
        ? `Auto: every ${range(A.first)} in a story's first ${A.firstHours} hours, when most people watch it for the first time; `
          + `then ${range(A.middle)}, ${range(A.late)} after ${A.middleHours} hours, and ${range(A.night)} from ${A.nightFrom} to ${A.nightTo} a.m.`
        : 'Shorter waits catch more repeat views (two views between checks count as one) but send more requests to Instagram.' }));
  }

  function stats(s, repeats) {
    const left = s.expiresAt - Date.now();
    const stat = (value, label) => h('div', { class: 'ighd-sv-stat' }, h('b', { text: value }), h('span', { text: label }));
    return h('div', { class: 'ighd-sv-stats' },
      stat(fmt(s.total ?? s.snapshot.length), 'viewers'),
      stat(fmt(repeats.length), 'watched again'),
      stat(left > 0 ? `${Math.max(1, Math.round(left / 3600000))} h` : '—', left > 0 ? 'left' : 'expired'));
  }

  function storyCard(s) {
    const repeats = SV.repeatViewers(s);
    const [label, tone] = status(s);
    const open = () => { ui.view = 'story'; ui.story = s.pk; render(); };
    const faces = repeats.slice(0, 5);
    return h('div', { class: 'ighd-sv-story' },
      h('div', { class: 'ighd-sv-top' }, h('strong', { text: storyTitle(s) }), h('span', { class: `ighd-sv-pill ${tone}`, text: label })),
      stats(s, repeats),
      faces.length ? h('button', { type: 'button', class: 'ighd-sv-faces', title: 'See who', on: open },
        ...faces.map((v) => h('span', { class: 'ighd-sv-face' }, avatar(pics.get(v.pk) || v.pic), h('i', { text: `×${v.views}` }))),
        h('span', { class: 'ighd-sv-more', text: repeats.length > faces.length ? `+${repeats.length - faces.length} more` : 'See who' })) : null,
      h('p', { class: `ighd-sv-line ${tone}`, text: watchLine(s) }),
      h('div', { class: 'ighd-sv-row' },
        watchButton(s),
        h('button', { type: 'button', class: 'ighd-sv-btn', text: 'Details', on: open }),
        removeButton(s)));
  }

  // Removes one story from the panel: stops watching it and deletes its readings and counts.
  // Opening "Seen by" on it again starts it over from a new first reading.
  function removeButton(s) {
    const armed = ui.removeArmed === s.pk;
    return h('button', { type: 'button', class: `ighd-sv-remove${armed ? ' armed' : ''}`,
      text: armed ? 'Click again to remove' : 'Remove', title: "Stop watching and delete this story's data", on: () => removeStory(s.pk) });
  }
  function removeStory(pk) {
    if (ui.removeArmed !== pk) {
      ui.removeArmed = pk;
      render();
      setTimeout(() => { if (ui.removeArmed === pk) { ui.removeArmed = null; render(); } }, 5000);
      return;
    }
    ui.removeArmed = null;
    if (ui.story === pk) { ui.view = 'list'; ui.story = null; }
    siteSessions.delete(pk);
    mutate((s) => { if (s.stories[pk]?.owner === me()) delete s.stories[pk]; }).then(() => toast('Story removed'));
  }

  function avatar(src) {
    if (!src) return h('span', { class: 'ighd-nf-nopic' });
    const img = h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    // Instagram's photo addresses expire after some days: show the empty circle instead.
    img.addEventListener('error', () => img.replaceWith(h('span', { class: 'ighd-nf-nopic' })));
    return img;
  }

  function row(u, line, extra, count) {
    return h('li', {}, avatar(pics.get(u.pk) || u.pic),
      h('a', { href: `/${u.username}/`, target: '_blank', rel: 'noopener' }, h('strong', { text: `@${u.username}` }),
        h('span', { text: line }), extra ? h('span', { class: 'ighd-sv-gap', text: extra }) : null),
      count ? h('span', { class: 'ighd-sv-count', text: count }) : null);
  }

  function renderStory(s, parts, actions) {
    const repeats = SV.repeatViewers(s);
    const [, tone] = status(s);
    parts.push(stats(s, repeats), h('p', { class: `ighd-sv-line ${tone}`, text: watchLine(s) }));
    parts.push(h('p', { class: 'ighd-sv-lead', text: repeats.length === 1 ? '1 person watched this story more than once'
      : repeats.length ? `${fmt(repeats.length)} people watched this story more than once` : 'Nobody has watched it again yet' }));
    parts.push(repeats.length ? h('ul', { class: 'ighd-nf-list ighd-sv-people' }, ...repeats.map((v) => row(v, `At least ${v.views} views`,
      v.gap ? 'Could be more: seen again while there were no checks' : null, `×${v.views}`)))
      : h('p', { class: 'ighd-nf-meta', text: s.watch.on ? 'They appear here after the next check.' : 'Press Watch so IG Tools keeps checking the list.' }));
    const notes = [
      'Several views between two checks look like one.',
      'Someone already at the top who watches again does not move, so it shows only once someone else watches in between.'
    ];
    if (s.likers) notes.push(`${fmt(s.likers)} ${s.likers === 1 ? 'person' : 'people'} liked or reacted to this story (emoji or reply). Instagram always lists them first, so their repeat views cannot be counted.`);
    if (s.gaps.length) {
      notes.push('Times without readings (computer off, Brave closed or not watching): '
        + s.gaps.slice(-4).map((g) => `${when(g.from)} – ${time(g.to)}`).join(', ')
        + '. Someone who watched again during those times counts only once, so they may have watched more often.');
    }
    parts.push(h('details', { class: 'ighd-sv-why', ...(s.gaps.length ? { open: '' } : {}) }, h('summary', { text: 'Why "at least"?' }),
      h('ul', {}, ...notes.map((n) => h('li', { text: n })))),
      h('p', { class: 'ighd-nf-meta', text: `${fmt(s.checks)} ${s.checks === 1 ? 'reading' : 'readings'} since ${s.firstAt ? when(s.firstAt) : '—'}` }));
    actions.push(watchButton(s), h('button', { type: 'button', text: 'Export CSV', on: () => exportCsv([s]) }), removeButton(s));
  }

  function clearData() {
    if (!ui.clearArmed) { ui.clearArmed = true; render(); setTimeout(() => { ui.clearArmed = false; render(); }, 5000); return; }
    ui.clearArmed = false;
    mutate((s) => { for (const pk of Object.keys(s.stories)) if (s.stories[pk].owner === me()) delete s.stories[pk]; })
      .then(() => toast('Story views data cleared'));
  }

  function csv(stories) {
    const cell = (v) => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return `"${t.replace(/"/g, '""')}"`;
    };
    const iso = (ts) => (Number.isFinite(ts) ? new Date(ts).toISOString() : '');
    const rows = [['story_pk', 'story_posted', 'username', 'full_name', 'at_least_views', 'views_after_gaps', 'first_seen', 'last_repeat_seen']];
    for (const s of stories) {
      for (const [, v] of Object.entries(s.viewers).sort((a, b) => b[1].views - a[1].views)) {
        rows.push([s.pk, iso(s.takenAt), v.u, v.f, v.views, v.gap, iso(v.first), iso(v.last)]);
      }
    }
    return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
  }
  function exportCsv(stories) {
    if (!stories.length) return toast('No story data yet');
    const url = `data:text/csv;charset=utf-8,${encodeURIComponent(csv(stories))}`;
    try {
      chrome.runtime.sendMessage({ type: 'download', url, filename: `${viewerName || 'instagram'}_story_views_${new Date().toISOString().slice(0, 10)}.csv` },
        (r) => toast(r?.ok ? 'CSV saved to your downloads' : 'Could not save the CSV'));
    } catch (_) { toast('Could not save the CSV'); }
  }

  // "×3" next to repeat viewers inside the "Seen by" list of the story on screen.
  function updateBadges() {
    const pk = ownStoryPk(), story = pk && state.stories[pk];
    const counts = new Map(story ? SV.repeatViewers(story).map((v) => [v.username, v]) : []);
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      if (dialog === panel) continue;
      for (const old of dialog.querySelectorAll('.ighd-sv-badge')) {
        if (!counts.has(old.dataset.user)) old.remove();
      }
      if (!counts.size) continue;
      for (const a of dialog.querySelectorAll('a[href]')) {
        const name = /^\/([A-Za-z0-9._]{1,30})\/?$/.exec(a.getAttribute('href') || '')?.[1]?.toLowerCase();
        const v = name && counts.get(name);
        if (!v) continue;
        const label = [a, ...a.querySelectorAll('span, div')].reverse().find((el) => el.textContent.trim().toLowerCase() === name);
        if (!label) continue;
        let badge = label.nextElementSibling?.classList?.contains('ighd-sv-badge') ? label.nextElementSibling : null;
        if (!badge) { badge = h('span', { class: 'ighd-sv-badge' }); label.after(badge); }
        const text = `×${v.views}`, title = `At least ${v.views} views (IG Tools)${v.gap ? ', could be more' : ''}`;
        if (badge.textContent !== text) badge.textContent = text;
        if (badge.title !== title) badge.title = title;
        badge.dataset.user = name;
      }
    }
  }

  function sync() {
    const show = onOwnProfile() || onOwnStory() || watched().length > 0 || panel.isConnected;
    if (show && !btn.isConnected) document.body.appendChild(btn);
    else if (!show) { btn.remove(); panel.remove(); }
    btn.dataset.story = String(onOwnStory());
    if (panel.isConnected && document.getElementById('ighd-nf')) panel.remove();
    if (!document.hidden) updateBadges();
  }
  setInterval(sync, 1000);
  setInterval(() => { if (panel.isConnected && !document.hidden) render(); }, 30000);

  load();
  sync();
  if (globalThis.__igtStoryViewsTest === true) globalThis.__igtStoryViewsTest = { get state() { return state; }, onSitePage, runCheck, tick, startWatch, setSpeed, render, sync, updateBadges, panel, btn, ui };
})();
