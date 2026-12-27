/**
 * Stream Progress Tracker - Background Service Worker (Manifest V3)
 * Handles playback tracking, domain filtering, state persistence, and Google Sheets sync.
 */

importScripts("filters.js", "parser.js");

// Track last sync timestamps in memory to debounce periodic syncs during continuous playback
const lastSyncTimestamps = {};
const PERIODIC_SYNC_INTERVAL_MS = 180000; // 3 minutes debounce for active continuous playback

// Serialize read-modify-write access to tracker_shows so concurrent tabs and
// background Sheets syncs never overwrite each other's updates.
let showsWriteQueue = Promise.resolve();
function withShowsLock(fn) {
  const next = showsWriteQueue.then(fn, fn);
  showsWriteQueue = next.then(() => {}, () => {});
  return next;
}

async function getWebhookUrl() {
  const { sheets_webhook_url } = await chrome.storage.local.get("sheets_webhook_url");
  if (!sheets_webhook_url || !sheets_webhook_url.includes("script.google.com")) return "";
  let targetUrl = sheets_webhook_url.trim();
  if (targetUrl.includes("/macros/s/") && !targetUrl.endsWith("/exec")) {
    targetUrl = targetUrl.replace(/\/+$/, "") + "/exec";
  }
  return targetUrl;
}

