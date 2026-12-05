# Story repeat views: design (2026-11-29)

Status: **implemented in v2.7.0 and verified in the owner's logged-in Brave on 2026-11-30.** The
owner approved the design and watch mode. Their correction during the test: the list is not purely
by recency. **Viewers who liked the story come first**, and the rest are ordered by most recent view
(someone who watches again goes first below the likes). The counting compares only that second part.

## Request

The owner noticed that on their own story's viewer list, a person who watches the story again
moves back up the list. They want the extension to keep a running count so they can see who
watched a story more than once, and how many times.

## What Instagram gives us (and doesn't)

- The viewer list shows each account **once**. As far as we know Instagram exposes no view count
  per viewer; its only visible signal is the ordering the owner described (most recent first).
- So the extension cannot read "Ana: 3 views". It can only **compare two snapshots** of the list and
  infer that someone moved up, meaning they watched again in between.
- To be confirmed by the probe (each item changes the design):
  1. **Which request loads the list** on instagram.com (likely
     `GET /api/v1/media/<story pk>/list_reel_media_viewer/` or a GraphQL query) and its page size /
     cursor.
  2. **Per-viewer timestamp.** If the response has a last-seen time per viewer, use it instead of
     ordering: a changed time is an exact re-view and the snapshot comparison below becomes simpler
     and more reliable.
  3. **Is the order really by recency for the owner's story sizes?** It is widely reported (not
     officially documented) that small lists are recency-ordered and larger ones (~50+ viewers) get a
     ranking. With ~880 followers the owner's stories may be above that. If the order is ranked,
     inferring re-views from position would produce false "repeat viewers", and the feature must
     either be limited to recency-ordered lists or not shipped.

## Approach: passive snapshots (recommended)

Fits the "passive first" rule: no new requests. `intercept.js` reads the viewer-list responses the
site already loads when the owner opens "Seen by" on one of their own stories.

### Snapshot

Per story pk (only stories whose owner pk = `ds_user_id`):
`{ at: time, total: viewer count, viewers: [pk, pk, …] }` in the order received, built from the
pages the owner actually scrolled. A partial list is fine; missing accounts mean "not seen this
time", never "removed".

### Detecting a re-view between two snapshots (prev → cur)

In a recency-ordered list, everyone who watched since `prev` sits at the top of `cur`, and everyone
else keeps their old relative order below them. An account already in `prev` is a **confirmed
re-view** if, in `cur`, it appears above:

- an account that is new in `cur` (that person first watched after `prev`, so this one watched even
  later), or
- an account that was above it in `prev` (it overtook someone, which only a new view can do).

Each confirmed re-view adds 1 to that viewer's count for that story. Count = 1 (first seen) +
detected re-views.

Worked example: `prev = [A, B, C]`, `cur = [C, N, A, B]` → N is new; C is above N and above A / B
which were above it → C re-viewed. A and B kept their order → no change. C now shows "2+ views".

### Honest limits (shown in the UI)

- **Lower bound only.** Watching three times between two openings of the list counts as one
  re-view. The UI says "at least 2 views", never an exact number.
- **Top-of-list blind spot.** If the person already at the top re-watches, nothing changes, so it
  can't be detected.
- Counts only exist from the first time the owner opened the list with the extension installed.
- Only works while the owner opens the list now and then; more openings = more accurate counts.
- Viewer lists stay available for 48 hours (24 h live + archive), so tracking ends with them.

## Watch mode: automatic checks (owner asked 2026-11-29, needs approval)

Owner data point: a story seen by ~400 people, and a friend who had watched hours earlier moved
up in the list. This fits recency ordering at that size, but does not rule out ranking, since
interactions can also move people. The probe must still confirm it.

The owner asked whether the extension can keep watching, so they don't have to keep opening the list.
Yes, but only by making requests the site would not make on its own:

- **Where it runs:** in an open instagram.com tab (`intercept.js`, site headers from
  `apiRequestHeaders()`, shared `serial` queue). The tab can sit in the background. Brave must be
  open, the computer awake, and the tab not discarded by memory saving. Views made while the computer
  is off are only seen at the next check, merged into one. A background service worker fetching on
  its own (no tab) is possible with `chrome.alarms`, but it looks less like the website. Not proposed.
- **Cheap checks:** re-viewers move to the top, so a check only needs the first page of the list.
  It reads more pages only until it reaches viewers in the same order as the last snapshot, usually
  1 request per check (page size to be confirmed by the probe). It never re-reads all 400.
