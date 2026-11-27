/**
 * Stream Progress Tracker - Background Service Worker (Manifest V3)
 * Handles playback tracking, domain filtering, state persistence, and Google Sheets sync.
 */

importScripts("filters.js");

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

// Format seconds into MM:SS or HH:MM:SS
function formatSeconds(totalSeconds) {
  if (!totalSeconds || isNaN(totalSeconds) || totalSeconds < 0) return "00:00";
  const s = Math.floor(totalSeconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

// Generate URL/slug-friendly ID from title
function slugify(text) {
  const slug = (text || "show")
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  return slug || encodeURIComponent(text || "show");
}

const KNOWN_SITE_NAMES = /^(watch online|fmovies|hianime|123movies|goku|bflix|solarmovie|soap2day|bilibili|zoro|youtube|popcornmovies|cinejoy|shuttletv|movy|miruro)$/i;
const GENERIC_TITLES = /^(home|tv shows?|movies?|anime|series|watch|browse|search|episodes?|log in|sign in)$/i;
const PLACEHOLDER_TITLES = /^(loading(?:\.{1,3}|…)?|untitled|about:blank|just a moment(?:\.{1,3}|…)?|please wait(?:\.{1,3}|…)?)$/i;
const GENERIC_PATH_SEGMENTS = /^(watch|embed|video|videos|play|player|tv|series|show|shows|movie|movies|anime|episode|episodes|season|seasons|#)$/;

// True when a title is only the site's own name, a generic nav label, or an SPA loading placeholder.
function isPlaceholderOrSiteTitle(title, url) {
  const trimmed = (title || "").trim();
  if (!trimmed || trimmed.length < 2) return true;
  if (GENERIC_TITLES.test(trimmed) || PLACEHOLDER_TITLES.test(trimmed) || KNOWN_SITE_NAMES.test(trimmed)) {
    return true;
  }
  try {
    const label = new URL(url).hostname.replace(/^www\./, "").split(".")[0].toLowerCase();
    const squeezed = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (label.length >= 3 && squeezed === label) return true;
  } catch (e) {
    // ignore invalid URL
  }
  return false;
}

// Drop a trailing " - Cinejoy" style site name: anything matching the page's own host, or a known site.
function stripSiteName(title, url) {
  let label = "";
  try {
    label = new URL(url).hostname.replace(/^www\./, "").split(".")[0].toLowerCase();
  } catch (e) {
    // no usable host: only the known-site list applies
  }
  const segments = title.split(/\s+[-–—·•]\s+/);
  while (segments.length > 1) {
    const last = segments[segments.length - 1].trim();
    const squeezed = last.toLowerCase().replace(/[^a-z0-9]/g, "");
    const isHost = label.length >= 3 && squeezed.length >= 3 && (squeezed.includes(label) || label.includes(squeezed));
    if (!isHost && !KNOWN_SITE_NAMES.test(last)) break;
    segments.pop();
  }
  return segments.join(" - ");
}

function cleanTitle(rawTitle, url) {
  const noPipe = (rawTitle || "").replace(/\s\|.*$/, "");
  return stripSiteName(noPipe, url)
    .replace(/\b(Watch Online|Online Free|Full Movie|Full HD|English Subbed|English Dubbed|Subbed|Dubbed)\b/gi, "")
    .replace(/\b(Watch)\b/gi, "")
    .replace(/\[.*?\]|\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Season/episode written in text. \b stops "The 100" reading as "E 100" and "Blade 2" as "E 2".
function episodeFromText(text) {
  const found = { season: null, episode: null };
  if (!text) return found;
  const both = text.match(/\b(?:Season|S)\s*(\d+)[\s_.:,-]*(?:Episode|Ep|E)\s*(\d+)\b/i);
  if (both) return { season: parseInt(both[1], 10), episode: parseInt(both[2], 10) };
  const season = text.match(/\b(?:Season|S)\s*(\d+)\b/i);
  const episode = text.match(/\b(?:Episode|Ep|E)\s*(\d+)\b/i);
  if (season) found.season = parseInt(season[1], 10);
  if (episode) found.episode = parseInt(episode[1], 10);
  return found;
}

// Season/episode written in the URL. Separate from ?ep=, which some sites use for an internal ID.
function episodeFromUrl(url) {
  const found = { season: null, episode: null };
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return found;
  }
  const params = parsed.searchParams;
  const number = (name) => (/^\d{1,4}$/.test(params.get(name) || "") ? parseInt(params.get(name), 10) : null);
  found.season = number("season");
  found.episode = number("episode");
  if (found.episode !== null) return found;

  // Short query params like ?s=4&e=3 (used by SPA streaming sites like ShuttleTV).
  // Require both s & e, or e on a watch/series path, so unrelated ?s= search queries don't match.
  const shortS = number("s");
  const shortE = number("e");
  if (shortE !== null && (shortS !== null || /\/(?:watch|tv|series|shows?|anime|episodes?)\b/i.test(parsed.pathname))) {
    found.season = found.season ?? shortS;
    found.episode = shortE;
    return found;
  }

  const path = parsed.pathname;
  const tvPath = path.match(/\/(?:tv|series|shows?|anime)\/[^/]+\/(\d{1,2})\/(\d{1,4})\/?$/i);
  if (tvPath) return { season: parseInt(tvPath[1], 10), episode: parseInt(tvPath[2], 10) };

  const seasonEp = path.match(/(?:^|[^a-z0-9])(?:season|s)[-_./]?(\d+)[-_./]?(?:episode|ep|e)[-_./]?(\d+)(?![a-z0-9])/i);
  if (seasonEp) return { season: parseInt(seasonEp[1], 10), episode: parseInt(seasonEp[2], 10) };

  const epOnly = path.match(/(?:^|[^a-z0-9])(?:episode|ep)[-_./]?(\d+)(?![a-z0-9])/i);
  if (epOnly) found.episode = parseInt(epOnly[1], 10);
  return found;
}

// Key that survives moving to the next episode of the same show, or null when the URL
// has nothing that identifies a show (e.g. /watch/123), so Track Tab can't leak across shows.
function overrideKey(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return null;
  }
  const path = parsed.pathname
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/(?:\/\d{1,4}){1,2}$/, "")
    .replace(/(^|[^a-z0-9])(?:season|episode|ep|s|e)[-_.]?\d+(?![a-z0-9])/g, "$1#");
  const identifies = path
    .split("/")
    .filter(Boolean)
    .some((segment) => !GENERIC_PATH_SEGMENTS.test(segment) && /[a-z0-9]{2,}/.test(segment));
  return identifies ? `key:${parsed.hostname}${path}` : null;
}

// Exact URL first (the episode Mark typed still applies), then same show on another episode.
function findOverride(overrides, url) {
  if (overrides[url]) return { ...overrides[url], exact: true };
  const key = overrideKey(url);
  return key && overrides[key] ? { ...overrides[key], exact: false } : null;
}

// True when a URL path or query explicitly identifies a movie page (never matches /tv/, /series/, /anime/)
function isMovieUrl(url) {
  if (!url) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }
  const path = parsed.pathname.toLowerCase();
  if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return false;
  if (/(?:^|\/)(?:movies?|films?|watch-movie)(?:\/|$)/.test(path)) return true;
  const typeParam = (parsed.searchParams.get("type") || parsed.searchParams.get("media") || "").toLowerCase();
  return typeParam === "movie" || typeParam === "film";
}

// True when the page title explicitly advertises a full movie
function isMovieTitleHint(rawTitle, domTitle) {
  const combined = `${rawTitle || ""} ${domTitle || ""}`;
  return /\b(?:full\s+movie|watch\s+movie|movie\s+online)\b/i.test(combined);
}

// Clean title and extract season/episode/movie info
function parseTitleAndEpisode(rawTitle, url, domTitle, domEpisode, manualOverride, domMediaType) {
  const pageUrl = url || "";
  const urlIsMovie = isMovieUrl(pageUrl);
  const fromTitle = episodeFromText(cleanTitle(rawTitle, pageUrl));
  const fromUrl = episodeFromUrl(pageUrl);
  const fromDom = urlIsMovie ? { season: null, episode: null } : episodeFromText(domEpisode);
  const fromDomTitle = episodeFromText(domTitle);

  const firstOf = (field) =>
    [fromTitle, fromUrl, fromDom, fromDomTitle].map((source) => source[field]).find((value) => value !== null);

  let season = firstOf("season") ?? null;
  let episode = firstOf("episode") ?? null;

  // ?ep= is the last resort: on some sites it is an internal ID, and the page's own
  // active-episode button (fromDom above) is the better answer when there is one.
  if (episode === null && !urlIsMovie) {
    try {
      const ep = new URL(pageUrl).searchParams.get("ep");
      if (ep && /^\d{1,4}$/.test(ep)) episode = parseInt(ep, 10);
    } catch (e) {
      // ignore
    }
  }

  // Classify mediaType: manual override > explicit movie URL/DOM > series tokens > movie title hint
  let mediaType = null;
  if (manualOverride && (manualOverride.mediaType === "movie" || manualOverride.mediaType === "series")) {
    mediaType = manualOverride.mediaType;
  } else if (urlIsMovie || domMediaType === "movie") {
    mediaType = "movie";
  } else if (episode !== null || season !== null || domMediaType === "series") {
    mediaType = "series";
  } else if (isMovieTitleHint(rawTitle, domTitle)) {
    mediaType = "movie";
  } else if (manualOverride) {
    mediaType = "series";
  }

  if (mediaType === "movie") {
    season = null;
    episode = null;
  }

  const withoutTokens = (text) =>
    text
      .replace(/\b(?:Season|S)\s*\d+(?:[\s_.:,-]*(?:Episode|Ep|E)\s*\d+)?\b/gi, "")
      .replace(/\b(?:Episode|Ep|E)\s*\d+\b/gi, "")
      .replace(/\s+/g, " ")
      .replace(/[\s\-_:,–—]+$/, "")
      .replace(/^[\s\-_:,–—]+/, "")
      .trim();

  let showTitle = "";
  if (manualOverride && manualOverride.title) {
    showTitle = manualOverride.title.trim();
    if (mediaType !== "movie") {
      if (manualOverride.exact) {
        season = manualOverride.season || season;
        const manualEp = manualOverride.episodeNum;
        if (manualEp !== null && manualEp !== undefined) episode = manualEp;
      } else if (season === null) {
        season = manualOverride.season || null;
      }
    }
  } else {
    const domName = withoutTokens(cleanTitle(domTitle, pageUrl));
    const tabName = withoutTokens(cleanTitle(rawTitle, pageUrl));
    const useDom = domName.length > 2 && !isPlaceholderOrSiteTitle(domName, pageUrl);
    if (useDom) {
      showTitle = domName;
    } else if (!isPlaceholderOrSiteTitle(tabName, pageUrl)) {
      showTitle = tabName;
    }
  }

  // If title became too short or empty, extract from URL
  if (!showTitle || showTitle.length < 2) {
    try {
      const segments = new URL(pageUrl).pathname.split("/").filter(Boolean);
      for (let i = segments.length - 1; i >= 0; i--) {
        const seg = segments[i].replace(/[-_]/g, " ").trim();
        if (seg && !/^\d+$/.test(seg) && !/(watch|embed|video|play|movie|movies|film|films)/i.test(seg)) {
          showTitle = seg;
          break;
        }
      }
    } catch (e) {
      // ignore
    }
  }

  const hasRealTitle = Boolean(showTitle && showTitle.length >= 2);
  if (!showTitle) {
    showTitle = mediaType === "movie" ? "Unknown Movie" : "Unknown Series";
  }

  const seasonStr = mediaType === "movie" ? "—" : (season !== null ? `S${String(season).padStart(2, "0")}` : "—");
  let epString;
  if (mediaType === "movie") {
    epString = "Movie";
  } else if (manualOverride && manualOverride.exact && manualOverride.episode && manualOverride.episodeNum == null) {
    epString = manualOverride.episode;
  } else if (season !== null && episode !== null) {
    epString = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
  } else if (episode !== null) {
    epString = `Episode ${episode}`;
  } else if (manualOverride) {
    // Same show on a page where the episode can't be read: don't claim the old episode number.
    epString = "Episode ?";
  } else {
    epString = "Episode 1";
  }

  const isMovie = mediaType === "movie" && (Boolean(manualOverride) || hasRealTitle);
  const isSeries = mediaType === "series" && (Boolean(manualOverride) || (episode !== null && hasRealTitle));

  return {
    showTitle,
    mediaType: mediaType || "series",
    season,
    seasonString: seasonStr,
    episode: epString,
    episodeNum: episode,
    showId: slugify(showTitle),
    isMovie,
    isSeries,
    isTrackable: isMovie || isSeries
  };
}

// True only when the saved position really belongs to the episode (or movie) on this page.
function isSameEpisode(show, parsed, pageUrl) {
  const bare = (url) => (url || "").split("#")[0];
  if (bare(show.url) === bare(pageUrl)) return true;
  if (show.mediaType === "movie" || parsed.mediaType === "movie") {
    return show.mediaType === "movie" && parsed.mediaType === "movie";
  }
  if (parsed.episodeNum === null || show.episodeNum === null || show.episodeNum === undefined) return false;
  if (parsed.episodeNum !== show.episodeNum) return false;
  const bothHaveSeason = parsed.season !== null && show.season !== null && show.season !== undefined;
  return !bothHaveSeason || parsed.season === show.season;
}

// Sync a single show's data to Google Sheets via Webhook
async function syncShowToGoogleSheets(show, force = false) {
  if (!show || !show.id) return { success: false, reason: "Invalid show data" };

  const { sheets_webhook_url } = await chrome.storage.local.get("sheets_webhook_url");
  if (!sheets_webhook_url || !sheets_webhook_url.includes("script.google.com")) {
    return { success: false, reason: "No valid Google Sheets Webhook URL configured" };
  }

  let targetUrl = sheets_webhook_url.trim();
  if (targetUrl.includes("/macros/s/") && !targetUrl.endsWith("/exec")) {
    targetUrl = targetUrl.replace(/\/+$/, "") + "/exec";
  }

  const now = Date.now();
  const lastSync = lastSyncTimestamps[show.id] || 0;

  // If not forced (pause/unload/manual), respect 3-minute periodic sync debounce
  if (!force && now - lastSync < PERIODIC_SYNC_INTERVAL_MS) {
    return { success: false, reason: "Debounced (recently synced)" };
  }

  lastSyncTimestamps[show.id] = now;

  const payload = {
    showTitle: show.title,
    mediaType: show.mediaType || (isMovieUrl(show.url) ? "movie" : "series"),
    previousMediaType: show.previousMediaType || "",
    season: show.mediaType === "movie" ? null : show.season,
    seasonString: show.mediaType === "movie" ? "—" : (show.seasonString || (show.season ? `S${String(show.season).padStart(2, "0")}` : "—")),
    episode: show.mediaType === "movie" ? null : show.episodeNum,
    episodeString: show.mediaType === "movie" ? "Movie" : show.episode,
    currentTime: show.currentTime,
    currentTimeFormatted: show.formattedTime,
    duration: show.duration,
    durationFormatted: show.formattedDuration,
    progressPercent: show.progressPercent || 0,
    status: show.status || "",
    sceneAnchor: show.sceneAnchor || "",
    url: show.url,
    updatedAt: new Date(show.lastUpdated || now).toISOString()
  };

  try {
    // Send as text/plain to avoid CORS preflight options check in Apps Script
    // credentials: "omit" prevents Chrome from sending Google multi-account cookies
    const response = await fetch(targetUrl, {
      method: "POST",
      credentials: "omit",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify(payload)
    });

    const result = await response.json();
    if (!response.ok || result.status !== "success") {
      throw new Error(result.message || `Sheet refused the update (HTTP ${response.status})`);
    }

    // Update show in storage with sync status (locked to prevent concurrent tab races)
    await withShowsLock(async () => {
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
      if (tracker_shows[show.id]) {
        tracker_shows[show.id].lastSyncedAt = now;
        tracker_shows[show.id].syncStatus = "synced";
        tracker_shows[show.id].syncError = null;
        delete tracker_shows[show.id].previousMediaType;
        await chrome.storage.local.set({ tracker_shows });
      }
    });

    return { success: true, result };
  } catch (err) {
    // Record error in storage (locked)
    await withShowsLock(async () => {
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
      if (tracker_shows[show.id]) {
        tracker_shows[show.id].syncStatus = "error";
        tracker_shows[show.id].syncError = err.toString();
        await chrome.storage.local.set({ tracker_shows });
      }
    });
    return { success: false, error: err.toString() };
  }
}

// Pull all tracked shows from Google Sheets and merge with local storage (Cross-device continuity)
async function pullShowsFromGoogleSheets() {
  const { sheets_webhook_url } = await chrome.storage.local.get("sheets_webhook_url");
  if (!sheets_webhook_url || !sheets_webhook_url.includes("script.google.com")) {
    return { success: false, reason: "No valid Google Sheets Webhook URL configured" };
  }

  let targetUrl = sheets_webhook_url.trim();
  if (targetUrl.includes("/macros/s/") && !targetUrl.endsWith("/exec")) {
    targetUrl = targetUrl.replace(/\/+$/, "") + "/exec";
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

    const remoteShows = result.shows;
    const merged = await withShowsLock(async () => {
      const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");

      let updatedCount = 0;
      let addedCount = 0;

      for (const remoteShow of remoteShows) {
        if (!remoteShow.id) continue;
        const localShow = tracker_shows[remoteShow.id];

        if (!localShow) {
          // Show does not exist on this device: add it!
          tracker_shows[remoteShow.id] = remoteShow;
          addedCount++;
        } else {
          // Compare lastUpdated: remote vs local
          const remoteTime = remoteShow.lastUpdated || 0;
          const localTime = localShow.lastUpdated || 0;

          if (remoteTime > localTime) {
            // Sheet is newer (watched on another PC): update local
            tracker_shows[remoteShow.id] = {
              ...localShow,
              ...remoteShow,
              // Keep local scene anchor if remote anchor is empty
              sceneAnchor: remoteShow.sceneAnchor || localShow.sceneAnchor || ""
            };
            updatedCount++;
          } else {
            // Local is newer or equal: preserve local, but backfill URL if missing
            if (!localShow.url && remoteShow.url) {
              localShow.url = remoteShow.url;
            }
          }
        }
      }

      await chrome.storage.local.set({
        tracker_shows,
        lastSheetsPullAt: Date.now()
      });

      return { addedCount, updatedCount, tracker_shows };
    });

    return {
      success: true,
      added: merged.addedCount,
      updated: merged.updatedCount,
      total: remoteShows.length,
      shows: merged.tracker_shows
    };
  } catch (err) {
    return { success: false, error: err.toString() };
  }
}

// Two-way sync: push unsynced local changes, then pull latest cloud state
async function twoWaySync() {
  const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
  const localShows = Object.values(tracker_shows);

  let pushSuccessCount = 0;
  for (const show of localShows) {
    if (show.syncStatus !== "synced") {
      const pushRes = await syncShowToGoogleSheets(show, true);
      if (pushRes && pushRes.success) pushSuccessCount++;
    }
  }

  const pullRes = await pullShowsFromGoogleSheets();
  return {
    ...pullRes,
    pushed: pushSuccessCount
  };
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

  // Check manual overrides for this tab's URL
  const { tracker_overrides = {} } = await chrome.storage.local.get("tracker_overrides");
  const override = findOverride(tracker_overrides, pageUrl);

  const parsed = parseTitleAndEpisode(
    pageTitle,
    pageUrl,
    metadata.domTitle,
    metadata.domEpisode,
    override,
    metadata.domMediaType
  );

  // If not recognized as a series/episode or movie and no manual override, do not auto-pollute
  if (!parsed.isTrackable && !override) {
    return;
  }

  const progressPercent = Math.min(100, Math.round((message.currentTime / message.duration) * 100));
  const isCompleted = progressPercent >= 90;

  const updatedShow = await withShowsLock(async () => {
    const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
    const existingShow = tracker_shows[parsed.showId] || {};
    const prevType = existingShow.mediaType && existingShow.mediaType !== parsed.mediaType
      ? existingShow.mediaType
      : (existingShow.previousMediaType || "");

    const nextShow = {
      ...existingShow,
      id: parsed.showId,
      title: parsed.showTitle,
      mediaType: parsed.mediaType,
      season: parsed.season,
      seasonString: parsed.seasonString,
      episode: parsed.episode,
      episodeNum: parsed.episodeNum,
      currentTime: Math.floor(message.currentTime),
      formattedTime: formatSeconds(message.currentTime),
      duration: Math.floor(message.duration),
      formattedDuration: formatSeconds(message.duration),
      progressPercent: progressPercent,
      status: isCompleted ? "completed" : "watching",
      url: pageUrl,
      lastUpdated: Date.now()
    };
    if (prevType) nextShow.previousMediaType = prevType;

    tracker_shows[parsed.showId] = nextShow;
    await chrome.storage.local.set({ tracker_shows });
    return nextShow;
  });

  // Sync to Google Sheets if forced (pause/ended/tab-switch/beforeunload) or if periodic debounce allows.
  // Await so the MV3 service worker stays alive through the POST (returns immediately if debounced).
  const forceSync = Boolean(message.forceSync || message.isPaused || message.isEnded);
  await syncShowToGoogleSheets(updatedShow, forceSync);
}

// Check if visiting an episode that can be resumed
async function checkResumeStatus(message, sender) {
  if (!sender.tab) return { canResume: false };

  if (isNoiseUrl(sender.tab.url)) return { canResume: false };

  const { tracker_overrides = {} } = await chrome.storage.local.get("tracker_overrides");
  const override = findOverride(tracker_overrides, sender.tab.url);

  const parsed = parseTitleAndEpisode(
    message.rawTitle,
    message.url,
    message.domTitle,
    message.domEpisode,
    override,
    message.domMediaType
  );

  const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
  const show = tracker_shows[parsed.showId];

  if (!show || !show.currentTime || show.currentTime < 10) {
    return { canResume: false };
  }

  // If completed, don't show resume notification
  if (show.status === "completed") {
    return { canResume: false };
  }

  // Saved time belongs to one episode: never offer it on a different one
  if (!isSameEpisode(show, parsed, message.url)) {
    return { canResume: false };
  }

  return {
    canResume: true,
    show: show
  };
}

// One-time cleanup of what versions before the noise filter stored. Keeps a copy of the old list.
function cleanStoredShows(shows, minDurationSeconds) {
  const cleaned = {};
  for (const show of Object.values(shows)) {
    if (isNoiseUrl(show.url)) continue;
    if (show.duration && show.duration < minDurationSeconds) continue;
    const parsed = parseTitleAndEpisode(show.title, show.url);
    if (!parsed.isSeries) continue;

    const rebuilt = {
      ...show,
      id: parsed.showId,
      title: parsed.showTitle,
      season: parsed.season,
      seasonString: parsed.seasonString,
      episode: parsed.episode,
      episodeNum: parsed.episodeNum
    };
    const other = cleaned[parsed.showId];
    if (!other) {
      cleaned[parsed.showId] = rebuilt;
    } else {
      // Same show stored twice: the newest position wins, a typed scene anchor is never lost.
      const newer = (rebuilt.lastUpdated || 0) >= (other.lastUpdated || 0) ? rebuilt : other;
      const older = newer === rebuilt ? other : rebuilt;
      cleaned[parsed.showId] = { ...newer, sceneAnchor: newer.sceneAnchor || older.sceneAnchor };
    }
  }
  return cleaned;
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

chrome.runtime.onInstalled.addListener(() => {
  runStoredShowsCleanup().then(() => runMovieMigrationV130());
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
    if (tabId) {
      chrome.tabs.sendMessage(
        tabId,
        {
          type: "EXECUTE_SEEK",
          targetTime: message.targetTime
        },
        () => {
          if (chrome.runtime.lastError) {
            // Ignore frame unreachability
          }
        }
      );
    }
    sendResponse({ initiated: true });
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

  if (message.type === "TEST_SHEETS_WEBHOOK") {
    (async () => {
      try {
        let testUrl = (message.url || "").trim();
        if (testUrl.includes("/macros/s/") && !testUrl.endsWith("/exec")) {
          testUrl = testUrl.replace(/\/+$/, "") + "/exec";
        }

        // Test with credentials: "omit" so multi-account Google cookies don't trigger account chooser
        let success = false;
        let responseData = null;

        // Try GET first
        try {
          const response = await fetch(testUrl, {
            method: "GET",
            credentials: "omit",
            headers: { "Accept": "application/json" }
          });
          const text = await response.text();
          responseData = JSON.parse(text);
          success = true;
        } catch (getErr) {
          // If GET redirected to HTML due to browser environment, test lightweight ping POST
          try {
            const postResp = await fetch(testUrl, {
              method: "POST",
              credentials: "omit",
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              body: JSON.stringify({
                showTitle: "Stream Tracker Connection Test",
                season: 1,
                episodeString: "Test",
                currentTimeFormatted: "00:00",
                durationFormatted: "00:00",
                progressPercent: 0,
                sceneAnchor: "Webhook connected successfully!",
                url: ""
              })
            });
            const postText = await postResp.text();
            responseData = JSON.parse(postText);
            success = true;
          } catch (postErr) {
            throw new Error(postErr.message || "Failed to reach Google Apps Script Web App");
          }
        }

        sendResponse({ success: true, data: responseData, normalizedUrl: testUrl });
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
        tracker_shows[message.showId] = {
          ...tracker_shows[message.showId],
          ...(message.updates || {}),
          lastUpdated: Date.now()
        };
        await chrome.storage.local.set({ tracker_shows });
        return tracker_shows;
      });
      sendResponse({ success: Boolean(updated), shows: updated });
    })();
    return true;
  }

  if (message.type === "DELETE_SHOW") {
    (async () => {
      const shows = await withShowsLock(async () => {
        const { tracker_shows = {} } = await chrome.storage.local.get("tracker_shows");
        delete tracker_shows[message.showId];
        await chrome.storage.local.set({ tracker_shows });
        return tracker_shows;
      });
      sendResponse({ success: true, shows });
    })();
    return true;
  }

  if (message.type === "SAVE_MANUAL_OVERRIDE") {
    (async () => {
      const { tracker_overrides = {} } = await chrome.storage.local.get("tracker_overrides");
      const mediaType = message.mediaType === "movie" ? "movie" : "series";
      const entry = {
        title: message.title,
        mediaType: mediaType,
        season: mediaType === "movie" ? null : message.season,
        episode: mediaType === "movie" ? "Movie" : message.episode,
        episodeNum: mediaType === "movie" ? null : message.episodeNum
      };
      tracker_overrides[message.url] = entry;
      if (mediaType === "series") {
        const key = overrideKey(message.url);
        if (key) tracker_overrides[key] = entry;
      }
      await chrome.storage.local.set({ tracker_overrides });
      if (message.tabId) {
        chrome.tabs.sendMessage(message.tabId, { type: "REQUEST_PROGRESS_REPORT" }, () => {
          if (chrome.runtime.lastError) {
            // Ignore tabs without video frames
          }
        });
      }
      sendResponse({ success: true });
    })();
    return true;
  }
});
