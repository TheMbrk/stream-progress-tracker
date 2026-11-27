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
 */

// If using inside Extensions > Apps Script, leave SHEET_URL empty ("").
// If creating a standalone script at script.google.com, paste your Google Sheet URL here:
const SHEET_URL = ""; 

const SHEET_NAME = "Watching";
const MOVIES_SHEET_NAME = "Movies";
const TIME_COLUMN = 4; // Timestamp and Duration are plain text; Sheets reads "25:41" as 25 hours otherwise
const MOVIE_TIME_COLUMN = 2;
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

function isMovieUrl(url) {
  if (!url) return false;
  const lower = String(url).toLowerCase();
  const pathMatch = lower.match(/^https?:\/\/[^/]+([^?#]*)/);
  const path = pathMatch ? pathMatch[1] : lower;
  if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return false;
  if (/(?:^|\/)(?:movies?|films?|watch-movie)(?:\/|$)/.test(path)) return true;
  return /[?&](?:type|media)=(?:movie|film)(?:&|$)/.test(lower);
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

function findRowByTitle(sheet, title) {
  if (!sheet) return -1;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return -1;
  const titles = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  const searchTitle = title.toLowerCase();
  for (let i = 0; i < titles.length; i++) {
    if (String(titles[i][0]).trim().toLowerCase() === searchTitle) {
      return i + 2; // +2 for 1-based index and header row
    }
  }
  return -1;
}

// Handles POST requests from the browser extension
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: "error", message: "No payload received" }, 400);
    }

    const data = JSON.parse(e.postData.contents);
    const ss = getSpreadsheet();

    const showTitle = (data.showTitle || data.title || "").trim();
    if (!showTitle) {
      return jsonResponse({ status: "error", message: "Missing show title" }, 400);
    }

    const isMovie =
      data.mediaType === "movie" ||
      String(data.episodeString || "").trim().toLowerCase() === "movie" ||
      (!data.mediaType && isMovieUrl(data.url));

    const timestamp = data.currentTimeFormatted || data.formattedTime || formatSeconds(data.currentTime);
    const duration = data.durationFormatted || data.formattedDuration || formatSeconds(data.duration);
    const progressPercent = typeof data.progressPercent === "number" ? Math.round(data.progressPercent) : 0;
    const progress = `${progressPercent}%`;
    let status;
    if (data.status === "completed") {
      status = "🟢 Completed";
    } else if (data.status === "watching") {
      status = "🟡 Watching";
    } else {
      status = progressPercent >= 90 ? "🟢 Completed" : "🟡 Watching";
    }
    let sceneAnchor = data.sceneAnchor || "";
    const lastWatched = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "GMT+8", "yyyy-MM-dd HH:mm");
    const resumeUrl = data.url || "";
    const linkFormula = resumeUrl ? `=HYPERLINK("${resumeUrl}", "▶ Resume")` : "—";

    if (isMovie) {
      // If this movie previously lived in Watching (as "Episode 1"), carry over its anchor and clean up the old row
      const watchingSheet = ss.getSheetByName(SHEET_NAME);
      const oldWatchingRow = findRowByTitle(watchingSheet, showTitle);
      if (oldWatchingRow > 1) {
        if (!sceneAnchor) {
          const oldAnchor = watchingSheet.getRange(oldWatchingRow, 8).getValue();
          if (oldAnchor) sceneAnchor = String(oldAnchor);
        }
        watchingSheet.deleteRow(oldWatchingRow);
      }

      const movieSheet = ensureSheet(ss, MOVIES_SHEET_NAME, true);
      const targetRow = findRowByTitle(movieSheet, showTitle);
      const rowValues = [
        showTitle,
        timestamp,
        duration,
        progress,
        status,
        sceneAnchor,
        lastWatched,
        linkFormula
      ];

      let action = "inserted";
      let writtenRow = targetRow;
      if (targetRow > 1) {
        if (!sceneAnchor) {
          const existingAnchor = movieSheet.getRange(targetRow, 6).getValue();
          if (existingAnchor) rowValues[5] = existingAnchor;
        }
        movieSheet.getRange(targetRow, MOVIE_TIME_COLUMN, 1, 2).setNumberFormat("@");
        movieSheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
        action = "updated";
      } else {
        writtenRow = movieSheet.getLastRow() + 1;
        movieSheet.getRange(writtenRow, MOVIE_TIME_COLUMN, 1, 2).setNumberFormat("@");
        movieSheet.getRange(writtenRow, 1, 1, rowValues.length).setValues([rowValues]);
        action = "inserted";
      }

      const rowRange = movieSheet.getRange(writtenRow, 1, 1, rowValues.length);
      rowRange.setVerticalAlignment("middle");
      movieSheet.getRange(writtenRow, 2, 1, 4).setHorizontalAlignment("center");
      movieSheet.getRange(writtenRow, 7, 1, 2).setHorizontalAlignment("center");

      return jsonResponse({
        status: "success",
        action: action,
        tab: MOVIES_SHEET_NAME,
        mediaType: "movie",
        row: writtenRow,
        showTitle: showTitle,
        episode: "Movie",
        timestamp: timestamp,
        progress: progress
      });
    }

    // Series / Anime -> Watching tab
    if (data.previousMediaType === "movie") {
      const movieSheet = ss.getSheetByName(MOVIES_SHEET_NAME);
      const oldMovieRow = findRowByTitle(movieSheet, showTitle);
      if (oldMovieRow > 1) {
        if (!sceneAnchor) {
          const oldAnchor = movieSheet.getRange(oldMovieRow, 6).getValue();
          if (oldAnchor) sceneAnchor = String(oldAnchor);
        }
        movieSheet.deleteRow(oldMovieRow);
      }
    }

    const sheet = ensureSheet(ss, SHEET_NAME, false);
    const season = data.season ? `S${String(data.season).padStart(2, "0")}` : (data.seasonString || "—");
    const episode = data.episodeString || (data.episode ? `E${String(data.episode).padStart(2, "0")}` : "Episode 1");

    const targetRow = findRowByTitle(sheet, showTitle);
    const rowValues = [
      showTitle,
      season,
      episode,
      timestamp,
      duration,
      progress,
      status,
      sceneAnchor,
      lastWatched,
      linkFormula
    ];

    let action = "inserted";
    let writtenRow = targetRow;
    if (targetRow > 1) {
      if (!sceneAnchor) {
        const existingAnchor = sheet.getRange(targetRow, 8).getValue();
        if (existingAnchor) {
          rowValues[7] = existingAnchor;
        }
      }
      sheet.getRange(targetRow, TIME_COLUMN, 1, 2).setNumberFormat("@");
      sheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
      action = "updated";
    } else {
      writtenRow = sheet.getLastRow() + 1;
      sheet.getRange(writtenRow, TIME_COLUMN, 1, 2).setNumberFormat("@");
      sheet.getRange(writtenRow, 1, 1, rowValues.length).setValues([rowValues]);
      action = "inserted";
    }

    // Apply neat formatting to the data row
    const rowRange = sheet.getRange(writtenRow, 1, 1, rowValues.length);
    rowRange.setVerticalAlignment("middle");
    sheet.getRange(writtenRow, 2, 1, 5).setHorizontalAlignment("center");
    sheet.getRange(writtenRow, 9, 1, 2).setHorizontalAlignment("center");

    return jsonResponse({
      status: "success",
      action: action,
      tab: SHEET_NAME,
      mediaType: "series",
      row: writtenRow,
      showTitle: showTitle,
      episode: episode,
      timestamp: timestamp,
      progress: progress
    });

  } catch (err) {
    return jsonResponse({ status: "error", message: err.toString() }, 500);
  }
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
      time: new Date().toISOString()
    });
  } catch (err) {
    return jsonResponse({ status: "error", message: err.toString() }, 500);
  }
}