- **Timing:** every 10–15 minutes with random jitter, only while the story is live (24 h).
  About 100–150 requests per story per day. (Since 2026-12-03 the owner chooses the pace in the
  panel: Auto by default, or a fixed 2–4, 5–8 or 10–15 minutes; see "Check every" below.) Owner turns it on per story with a trusted click and
  can stop it at any time. It ends by itself when the story expires.
- **Safety:** same rules as the scan: stop with no retry on 429 / block / checkpoint / error,
  shared `retryAfterUntil` cooldown, one request at a time, a "Watching" indicator that is always
  visible. Lower risk than the scan (smaller, slower), but it is a regular automatic pattern and
  no risk level can be guaranteed.
- **Accuracy:** resolution equals the interval (two re-views within 10 min count once), the
  top-of-list blind spot remains, and counts are still "at least n".

Passive snapshots stay the default; watch mode only adds snapshots.

## UI

- **Inside the "Seen by" list**: a small "×2+" / "×3+" label next to viewers with a detected
  re-view (reused element, text only, same placement approach as the follows-you badge).
- **Floating "Repeat viewers" panel** (same style as the non-followers panel), per story:
  thumbnail / time posted, "Last checked: 10 min ago (4 checks)", list of accounts with 2+ views
  sorted by count (avatar, @username link, "at least n views"). An "All stories" view adds up
  re-views per account over the stories still stored. CSV export reusing the existing
  formula-neutralized `download()` helper.
- The panel states the lower-bound and blind-spot limits in one line.

## Storage, privacy and limits

- `chrome.storage.local` (`storyViews`), not instagram.com localStorage, so the site can't read it.
  This is new persistent storage of **other people's account ids / usernames** (the owner's own
  story viewers, which Instagram already shows the owner). Never uploaded, no third parties.
- Keep only stories of the logged-in account; delete a story's data 7 days after it was posted;
  cap 50 stories × 2,000 viewers; a "Clear story data" button.
- No new permissions (`storage` already exists). Update README / PRIVACY / store listing.

## Implementation sketch

- `intercept.js`: recognise the viewer-list response (by URL + shape found in the probe), check the
  story belongs to `ds_user_id`, publish `ighd-story-viewers { storyPk, total, page: [{pk, username,
  pic}], cursor, at }`. No requests.
- `content.js`: merge pages into the current snapshot, compare with the stored previous snapshot
  when the list is closed / reopened, update counts, render badges and the panel.
- Tests (`tests/story-views.test.js`): new viewers only, overtake, above-new-viewer, top-of-list
  blind spot, partial pages, missing accounts, other people's stories ignored, retention / caps,
  storage reload, CSV.

## Observed in the owner's Brave (2026-11-30, field names only)

- The site loads the list with **XHR `POST /api/v1/media/<pk>/list_reel_media_viewer/`**, no query
  string; form body `include_blacklist_sample=true`, `max_id` (numeric offset, e.g. `20`, `70`) on
  later pages, `jazoest`, `fb_dtsg`. Pages hold 20, then 50 accounts; the site loads them by itself.
- Response: `users`, `viewers` (same order: `{user, has_liked, reply_text, is_spam_viewer}`, plus
  `emoji_reaction` / `emoji_reactions` for someone who reacted with an emoji, **no
  per-view time**), `next_max_id`, `user_count`, `total_viewer_count`, `reactions`, `status`, and on
  the first page `updated_media` (`taken_at` seconds, `user` / `owner` = the viewer's pk, `expiring_at`).
- The web keeps the list in memory: reopening Seen by does not reload it; only a page reload does.
- **Instagram bug:** with 120 viewers the site kept requesting empty pages (`0` users, cursor still
  set) about 3 per second while Seen by stayed open (462 requests before closing it). IG Tools does
  not alter those requests; its own checks stop at the first empty page. Advise closing Seen by.
- Test: the secondary account watched the public story again; a site reading gave ×2. A partial
  reading (only the first page) then hid a later repeat view; with the "not in the last top part"
  rule and likers excluded, the 01:24 automatic check counted it ("At least 3 views") and found
  another repeat viewer, without opening Seen by. 13 likers shown, matching the hearts.

## As implemented (v2.7.0)

- `intercept.js` recognizes the site's viewer-list request by path (fetch or XHR), reading the
  cursor from the form body or query. It reads `users` with `has_liked` from `viewers`, totals,
  `next_max_id`, `updated_media.taken_at` / owner, and ignores another owner's story. Watch checks
  send the same POST: the stored parameters (`include_blacklist_sample`; never cursor or tokens),
  `max_id`, and `fb_dtsg` / `jazoest` taken from the site's own last request or the page (memory
  only; `session-unavailable` stops watching if missing). Shared `serial` / `retryAfterUntil`; 1.5–3
  s between pages, a first page per story at most every 50 seconds, at most 150 own viewer-list
  requests per hour (40 and 4 minutes before 2026-12-03), no retry: a 429, a block, an unexpected answer, or a pause caused by a 429 /
  block of any IG Tools request (`serious` cooldown) stops watching. Since 2026-12-02 a check that
  gets no answer (network / timeout) or falls in a short pause after an ordinary error is skipped:
  the next check comes at the usual interval (after the pause ends), never sooner, and three skipped
  checks in a row stop watching. IG Tools' own hourly limit only postpones the check until a request
  fits again (`retryAt`), without counting as skipped. A transient network
  problem used to end watching for the rest of the story.
