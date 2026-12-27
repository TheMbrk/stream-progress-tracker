/**
 * Stream Progress Tracker - Google Apps Script Backend (Web App)
 * 
 * Instructions:
 * 1. Open your Google Sheet (e.g. named "Series Tracker").
 * 2. In Google Sheets, go to: Extensions > Apps Script.
 *    (If you get a "file cannot be opened" error, see the multi-account fix in README).
 * 3. Delete any default code in Code.gs, paste this entire file, and click Save (💾).
 * 4. Click: Deploy > New deployment.
 * 5. Select type: "Web app" (click the gear icon).
 * 6. Set Description: "Stream Tracker Webhook".
 * 7. Set "Execute as": "Me".
 * 8. Set "Who has access": "Anyone" (allows the extension to post updates securely).
 * 9. Click "Deploy", review/grant permissions, and copy the "Web app URL".
 * 10. Paste that URL into the Stream Progress Tracker extension settings!
 *
 * Updating to a new version of this file: paste it over the old code, Save, then
 * Deploy > Manage deployments > Edit (pencil) > Version: "New version" > Deploy.
 * The Web app URL stays the same. Saving alone does not update the live web app.
 */

// If using inside Extensions > Apps Script, leave SHEET_URL empty ("").
// If creating a standalone script at script.google.com, paste your Google Sheet URL here:
const SHEET_URL = ""; 

const SHEET_NAME = "Watching";
const MOVIES_SHEET_NAME = "Movies";
const TIME_COLUMN = 4; // Timestamp and Duration are plain text; Sheets reads "25:41" as 25 hours otherwise
const MOVIE_TIME_COLUMN = 2;
const ANCHOR_COLUMN = 8;
const MOVIE_ANCHOR_COLUMN = 6;
const LAST_WATCHED_COLUMN = 9;
const MOVIE_LAST_WATCHED_COLUMN = 7;
const LAST_WATCHED_FORMAT = "yyyy-MM-dd HH:mm:ss";
const HEADERS = [
  "Show Title",
  "Season",
  "Episode",
  "Timestamp",
  "Duration",
  "Progress",
  "Status",
  "Scene Anchor",
  "Last Watched",
  "Resume Link"
];
const MOVIE_HEADERS = [
  "Movie Title",
  "Timestamp",
  "Duration",
  "Progress",
  "Status",
  "Scene Anchor",
  "Last Watched",
  "Resume Link"
];

// Shown by Settings > Connect, so the extension can tell when this script needs a redeploy.
const SCRIPT_VERSION = "1.4.1";
const LOCK_WAIT_MS = 15000;
const MIGRATION_FLAG = "movies_migrated_from_watching";
const BATCH_LIMIT = 50;

const KNOWN_SITE_NAMES =
  /^(watch online|online free|free online|fmovies|hianime|123movies|goku|bflix|solarmovie|soap2day|bilibili|zoro|youtube|popcornmovies|cinejoy|shuttletv|movy|miruro|sflix|flixhq|hurawatch|braflix|vidsrc|vidplay|watchseries|moviebox|netmirror|gomovies|yesmovies|putlocker|aniwave|9anime|gogoanime|animepahe|cinelite|atlantic|arrowtv|111flix|bingebox|7movies)(?:\.[a-z]{2,6})?$/i;

const GENERIC_TITLES =
  /^(home|tv shows?|movies?|anime|series|watch|watching|browse|search|episodes?|log in|sign in|player|video player|embed player|stream player|404|not found|page not found|error)$/i;

const PLACEHOLDER_TITLES =
  /^(loading(?:\.{1,3}|…)?|untitled|about:blank|just a moment(?:\.{1,3}|…)?|please wait(?:\.{1,3}|…)?|redirecting(?:\.{1,3}|…)?)$/i;

const BOILERPLATE_WORDS = {
  player: 1, watch: 1, watching: 1, stream: 1, streaming: 1, online: 1, free: 1,
  hd: 1, fhd: 1, uhd: 1, "4k": 1, "1080p": 1, "720p": 1, movies: 1, movie: 1, films: 1, film: 1,
  tv: 1, shows: 1, show: 1, series: 1, anime: 1, episodes: 1, episode: 1, videos: 1, video: 1,
  full: 1, best: 1, latest: 1, unlimited: 1, official: 1, site: 1, web: 1, app: 1, embed: 1,
  beta: 1, in: 1, and: 1, for: 1, on: 1, at: 1, to: 1, of: 1, the: 1, with: 1, without: 1,
  no: 1, ads: 1, sub: 1, dub: 1, subbed: 1, dubbed: 1, english: 1, eng: 1, now: 1
};

const STRONG_SITE_SIGNALS = {
  online: 1, free: 1, hd: 1, fhd: 1, uhd: 1, "4k": 1, "1080p": 1, "720p": 1,
  streaming: 1, stream: 1, watching: 1, watch: 1, embed: 1, subbed: 1, dubbed: 1, ads: 1
};

