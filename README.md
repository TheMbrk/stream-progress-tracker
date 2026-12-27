# Stream Progress Tracker (Chrome / Edge Extension)

A lightweight Manifest V3 browser extension built to track TV series, anime, and movie playback on free streaming sites, with **live Google Sheets syncing**, automatic **anti-reels noise filtering**, 1-click video resume, and Obsidian vault export.

---

## What's New in v1.4.1 (Data-Safety Fixes)

> [!IMPORTANT]
> **The Apps Script changed again.** Paste and redeploy it as described under v1.4.0 below, and reload the extension. **⚙️ Settings > Connect** then shows **Apps Script v1.4.1**.

- 🕒 **Newer progress wins:** an update that arrives late (another PC, a retry) no longer overwrites a row with later progress.
- 🧷 **Nothing is deleted before its replacement is saved:** moving a show between **Watching** and **Movies** writes the new row first. A movie and a series that share a name keep separate cards and rows: the second one is listed as `Name Movie` or `Name TV Series`.
- 🔤 **Titles stay text:** a title like `3%` or one that starts with `=` no longer turns into a number or a formula, so it keeps one row.
- 🔒 **Saved before the next sync starts:** the script commits its changes before it releases the lock, and a save that fails is reported as a failed sync.
- 🏷️ **Better show names:** section headings like `Cast` are never the title, an episode's name in the heading loses to the show named in the URL, and site IDs and glued labels (`NameS1 Episode`) are removed. Cards and rows already saved under such a name stay as they are: rename or delete those yourself.
- 🧪 The tests now cover the Apps Script too, against an in-memory Sheet.

---

## What's New in v1.4.0 (Reliable Tracking, Safer Sync, Faster Popup)

> [!IMPORTANT]
> **The Apps Script changed.** Paste the new `google-apps-script.js` into **Extensions > Apps Script**, Save, then **Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy**. Saving alone does not update the live web app. The URL stays the same. Until you redeploy, the extension still works (it falls back to one request per show), and **⚙️ Settings > Connect** warns that the script is out of date.

**Tracking**
- 📺 **One row per show:** "Show - Episode Title" (e.g. `Vexel - Lost Harbor`, `Silver Thistle - The First Spark`) folds into the show when the URL slug, TMDB-style ID or an already-tracked show proves the first part is the show. Real hyphenated titles (`Beetle-Man`, `The 12 Year-Old Captain`) and movie subtitles are kept.
- ✅ **Series stay in Watching:** at 90% a movie is completed, but a series only marks the episode **Ep Done**; **+1 Ep** moves to the next episode at 00:00, and **✓ Done** completes the series. The Sheet's Status column is respected on pull.
- 🔗 **Hash-routed sites:** `site/#watch/tv/{id}?s=1&e=6` style URLs are read for season, episode, movie/series and resume matching.
- ⏩ **Resume Jump that lands:** if the player isn't ready, the jump is queued (60 s) and applied as soon as the video loads or you press Play. The pill says **Jumped to 28:43** or **Queued — click Play to jump to 28:43**. Fixed the v1.3.2 bug that kept the Resume pill from appearing on many pages.
- 🪶 **Lighter on long pages:** no full-page DOM sweep on every page change; new videos are picked up from the change itself, and sweeps pause while a video plays.
- 🎥 **YouTube/Twitch are opt-in:** a long video with "Episode 12" in its title is no longer auto-tracked unless you use **🎯 Track Tab** or turn on **Auto-track YouTube/Twitch** in Settings (off by default).
- 🚫 **Ignored Sites:** a list in Settings, plus 1-click **Ignore site** for the current tab.