function extractHyperlinkUrl(formula, cellVal) {
  let url = "";
  if (formula) {
    const matchUrl = formula.match(/=HYPERLINK\(\s*["']([^"']+)["']/i);
    if (matchUrl) url = matchUrl[1];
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

// Read all active and completed series (Watching) and movies (Movies) for cross-device syncing
function getShowsFromSheet() {
  const ss = getSpreadsheet();
  const shows = [];

  // 1. Series / Anime from Watching tab
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (sheet && sheet.getLastRow() > 1) {
    const numRows = sheet.getLastRow() - 1;
    const values = sheet.getRange(2, 1, numRows, 10).getValues();
    const formulas = sheet.getRange(2, 10, numRows, 1).getFormulas();

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const showTitle = String(row[0] || "").trim();
      if (!showTitle) continue;

      const seasonRaw = String(row[1] || "").trim();
      const episodeRaw = String(row[2] || "").trim();
      const timestampStr = String(row[3] || "").trim();
      const durationStr = String(row[4] || "").trim();
      const progressRaw = String(row[5] || "").trim();
      const statusRaw = String(row[6] || "").trim();
      const sceneAnchor = String(row[7] || "").trim();
      const lastWatchedRaw = row[8];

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

      const currentTime = parseTimeToSeconds(timestampStr);
      const duration = parseTimeToSeconds(durationStr);
      const progressPercent = parseProgressPercent(row[5], currentTime, duration);

      const isCompleted = statusRaw.toLowerCase().includes("completed") || progressPercent >= 90;
      const url = extractHyperlinkUrl(formulas[i] ? formulas[i][0] : "", row[9]);
      const lastUpdated = parseDateToEpoch(lastWatchedRaw);
      const movieFallback = episodeRaw.toLowerCase() === "movie" || isMovieUrl(url);

      shows.push({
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
        status: isCompleted ? "completed" : "watching",
        sceneAnchor: sceneAnchor,
        url: url,
        lastUpdated: lastUpdated,
        syncStatus: "synced"
      });
    }
  }

  // 2. Movies from Movies tab
  const movieSheet = ss.getSheetByName(MOVIES_SHEET_NAME);
  if (movieSheet && movieSheet.getLastRow() > 1) {
    const numRows = movieSheet.getLastRow() - 1;
    const values = movieSheet.getRange(2, 1, numRows, 8).getValues();
    const formulas = movieSheet.getRange(2, 8, numRows, 1).getFormulas();

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const movieTitle = String(row[0] || "").trim();
      if (!movieTitle) continue;

      const timestampStr = String(row[1] || "").trim();
      const durationStr = String(row[2] || "").trim();
      const statusRaw = String(row[4] || "").trim();
      const sceneAnchor = String(row[5] || "").trim();
      const lastWatchedRaw = row[6];

      const currentTime = parseTimeToSeconds(timestampStr);
      const duration = parseTimeToSeconds(durationStr);
      const progressPercent = parseProgressPercent(row[3], currentTime, duration);

      const isCompleted = statusRaw.toLowerCase().includes("completed") || progressPercent >= 90;
      const url = extractHyperlinkUrl(formulas[i] ? formulas[i][0] : "", row[7]);
      const lastUpdated = parseDateToEpoch(lastWatchedRaw);

      shows.push({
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
        status: isCompleted ? "completed" : "watching",
        sceneAnchor: sceneAnchor,
        url: url,
        lastUpdated: lastUpdated,
        syncStatus: "synced"
      });
    }
  }

  return shows;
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

// Convert last watched date string/Date to epoch milliseconds
function parseDateToEpoch(val) {
  if (!val) return Date.now();
  if (val instanceof Date) return val.getTime();
  const str = String(val).trim();
  const d = new Date(str.replace(" ", "T"));
  if (!isNaN(d.getTime())) return d.getTime();
  const d2 = new Date(str);
  if (!isNaN(d2.getTime())) return d2.getTime();
  return Date.now();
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