function looksLikeUrlTitle(trimmed, url) {
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/i.test(trimmed)) return true;
  if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z]{2,10})$/i.test(trimmed)) return true;
  if (url) {
    const hostMatch = String(url).toLowerCase().match(/^https?:\/\/(?:www\.)?([^/?#]+)/);
    if (hostMatch) {
      const host = hostMatch[1];
      const lower = trimmed.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
      if (lower === host || lower.indexOf(host + "/") === 0) return true;
    }
  }
  return false;
}

function isPlaceholderOrSiteTitle(title, url) {
  const trimmed = String(title || "").trim();
  if (!trimmed || trimmed.length < 2) return true;
  if (looksLikeUrlTitle(trimmed, url)) return true;
  if (GENERIC_TITLES.test(trimmed) || PLACEHOLDER_TITLES.test(trimmed) || KNOWN_SITE_NAMES.test(trimmed)) {
    return true;
  }

  const hostLabel = extractHostLabel(url);
  const squeezed = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (hostLabel.length >= 3 && squeezed === hostLabel) return true;

  const words = trimmed.toLowerCase().match(/[a-z0-9]+/g) || [];
  if (words.length === 0) return true;

  let hasSiteOrHostWord = false;
  let hasStrongSignal = false;
  let hasPlayerWord = false;
  const remainingWords = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (hostLabel.length >= 3 && i + 1 < words.length && (w + words[i + 1]) === hostLabel) {
      hasSiteOrHostWord = true;
      i++;
      continue;
    }
    if (hostLabel.length >= 3 && (w === hostLabel || w.indexOf(hostLabel) !== -1)) {
      const rest = w.replace(hostLabel, "");
      if (!rest || BOILERPLATE_WORDS[rest]) {
        hasSiteOrHostWord = true;
        continue;
      }
    }
    if (KNOWN_SITE_NAMES.test(w)) {
      hasSiteOrHostWord = true;
      continue;
    }
    if (w === "player") hasPlayerWord = true;
    if (STRONG_SITE_SIGNALS[w]) hasStrongSignal = true;
    if (!BOILERPLATE_WORDS[w]) {
      remainingWords.push(w);
    }
  }

  if (remainingWords.length === 0) {
    if (hasSiteOrHostWord || hasStrongSignal) return true;
    if (hasPlayerWord && words.some(function (w) { return w === "video" || w === "embed" || w === "stream" || w === "tv" || w === "movie" || w === "movies"; })) {
      return true;
    }
    if (/\bmovies?\s*(?:&|and)\s*tv\b/i.test(trimmed) || /\btv\s+shows?\b/i.test(trimmed)) {
      return true;
    }
  }

  return false;
}

function isMovieUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  const pathMatch = lower.match(/^https?:\/\/[^/]+([^?#]*)/);
  let path = pathMatch ? pathMatch[1] : lower;
  // Hash-routed SPAs: https://site/#watch/movie/123 keeps the real route after "#"
  const hashRoute = lower.match(/#!?((?:\/|(?:watch|tv|movies?|films?|series|shows?|anime|episodes?|play|embed)\b)[^?]*)/);
  if (hashRoute) path = path.replace(/\/+$/, "") + "/" + hashRoute[1].replace(/^\/+/, "");
  if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return false;
  if (/(?:^|\/)(?:movies?|films?|watch-movie)(?:\/|$)/.test(path)) return true;
  return /[?&](?:type|media)=(?:movie|film)(?:&|$)/.test(lower);
}

function extractHostLabel(url) {
  if (!url) return "";
  const m = String(url).toLowerCase().match(/^https?:\/\/(?:www\.)?([^/.:?#]+)/);
  return m ? m[1] : "";
}

function isSiteSegment(seg, hostLabel, url) {
  const trimmed = String(seg || "").trim();
  if (!trimmed) return false;
  if (isPlaceholderOrSiteTitle(trimmed, url)) return true;
  const stripped = trimmed.replace(/^(?:now\s+)?(?:watch(?:ing)?|stream(?:ing)?|free)\s+(?:free\s+)?(?:on\s+)?/i, "").trim();
  if (KNOWN_SITE_NAMES.test(trimmed) || KNOWN_SITE_NAMES.test(stripped)) return true;
  const squeezed = stripped.toLowerCase().replace(/[^a-z0-9]/g, "");
  return Boolean(
    hostLabel &&
      hostLabel.length >= 3 &&
      squeezed.length >= 3 &&
      (squeezed === hostLabel || (squeezed.indexOf(hostLabel) !== -1 && squeezed.length <= hostLabel.length + 10))
  );
}

function cleanSheetTitle(rawTitle, url) {
  const base = String(rawTitle || "").trim();
  if (!base || isPlaceholderOrSiteTitle(base, url)) return "";
  const hostLabel = extractHostLabel(url);
  const segments = base.split(/\s+[-–—·•]\s+|\s*\|\s*/);
  while (segments.length > 1 && isSiteSegment(segments[segments.length - 1], hostLabel, url)) {
    segments.pop();
  }
  while (segments.length > 1 && isSiteSegment(segments[0], hostLabel, url)) {
    segments.shift();
  }
  const joined = segments
    .join(" - ")
    .replace(/\b(Watch Online|Online Free|Free Online|Full Movie|Full HD|English Subbed|English Dubbed|Subbed|Dubbed)\b/gi, "")
    .replace(/^\s*(?:Now\s+)?(?:Watch(?:ing)?|Stream(?:ing)?)(?:\s+Free)?\s+(?=[A-Za-z0-9])/i, "")
    .replace(/\s+(?:Watch|Stream)\s+(?:Online|Free|Now|HD)\s*$/i, "")
    .replace(/\[.*?\]|\(.*?\)/g, "")
    .replace(/^[\s\-_:,–—·•|]+/, "")
    .replace(/[\s\-_:,–—·•|]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (joined.length < 2 || isPlaceholderOrSiteTitle(joined, url)) return "";
  return joined;
}

function getSpreadsheet() {
  if (SHEET_URL && SHEET_URL.trim().length > 0) {
    return SpreadsheetApp.openByUrl(SHEET_URL.trim());
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

function ensureSheet(ss, sheetName, isMovie) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    if (isMovie) {
      initMoviesSheetLayout(sheet);
    } else {
      initSheetLayout(sheet);
    }
  } else if (sheet.getLastRow() === 0) {
    if (isMovie) {
      initMoviesSheetLayout(sheet);
    } else {
      initSheetLayout(sheet);
    }
  }
  return sheet;
}

// First row matching any of the titles, in order (the current title, then the one before a rename).
function findRowByTitles(sheet, titles, url) {
  for (let i = 0; i < titles.length; i++) {
    if (!titles[i]) continue;
    const row = findRowByTitle(sheet, titles[i], url);
    if (row > 1) return row;
  }
  return -1;
}

// Only http(s) links reach the Sheet, and a quote can't break out of the HYPERLINK formula.
function safeResumeUrl(url) {
  const trimmed = String(url || "").trim();
  if (!/^https?:\/\/[^\s\u0000-\u001f]+$/i.test(trimmed)) return "";
  return trimmed.replace(/"/g, "%22");
}

function safeHyperlink(url) {
  const safe = safeResumeUrl(url);
  return safe ? '=HYPERLINK("' + safe + '", "▶ Resume")' : "—";
}

// A leading "=" would run as a formula, even in a text cell. The space in front stops that, and
// everything that reads the Sheet back trims it.
function plainText(value) {
  return typeof value === "string" && value.trim().charAt(0) === "=" ? " " + value.trim() : value;
}

function cellText(sheet, row, column) {
  return String(sheet.getRange(row, column).getDisplayValues()[0][0] || "").trim();
}

// The one place a show's row is written. Title, times and anchor are text cells: Sheets would
// otherwise turn "3%" into 0.03 and "25:41" into 25 hours, and the title would never match again.
function writeRow(sheet, row, rowValues) {
  const isMovie = rowValues.length === MOVIE_HEADERS.length;
  const cells = rowValues.map(function (value, i) {
    return i === rowValues.length - 1 ? value : plainText(value); // the last one is the HYPERLINK
  });
  sheet.getRange(row, 1).setNumberFormat("@");
  sheet.getRange(row, isMovie ? MOVIE_TIME_COLUMN : TIME_COLUMN, 1, 2).setNumberFormat("@");
  sheet.getRange(row, isMovie ? MOVIE_ANCHOR_COLUMN : ANCHOR_COLUMN).setNumberFormat("@");
  sheet.getRange(row, 1, 1, cells.length).setValues([cells]);

  sheet.getRange(row, 1, 1, cells.length).setVerticalAlignment("middle");
  sheet.getRange(row, 2, 1, isMovie ? 4 : 5).setHorizontalAlignment("center");
  sheet.getRange(row, isMovie ? MOVIE_LAST_WATCHED_COLUMN : LAST_WATCHED_COLUMN, 1, 2).setHorizontalAlignment("center");
}

// True when the row was saved after this payload was made, e.g. by another PC. Both sides are the
// Sheet's local time to the second, so a retry of the same update still counts as current. A row
// dated in the future (a PC with a wrong clock) never blocks anything.
function rowIsNewer(sheet, row, lastWatched, timeZone) {
  if (row <= 1) return false;
  const column = sheet.getName() === MOVIES_SHEET_NAME ? MOVIE_LAST_WATCHED_COLUMN : LAST_WATCHED_COLUMN;
  const cell = sheet.getRange(row, column).getValue();
  const saved = cell instanceof Date ? Utilities.formatDate(cell, timeZone, LAST_WATCHED_FORMAT) : String(cell || "").trim();
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(saved)) return false;
  return saved > lastWatched && saved <= Utilities.formatDate(new Date(), timeZone, LAST_WATCHED_FORMAT);
}

// A row in Watching that is really a movie: saved there before movies had their own tab.
function isMovieRowInWatching(watchingSheet, row) {
  const link = watchingSheet.getRange(row, 10);
  return (
    cellText(watchingSheet, row, 3).toLowerCase() === "movie" ||
    isMovieUrl(extractHyperlinkUrl(link.getFormulas()[0][0], link.getValue()))
  );
}

function findRowByTitle(sheet, title, url) {
  if (!sheet) return -1;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const titles = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
  const searchExact = String(title || "").trim().toLowerCase();
  const cleanedSearch = cleanSheetTitle(title, url || "");
  const searchCanonical = cleanedSearch ? slugifyTitle(cleanedSearch) : "";

  // 1. Exact case-insensitive match first
  for (let i = 0; i < titles.length; i++) {
    if (String(titles[i][0]).trim().toLowerCase() === searchExact) {
      return i + 2;
    }
  }
  // 2. Canonical normalized title match (matches e.g. "Title · SiteName" -> "Title")
  if (!searchCanonical) return -1;
  for (let i = 0; i < titles.length; i++) {
    const rowTitle = String(titles[i][0]).trim();
    if (!rowTitle) continue;
    const cleanedRow = cleanSheetTitle(rowTitle, "");
    if (cleanedRow && slugifyTitle(cleanedRow) === searchCanonical) {
      return i + 2;
    }
  }
  return -1;
}

function removeDuplicateTitleRows(sheet, keepRow, canonicalTitle, previousTitle) {
  if (!sheet || sheet.getLastRow() <= 1) return;
  const lastRow = sheet.getLastRow();
  const titles = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
  const targetSlug = slugifyTitle(canonicalTitle);
  const prevLower = String(previousTitle || "").trim().toLowerCase();

  for (let i = titles.length - 1; i >= 0; i--) {
    const rowIdx = i + 2;
    if (rowIdx === keepRow) continue;
    const raw = String(titles[i][0] || "").trim();
    if (!raw) continue;
    const isPrev = prevLower && raw.toLowerCase() === prevLower;
    const cleanedRow = cleanSheetTitle(raw, "");
    const isSameSlug = Boolean(targetSlug && cleanedRow && slugifyTitle(cleanedRow) === targetSlug);
    if (isPrev || isSameSlug) {
      sheet.deleteRow(rowIdx);
    }
  }
}

// Move any movie rows still sitting in Watching (e.g. Episode="Movie" or /movie/ URL) into Movies.
// Returns how many rows moved.
function migrateMoviesFromWatching(ss) {
  const watchingSheet = ss.getSheetByName(SHEET_NAME);
  if (!watchingSheet || watchingSheet.getLastRow() <= 1) return 0;
  let moved = 0;

  const numRows = watchingSheet.getLastRow() - 1;
  const values = watchingSheet.getRange(2, 1, numRows, 10).getValues();
  const displayValues = watchingSheet.getRange(2, 1, numRows, 10).getDisplayValues();
  const formulas = watchingSheet.getRange(2, 10, numRows, 1).getFormulas();

  for (let i = values.length - 1; i >= 0; i--) {
    const row = values[i];
    const disp = displayValues[i];
    const rawTitle = String(disp[0] || row[0] || "").trim();
    if (!rawTitle) continue;

    const episodeRaw = String(disp[2] || row[2] || "").trim();
    const url = extractHyperlinkUrl(formulas[i] ? formulas[i][0] : "", row[9]);
    const isMovieRow = episodeRaw.toLowerCase() === "movie" || isMovieUrl(url);
    if (!isMovieRow) continue;

    const movieTitle = cleanSheetTitle(rawTitle, url);
    if (!movieTitle) continue;
    const timestamp = String(disp[3] || row[3] || "00:00").trim();
    const duration = String(disp[4] || row[4] || "00:00").trim();
    const curSec = parseTimeToSeconds(timestamp);
    const durSec = parseTimeToSeconds(duration);
    const pct = parseProgressPercent(row[5], curSec, durSec);
    const progress = `${pct}%`;
    const status = String(disp[6] || row[6] || (pct >= 90 ? "🟢 Completed" : "🟡 Watching")).trim();
    let sceneAnchor = String(row[7] || "").trim();
    const lastWatchedVal = row[8] || disp[8] || "";
    const linkFormula = safeHyperlink(url);

    const movieSheet = ensureSheet(ss, MOVIES_SHEET_NAME, true);
    const existingMovieRow = findRowByTitle(movieSheet, movieTitle, url);
    const rowValues = [movieTitle, timestamp, duration, progress, status, sceneAnchor, lastWatchedVal, linkFormula];

    if (existingMovieRow > 1) {
      const existingEpoch = parseDateToEpoch(movieSheet.getRange(existingMovieRow, 7).getValue());
      const incomingEpoch = parseDateToEpoch(lastWatchedVal);
      const existingAnchor = String(movieSheet.getRange(existingMovieRow, 6).getValue() || "").trim();
      if (!rowValues[5] && existingAnchor) rowValues[5] = existingAnchor;

      if (incomingEpoch >= existingEpoch) {
        writeRow(movieSheet, existingMovieRow, rowValues);
      } else if (!existingAnchor && sceneAnchor) {
        movieSheet.getRange(existingMovieRow, MOVIE_ANCHOR_COLUMN).setNumberFormat("@").setValue(plainText(sceneAnchor));
      }
    } else {
      writeRow(movieSheet, movieSheet.getLastRow() + 1, rowValues);
    }

    SpreadsheetApp.flush(); // the movie is saved before its old row goes
    watchingSheet.deleteRow(i + 2);
    moved++;
  }
  return moved;
}

// The movie migration used to rewrite the Watching tab on every request. It now runs once per
// spreadsheet (flag in Script Properties); action "migrate" runs it again on demand.
// Call only while holding the script lock.
function runMigrationOnce(ss) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty(MIGRATION_FLAG)) return;
  try {
    migrateMoviesFromWatching(ss);
    SpreadsheetApp.flush();
  } catch (migErr) {
    return; // non-fatal: try again next time
  }
  props.setProperty(MIGRATION_FLAG, new Date().toISOString());
}

// shouldDelete(row) is optional: a last check before a matching row goes.
function deleteRowsByTitle(sheet, title, url, shouldDelete) {
  if (!sheet || sheet.getLastRow() <= 1) return 0;
  const lastRow = sheet.getLastRow();
  const titles = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
  const searchExact = String(title || "").trim().toLowerCase();
  const cleanedTarget = cleanSheetTitle(title, url || "");
  const targetSlug = cleanedTarget ? slugifyTitle(cleanedTarget) : "";
  let deleted = 0;

  for (let i = titles.length - 1; i >= 0; i--) {
    const raw = String(titles[i][0] || "").trim();
    if (!raw) continue;
    const isExact = searchExact && raw.toLowerCase() === searchExact;
    const cleanedRow = cleanSheetTitle(raw, "");
    const isSameSlug = targetSlug && cleanedRow && slugifyTitle(cleanedRow) === targetSlug;
    if ((isExact || isSameSlug) && (!shouldDelete || shouldDelete(i + 2))) {
      sheet.deleteRow(i + 2);
      deleted++;
    }
  }
  return deleted;
}

// Handles POST requests from the browser extension.
//   action "ping"        → answers with the script version, writes nothing (Settings > Connect)
//   action "migrate"     → moves movie rows out of Watching (it also runs once on its own)
//   action "delete"      → removes a show's rows
//   action "batchUpsert" → { shows: [payload, ...] }, one result per show, each echoing its clientId
//   no action            → upsert one show (the original single-show payload, still supported)
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: "error", message: "No payload received" }, 400);
    }

    const data = JSON.parse(e.postData.contents);

    if (data.action === "ping") {
      return jsonResponse({
        status: "ok",
        action: "pong",
        version: SCRIPT_VERSION,
        time: new Date().toISOString()
      });
    }

    // One writer at a time: two PCs or tabs syncing at once would otherwise both miss a row and
    // insert duplicates, or delete a row the other request had just shifted.
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(LOCK_WAIT_MS)) {
      return jsonResponse({
        status: "error",
        code: "busy",
        message: "The Sheet is busy with another sync. The extension will retry."
      });
    }

    try {
      const reply = handleWrite(getSpreadsheet(), data);
      // Sheets saves lazily. Commit before the next request gets the lock, and before answering
      // "success": a save that fails here is reported as an error and the extension retries it.
      SpreadsheetApp.flush();
      return jsonResponse(reply);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({ status: "error", message: err.toString() }, 500);
  }
}

// Every action that writes. Call only while holding the script lock.
function handleWrite(ss, data) {
  if (data.action === "migrate") {
    const moved = migrateMoviesFromWatching(ss);
    PropertiesService.getScriptProperties().setProperty(MIGRATION_FLAG, new Date().toISOString());
    return { status: "success", action: "migrated", moved: moved };
  }
  runMigrationOnce(ss);
  if (data.action === "delete") return deleteShowRows(ss, data);
  if (data.action === "batchUpsert") return batchUpsert(ss, data.shows);
  return upsertShow(ss, data);
}

// Explicit delete action (uses deleteTitle so older deployments never accidentally upsert)
function deleteShowRows(ss, data) {
  const resumeUrl = safeResumeUrl(data.url);
  const delTitle = String(data.deleteTitle || data.showTitle || data.title || "").trim();
  if (!delTitle) {
    return { status: "error", message: "Missing title to delete" };
  }
  let deletedCount = 0;
  const watchingSheet = ss.getSheetByName(SHEET_NAME);
  const movieSheet = ss.getSheetByName(MOVIES_SHEET_NAME);
  if (data.mediaType === "movie") {
    deletedCount += deleteRowsByTitle(movieSheet, delTitle, resumeUrl);
    // In Watching only a leftover movie row goes, never a series that shares the name.
    deletedCount += deleteRowsByTitle(watchingSheet, delTitle, resumeUrl, function (row) {
      return isMovieRowInWatching(watchingSheet, row);
    });
  } else if (data.mediaType === "series") {
    deletedCount += deleteRowsByTitle(watchingSheet, delTitle, resumeUrl);
  } else {
    deletedCount += deleteRowsByTitle(watchingSheet, delTitle, resumeUrl);
    deletedCount += deleteRowsByTitle(movieSheet, delTitle, resumeUrl);
  }
  return {
    status: "success",
    action: "deleted",
    showTitle: delTitle,
    deletedCount: deletedCount
  };
}

// Several shows in one request (two-way sync). A show that fails gets its own error result;
// the others still save.
function batchUpsert(ss, shows) {
  if (!Array.isArray(shows)) {
    return { status: "error", message: "batchUpsert needs a shows array" };
  }
  const results = shows.slice(0, BATCH_LIMIT).map(function (show) {
    let result;
    try {
      result = upsertShow(ss, show || {});
    } catch (err) {
      result = { status: "error", message: err.toString() };
    }
    result.clientId = show && show.clientId !== undefined ? show.clientId : null;
    return result;
  });
  return {
    status: "success",
    action: "batchUpsert",
    count: results.length,
    skipped: Math.max(0, shows.length - BATCH_LIMIT),
    results: results
  };
}

// Insert or update one show's row. Returns a plain result object; its action is "inserted",
// "updated", or "kept" when the Sheet already has newer progress for this show.
function upsertShow(ss, data) {
  const resumeUrl = safeResumeUrl(data.url);
  const rawShowTitle = String(data.showTitle || data.title || "").trim();
  const showTitle = cleanSheetTitle(rawShowTitle, resumeUrl);
  if (!showTitle || isPlaceholderOrSiteTitle(showTitle, resumeUrl)) {
    return { status: "error", message: "Ignored placeholder or missing show title" };
  }
  // Renamed in the popup: the old title finds the row, so it is updated in place.
  const previousTitle = String(data.previousTitle || "").trim();
  // Mark cleared the anchor: write it blank instead of keeping the Sheet's old one.
  // (An empty sceneAnchor alone isn't enough: a PC that hasn't pulled yet also sends "".)
  const clearAnchor = data.clearAnchor === true;

  const isMovie =
    data.mediaType === "movie" ||
    String(data.episodeString || "").trim().toLowerCase() === "movie" ||
    (!data.mediaType && isMovieUrl(resumeUrl));

  const timestamp = data.currentTimeFormatted || data.formattedTime || formatSeconds(data.currentTime);
  const duration = data.durationFormatted || data.formattedDuration || formatSeconds(data.duration);
  const progressPercent = typeof data.progressPercent === "number" ? Math.round(data.progressPercent) : 0;
  const progress = `${progressPercent}%`;
  // The extension sends the status it decided. Only a payload without one falls back to progress,
  // and then only for movies: a series is completed only when Mark clicks ✓ Done.
  let status;
  if (data.status === "completed") {
    status = "🟢 Completed";
  } else if (data.status === "watching") {
    status = "🟡 Watching";
  } else {
    status = isMovie && progressPercent >= 90 ? "🟢 Completed" : "🟡 Watching";
  }
  let sceneAnchor = data.sceneAnchor || "";
  let eventDate = data.updatedAt ? new Date(data.updatedAt) : new Date();
  if (isNaN(eventDate.getTime())) eventDate = new Date();
  const tz = ss.getSpreadsheetTimeZone() || Session.getScriptTimeZone() || "GMT+8";
  const lastWatched = Utilities.formatDate(eventDate, tz, LAST_WATCHED_FORMAT);
  const linkFormula = safeHyperlink(resumeUrl);

  const tabName = isMovie ? MOVIES_SHEET_NAME : SHEET_NAME;
  const sheet = ensureSheet(ss, tabName, isMovie);
  const titles = [showTitle, previousTitle];
  const targetRow = findRowByTitles(sheet, titles, resumeUrl);

  // The row to move out of the other tab. A movie and a series can share a name, so the title alone
  // isn't enough: either the extension says the type changed, or it is a movie left in Watching.
  const otherSheet = ss.getSheetByName(isMovie ? SHEET_NAME : MOVIES_SHEET_NAME);
  const typeChanged = data.previousMediaType === (isMovie ? "series" : "movie");
  let otherRow = isMovie || typeChanged ? findRowByTitles(otherSheet, titles, resumeUrl) : -1;
  if (otherRow > 1 && !typeChanged && !isMovieRowInWatching(otherSheet, otherRow)) otherRow = -1;

  if (rowIsNewer(sheet, targetRow, lastWatched, tz) || rowIsNewer(otherSheet, otherRow, lastWatched, tz)) {
    // Another PC saved later progress: keep it (the next pull brings it here). A rename still counts.
    if (targetRow > 1 && findRowByTitle(sheet, showTitle, resumeUrl) !== targetRow) {
      sheet.getRange(targetRow, 1).setNumberFormat("@").setValue(plainText(showTitle));
    }
    return {
      status: "success",
      action: "kept",
      mediaType: isMovie ? "movie" : "series",
      showTitle: showTitle
    };
  }

  const anchorColumn = isMovie ? MOVIE_ANCHOR_COLUMN : ANCHOR_COLUMN;
  if (!sceneAnchor && !clearAnchor) {
    if (otherRow > 1) sceneAnchor = cellText(otherSheet, otherRow, isMovie ? ANCHOR_COLUMN : MOVIE_ANCHOR_COLUMN);
    if (!sceneAnchor && targetRow > 1) sceneAnchor = cellText(sheet, targetRow, anchorColumn);
  }

  const season = data.season ? `S${String(data.season).padStart(2, "0")}` : (data.seasonString || "—");
  const episode = isMovie
    ? "Movie"
    : data.episodeString || (data.episode ? `E${String(data.episode).padStart(2, "0")}` : "Episode 1");
  const rowValues = isMovie
    ? [showTitle, timestamp, duration, progress, status, sceneAnchor, lastWatched, linkFormula]
    : [showTitle, season, episode, timestamp, duration, progress, status, sceneAnchor, lastWatched, linkFormula];

  const writtenRow = targetRow > 1 ? targetRow : sheet.getLastRow() + 1;
  writeRow(sheet, writtenRow, rowValues);
  if (otherRow > 1) {
    SpreadsheetApp.flush(); // the new row is saved before the old one goes
    otherSheet.deleteRow(otherRow);
  }
  removeDuplicateTitleRows(sheet, writtenRow, showTitle, previousTitle || rawShowTitle);

  return {
    status: "success",
    action: targetRow > 1 ? "updated" : "inserted",
    tab: tabName,
    mediaType: isMovie ? "movie" : "series",
    row: writtenRow,
    showTitle: showTitle,
    episode: episode,
    timestamp: timestamp,
    progress: progress
  };
}

// Handles GET requests (for connection testing and pulling shows back to the extension)
function doGet(e) {
  try {
    const action = e && e.parameter && e.parameter.action ? e.parameter.action : "ping";
    if (action === "getShows" || action === "pull") {
      const shows = getShowsFromSheet();
      return jsonResponse({
        status: "success",
        shows: shows,
        count: shows.length,
        time: new Date().toISOString()
      });
    }

    return jsonResponse({
      status: "ok",
      message: "Stream Progress Tracker Webhook is active and connected!",
      version: SCRIPT_VERSION,
      time: new Date().toISOString()
    });
  } catch (err) {
    return jsonResponse({ status: "error", message: err.toString() }, 500);
  }
}

function extractHyperlinkUrl(formula, cellVal) {
  let url = "";
  if (formula) {
    // Sheets escapes a quote inside a formula string as "", so read up to the first lone quote.
    const quoted = formula.match(/=HYPERLINK\(\s*"((?:[^"]|"")*)"/i);
    const singleQuoted = quoted ? null : formula.match(/=HYPERLINK\(\s*'([^']+)'/i);
    if (quoted) url = quoted[1].replace(/""/g, '"');
    else if (singleQuoted) url = singleQuoted[1];
  }
  if (!url && typeof cellVal === "string" && cellVal.startsWith("http")) {
    url = cellVal;
  }
  return url;
}

