# Stream Progress Tracker (Chrome / Edge Extension)

A lightweight Manifest V3 browser extension built to track TV series, anime, and movie playback on free streaming sites, with **live Google Sheets syncing**, automatic **anti-reels noise filtering**, 1-click video resume, and Obsidian vault export.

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
- 🌐 **SPA & `?s=&e=` URL Support:** Added `?s=&e=` query parameter parsing (e.g. ShuttleTV), guarded against `"Loading..."` / site-only placeholder titles during SPA hydration, kept the MV3 service worker alive through saves/syncs, added live popup refresh, and re-checked resume pills on SPA route changes.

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
| **Shogun** | S01 | E05 | 24:15 | 58:20 | 41% | 🟡 Watching | Toranaga in village | 2026-11-04 22:15 | [▶ Resume](...) |

- **Smart Upsert:** Updating an episode updates the existing row instead of making duplicate rows.
- **Completion Detection:** When progress reaches 90%+, the status changes to **🟢 Completed**.

### Anti-Reels & Noise Filtering
- Ignores Facebook, Instagram, TikTok, Threads, Twitter/X, and YouTube Shorts.
- Ignores any video under 7 minutes (adjustable in ⚙️ Settings).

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