- **Counting rules since 2026-12-04 (`RULES = 2`):** an account counts again only when it now sits
  above an account that was above it in the snapshot. The owner found 11 of 14 early viewers marked
  ×2 at once on a story three minutes old; a recording of real readings showed new viewers listed
  below accounts already in the list. Instagram apparently adds some views late, placed by when they
  were watched (its apps report the time of each seen story). Then "above a new viewer" and "above
  one that watched since" (the 2026-12-02 rules below) are not proof. The simulator models late views
  (`late`, `lateMin`): the old rules counted 2.7× the real repeat views; the overtake rule never
  over-counts and misses about 1% (a late view just below the part a check reads). Counts made with
  the old rules are kept (`rules` 1 → 2 at the next reading); a reset on 2026-12-04 lost the owner's
  counts of two watched stories and was reverted the same night. The paragraph
  below describes the superseded rules.
- Counting (`story-views-core.js`, `detectRepeats`): likers are recorded but kept out of the
  compared order. So are viewers who reacted with an emoji: observed 2026-12-03 (Auto, checks every
  1–2 min), one reactor sat right after the likers, above viewers who watched for the first time
  after her, at every check, and was counted ×31. Replies (`reply_text`) are treated the same way to
  be safe (not observed). Stories read before the fix (`rx` missing) reset a reactor's count to one
  the first time the reaction is seen; other counts stay. The first `fresh` accounts of the snapshot are the top read last time; the rest
  keep an older order and were below them then. An account counts again if it now sits above
  someone who was above it before (also in the older order: a view never counted). "Watched since
  the last reading" is certain for an account above a top account that was above it then (or that
  it was not among), a new viewer after a complete reading, **and every account above one of
  those** (it watched even later). 2026-12-02 fix: v2.7.0 missed that last rule, e.g. pepis staying
  first after someone below overtook others. Former likers back in the order prove nothing.
- Readings: the whole list (≤ 20 pages, ~970 viewers) until one reading covered it (`deep`), and
  again after a gap; otherwise the top (≤ 6 pages). A check stops reading only when the page ends in
  five snapshot accounts in their earlier order with nobody unread between them (one missing account
  tolerated, e.g. deactivated) and the viewer-count growth is accounted for; five re-viewers in
  their old order cannot pass this by chance. v2.7.0 read 10 pages on every check of a story above
  ~470 viewers (never "complete"), which would have hit the hourly limit.
- `tests/story-views-sim.js` simulates the list (likes, fans who rewatch, 1,200 viewers, 3-hour
  gaps) with the real page sizes and rules, and checks every repeat view provable from the two
  complete lists is counted and none too many: 0 missed of 75,491 over 420 runs; v2.7.0 missed up
  to 1.2% in the "few fans" case. Average 1.7–3.4 requests per check.
- Owner follow-up: when the computer is off, keep a log so that after coming back the extension
  can still say someone watched at least once more, while making clear it could be more. The last
  reading and counts persist in `chrome.storage.local` (`storyViews`). A reading more than 35
  minutes after the previous one is a gap: recorded with its times, and repeat views found across it
  are counted (`gap`) and labeled "could be more".
- Watching resumes by itself on the next Instagram page load (20–60 s later) until the story
  expires; one tab holds a 90-second lease in storage so two tabs never check at once. After an
  extension reload the old tab's lease expires first (up to 90 s).