function slugifyTitle(title) {
  let id = title
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  if (!id) {
    id = encodeURIComponent(title);
  }
  return id;
}

function parseProgressPercent(val, currentTime, duration) {
  if (typeof val === "number" && !isNaN(val)) {
    if (val === 0 && currentTime > 0 && duration > 0) {
      return Math.min(100, Math.round((currentTime / duration) * 100));
    }
    return Math.min(100, Math.max(0, Math.round(val <= 1 ? val * 100 : val)));
  }
  const str = String(val || "").trim();
  const numMatch = str.match(/(\d+(?:\.\d+)?)/);
  if (numMatch) {
    const n = parseFloat(numMatch[1]);
    if (!str.includes("%") && n > 0 && n <= 1) {
      return Math.min(100, Math.round(n * 100));
    }
    return Math.min(100, Math.round(n));
  }
  if (duration > 0) {
    return Math.min(100, Math.round((currentTime / duration) * 100));
  }
  return 0;
}

function upsertPulledShow(showsById, candidate) {
  const existing = showsById[candidate.id];
  if (!existing) {
    showsById[candidate.id] = candidate;
    return;
  }
  const existingTime = existing.lastUpdated || 0;
  const candidateTime = candidate.lastUpdated || 0;
  const candidateWins =
    candidateTime > existingTime ||
    (candidateTime === existingTime && (candidate.currentTime || 0) >= (existing.currentTime || 0));
  const winner = candidateWins ? candidate : existing;
  const loser = candidateWins ? existing : candidate;
  showsById[candidate.id] = {
    ...loser,
    ...winner,
    sceneAnchor: winner.sceneAnchor || loser.sceneAnchor || "",
    url: winner.url || loser.url || ""
  };
}