**Sync**
- 🔒 **One writer at a time:** the Apps Script uses a script lock, so two PCs syncing together can't create duplicate rows. A busy Sheet answers with a clear error and the show shows **⚠ Sync failed** until a retry succeeds; a failed sync never shows as synced.
- 📦 **Batch sync:** **🔄 Sync Sheets** sends changed shows in one request.
- ⏱ **Automatic retry:** while a show is pending or failed (or a deletion hasn't reached the Sheet), the extension retries every 5 minutes, then stops.
- 🧪 **Connection test writes nothing:** **Connect** pings the script instead of inserting a "Connection Test" row, and shows the script version.
- 🧹 **Cleaner Sheet:** the old movie migration ran on every request; it now runs once. Clearing a Scene Anchor clears it in the Sheet too. Resume links are limited to `http(s)` and can't break the `HYPERLINK` formula.

**Popup**
- 🟢 **Status bar** for the active tab: `🟢 Tracking: Vexel S01E03 (28:43)`, `⏸ Paused`, `🚫 Ignored site`, or `⚪ Not tracking this tab` with **Track** / **Ignore site**.
- 🔴 **Toolbar badge:** green **●** on a tab that is being tracked, red **!** while any Sheet sync has failed.
- ✏️ **Edit a card** (title, Series/Movie, season, episode, resume link): the Sheet row is renamed or moved in place, not duplicated.
- ▶ **Resume** switches to the tab if that episode is already open.
- The list keeps its scroll position while progress updates, and **🎯 Track Tab** pre-fills the season.

**Developer**
- Parsing lives in `parser.js` with tests: `node test/parser.test.js` (no dependencies).

---

## What's New in v1.3.2 (SPA Embed Movie & Series Detection)

- 🎬 **Embedded Player Movie/Series Detection:** Reads the video frame URL (`message.frameUrl`, e.g. `/embed/movie/{id}`) and top-frame player `<iframe>` (`src` & `title`) so SPA watch pages with generic `/watch/{id}` URLs are automatically detected and tracked in the **Movies** tab without polluting YouTube or other long-form sites.
- 🔁 **Reliable Resume Pill on Async SPAs:** Retries the resume check if an SPA is still showing a placeholder title while fetching metadata, and allows exact-URL movie resumes even before the player iframe finishes loading.

---

## What's New in v1.3.1 (Anti-Duplicate, Progress Repair & Remote Delete)

- 🧹 **Duplicate & Placeholder Title Prevention:** Strips `Watching ` / `Now Watching ` / `Stream ` prefixes, handles `Site | Title` pipes both ways, and rejects raw URL tab titles (`site.tld/watch/...`), `<site> Player` labels, generic taglines (`Movies & TV Shows in HD Online`), and numeric-ID URL path fallbacks (`tv`, `show`, `en`).
- 🧠 **Smarter SPA DOM Scraping:** Falls back to non-header `<h1>` headings and `og:title` meta tags when legacy streaming CSS selectors don't match modern React/Tailwind sites.
- 📊 **Auto-Repaired Progress Percent:** Recomputes stale `0%` progress bars directly from `currentTime / duration` during normalization and popup rendering.
- 🗑️ **Synced Card Deletion:** Clicking `✕` in the popup now deletes the row from Google Sheets (`action: "delete"`) and records a local tombstone so deleted entries never resurrect on the next pull.

---

## What's New in v1.3.0 (Movie Support & Split Sheet Tabs)

- 🎬 **Automatic Movie Detection:** Recognizes movie URLs (`/movie/`, `/film/`) and DOM metadata (`og:type="video.movie"`, movie breadcrumbs, `"Full Movie"` titles) so movies are tracked as **Movie** instead of defaulting to `Episode 1`.
- 📑 **Split Google Sheet Tabs:** TV series and anime stay in the **`Watching`** tab while movies automatically sync to a dedicated **`Movies`** tab (`Movie Title | Timestamp | Duration | Progress | Status | Scene Anchor | Last Watched | Resume Link`). Two-way sync pulls from both tabs.
- 🏷️ **Popup Type Filters & 1-Click Reclassify:** Filter by **All / Series / Movies**, toggle **Series / Movie** inside **🎯 Track Tab**, or click any card's badge to switch its type and move it between Sheet tabs automatically.

---

## What's New in v1.1

- 📊 **Live Google Sheets Integration:** Automatically syncs your active shows, timestamps, progress, and episode links to your own Google Sheet.
- 🛡️ **Anti-Reels & Anti-Shorts Filtering:** Automatically blocks Facebook Reels, TikTok, YouTube Shorts, and short video clips using minimum video duration thresholds (default: 7+ minutes) and domain blacklists.
- 🎯 **"Track Tab" Fallback:** On tricky or obfuscated streaming sites where episode titles aren't cleanly detectable, click **🎯 Track Tab** in the popup to set the title and episode in one click.
- 🧠 **Smarter DOM Scraping:** Detects active episode buttons, breadcrumbs, and shadow DOM video elements dynamically.

---

## What's New in v1.2.2 (Multi-Tab & SPA Reliability)

- 🔀 **Multi-Tab Tracking Fix:** Serialized `tracker_shows` storage writes with a lock so multiple open series tabs and background Google Sheets syncs never overwrite each other.
- 🎬 **Background Tab & Multi-Video Fix:** Replaced the single shared `activeVideo` pointer and 15-second polling cutoff in `content-video.js` with per-video tracking, continuous discovery, Shadow DOM traversal, and `visibilitychange` reporting — switching to a second tab now tracks immediately without needing a reload.
- 🌐 **SPA & `?s=&e=` URL Support:** Added `?s=&e=` query parameter parsing, guarded against `"Loading..."` / site-only placeholder titles during SPA hydration, kept the MV3 service worker alive through saves/syncs, added live popup refresh, and re-checked resume pills on SPA route changes.

---

## What's New in v1.2.1 (Two-Way Cloud Sync)

- 🔄 **Two-Way Cloud Sync:** The extension now pulls your tracked series, seasons, episodes, timestamps, and resume links from your Google Sheet—not just pushes.
- 💻 **Seamless Multi-PC Continuity:** Start watching on PC #1, and pick up right where you left off on PC #2. The popup loads your current series, and visiting the streaming site triggers the exact 1-click resume prompt.
- ⚡ **Instant Setup on New Devices:** Simply load the extension on any PC, paste your Webhook URL, and your entire watchlist and timestamps pull down automatically.
- 🧠 **Smart Timestamp Conflict Merging:** The newest watch time always wins; typed scene anchors are preserved across devices.

---

## What's New in v1.2

- Filter compares real hostnames (Netflix no longer caught by the `x.com` rule).
- One row per show: site names and season tokens are stripped from titles.
- Page details (show title, active episode) now reach tracking, not just the resume check.
- Track Tab carries over to the next episode where the URL identifies the show.
- Resume is offered only on the episode the saved time belongs to.
- Failed syncs show **⚠ Sync failed** instead of **✓ Synced**.
- First load cleans old non-series entries from the stored list (a copy stays in `tracker_shows_backup_v120`).
- **Apps Script changed:** after pasting a new `google-apps-script.js`, use Deploy > Manage deployments > Edit > Version: New version, which keeps the same URL.

---

## Quick Setup Guide

### 1. Set Up Your Google Sheet (Takes 1 Minute)

1. Create a new Google Sheet (e.g. named **Series Tracker**).
2. Inside your Google Sheet, open: **Extensions > Apps Script**.
3. Clear out any sample code in `Code.gs`.
4. Open [`google-apps-script.js`](./google-apps-script.js), copy the entire file contents, and paste it into `Code.gs`.
5. Click the Save icon (💾).
6. Click **Deploy > New deployment**:
   - **Type:** Web app (click the gear icon to select *Web app*).
   - **Description:** `Stream Tracker Sync`
   - **Execute as:** `Me (your email)`
   - **Who has access:** `Anyone` *(required so your local browser extension can send updates to your sheet without complicated OAuth screens)*.
7. Click **Deploy**, authorize access with your Google account, and copy the **Web app URL** (starts with `https://script.google.com/macros/s/...`).

---

### 2. Connect the Extension

1. Open your browser extensions page (`chrome://extensions/` or `edge://extensions/`).
2. If already loaded, click the **Reload icon (🔄)** on "Stream Progress Tracker".
   *(If installing fresh, toggle Developer mode, click "Load unpacked", and select this folder).*
3. Click the extension icon in your browser toolbar.
4. Click the **⚙️ Settings** icon in the top right.
5. Paste your Google Apps Script **Web app URL** and click **Connect**.
6. The status badge will turn **🟢 Sheets Connected**!

---

## How It Works in Practice

### Automated Syncing
- **While Watching:** Every time you **pause**, **finish an episode**, or **close the tab**, the extension pushes the exact timestamp and progress to your Google Sheet immediately.
- **Continuous Playback:** During uninterrupted watching, it syncs every 3 minutes so it never spams your Google Sheet.
- **Manual Sync:** You can click **🔄 Sync Sheets** anytime in the popup.

### Your Sheet Layout
The script automatically builds and maintains a clean table in your sheet:

| Show Title | Season | Episode | Timestamp | Duration | Progress | Status | Scene Anchor | Last Watched | Resume Link |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :---: | :---: |
| **Silver Thistle** | S01 | E05 | 24:15 | 58:20 | 41% | 🟡 Watching | At the old bridge | 2026-11-04 22:15 | [▶ Resume](...) |

- **Smart Upsert:** Updating an episode updates the existing row instead of making duplicate rows.
- **Completion Detection:** A movie at 90%+ becomes **🟢 Completed**. A series stays **🟡 Watching**: the episode shows **Ep Done**, **+1 Ep** moves to the next one, and **✓ Done** completes the series.

### Anti-Reels & Noise Filtering
- Ignores Facebook, Instagram, TikTok, Threads, Twitter/X, and YouTube Shorts.
- Ignores any video under 7 minutes (adjustable in ⚙️ Settings).
- YouTube and Twitch are tracked only with **🎯 Track Tab** or **Auto-track YouTube/Twitch** turned on in ⚙️ Settings.
- Sites on your **Ignored Sites** list (⚙️ Settings, or **Ignore site** in the popup's status bar) are never tracked.

### Running the Tests
```powershell
node test/parser.test.js
```

### Tricky Streaming Sites
- If a site uses custom player scripting where the title/episode isn't cleanly exposed, click **🎯 Track Tab** in the popup toolbar, verify/type the show title & episode number, and click **Save & Start Tracking Tab**.

---

## 💻 Continuing on Another PC (Multi-PC Sync Guide)

When you move to another computer and want to continue your series without losing track of your episode and timestamp:

1. **Clone or Download the Extension:**
   - Run `git clone https://github.com/TheMbrk/stream-progress-tracker.git` (or download and unzip the repository folder).
2. **Load the Extension on the Other PC:**
   - Open Chrome or Edge and go to `chrome://extensions/` (or `edge://extensions/`).
   - Enable **Developer mode** (top right toggle).
   - Click **Load unpacked** and select the `stream-progress-tracker` folder.
3. **Connect to Your Sheet:**
   - Click the Stream Tracker icon in your browser toolbar.
   - Click **⚙️ Settings** (gear icon in the top right).
   - Paste your existing Google Apps Script **Web app URL** and click **Connect** *(never commit your personal Web app URL to a public repository — keep it in your private Google Sheet or password manager)*.
   - The extension will immediately pull down all your active shows, seasons, episodes, timestamps, and resume links from your Google Sheet!
4. **1-Click Resume Anywhere:**
   - Click **▶ Resume** on any card in the popup to open the episode.
   - The on-screen **"Resume from MM:SS"** banner will pop up automatically.
   - When you finish or pause, the other PC syncs right back to the same sheet!

> [!TIP]
> **How to update Apps Script without changing your Webhook URL:**
> 1. In Google Sheets, open **Extensions > Apps Script**.
> 2. Replace the code in `Code.gs` with the updated [`google-apps-script.js`](./google-apps-script.js) and click Save (💾).
> 3. Click **Deploy > Manage deployments**.
> 4. Click the **Pencil (Edit)** icon next to your active deployment.
> 5. Change **Version** to: **New version**.
> 6. Click **Deploy**. Your URL stays 100% the same!
