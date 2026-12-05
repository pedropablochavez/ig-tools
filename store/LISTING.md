# Chrome Web Store submission copy

Status: prepared for the owner's first submission; **not published or approved**.

## Listing

- Name: IG Tools (Unofficial)
- Category: Tools (choose the closest available dashboard category)
- Language: English
- Homepage: https://pedropablochavez.github.io/ig-tools/
- Privacy policy: https://pedropablochavez.github.io/ig-tools/privacy.html
- Support: https://github.com/pedropablochavez/ig-tools/issues
- Package: build with `python scripts/build_distribution.py`; upload `dist/ig-tools-v2.6.2.zip`
- Short description: use the current manifest description (119 characters, within the 132 limit).

## Detailed description

Get a little more from the posts you already browse on instagram.com.

IG Tools (Unofficial) adds practical media controls to the desktop website:

• View profile pictures in full size, then open or save the best version available.
• Download a photo or video from a post. On a carousel, save the slide you are viewing.
• Save the current story with a dedicated download button.
• Hear music attached to photo posts automatically, using the clip selected by the author.
• See song titles, artists and original audio credits when the page provides them.
• See whether a profile you visit follows you, from the profile data the page already loaded.
• On your own profile, scan which accounts you follow don't follow you back (on request, with a
  progress indicator and Cancel), and export that list as a CSV file. Select accounts to add to your
  whitelist together, or review and explicitly confirm selected unfollows.
  Keep a whitelist of accounts you follow on purpose; verified accounts are left out unless shown.
• See a direct-message conversation's theme (background and bubble colors) set in the mobile app.
• Pause or resume music, adjust volume and let playback follow the visible post.

Playback stops when the post leaves view, another post takes over or the tab is hidden. A bundled
extension audio player handles browsers that require a first click for webpage audio.

The extension reads media data the website supplies to your session. For missing song or full-video
details, it can request the same individual post information the website uses. When you start a
non-followers scan on your own profile, it reads your own Followers and Following list endpoints,
requesting 50 accounts per page rather than the website's observed 12. It makes one request at a time
with 1.3–2.3 second pauses and an extra 5–15 second break every 15 requests, and stops at the first rate limit,
block or error without retrying. Instagram may limit accounts for automated activity; use it rarely. It does not unlock
private accounts, bypass access restrictions, or make unavailable media downloadable.

Story views compare readings of the viewer list of the user's own stories to show who watched more
than once (always as a minimum). Opening Seen by adds no request. Only for a story the user chooses to
Watch, the extension re-reads the top of that list every few minutes (by default every 1–2 minutes in
the story's first 4 hours, then 3–15 minutes) while an Instagram tab is open, at most 150 requests an hour, until the story expires, and stops at the first limit or error
from Instagram (a check with no answer at all is skipped; three in a row stop it).

Selected unfollows are a separate, confirmed action on completed scan results. Review the exact
accounts, then confirm to send Instagram's own unfollow mutation, one request at a time with
4–4.8 second pauses and an extra 5-minute break every 5 accounts. Cancel stops remaining actions;
an already sent request may complete. Any limit, error or unconfirmed outcome stops the batch
without retrying. Only confirmed changes are removed from the results. Session tokens stay in
memory and are used only with Instagram. Following private accounts again may require approval.

No analytics, advertising, telemetry or developer servers. Temporary media caches are bounded.
Only the music volume preference is remembered locally. Media and music still use your connection;
they load directly from the original media servers. Larger story videos are downloaded without the
optional timing repair to limit in-memory processing.

Free and open source. Built for current desktop Chromium browsers, including Brave and Chrome.

This is an independent, unofficial project, not affiliated with, endorsed by, or sponsored by Instagram
or Meta Platforms, Inc. Instagram is a trademark of Meta Platforms, Inc. Use downloaded media for
personal, lawful purposes, respect copyright and privacy, and follow the site's terms.

## Single purpose

Provide media viewing, saving and playback controls, and information about the user's own follower
relationships, for the Instagram content the user can already access in their own desktop browser
session.

## Permission justifications

### Host: https://www.instagram.com/*

Run bundled content scripts on the supported website to read already-loaded media metadata, display
full-size profile pictures, audio credits, whether a visited profile follows the user and chat themes,
attach user-initiated download controls and select the visible post for playback. Missing media details
are requested from the site's same-origin single-post endpoint. The site's own conversation request is
sent with its chat theme flag enabled so the theme is included. Only when the user presses Start scan on
their own profile, the pages of the user's own Followers / Following lists are requested from the site's
same-origin list endpoints, one at a time with larger requested pages, to show which followed accounts
do not follow back; results stay in tab memory. Separately reviewed and confirmed selected results
can be unfollowed through Instagram's own GraphQL mutation. Selection alone makes no requests;
mutations run serially with pauses and stop on limits, errors or uncertain outcomes. No other website
access is requested.

### downloads

Save a media file, or the non-followers / story views list as CSV, only when the user clicks a download / export
control. Downloads go to the browser's normal download system. For small story videos, the extension may pass a locally repaired video as a data URL.

### storage

Remember, on the user's computer, the non-followers whitelist (account ids and usernames the user
chose to keep) and the "Show verified accounts" choice, so later scans do not list them again; and, for
the user's own stories, viewer ids / usernames with repeat-view counts and the last list reading, kept
7 days so counting continues after a restart. Stored in chrome.storage.local only; never sent to the developer or any server, and removed on uninstall.

### offscreen

Play a visible photo post's attached music in a bundled AUDIO_PLAYBACK document if the page rejects
audio because no initial gesture occurred. This document loads only the selected original media file.
It does not embed a website, record audio or send data to the developer. Playback has one owner and
stops when the tab leaves the post, hides, disconnects or loses its heartbeat.

## Privacy practices

- Remote code: **No**. All executed JavaScript is bundled. Fetched JSON and media are data, not code.
- Developer collection / transfer: **None**. No analytics, accounts, tracking or external backend.
- Local processing: website media / credits and diagnostic data in temporary memory; volume in local
  storage on instagram.com. Files are saved at the user's request. Non-followers scan results (the
  user's own follower relationships) stay in tab memory and leave the browser only as a CSV the user
  chooses to save. The whitelist the user builds (ids / usernames) and one filter choice are kept in
  chrome.storage.local on the device, as are the user's own stories' viewer counts (7 days).
- The owner must read and certify the dashboard's current privacy disclosures personally, keeping
  answers consistent with PRIVACY.md. No certification or developer agreement has been accepted here.

## Reviewer testing notes

1. Install the ZIP and sign in to an Instagram test account you control. No credentials are provided
   or collected by this extension. Do not send the developer a password or session token.
2. Open a profile via normal site navigation. Click HD photo and use the viewer.
3. Visit a feed or post with a photo, a carousel, a video or a story. Click the added download control.
4. Find a photo post whose author attached music. When it becomes dominant and eligible in the
   viewport, its clip plays without clicking the page; the ♪ control pauses / resumes it. Scroll to
   the next post and hide the tab to check playback stops or changes. Data availability depends on
   the content the site sends to that account.
5. On the test account's own profile, click Scan non-followers, read the notice and press Start scan.
   Progress shows "Followers n / total" and "Following n / total"; Cancel stops it. The result lists
   followed accounts that do not follow back, and Export CSV saves them. It does not appear on other
   profiles and never starts without Start scan.
6. Confirm the extension shows song / original audio credits when available and does not request
   access to unrelated domains. No remote executable code, browsing-history permission or analytics.

Store images use sample artwork and clearly label illustrative demos. Extension controls in the demo
screenshots are rendered from the bundled content script; sample accounts and media are fictional.