// POST JSON to the Apps Script web app. text/plain avoids a CORS preflight, and
// credentials: "omit" keeps Google multi-account cookies from triggering the account chooser.
async function postToSheet(targetUrl, body) {
  const response = await fetch(targetUrl, {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  return { response, result };
}

// The Sheet confirmed this payload. "synced" only if nothing changed locally since it was built.
async function markShowSynced(showId, payload, syncedUpdatedAt, syncedAt) {
  await withShowsLock(async () => {
    const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
    const current = tracker_shows[showId];
    if (!current) return;
    current.lastSyncedAt = syncedAt;
    current.syncError = null;
    if ((current.lastUpdated || 0) <= syncedUpdatedAt) {
      current.syncStatus = "synced";
    }
    if (current.mediaType === payload.mediaType) {
      delete current.previousMediaType;
    }
    if (current.title === payload.showTitle) {
      delete current.previousTitle;
    }
    if (payload.clearAnchor && !current.sceneAnchor) {
      delete current.clearAnchorPending;
    }
    await chrome.storage.local.set({ tracker_shows });
  });
}

// A failed sync is always shown as failed, with the Sheet's reason.
async function markShowSyncFailed(showId, message) {
  await withShowsLock(async () => {
    const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
    if (!tracker_shows[showId]) return;
    tracker_shows[showId].syncStatus = "error";
    tracker_shows[showId].syncError = message;
    await chrome.storage.local.set({ tracker_shows });
  });
}

// Sync a single show's data to Google Sheets via Webhook
async function syncShowToGoogleSheets(show, force = false) {
  if (!show || !show.id) return { success: false, reason: "Invalid show data" };

  const targetUrl = await getWebhookUrl();
  if (!targetUrl) {
    return { success: false, reason: "No valid Google Sheets Webhook URL configured" };
  }

  const now = Date.now();
  const prevMemSync = lastSyncTimestamps[show.id] || 0;
  const lastSync = Math.max(prevMemSync, show.lastSyncedAt || 0);

  // If not forced (pause/unload/manual), respect 3-minute periodic sync debounce
  if (!force && now - lastSync < PERIODIC_SYNC_INTERVAL_MS) {
    return { success: false, reason: "Debounced (recently synced)" };
  }

  lastSyncTimestamps[show.id] = now;
  const syncedUpdatedAt = show.lastUpdated || now;
  const payload = buildSyncPayload(show);

  try {
    const { response, result } = await postToSheet(targetUrl, payload);
    if (!response.ok || result.status !== "success") {
      throw new Error(result.message || `Sheet refused the update (HTTP ${response.status})`);
    }
    await markShowSynced(show.id, payload, syncedUpdatedAt, now);
    return { success: true, result };
  } catch (err) {
    lastSyncTimestamps[show.id] = prevMemSync;
    await markShowSyncFailed(show.id, err.toString());
    return { success: false, error: err.toString() };
  }
}

const BATCH_SYNC_SIZE = 25; // the Apps Script accepts up to 50 per request

// Push several shows in as few requests as possible (two-way sync, retry alarm). An Apps Script
// deployment older than 1.4.0 doesn't know batchUpsert; then each show goes on its own.
async function batchSyncShowsToGoogleSheets(shows) {
  const targetUrl = await getWebhookUrl();
  if (!targetUrl || !shows.length) return { pushed: 0, failed: 0 };

  let pushed = 0;
  let failed = 0;
  const pushOneByOne = async (list) => {
    for (const show of list) {
      const res = await syncShowToGoogleSheets(show, true);
      if (res && res.success) pushed++;
      else failed++;
    }
  };

  for (let i = 0; i < shows.length; i += BATCH_SYNC_SIZE) {
    const chunk = shows.slice(i, i + BATCH_SYNC_SIZE);
    const now = Date.now();
    const payloads = chunk.map((show) => buildSyncPayload(show, show.id));
    try {
      const { response, result } = await postToSheet(targetUrl, { action: "batchUpsert", shows: payloads });
      if (result && result.code === "busy") throw new Error(result.message || "Sheet busy");
      if (!response.ok || result.action !== "batchUpsert" || !Array.isArray(result.results)) {
        await pushOneByOne(chunk); // older Apps Script: it rejected the batch without writing
        continue;
      }
      const byId = {};
      for (const item of result.results) {
        if (item && item.clientId) byId[item.clientId] = item;
      }
      for (let j = 0; j < chunk.length; j++) {
        const show = chunk[j];
        const item = byId[show.id];
        if (item && item.status === "success") {
          lastSyncTimestamps[show.id] = now;
          await markShowSynced(show.id, payloads[j], show.lastUpdated || now, now);
          pushed++;
        } else {
          await markShowSyncFailed(show.id, (item && item.message) || "The Sheet didn't confirm this show");
          failed++;
        }
      }
    } catch (err) {
      for (const show of chunk) await markShowSyncFailed(show.id, err.toString());
      failed += chunk.length;
    }
  }
  return { pushed, failed };
}

// Delete a show row from Google Sheets via Webhook (uses deleteTitle so older Apps Script deployments reject instead of upserting)
async function deleteShowFromGoogleSheets(entry) {
  if (!entry || !entry.title) return { success: false, reason: "Invalid delete payload" };

  const targetUrl = await getWebhookUrl();
  if (!targetUrl) {
    return { success: false, reason: "No valid Google Sheets Webhook URL configured" };
  }

  try {
    const { response, result } = await postToSheet(targetUrl, {
      action: "delete",
      deleteTitle: entry.title,
      mediaType: entry.mediaType || "",
      url: entry.url || ""
    });
    if (!response.ok || result.status !== "success" || result.action !== "deleted") {
      throw new Error(result.message || `Sheet did not confirm deletion (HTTP ${response.status})`);
    }
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

// Pull all tracked shows from Google Sheets and merge with local storage (Cross-device continuity)
async function pullShowsFromGoogleSheets() {
  const targetUrl = await getWebhookUrl();
  if (!targetUrl) {
    return { success: false, reason: "No valid Google Sheets Webhook URL configured" };
  }

  const pullUrl = targetUrl + (targetUrl.includes("?") ? "&" : "?") + "action=getShows";

  try {
    const response = await fetch(pullUrl, {
      method: "GET",
      credentials: "omit",
      headers: {
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch from Google Sheets (HTTP ${response.status})`);
    }

    const text = await response.text();
    const result = JSON.parse(text);

    if (result.status !== "success" || !Array.isArray(result.shows)) {
      throw new Error(result.message || "Invalid response format from Google Sheets");
    }

    // Canonicalize & deduplicate remote rows first so dirty sheet titles never re-split into two cards
    const remoteMap = {};
    for (const rawRemote of result.shows) {
      const normRemote = normalizeShowRecord(rawRemote);
      if (!normRemote || !normRemote.id) continue;
      if (!remoteMap[normRemote.id]) {
        remoteMap[normRemote.id] = normRemote;
      } else {
        remoteMap[normRemote.id] = mergeDuplicateShows(remoteMap[normRemote.id], normRemote);
      }
    }
    const dedupedRemoteShows = Object.values(remoteMap);

    const merged = await withShowsLock(async () => {
      const stored = await chrome.storage.local.get(["tracker_shows", "tracker_deleted_shows"]);
      const { shows: tracker_shows } = normalizeAndDedupeShowsMap(stored.tracker_shows || {});
      const deletedShows = stored.tracker_deleted_shows || {};

      let updatedCount = 0;
      let addedCount = 0;

      // A card renamed locally (✏️ edit or a fold) still has its old title in the Sheet until the
      // rename is pushed. Pulling that row now would bring the old card back as a second one.
      const renamedAway = new Set();
      for (const local of Object.values(tracker_shows)) {
        if (!local || !local.previousTitle) continue;
        const old = normalizeShowRecord({ ...local, title: local.previousTitle, previousTitle: "" });
        if (old && old.id !== local.id) renamedAway.add(old.id);
      }

      for (const remoteShow of dedupedRemoteShows) {
        const deletedEntry = deletedShows[remoteShow.id];
        if (deletedEntry && (remoteShow.lastUpdated || 0) <= (deletedEntry.deletedAt || 0) + 60000) {
          continue;
        }
        if (renamedAway.has(remoteShow.id) && !tracker_shows[remoteShow.id]) continue;
        const localShow = tracker_shows[remoteShow.id];

        if (!localShow) {
          tracker_shows[remoteShow.id] = remoteShow;
          addedCount++;
        } else {
          const remoteTime = remoteShow.lastUpdated || 0;
          const localTime = localShow.lastUpdated || 0;
          const hasLocalUnsynced =
            localShow.syncStatus === "pending" ||
            localShow.syncStatus === "error" ||
            localTime > (localShow.lastSyncedAt || 0);

          // Protect active/unsynced local progress from clock skew or Sheet timestamp rounding
          const remoteIsNewer = hasLocalUnsynced
            ? remoteTime > localTime + 60000
            : remoteTime > localTime + 2000;

          if (remoteIsNewer) {
            // The Sheet was changed later (e.g. on another PC): its row wins, including its anchor.
            delete localShow.clearAnchorPending;
            tracker_shows[remoteShow.id] = {
              ...localShow,
              ...remoteShow,
              sceneAnchor: remoteShow.sceneAnchor || localShow.sceneAnchor || "",
              // Older Apps Script deployments don't send episodeCompleted: derive it from the row.
              episodeCompleted:
                remoteShow.episodeCompleted !== undefined
                  ? Boolean(remoteShow.episodeCompleted)
                  : remoteShow.mediaType !== "movie" && remoteShow.status !== "completed" && (remoteShow.progressPercent || 0) >= 90
            };
            updatedCount++;
          } else {
            if (!localShow.url && remoteShow.url) {
              localShow.url = remoteShow.url;
            }
            // A blank local anchor is filled from the Sheet, unless Mark cleared it and the
            // clear hasn't reached the Sheet yet.
            if (!localShow.sceneAnchor && remoteShow.sceneAnchor && !localShow.clearAnchorPending) {
              localShow.sceneAnchor = remoteShow.sceneAnchor;
            }
            if (remoteShow.previousMediaType && !localShow.previousMediaType) {
              localShow.previousMediaType = remoteShow.previousMediaType;
              localShow.syncStatus = "pending";
            }
          }
        }
      }

      // A pulled "Show - Episode Title" row folds into its show here (previousTitle set), so it
      // can't come back as a second card; the next push renames that Sheet row.
      const { shows: foldedShows } = normalizeAndDedupeShowsMap(tracker_shows);

      await chrome.storage.local.set({
        tracker_shows: foldedShows,
        lastSheetsPullAt: Date.now()
      });

      return { addedCount, updatedCount, tracker_shows: foldedShows };
    });

    return {
      success: true,
      added: merged.addedCount,
      updated: merged.updatedCount,
      total: dedupedRemoteShows.length,
      shows: merged.tracker_shows
    };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

// Ask all open streaming tabs to flush their live <video> progress immediately
async function flushOpenTabs(forceSync = false) {
  if (!chrome.tabs || typeof chrome.tabs.query !== "function") return;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  } catch (e) {
    return;
  }

  const candidates = tabs.filter((t) => t.id && !t.discarded && !isNoiseUrl(t.url));
  await Promise.all(
    candidates.map(
      (tab) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 350);
          try {
            chrome.tabs.sendMessage(
              tab.id,
              { type: "REQUEST_PROGRESS_REPORT", forceSync: Boolean(forceSync) },
              () => {
                clearTimeout(timer);
                if (chrome.runtime.lastError) {
                  // Ignore tabs without active listeners
                }
                resolve();
              }
            );
          } catch (e) {
            clearTimeout(timer);
            resolve();
          }
        })
    )
  );
  // Allow any resulting VIDEO_UPDATE lock writes to settle
  await withShowsLock(async () => {});
}

// Re-inject content scripts into already-open tabs after extension install/reload so active movies keep tracking
async function reinjectContentScriptsInOpenTabs() {
  if (!chrome.scripting || !chrome.tabs || typeof chrome.tabs.query !== "function") return;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  } catch (e) {
    return;
  }

  for (const tab of tabs) {
    if (!tab.id || tab.discarded || isNoiseUrl(tab.url)) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        files: ["filters.js", "content-top.js"]
      });
    } catch (e) {
      // Ignore restricted pages
    }
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["filters.js", "content-video.js"]
      });
    } catch (e) {
      // Ignore restricted subframes
    }
  }
}

// Two-way sync: flush open tabs, push unsynced local changes, then pull latest cloud state
async function twoWaySync() {
  await flushOpenTabs(false);

  const normalizedShows = await withShowsLock(async () => {
    const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
    const { shows, changed } = normalizeAndDedupeShowsMap(tracker_shows);
    if (changed) {
      await chrome.storage.local.set({ tracker_shows: shows });
    }
    return shows;
  });

  const pushRes = await pushUnsyncedChanges(normalizedShows);
  const pullRes = await pullShowsFromGoogleSheets();
  await pruneOldTombstones();
  return {
    ...pullRes,
    pushed: pushRes.pushed,
    pushFailed: pushRes.failed
  };
}

// Send pending deletions first (so deleted rows stay gone), then every show that changed since
// its last confirmed sync, batched.
async function pushUnsyncedChanges(shows) {
  const { tracker_deleted_shows = {} } = await chrome.storage.local.get("tracker_deleted_shows");
  for (const [delId, delEntry] of Object.entries(tracker_deleted_shows)) {
    if (!delEntry || delEntry.syncedRemote) continue;
    const delRes = await deleteShowFromGoogleSheets(delEntry);
    if (delRes && delRes.success) {
      await withShowsLock(async () => {
        const stored = await chrome.storage.local.get("tracker_deleted_shows");
        const map = stored.tracker_deleted_shows || {};
        if (map[delId]) {
          map[delId].syncedRemote = true;
          await chrome.storage.local.set({ tracker_deleted_shows: map });
        }
      });
    }
  }
  return batchSyncShowsToGoogleSheets(Object.values(shows).filter(showNeedsPush));
}

async function pruneOldTombstones() {
  await withShowsLock(async () => {
    const { tracker_deleted_shows = {} } = await chrome.storage.local.get("tracker_deleted_shows");
    const { deletedShows, removed } = pruneDeletedShows(tracker_deleted_shows);
    if (removed) await chrome.storage.local.set({ tracker_deleted_shows: deletedShows });
  });
}

// ---------------------------------------------------------------------------
// Retry alarm: while a show is pending/failed or a deletion hasn't reached the Sheet,
// retry every 5 minutes without Mark pressing Sync. Off whenever nothing is waiting.
// ---------------------------------------------------------------------------
const RETRY_ALARM = "spt-sync-retry";
const RETRY_MINUTES = 5;

async function updateRetryAlarm() {
  if (!chrome.alarms) return;
  const { tracker_shows = {}, tracker_deleted_shows = {} } = await chrome.storage.local.get([
    "tracker_shows",
    "tracker_deleted_shows"
  ]);
  const wanted = Boolean(await getWebhookUrl()) && needsSyncRetry(tracker_shows, tracker_deleted_shows);
  const existing = await chrome.alarms.get(RETRY_ALARM);
  if (wanted && !existing) {
    await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: RETRY_MINUTES, periodInMinutes: RETRY_MINUTES });
  } else if (!wanted && existing) {
    await chrome.alarms.clear(RETRY_ALARM);
  }
}

async function runRetrySync() {
  if (!(await getWebhookUrl())) return;
  const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
  await pushUnsyncedChanges(tracker_shows);
  await pruneOldTombstones();
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== RETRY_ALARM) return;
    runRetrySync().finally(() => updateRetryAlarm());
  });
}

// Storage changes decide whether the alarm runs and what the badge shows
// (debounced: playback writes every few seconds).
let retryAlarmCheckTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (!changes.tracker_shows && !changes.tracker_deleted_shows && !changes.sheets_webhook_url) return;
  clearTimeout(retryAlarmCheckTimer);
  retryAlarmCheckTimer = setTimeout(() => {
    retryAlarmCheckTimer = null;
    updateRetryAlarm();
    refreshBadges();
  }, 2000);
});

// ---------------------------------------------------------------------------
// Per-tab status for the popup status bar and the toolbar badge. Kept in chrome.storage.session:
// it survives a service-worker restart, is wiped when the browser closes, never leaves the PC.
// ---------------------------------------------------------------------------
const TAB_LIVE_MS = 30000; // a playing video reports every 8 s
let activityQueue = Promise.resolve();
let syncErrorShown = false;

function withActivityLock(fn) {
  const next = activityQueue.then(fn, fn);
  activityQueue = next.then(() => {}, () => {});
  return next;
}

async function getTabActivity() {
  if (!chrome.storage.session) return {};
  const { tab_activity = {} } = await chrome.storage.session.get("tab_activity");
  return tab_activity;
}

function setTabActivity(tabId, entry) {
  return withActivityLock(async () => {
    if (!chrome.storage.session) return;
    const activity = await getTabActivity();
    if (entry) activity[tabId] = entry;
    else delete activity[tabId];
    await chrome.storage.session.set({ tab_activity: activity });
  });
}

function isLiveActivity(entry) {
  return Boolean(entry) && !entry.paused && Date.now() - (entry.at || 0) < TAB_LIVE_MS;
}

async function noteTabPlayback(tabId, show, pageUrl, paused) {
  const entry = {
    showId: show.id,
    title: show.title,
    mediaType: show.mediaType,
    episode: show.episode,
    formattedTime: show.formattedTime,
    paused,
    url: pageUrl,
    at: Date.now()
  };
  await setTabActivity(tabId, entry);
  await setTabBadge(tabId, entry, syncErrorShown);
}

// ● green on a tab that is playing a tracked video. ! red everywhere while any show's last Sheet
// sync failed (it wins over ●, so a failure is never hidden). Otherwise no badge.
async function setTabBadge(tabId, entry, hasError) {
  if (!chrome.action) return;
  try {
    if (isLiveActivity(entry) && !hasError) {
      await chrome.action.setBadgeText({ tabId, text: "●" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#16a34a" });
    } else {
      await chrome.action.setBadgeText({ tabId, text: null }); // back to the global badge
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#dc2626" });
    }
  } catch (e) {
    // tab already closed
  }
}

async function refreshBadges() {
  if (!chrome.action) return;
  const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
  const hasError = Object.values(tracker_shows).some((s) => s && s.syncStatus === "error");
  syncErrorShown = hasError;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    await chrome.action.setBadgeText({ text: hasError ? "!" : "" });
    await chrome.action.setTitle({
      title: hasError ? "Stream Progress Tracker: a Google Sheet sync failed (open to see which)" : "Stream Progress Tracker"
    });
  } catch (e) {
    // action API unavailable
  }
  const activity = await getTabActivity();
  for (const [tabId, entry] of Object.entries(activity)) {
    await setTabBadge(Number(tabId), entry, hasError);
  }
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  // Closed tabs: drop their cached page details and status.
  chrome.tabs.onRemoved.addListener((tabId) => {
    delete lastPageMetadata[tabId];
    setTabActivity(tabId, null);
  });
}

if (chrome.tabs && chrome.tabs.onUpdated) {
  // The tab left the page it was tracking: no longer "Tracking", no ●.
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (!changeInfo.url) return;
    getTabActivity().then((activity) => {
      const entry = activity[tabId];
      if (entry && pageKeyUrl(entry.url) !== pageKeyUrl(changeInfo.url)) {
        setTabActivity(tabId, null).then(() => setTabBadge(tabId, null, syncErrorShown));
      }
    });
  });
}

// What the popup's one-line status bar says about the active tab.
async function getTabStatus(tabId, url) {
  if (!/^https?:/i.test(url || "")) return { state: "unsupported" };
  const host = normalizeSiteHost(url);
  const {
    tracker_overrides = {},
    tracker_shows = {},
    auto_track_video_sites = false,
    tracker_ignored_sites = []
  } = await chrome.storage.local.get(["tracker_overrides", "tracker_shows", "auto_track_video_sites", "tracker_ignored_sites"]);

  if (isNoiseUrl(url)) return { state: "noise", host };
  const ignoredEntry = tracker_ignored_sites.find((site) => isIgnoredSite(url, [site]));
  if (ignoredEntry) return { state: "ignored", host, ignoredEntry: normalizeSiteHost(ignoredEntry) };

  const entry = (await getTabActivity())[tabId];
  if (entry && pageKeyUrl(entry.url) === pageKeyUrl(url)) {
    const show = tracker_shows[entry.showId] || {};
    return {
      state: isLiveActivity(entry) ? "tracking" : "paused",
      host,
      title: show.title || entry.title,
      mediaType: show.mediaType || entry.mediaType,
      episode: show.episode || entry.episode,
      formattedTime: show.formattedTime || entry.formattedTime
    };
  }

  const override = findOverride(tracker_overrides, url);
  const decision = autoTrackDecision(url, {
    hasOverride: Boolean(override),
    autoTrackVideoSites: auto_track_video_sites,
    ignoredSites: tracker_ignored_sites
  });
  if (decision.reason === "opt-in") return { state: "optin", host };
  return { state: "idle", host, tagged: Boolean(override) };
}

// Track Tab panel pre-fill: same parser as tracking, so Season and Episode come out the same.
async function getTrackPrefill(tabId, url, tabTitle) {
  const metadata = await getPageMetadata(tabId, url);
  const pageUrl = metadata.url || url;
  const { tracker_overrides = {}, tracker_shows = {} } = await chrome.storage.local.get(["tracker_overrides", "tracker_shows"]);
  const parsed = parseTitleAndEpisode(
    metadata.rawTitle || tabTitle || "",
    pageUrl,
    metadata.domTitle,
    metadata.domEpisode,
    findOverride(tracker_overrides, pageUrl),
    metadata.domMediaType,
    metadata.embedUrl || "",
    { knownShows: tracker_shows }
  );
  return {
    title: isPlaceholderOrSiteTitle(parsed.showTitle, pageUrl) ? "" : parsed.showTitle,
    mediaType: parsed.mediaType === "movie" ? "movie" : "series",
    season: parsed.season,
    episodeNum: parsed.episodeNum,
    domEpisode: metadata.domEpisode || ""
  };
}

// Track Tab and ✏️ edit both pin a page's name/type: the exact URL, plus the series key so the
// next episodes of the same show keep it.
async function saveOverride(url, entry) {
  if (!url) return;
  const { tracker_overrides = {} } = await chrome.storage.local.get("tracker_overrides");
  tracker_overrides[url] = entry;
  if (entry.mediaType === "series") {
    const key = overrideKey(url);
    if (key) tracker_overrides[key] = entry;
  }
  await chrome.storage.local.set({ tracker_overrides });
}

// Last page details per tab: the page may already be gone when the closing sync arrives.
const lastPageMetadata = {};

// Ask the tab's top frame for its show title and active episode.
function getPageMetadata(tabId, tabUrl) {
  return new Promise((resolve) => {
    const useCache = () => {
      const cached = lastPageMetadata[tabId];
      resolve(cached && cached.url === tabUrl ? cached.metadata : {});
    };
    try {
      chrome.tabs.sendMessage(tabId, { type: "GET_PAGE_METADATA" }, { frameId: 0 }, (response) => {
        if (chrome.runtime.lastError || !response) {
          useCache();
          return;
        }
        lastPageMetadata[tabId] = { url: tabUrl, metadata: response };
        resolve(response);
      });
    } catch (err) {
      useCache();
    }
  });
}

// Handle VIDEO_UPDATE from content script
async function handleVideoUpdate(message, sender) {
  if (!sender.tab) return;

  if (isNoiseUrl(sender.tab.url)) return;

  const { minDurationSeconds = 420 } = await chrome.storage.local.get("minDurationSeconds");
  if (!message.duration || !Number.isFinite(message.duration) || message.duration < minDurationSeconds) {
    return; // Ignore short clips, reels, live streams & previews
  }

  // Fetch fresh top-frame metadata first so SPA title/URL changes are reflected immediately
  const metadata = await getPageMetadata(sender.tab.id, sender.tab.url);
  const pageUrl = metadata.url || sender.tab.url;
  const pageTitle = metadata.rawTitle || sender.tab.title;

  if (isNoiseUrl(pageUrl)) return;

  // Check manual overrides for this tab's URL; tracked shows let "Show - Episode Title" fold into "Show"
  const {
    tracker_overrides = {},
    tracker_shows: knownShows = {},
    auto_track_video_sites = false,
    tracker_ignored_sites = []
  } = await chrome.storage.local.get([
    "tracker_overrides",
    "tracker_shows",
    "auto_track_video_sites",
    "tracker_ignored_sites"
  ]);
  const override = findOverride(tracker_overrides, pageUrl);

  // The video frame's own URL, or the page's player iframe when the video sits in the top frame.
  const frameUrl = message.frameUrl && message.frameUrl !== pageUrl ? message.frameUrl : metadata.embedUrl || "";

  // Ignored Sites never track; YouTube/Twitch only with Track Tab or the Settings opt-in.
  const decision = autoTrackDecision(pageUrl, {
    frameUrl,
    hasOverride: Boolean(override),
    autoTrackVideoSites: auto_track_video_sites,
    ignoredSites: tracker_ignored_sites
  });
  if (!decision.allowed) return;

  const parsed = parseTitleAndEpisode(
    pageTitle,
    pageUrl,
    metadata.domTitle,
    metadata.domEpisode,
    override,
    metadata.domMediaType,
    frameUrl,
    { knownShows }
  );

  // If not recognized as a series/episode or movie and no manual override, do not auto-pollute
  if (!parsed.isTrackable && !override) {
    return;
  }

  const nextCurrentTime = Math.floor(message.currentTime);
  const nextDuration = Math.floor(message.duration);
  const progressPercent = Math.min(100, Math.round((message.currentTime / message.duration) * 100));

  const updatedShow = await withShowsLock(async () => {
    const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
    const existingShow = tracker_shows[parsed.showId] || {};
    const sameEpisode = Boolean(existingShow.id) && isSameEpisode(existingShow, parsed, pageUrl);

    // Movies complete at 90%; a series stays in Watching and only flags the episode as done.
    const { status: nextStatus, episodeCompleted } = computePlaybackStatus({
      mediaType: parsed.mediaType,
      progressPercent,
      existingShow,
      sameEpisode
    });

    // Guard against auto-play at 00:02-00:44 wiping out a deep saved resume timestamp
    // before the user clicks "Jump" on the resume pill (or when closing an ad popunder).
    if (
      sameEpisode &&
      existingShow.status !== "completed" &&
      (existingShow.currentTime || 0) >= 90 &&
      nextCurrentTime < 45 &&
      message.reason !== "seeked"
    ) {
      return null;
    }

    const prevType = existingShow.mediaType && existingShow.mediaType !== parsed.mediaType
      ? existingShow.mediaType
      : (existingShow.previousMediaType || "");

    const hasUnsyncedChange =
      existingShow.currentTime !== nextCurrentTime ||
      existingShow.episode !== parsed.episode ||
      existingShow.season !== parsed.season ||
      existingShow.mediaType !== parsed.mediaType ||
      existingShow.status !== nextStatus ||
      existingShow.title !== parsed.showTitle ||
      existingShow.url !== pageUrl;

    const nextShow = {
      ...existingShow,
      id: parsed.showId,
      title: parsed.showTitle,
      mediaType: parsed.mediaType,
      season: parsed.season,
      seasonString: parsed.seasonString,
      episode: parsed.episode,
      episodeNum: parsed.episodeNum,
      currentTime: nextCurrentTime,
      formattedTime: formatSeconds(message.currentTime),
      duration: nextDuration,
      formattedDuration: formatSeconds(message.duration),
      progressPercent: progressPercent,
      status: nextStatus,
      episodeCompleted,
      url: pageUrl,
      syncStatus: hasUnsyncedChange ? "pending" : (existingShow.syncStatus || "pending"),
      lastUpdated: Date.now()
    };
    if (prevType) nextShow.previousMediaType = prevType;

    tracker_shows[parsed.showId] = nextShow;
    const { tracker_deleted_shows = {} } = await chrome.storage.local.get("tracker_deleted_shows");
    if (tracker_deleted_shows[parsed.showId]) {
      delete tracker_deleted_shows[parsed.showId];
      await chrome.storage.local.set({ tracker_shows, tracker_deleted_shows });
    } else {
      await chrome.storage.local.set({ tracker_shows });
    }
    return nextShow;
  });

  if (!updatedShow) return;
  await noteTabPlayback(sender.tab.id, updatedShow, pageUrl, Boolean(message.isPaused || message.isEnded));
  if (message.skipSheetSync && !message.isPaused && !message.isEnded) return;

  // Sync to Google Sheets if forced (pause/ended/tab-switch/beforeunload) or if periodic debounce allows.
  // Await so the MV3 service worker stays alive through the POST (returns immediately if debounced).
  const forceSync = Boolean(message.forceSync || message.isPaused || message.isEnded);
  await syncShowToGoogleSheets(updatedShow, forceSync);
}

// Check if visiting an episode that can be resumed
async function checkResumeStatus(message, sender) {
  if (!sender.tab) return { canResume: false };

  if (isNoiseUrl(sender.tab.url)) return { canResume: false };

  const pageUrl = message.url || sender.tab.url;
  const {
    tracker_overrides = {},
    tracker_shows = {},
    auto_track_video_sites = false,
    tracker_ignored_sites = []
  } = await chrome.storage.local.get([
    "tracker_overrides",
    "tracker_shows",
    "auto_track_video_sites",
    "tracker_ignored_sites"
  ]);
  const override = findOverride(tracker_overrides, pageUrl);
  const decision = autoTrackDecision(pageUrl, {
    frameUrl: message.embedUrl || "",
    hasOverride: Boolean(override),
    autoTrackVideoSites: auto_track_video_sites,
    ignoredSites: tracker_ignored_sites
  });
  if (!decision.allowed) return { canResume: false };

  // Same inputs as tracking (player iframe URL + tracked shows), so the resume check finds the same card.
  const parsed = parseTitleAndEpisode(
    message.rawTitle,
    pageUrl,
    message.domTitle,
    message.domEpisode,
    override,
    message.domMediaType,
    message.embedUrl || "",
    { knownShows: tracker_shows }
  );

  const show = tracker_shows[parsed.showId];

  if (!show || !show.currentTime || show.currentTime < 10) {
    return { canResume: false };
  }

  // If completed, don't show resume notification
  if (show.status === "completed") {
    return { canResume: false };
  }

  // Saved time belongs to one episode: never offer it on a different one
  if (!isSameEpisode(show, parsed, pageUrl)) {
    return { canResume: false };
  }

  // Episode already watched to the end: the saved time is the credits, nothing to resume.
  if (show.episodeCompleted) {
    return { canResume: false };
  }

  return {
    canResume: true,
    show: show
  };
}

async function runStoredShowsCleanup() {
  await withShowsLock(async () => {
    const { tracker_cleanup_v120_done, tracker_shows = {}, minDurationSeconds = 420 } = await chrome.storage.local.get([
      "tracker_cleanup_v120_done",
      "tracker_shows",
      "minDurationSeconds"
    ]);
    if (tracker_cleanup_v120_done) return;
    await chrome.storage.local.set({
      tracker_shows_backup_v120: tracker_shows,
      tracker_shows: cleanStoredShows(tracker_shows, minDurationSeconds),
      tracker_cleanup_v120_done: true
    });
  });
}

async function runMovieMigrationV130() {
  await withShowsLock(async () => {
    const { tracker_migration_v130_done, tracker_shows = {} } = await chrome.storage.local.get([
      "tracker_migration_v130_done",
      "tracker_shows"
    ]);
    if (tracker_migration_v130_done) return;
    let changed = false;
    for (const show of Object.values(tracker_shows)) {
      if (!show) continue;
      if (isMovieUrl(show.url) && show.mediaType !== "movie") {
        show.previousMediaType = show.mediaType || "series";
        show.mediaType = "movie";
        show.season = null;
        show.seasonString = "—";
        show.episode = "Movie";
        show.episodeNum = null;
        show.syncStatus = "pending";
        changed = true;
      } else if (!show.mediaType) {
        show.mediaType = "series";
        changed = true;
      }
    }
    const updates = { tracker_migration_v130_done: true };
    if (changed) updates.tracker_shows = tracker_shows;
    await chrome.storage.local.set(updates);
  });
}

async function normalizeStoredShowsInStorage() {
  await withShowsLock(async () => {
    const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
    const { shows, changed } = normalizeAndDedupeShowsMap(tracker_shows);
    if (changed) {
      await chrome.storage.local.set({ tracker_shows: shows });
    }
  });
}

async function runStartupMaintenance(reinjectTabs = false) {
  await runStoredShowsCleanup();
  await runMovieMigrationV130();
  await normalizeStoredShowsInStorage();
  await pruneOldTombstones();
  await updateRetryAlarm();
  if (reinjectTabs) {
    await reinjectContentScriptsInOpenTabs();
  }
}

chrome.runtime.onInstalled.addListener(() => {
  runStartupMaintenance(true);
});

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    runStartupMaintenance(true);
  });
}

// Normalize stored duplicates immediately whenever the service worker boots
normalizeStoredShowsInStorage().then(() => {
  updateRetryAlarm();
  refreshBadges();
});

// Main message router
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "VIDEO_UPDATE") {
    (async () => {
      try {
        await handleVideoUpdate(message, sender);
        sendResponse({ received: true });
      } catch (err) {
        sendResponse({ received: false, error: err.toString() });
      }
    })();
    return true;
  }

  if (message.type === "CHECK_RESUME") {
    (async () => {
      const res = await checkResumeStatus(message, sender);
      sendResponse(res);
    })();
    return true;
  }

  if (message.type === "TRIGGER_SEEK") {
    const tabId = sender.tab ? sender.tab.id : message.tabId;
    if (!tabId) {
      sendResponse({ status: "failed", reason: "No tab to seek" });
      return false;
    }
    let answered = false;
    const reply = (res) => {
      if (answered) return;
      answered = true;
      sendResponse(res);
    };
    // EXECUTE_SEEK goes to every frame. Only a frame that really jumped replies; frames whose
    // player isn't ready queue the seek and stay silent, which arrives here as lastError = "queued".
    const timer = setTimeout(() => reply({ status: "queued" }), 2500);
    chrome.tabs.sendMessage(tabId, { type: "EXECUTE_SEEK", targetTime: message.targetTime }, (response) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError || !response || !response.success) {
        reply({ status: "queued" });
        return;
      }
      reply({ status: "jumped", currentTime: response.currentTime });
    });
    return true;
  }

  if (message.type === "SYNC_SHOW_TO_SHEETS") {
    (async () => {
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
      const show = tracker_shows[message.showId];
      if (show) {
        const res = await syncShowToGoogleSheets(show, true);
        sendResponse(res);
      } else {
        sendResponse({ success: false, reason: "Show not found" });
      }
    })();
    return true;
  }

  if (message.type === "SYNC_ALL_TO_SHEETS" || message.type === "TWO_WAY_SYNC") {
    (async () => {
      const res = await twoWaySync();
      sendResponse(res);
    })();
    return true;
  }

  if (message.type === "PULL_FROM_SHEETS") {
    (async () => {
      const res = await pullShowsFromGoogleSheets();
      sendResponse(res);
    })();
    return true;
  }

  if (message.type === "FLUSH_OPEN_TABS") {
    (async () => {
      await flushOpenTabs(Boolean(message.forceSync));
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
      sendResponse({ success: true, shows: tracker_shows });
    })();
    return true;
  }

  if (message.type === "TEST_SHEETS_WEBHOOK") {
    (async () => {
      try {
        let testUrl = (message.url || "").trim();
        if (testUrl.includes("/macros/s/") && !testUrl.endsWith("/exec")) {
          testUrl = testUrl.replace(/\/+$/, "") + "/exec";
        }

        // Test with credentials: "omit" so multi-account Google cookies don't trigger account chooser.
        // Neither test writes to the Sheet: GET answers a ping, and the POST fallback is
        // action "ping" (an Apps Script older than 1.4.0 rejects it as a titleless show, also
        // without writing). The old fallback inserted a fake "Connection Test" row.
        let responseData = null;
        try {
          const response = await fetch(testUrl, {
            method: "GET",
            credentials: "omit",
            headers: { "Accept": "application/json" }
          });
          responseData = JSON.parse(await response.text());
        } catch (getErr) {
          try {
            const { result } = await postToSheet(testUrl, { action: "ping" });
            responseData = result;
          } catch (postErr) {
            throw new Error(postErr.message || "Failed to reach Google Apps Script Web App");
          }
        }

        sendResponse({
          success: true,
          data: responseData,
          scriptVersion: (responseData && responseData.version) || "",
          normalizedUrl: testUrl
        });
      } catch (err) {
        sendResponse({ success: false, error: err.message || err.toString() });
      }
    })();
    return true;
  }

  if (message.type === "UPDATE_SHOW") {
    (async () => {
      const updated = await withShowsLock(async () => {
        const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
        if (!tracker_shows[message.showId]) return null;
        const patch = message.updates || {};
        tracker_shows[message.showId] = {
          ...tracker_shows[message.showId],
          ...patch,
          syncStatus: patch.syncStatus || "pending",
          lastUpdated: Date.now()
        };
        await chrome.storage.local.set({ tracker_shows });
        return tracker_shows;
      });
      sendResponse({ success: Boolean(updated), shows: updated });
    })();
    return true;
  }

  // "+1 Ep" on a series card: next episode at 00:00, then push it to the Sheet.
  if (message.type === "ADVANCE_EPISODE") {
    (async () => {
      const advanced = await withShowsLock(async () => {
        const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
        const show = tracker_shows[message.showId];
        if (!show || show.mediaType === "movie") return null;
        tracker_shows[message.showId] = {
          ...show,
          ...advanceShowEpisode(show),
          syncStatus: "pending",
          lastUpdated: Date.now()
        };
        await chrome.storage.local.set({ tracker_shows });
        return tracker_shows[message.showId];
      });
      if (!advanced) {
        sendResponse({ success: false, reason: "Series not found" });
        return;
      }
      const sync = await syncShowToGoogleSheets(advanced, true);
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
      sendResponse({ success: true, show: advanced, shows: tracker_shows, sync });
    })();
    return true;
  }

  if (message.type === "DELETE_SHOW") {
    (async () => {
      const { shows, removed } = await withShowsLock(async () => {
        const stored = await chrome.storage.local.get(["tracker_shows", "tracker_deleted_shows"]);
        const tracker_shows = stored.tracker_shows || {};
        const tracker_deleted_shows = stored.tracker_deleted_shows || {};
        const removedShow = tracker_shows[message.showId] || null;
        delete tracker_shows[message.showId];
        if (removedShow) {
          tracker_deleted_shows[message.showId] = {
            title: removedShow.title,
            mediaType: removedShow.mediaType || "series",
            url: removedShow.url || "",
            deletedAt: Date.now(),
            syncedRemote: false
          };
        }
        await chrome.storage.local.set({ tracker_shows, tracker_deleted_shows });
        return { shows: tracker_shows, removed: removedShow };
      });
      if (removed) {
        const delRes = await deleteShowFromGoogleSheets(removed);
        if (delRes && delRes.success) {
          await withShowsLock(async () => {
            const stored = await chrome.storage.local.get("tracker_deleted_shows");
            const map = stored.tracker_deleted_shows || {};
            if (map[message.showId]) {
              map[message.showId].syncedRemote = true;
              await chrome.storage.local.set({ tracker_deleted_shows: map });
            }
          });
        }
      }
      sendResponse({ success: true, shows });
    })();
    return true;
  }

  if (message.type === "GET_TAB_STATUS") {
    (async () => sendResponse(await getTabStatus(message.tabId, message.url)))();
    return true;
  }

  if (message.type === "GET_TRACK_PREFILL") {
    (async () => sendResponse(await getTrackPrefill(message.tabId, message.url, message.tabTitle)))();
    return true;
  }

  // ▶ Resume: bring an already-open tab of that page to the front; otherwise open it.
  if (message.type === "OPEN_RESUME") {
    (async () => {
      const url = String(message.url || "");
      if (!/^https?:\/\//i.test(url)) {
        sendResponse({ success: false, reason: "No resume link saved" });
        return;
      }
      const target = pageKeyUrl(url);
      let tabs = [];
      try {
        tabs = await chrome.tabs.query({});
      } catch (e) {
        tabs = [];
      }
      const open = tabs.find((t) => t.url && pageKeyUrl(t.url) === target);
      if (open) {
        await chrome.tabs.update(open.id, { active: true });
        if (chrome.windows && open.windowId !== undefined) {
          try {
            await chrome.windows.update(open.windowId, { focused: true });
          } catch (e) {
            // window gone
          }
        }
        sendResponse({ success: true, focused: true });
      } else {
        await chrome.tabs.create({ url });
        sendResponse({ success: true, focused: false });
      }
    })();
    return true;
  }

  // ✏️ edit: title, type, season, episode, resume link. The Sheet row is renamed/moved in place.
  if (message.type === "EDIT_SHOW") {
    (async () => {
      const edits = message.edits || {};
      const invalid = validateShowEdit(edits);
      if (invalid) {
        sendResponse({ success: false, reason: invalid });
        return;
      }
      const outcome = await withShowsLock(async () => {
        const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
        const show = tracker_shows[message.showId];
        if (!show) return { reason: "Show not found" };
        const edited = normalizeShowRecord(applyShowEdit(show, edits));
        if (!edited) return { reason: "That title looks like a site name, not a show" };
        delete tracker_shows[message.showId];
        // Renamed onto another card's title: the two become one.
        const merged = tracker_shows[edited.id] ? mergeDuplicateShows(tracker_shows[edited.id], edited) : edited;
        merged.syncStatus = "pending";
        tracker_shows[edited.id] = merged;
        await chrome.storage.local.set({ tracker_shows });
        return { before: show, show: merged };
      });
      if (!outcome.show) {
        sendResponse({ success: false, reason: outcome.reason });
        return;
      }
      // Without this, the next play of the page would bring the old auto-detected name back.
      const { before, show } = outcome;
      if (show.title !== before.title || show.mediaType !== before.mediaType) {
        await saveOverride(show.url, {
          title: show.title,
          mediaType: show.mediaType,
          season: show.season,
          episode: show.episode,
          episodeNum: show.episodeNum
        });
      }
      const sync = await syncShowToGoogleSheets(show, true);
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
      sendResponse({ success: true, show: tracker_shows[show.id] || show, shows: tracker_shows, sync });
    })();
    return true;
  }

  // Settings > Ignored Sites (and the 1-click "Ignore this site"): add or remove one host.
  if (message.type === "SET_SITE_IGNORED") {
    (async () => {
      const host = normalizeSiteHost(message.site);
      if (!host) {
        sendResponse({ success: false, reason: "Not a website address" });
        return;
      }
      const { tracker_ignored_sites = [] } = await chrome.storage.local.get("tracker_ignored_sites");
      const others = tracker_ignored_sites.map(normalizeSiteHost).filter((site) => site && site !== host);
      const sites = message.ignored === false ? others : [...others, host];
      sites.sort();
      await chrome.storage.local.set({ tracker_ignored_sites: sites });
      sendResponse({ success: true, host, sites });
    })();
    return true;
  }

  if (message.type === "SAVE_MANUAL_OVERRIDE") {
    (async () => {
      const mediaType = message.mediaType === "movie" ? "movie" : "series";
      const entry = {
        title: message.title,
        mediaType: mediaType,
        season: mediaType === "movie" ? null : message.season,
        episode: mediaType === "movie" ? "Movie" : message.episode,
        episodeNum: mediaType === "movie" ? null : message.episodeNum
      };
      await saveOverride(message.url, entry);
      const { tracker_deleted_shows = {} } = await chrome.storage.local.get("tracker_deleted_shows");
      const manualId = slugify(message.title);
      if (tracker_deleted_shows[manualId]) {
        delete tracker_deleted_shows[manualId];
        await chrome.storage.local.set({ tracker_deleted_shows });
      }

      // Show the card right away, even before the video reports (paused player, no video yet).
      const parsed = parseTitleAndEpisode(message.tabTitle || "", message.url, "", "", { ...entry, exact: true }, "", "", {});
      const shows = await withShowsLock(async () => {
        const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
        const existing = tracker_shows[parsed.showId] || {};
        const keepTime = Boolean(existing.id) && isSameEpisode(existing, parsed, message.url);
        tracker_shows[parsed.showId] = {
          ...existing,
          id: parsed.showId,
          title: parsed.showTitle,
          mediaType: parsed.mediaType,
          season: parsed.season,
          seasonString: parsed.seasonString,
          episode: parsed.episode,
          episodeNum: parsed.episodeNum,
          currentTime: keepTime ? existing.currentTime || 0 : 0,
          formattedTime: keepTime ? existing.formattedTime || "00:00" : "00:00",
          duration: keepTime ? existing.duration || 0 : 0,
          formattedDuration: keepTime ? existing.formattedDuration || "00:00" : "00:00",
          progressPercent: keepTime ? existing.progressPercent || 0 : 0,
          episodeCompleted: keepTime ? Boolean(existing.episodeCompleted) : false,
          status: existing.status === "completed" && keepTime ? "completed" : "watching",
          url: message.url,
          syncStatus: "pending",
          lastUpdated: Date.now()
        };
        if (existing.mediaType && existing.mediaType !== parsed.mediaType) {
          tracker_shows[parsed.showId].previousMediaType = existing.mediaType;
        }
        await chrome.storage.local.set({ tracker_shows });
        return tracker_shows;
      });

      // forceSync: the live time goes straight to the Sheet instead of waiting for the 3-min debounce.
      if (message.tabId) {
        chrome.tabs.sendMessage(message.tabId, { type: "REQUEST_PROGRESS_REPORT", forceSync: true }, () => {
          if (chrome.runtime.lastError) {
            // Ignore tabs without video frames
          }
        });
      }
      sendResponse({ success: true, show: shows[parsed.showId], shows });
    })();
    return true;
  }
});