- Two readings started from the same snapshot count a change once (`base` revision per viewer).
- UI: "Story views" / "Watching n stories" button (own profile, own story pages incl. the id-less
  `/stories/<you>/`, or while watching); panel with story cards, details (likers note, gaps), All
  stories, CSV, two-step Clear data; "×n" labels next to repeat viewers in Seen by (seen by the owner).
- Owner requests (2026-12-02): a two-click **Remove** per story (stops watching, deletes its data; a
  check already waiting for Instagram's answer does not bring it back), and profile photos in the
  panel. Photos were tab memory only, so they were missing after a reload or when another tab ran
  the check; repeat viewers' photo address (`p`, Instagram image servers only) is now saved and
  refreshed at each reading, with the empty circle when an address has expired.
- Owner request (2026-12-03): friendlier panel and clearer instructions. Story cards show a status
  label, three numbers (viewers, watched again, hours left), the faces of repeat viewers with ×n and
  one status line; three numbered steps (in the site's words, "Seen by" / "Visto por") show by
  themselves until there is a story, then behind a "?" button; the limits moved into a folded
  "Why "at least"?" in the details. Neutral colors (no Instagram blue).
- Limits: likers' repeat views cannot be counted; the most recent non-liker watching again is
  invisible until someone else watches in between; several views between readings count once.
- Tests: `tests/story-views.test.js` (17, including the simulation and "Check every").
- Verified live on 2026-12-02 in the owner's Brave (public story, 389 viewers, 9 likers), watch
  checks only, without opening Seen by between them: greenidea.cl watched again → 11:21 check
  "At least 2 views"; then pepis and greenidea watched again in that order (greenidea stayed first
  without overtaking anyone) → 11:45 check pepis "At least 2", greenidea "At least 3": the case
  v2.7.0 missed. Checks ran every 10–15 minutes with 1–2 requests each; the self-reload with
  `dev-reload.token` worked.

## Check every (2026-12-03)

The owner asked for more frequent checks, to catch views between two checks, and pointed at the
InstagramUnfollowers reference. That tool's pacing (1.3–2.3 s between requests, 5–15 s every 15)
is for a short burst; watching is a steady background rhythm over up to a day, so the same rules as
before apply (random waits, one request at a time, shared cooldown, stop on 429 / block / unexpected
answer, no retry), with a choice of pace stored as `storyViews.speed`:

| Choice | Wait between checks | Checks / hour per story | Requests / hour per story (sim.) |
| --- | --- | --- | --- |
| `auto` (default) | 1–2 min in the first 4 h, then 3–5, 5–8 after 8 h, 10–15 at 1–8 a.m. | ~40 at first | ~69 at first |
| `fast` | 2–4 min | ~20 | ~37 |
| `normal` | 5–8 min | ~9 | ~18 |
| `careful` | 10–15 min | ~5 | ~10 |

Changing it moves already planned checks to the new pace. `SV_HOURLY_LIMIT` is 150 for all stories
(two new stories at 1–2 minutes fit; more wait until the hour allows them), the first page per
story at most every 50 s.

Auto (same day): the owner noticed a blind spot after a real story. Someone who watches for the
first time between checks N and N+1 is a new viewer at N+1, so every extra view before N+1 merges
into that one; only views after N+1 can be proven (at N+2). Most new viewers arrive in a story's
first hours, so Auto checks most often then. The owner asked for the first 4 hours (instead of
the proposed 2) and slower afterwards. Night (1–8 a.m. on the computer's clock) never slows a
story's first 4 hours. `paceFor(speed, takenAt, now, hour)` is pure and tested.

What it gains, in `tests/story-views-sim.js` with views arriving at the same rate over 8 hours (40
seeds): random repeat viewers, 89% of repeat views counted at every pace (the misses are likers and
people already at the top); a few accounts making most repeat views ("fans"), 43% at 2–4 minutes,
41% at 5–8, 39% at 10–15. More frequent checks help most when the same person watches several
times in a row with other viewers in between; a person at the top who watches again with nobody
else in between stays invisible at any pace. The simulator misses nothing provable at both 2–4 and
10–15 minute paces (with and without gaps), and at 1–2 minutes. Going from 2–4 to 1–2 minutes all day: 45% vs 43% in
the "fans" case, for about twice the requests; Auto spends that only in the first hours.

## Next step

Not measured: a whole day of watching (pacing against the hourly cap, a real shutdown gap). Whether
the empty-page loop also happens with IG Tools disabled was not tested.