// The Status column is the truth on pull (Mark may have moved a show back to Watching by hand).
// Only a blank cell falls back to progress, and only for movies: a series at 90% is still Watching.
function statusFromSheet(statusRaw, isMovie, progressPercent) {
  const s = String(statusRaw || "").toLowerCase();
  if (s.indexOf("completed") !== -1) return "completed";
  if (s.indexOf("watching") !== -1) return "watching";
  return isMovie && progressPercent >= 90 ? "completed" : "watching";
}

// Read all active and completed series (Watching) and movies (Movies) for cross-device syncing
function getShowsFromSheet() {
  const ss = getSpreadsheet();
  const showsById = {};

  // The one-time movie migration writes, so it needs the lock; a busy Sheet just skips it this time.
  if (!PropertiesService.getScriptProperties().getProperty(MIGRATION_FLAG)) {
    const lock = LockService.getScriptLock();
    if (lock.tryLock(5000)) {
      try {
        runMigrationOnce(ss);
      } finally {
        lock.releaseLock();
      }
    }
  }

  // 1. Series / Anime from Watching tab
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (sheet && sheet.getLastRow() > 1) {
    const numRows = sheet.getLastRow() - 1;
    const values = sheet.getRange(2, 1, numRows, 10).getValues();
    const displayValues = sheet.getRange(2, 1, numRows, 10).getDisplayValues();
    const formulas = sheet.getRange(2, 10, numRows, 1).getFormulas();

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const disp = displayValues[i];
      const rawTitle = String(disp[0] || row[0] || "").trim();
      if (!rawTitle) continue;

      const url = extractHyperlinkUrl(formulas[i] ? formulas[i][0] : "", row[9]);
      const showTitle = cleanSheetTitle(rawTitle, url);
      if (!showTitle) continue;

      const seasonRaw = String(disp[1] || row[1] || "").trim();
      const episodeRaw = String(disp[2] || row[2] || "").trim();
      const timestampStr = String(disp[3] || row[3] || "").trim();
      const durationStr = String(disp[4] || row[4] || "").trim();
      const statusRaw = String(disp[6] || row[6] || "").trim();
      const sceneAnchor = String(row[7] || "").trim();
      const lastWatchedRaw = row[8] || disp[8];

      let seasonNum = null;
      const sMatch = seasonRaw.match(/\b(?:Season|S)?\s*(\d+)\b/i);
      if (sMatch && seasonRaw !== "—") {
        seasonNum = parseInt(sMatch[1], 10);
      }

      let episodeNum = null;
      const epMatch = episodeRaw.match(/(?:Episode|Ep|E)\s*(\d+)/i) || episodeRaw.match(/(\d+)/);
      if (epMatch) {
        episodeNum = parseInt(epMatch[1], 10);
      }

      const currentTime = parseTimeToSeconds(timestampStr || row[3]);
      const duration = parseTimeToSeconds(durationStr || row[4]);
      const progressPercent = parseProgressPercent(row[5] !== "" ? row[5] : disp[5], currentTime, duration);

      const lastUpdated = parseDateToEpoch(lastWatchedRaw);
      const movieFallback = episodeRaw.toLowerCase() === "movie" || isMovieUrl(url);
      const status = statusFromSheet(statusRaw, movieFallback, progressPercent);

      upsertPulledShow(showsById, {
        id: slugifyTitle(showTitle),
        title: showTitle,
        mediaType: movieFallback ? "movie" : "series",
        season: movieFallback ? null : seasonNum,
        seasonString: movieFallback ? "—" : (seasonRaw || (seasonNum ? `S${String(seasonNum).padStart(2, "0")}` : "—")),
        episode: movieFallback ? "Movie" : (episodeRaw || (episodeNum ? `Episode ${episodeNum}` : "Episode 1")),
        episodeNum: movieFallback ? null : episodeNum,
        currentTime: currentTime,
        formattedTime: timestampStr || formatSeconds(currentTime),
        duration: duration,
        formattedDuration: durationStr || formatSeconds(duration),
        progressPercent: progressPercent,
        status: status,
        episodeCompleted: !movieFallback && status !== "completed" && progressPercent >= 90,
        sceneAnchor: sceneAnchor,
        url: url,
        lastUpdated: lastUpdated,
        unmigratedInWatching: movieFallback,
        syncStatus: movieFallback ? "pending" : "synced"
      });
    }
  }

  // 2. Movies from Movies tab
  const movieSheet = ss.getSheetByName(MOVIES_SHEET_NAME);
  if (movieSheet && movieSheet.getLastRow() > 1) {
    const numRows = movieSheet.getLastRow() - 1;
    const values = movieSheet.getRange(2, 1, numRows, 8).getValues();
    const displayValues = movieSheet.getRange(2, 1, numRows, 8).getDisplayValues();
    const formulas = movieSheet.getRange(2, 8, numRows, 1).getFormulas();

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const disp = displayValues[i];
      const rawMovieTitle = String(disp[0] || row[0] || "").trim();
      if (!rawMovieTitle) continue;

      const url = extractHyperlinkUrl(formulas[i] ? formulas[i][0] : "", row[7]);
      const movieTitle = cleanSheetTitle(rawMovieTitle, url);
      if (!movieTitle) continue;

      const timestampStr = String(disp[1] || row[1] || "").trim();
      const durationStr = String(disp[2] || row[2] || "").trim();
      const statusRaw = String(disp[4] || row[4] || "").trim();
      const sceneAnchor = String(row[5] || "").trim();
      const lastWatchedRaw = row[6] || disp[6];

      const currentTime = parseTimeToSeconds(timestampStr || row[1]);
      const duration = parseTimeToSeconds(durationStr || row[2]);
      const progressPercent = parseProgressPercent(row[3] !== "" ? row[3] : disp[3], currentTime, duration);

      const lastUpdated = parseDateToEpoch(lastWatchedRaw);

      upsertPulledShow(showsById, {
        id: slugifyTitle(movieTitle),
        title: movieTitle,
        mediaType: "movie",
        season: null,
        seasonString: "—",
        episode: "Movie",
        episodeNum: null,
        currentTime: currentTime,
        formattedTime: timestampStr || formatSeconds(currentTime),
        duration: duration,
        formattedDuration: durationStr || formatSeconds(duration),
        progressPercent: progressPercent,
        status: statusFromSheet(statusRaw, true, progressPercent),
        episodeCompleted: false,
        sceneAnchor: sceneAnchor,
        url: url,
        lastUpdated: lastUpdated,
        syncStatus: "synced"
      });
    }
  }

  return Object.keys(showsById).map(function (k) { return showsById[k]; });
}

