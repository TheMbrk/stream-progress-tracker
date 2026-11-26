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
const TIME_COLUMN = 4; // Timestamp and Duration are plain text; Sheets reads "25:41" as 25 hours otherwise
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

function getSpreadsheet() {
  if (SHEET_URL && SHEET_URL.trim().length > 0) {
    return SpreadsheetApp.openByUrl(SHEET_URL.trim());
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

// Handles POST requests from the browser extension
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ status: "error", message: "No payload received" }, 400);
    }

    const data = JSON.parse(e.postData.contents);
    const ss = getSpreadsheet();
    let sheet = ss.getSheetByName(SHEET_NAME);

    // Initialize sheet if it doesn't exist
    if (!sheet) {
      sheet = ss.insertSheet(SHEET_NAME);
      initSheetLayout(sheet);
    }

    // Ensure header row exists
    if (sheet.getLastRow() === 0) {
      initSheetLayout(sheet);
    }

    const showTitle = (data.showTitle || data.title || "").trim();
    if (!showTitle) {
      return jsonResponse({ status: "error", message: "Missing show title" }, 400);
    }

    const season = data.season ? `S${String(data.season).padStart(2, "0")}` : (data.seasonString || "—");
    const episode = data.episodeString || (data.episode ? `E${String(data.episode).padStart(2, "0")}` : "Episode 1");
    const timestamp = data.currentTimeFormatted || data.formattedTime || formatSeconds(data.currentTime);
    const duration = data.durationFormatted || data.formattedDuration || formatSeconds(data.duration);
    const progressPercent = typeof data.progressPercent === "number" ? Math.round(data.progressPercent) : 0;
    const progress = `${progressPercent}%`;
    const status = progressPercent >= 90 ? "🟢 Completed" : "🟡 Watching";
    const sceneAnchor = data.sceneAnchor || "";
    const lastWatched = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "UTC", "yyyy-MM-dd HH:mm");
    const resumeUrl = data.url || "";
    const linkFormula = resumeUrl ? `=HYPERLINK("${resumeUrl}", "▶ Resume")` : "—";

    // Scan column A to find if showTitle already exists (case-insensitive)
    const lastRow = sheet.getLastRow();
    let targetRow = -1;

    if (lastRow > 1) {
      const titles = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      const searchTitle = showTitle.toLowerCase();
      for (let i = 0; i < titles.length; i++) {
        if (String(titles[i][0]).trim().toLowerCase() === searchTitle) {
          targetRow = i + 2; // +2 for 1-based index and header row
          break;
        }
      }
    }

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
    if (targetRow > 1) {
      // Existing show: If sceneAnchor was blank in update, keep existing anchor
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
      // New show: append row
      targetRow = lastRow + 1;
      sheet.getRange(targetRow, TIME_COLUMN, 1, 2).setNumberFormat("@");
      sheet.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
      action = "inserted";
    }

    // Apply neat formatting to the data row
    const rowRange = sheet.getRange(targetRow, 1, 1, rowValues.length);
    rowRange.setVerticalAlignment("middle");
    sheet.getRange(targetRow, 2, 1, 5).setHorizontalAlignment("center");
    sheet.getRange(targetRow, 9, 1, 2).setHorizontalAlignment("center");

    return jsonResponse({
      status: "success",
      action: action,
      row: targetRow,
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

// Read all active and completed shows from the Watching tab for cross-device syncing
function getShowsFromSheet() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) return [];

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  const numRows = lastRow - 1;
  const values = sheet.getRange(2, 1, numRows, 10).getValues();
  const formulas = sheet.getRange(2, 10, numRows, 1).getFormulas();

  const shows = [];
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

    // Parse Season number
    let seasonNum = null;
    const sMatch = seasonRaw.match(/\b(?:Season|S)?\s*(\d+)\b/i);
    if (sMatch && seasonRaw !== "—") {
      seasonNum = parseInt(sMatch[1], 10);
    }

    // Parse Episode number
    let episodeNum = null;
    const epMatch = episodeRaw.match(/(?:Episode|Ep|E)\s*(\d+)/i) || episodeRaw.match(/(\d+)/);
    if (epMatch) {
      episodeNum = parseInt(epMatch[1], 10);
    }

    const currentTime = parseTimeToSeconds(timestampStr);
    const duration = parseTimeToSeconds(durationStr);

    let progressPercent = 0;
    const pMatch = progressRaw.match(/(\d+)/);
    if (pMatch) {
      progressPercent = parseInt(pMatch[1], 10);
    } else if (duration > 0) {
      progressPercent = Math.min(100, Math.round((currentTime / duration) * 100));
    }

    const isCompleted = statusRaw.toLowerCase().includes("completed") || progressPercent >= 90;

    // Extract URL from formula =HYPERLINK("...", "▶ Resume") or raw cell value
    let url = "";
    const formula = formulas[i] ? formulas[i][0] : "";
    if (formula) {
      const matchUrl = formula.match(/=HYPERLINK\(\s*["']([^"']+)["']/i);
      if (matchUrl) url = matchUrl[1];
    }
    if (!url && typeof row[9] === "string" && row[9].startsWith("http")) {
      url = row[9];
    }

    const lastUpdated = parseDateToEpoch(lastWatchedRaw);

    // Slugify title for show ID
    let showId = showTitle
      .toLowerCase()
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-");
    if (!showId) {
      showId = encodeURIComponent(showTitle);
    }

    shows.push({
      id: showId,
      title: showTitle,
      season: seasonNum,
      seasonString: seasonRaw || (seasonNum ? `S${String(seasonNum).padStart(2, "0")}` : "—"),
      episode: episodeRaw || (episodeNum ? `Episode ${episodeNum}` : "Episode 1"),
      episodeNum: episodeNum,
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

// Helper to return standardized JSON response
function jsonResponse(data, statusCode = 200) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