// Convert MM:SS or HH:MM:SS or Date/Number to total seconds
function parseTimeToSeconds(val) {
  if (!val) return 0;
  if (typeof val === "number") return Math.round(val);
  if (val instanceof Date) {
    return val.getHours() * 3600 + val.getMinutes() * 60 + val.getSeconds();
  }
  const str = String(val).trim();
  const parts = str.split(":").map(function (p) { return parseInt(p, 10); });
  if (parts.some(isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

// Convert last watched date string/Date to epoch milliseconds (0 when blank/invalid so stale rows never win)
function parseDateToEpoch(val) {
  if (!val) return 0;
  if (val instanceof Date) return isNaN(val.getTime()) ? 0 : val.getTime();
  if (typeof val === "number" && !isNaN(val)) {
    return val > 1e11 ? Math.round(val) : Math.round((val - 25569) * 86400 * 1000);
  }
  const str = String(val).trim();
  if (!str) return 0;
  const d = new Date(str.replace(" ", "T"));
  if (!isNaN(d.getTime())) return d.getTime();
  const d2 = new Date(str);
  if (!isNaN(d2.getTime())) return d2.getTime();
  return 0;
}

// Format seconds into MM:SS or HH:MM:SS
function formatSeconds(totalSec) {
  if (!totalSec || isNaN(totalSec)) return "00:00";
  const s = Math.floor(totalSec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

// Initialize sheet headers and styling
function initSheetLayout(sheet) {
  sheet.clear();
  sheet.appendRow(HEADERS);

  const headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
  headerRange.setBackground("#0f172a"); // Dark slate background
  headerRange.setFontColor("#f8fafc"); // White text
  headerRange.setFontWeight("bold");
  headerRange.setFontFamily("Roboto");
  headerRange.setHorizontalAlignment("center");
  headerRange.setVerticalAlignment("middle");
  sheet.setRowHeight(1, 38);

  sheet.setColumnWidth(1, 220); // Title
  sheet.setColumnWidth(2, 80);  // Season
  sheet.setColumnWidth(3, 110); // Episode
  sheet.setColumnWidth(4, 95);  // Timestamp
  sheet.setColumnWidth(5, 95);  // Duration
  sheet.setColumnWidth(6, 85);  // Progress
  sheet.setColumnWidth(7, 120); // Status
  sheet.setColumnWidth(8, 220); // Scene Anchor
  sheet.setColumnWidth(9, 140); // Last Watched
  sheet.setColumnWidth(10, 110); // Resume Link

  sheet.setFrozenRows(1);
}

// Initialize Movies sheet headers and styling
function initMoviesSheetLayout(sheet) {
  sheet.clear();
  sheet.appendRow(MOVIE_HEADERS);

  const headerRange = sheet.getRange(1, 1, 1, MOVIE_HEADERS.length);
  headerRange.setBackground("#451a03"); // Warm amber-dark header to distinguish Movies from Watching
  headerRange.setFontColor("#fef3c7");
  headerRange.setFontWeight("bold");
  headerRange.setFontFamily("Roboto");
  headerRange.setHorizontalAlignment("center");
  headerRange.setVerticalAlignment("middle");
  sheet.setRowHeight(1, 38);

  sheet.setColumnWidth(1, 240); // Movie Title
  sheet.setColumnWidth(2, 95);  // Timestamp
  sheet.setColumnWidth(3, 95);  // Duration
  sheet.setColumnWidth(4, 85);  // Progress
  sheet.setColumnWidth(5, 120); // Status
  sheet.setColumnWidth(6, 220); // Scene Anchor
  sheet.setColumnWidth(7, 140); // Last Watched
  sheet.setColumnWidth(8, 110); // Resume Link

  sheet.setFrozenRows(1);
}

// Helper to return standardized JSON response
function jsonResponse(data, statusCode = 200) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
