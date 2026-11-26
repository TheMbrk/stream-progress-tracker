/**
 * Stream Progress Tracker - Popup Dashboard Logic (with Google Sheets Integration)
 */

let allShows = {};
let currentFilter = "watching";
let searchQuery = "";
let sheetsWebhookUrl = "";

// Time formatting helper
function formatRelativeTime(timestamp) {
  if (!timestamp) return "just now";
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return "yesterday";
  return `${diffDays}d ago`;
}

// Show toast notification
function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");
  setTimeout(() => {
    toast.classList.remove("show");
  }, 2400);
}

// Load settings and shows from chrome storage
async function loadData() {
  const data = await chrome.storage.local.get([
    "tracker_shows",
    "sheets_webhook_url",
    "minDurationSeconds",
    "lastSheetsPullAt"
  ]);

  allShows = data.tracker_shows || {};
  sheetsWebhookUrl = data.sheets_webhook_url || "";

  // Update Settings UI values
  const urlInput = document.getElementById("sheets-url-input");
  if (urlInput) urlInput.value = sheetsWebhookUrl;

  const durationInput = document.getElementById("min-duration-input");
  if (durationInput && data.minDurationSeconds) {
    durationInput.value = Math.round(data.minDurationSeconds / 60);
  }

  updateSheetsBadge();
  render();

  // If sheets connected: auto-pull if local list is empty (e.g. freshly installed on another PC)
  // or if more than 60s since last pull
  const now = Date.now();
  const lastPull = data.lastSheetsPullAt || 0;
  const isShowsEmpty = Object.keys(allShows).length === 0;

  if (sheetsWebhookUrl && (isShowsEmpty || now - lastPull > 60000)) {
    chrome.runtime.sendMessage({ type: "PULL_FROM_SHEETS" }, (res) => {
      if (res && res.success && (res.added > 0 || res.updated > 0 || isShowsEmpty)) {
        chrome.storage.local.get(["tracker_shows"], (freshData) => {
          allShows = freshData.tracker_shows || {};
          render();
        });
      }
    });
  }
}

// Update Google Sheets Connection Badge
function updateSheetsBadge() {
  const badge = document.getElementById("sheets-badge");
  if (!badge) return;

  if (sheetsWebhookUrl && sheetsWebhookUrl.startsWith("https://script.google.com/")) {
    badge.className = "badge-sheets connected";
    badge.textContent = "🟢 Sheets Connected";
  } else {
    badge.className = "badge-sheets local";
    badge.textContent = "⚪ Local Only";
  }
}

// Render cards
function render() {
  const listEl = document.getElementById("shows-list");
  listEl.innerHTML = "";

  const shows = Object.values(allShows);

  // Update tab counters
  const watchingCount = shows.filter((s) => s.status !== "completed").length;
  const completedCount = shows.filter((s) => s.status === "completed").length;
  document.getElementById("count-watching").textContent = watchingCount;
  document.getElementById("count-completed").textContent = completedCount;

  // Filter shows
  const filtered = shows.filter((show) => {
    if (currentFilter === "watching" && show.status === "completed") return false;
    if (currentFilter === "completed" && show.status !== "completed") return false;

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchTitle = (show.title || "").toLowerCase().includes(q);
      const matchEp = (show.episode || "").toLowerCase().includes(q);
      const matchAnchor = (show.sceneAnchor || "").toLowerCase().includes(q);
      return matchTitle || matchEp || matchAnchor;
    }

    return true;
  });

  // Sort by lastUpdated descending
  filtered.sort((a, b) => (b.lastUpdated || 0) - (a.lastUpdated || 0));

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📺</div>
        <div class="empty-text">
          ${
            searchQuery
              ? "No shows match your search."
              : currentFilter === "completed"
              ? "No completed shows yet."
              : "No active shows tracked yet.<br>Start watching an episode, or click <b>🎯 Track Tab</b> above to track the current page!"
          }
        </div>
      </div>
    `;
    return;
  }

  filtered.forEach((show) => {
    const card = document.createElement("div");
    card.className = "show-card";
    card.dataset.id = show.id;

    const isCompleted = show.status === "completed";
    const percent = Math.min(100, show.progressPercent || 0);
    const syncTag =
      show.syncStatus === "synced"
        ? `<span class="sync-tag" title="Synced to Google Sheet">✓ Synced</span>`
        : show.syncStatus === "error"
        ? `<span class="sync-tag sync-error" title="${escapeHtml(show.syncError || "Sync failed")}">⚠ Sync failed</span>`
        : "";

    card.innerHTML = `
      <div class="card-header">
        <span class="show-title" title="${escapeHtml(show.title)}">${escapeHtml(show.title)}</span>
        <span class="episode-tag">${escapeHtml(show.episode || "Ep 1")}</span>
      </div>

      <div class="progress-section">
        <div class="progress-bar-bg">
          <div class="progress-bar-fill" style="width: ${percent}%;"></div>
        </div>
        <div class="progress-meta">
          <span>${show.formattedTime || "00:00"} / ${show.formattedDuration || "00:00"} (${percent}%)</span>
          <div style="display: flex; gap: 6px; align-items: center;">
            ${syncTag}
            <span class="time-ago">${formatRelativeTime(show.lastUpdated)}</span>
          </div>
        </div>
      </div>

      <div class="anchor-section">
        <input 
          type="text" 
          class="anchor-input" 
          data-id="${show.id}" 
          placeholder="Add scene anchor cue (e.g. 'Hero enters the dungeon')..." 
          value="${escapeHtml(show.sceneAnchor || "")}" 
        />
      </div>

      <div class="card-actions">
        <div class="card-actions-left">
          <button class="btn btn-primary btn-resume" data-url="${escapeHtml(show.url || "")}">
            ▶ Resume
          </button>
          ${
            sheetsWebhookUrl
              ? `<button class="btn btn-secondary btn-sync-card" data-id="${show.id}" title="Sync this show to Google Sheets">
                  🔄 Sync
                </button>`
              : ""
          }
        </div>
        <div class="card-actions-right">
          <button class="btn btn-secondary btn-toggle-status" data-id="${show.id}">
            ${isCompleted ? "↺ Re-watch" : "✓ Done"}
          </button>
          <button class="btn btn-danger btn-delete" data-id="${show.id}" title="Delete show">
            ✕
          </button>
        </div>
      </div>
    `;

    listEl.appendChild(card);
  });

  attachCardListeners();
}

// Attach event listeners to card interactive elements
function attachCardListeners() {
  // Resume button
  document.querySelectorAll(".btn-resume").forEach((btn) => {
    btn.addEventListener("click", () => {
      const url = btn.dataset.url;
      if (url) {
        chrome.tabs.create({ url: url });
      }
    });
  });

  // Sync single card to Sheets
  document.querySelectorAll(".btn-sync-card").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const showId = btn.dataset.id;
      btn.textContent = "⏳...";
      const res = await chrome.runtime.sendMessage({
        type: "SYNC_SHOW_TO_SHEETS",
        showId: showId
      });
      if (res && res.success) {
        showToast("✓ Synced to Google Sheet!");
        await loadData();
      } else {
        showToast(`Sync failed: ${res.reason || res.error || "Check Webhook URL"}`);
        btn.textContent = "🔄 Sync";
      }
    });
  });

  // Scene anchor auto-save on blur / Enter
  document.querySelectorAll(".anchor-input").forEach((input) => {
    const saveAnchor = async () => {
      const showId = input.dataset.id;
      const text = input.value.trim();
      await updateShow(showId, { sceneAnchor: text });
      // If sheets connected, push updated anchor
      if (sheetsWebhookUrl) {
        chrome.runtime.sendMessage({ type: "SYNC_SHOW_TO_SHEETS", showId: showId });
      }
      showToast("Anchor saved!");
    };

    input.addEventListener("blur", saveAnchor);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        input.blur();
      }
    });
  });

  // Toggle Completed / Watching
  document.querySelectorAll(".btn-toggle-status").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const showId = btn.dataset.id;
      const show = allShows[showId];
      if (!show) return;

      const newStatus = show.status === "completed" ? "watching" : "completed";
      await updateShow(showId, { status: newStatus });
      if (sheetsWebhookUrl) {
        chrome.runtime.sendMessage({ type: "SYNC_SHOW_TO_SHEETS", showId: showId });
      }
      showToast(newStatus === "completed" ? "Marked as completed!" : "Moved to watching");
    });
  });

  // Delete show
  document.querySelectorAll(".btn-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const showId = btn.dataset.id;
      const show = allShows[showId];
      const title = show ? show.title : "this show";
      if (confirm(`Remove "${title}" from tracking?`)) {
        await deleteShow(showId);
        showToast("Show removed");
      }
    });
  });
}

// Update show properties (routed through background lock so concurrent tabs don't race)
async function updateShow(showId, updates) {
  const res = await chrome.runtime.sendMessage({
    type: "UPDATE_SHOW",
    showId,
    updates
  });
  if (res && res.success && res.shows) {
    allShows = res.shows;
    render();
  }
}

// Delete show (routed through background lock)
async function deleteShow(showId) {
  const res = await chrome.runtime.sendMessage({
    type: "DELETE_SHOW",
    showId
  });
  if (res && res.success && res.shows) {
    allShows = res.shows;
    render();
  }
}

// Generate Markdown Table representation for Obsidian Vault
function generateMarkdown() {
  const shows = Object.values(allShows);
  if (shows.length === 0) return "# TV Series Watchlist\n\nNo shows currently tracked.\n";

  const watching = shows.filter((s) => s.status !== "completed");
  const completed = shows.filter((s) => s.status === "completed");

  let md = "# TV Series Tracker\n\n";

  md += "## Currently Watching\n\n";
  if (watching.length > 0) {
    md += "| Show | Season | Episode | Progress | Scene Anchor | Resume Link | Updated |\n";
    md += "| :--- | :---: | :---: | :---: | :--- | :---: | :---: |\n";
    watching.forEach((s) => {
      const season = s.seasonString || (s.season ? `S${String(s.season).padStart(2, "0")}` : "—");
      const anchor = s.sceneAnchor ? s.sceneAnchor.replace(/\|/g, "-") : "—";
      const link = s.url ? `[Resume](${s.url})` : "—";
      const date = new Date(s.lastUpdated || Date.now()).toISOString().split("T")[0];
      md += `| **${s.title}** | ${season} | ${s.episode} | \`${s.formattedTime} / ${s.formattedDuration}\` (${s.progressPercent}%) | ${anchor} | ${link} | ${date} |\n`;
    });
  } else {
    md += "*No active shows.* \n";
  }

  if (completed.length > 0) {
    md += "\n## Completed\n\n";
    md += "| Show | Season | Final Episode | Completed Date |\n";
    md += "| :--- | :---: | :---: | :---: |\n";
    completed.forEach((s) => {
      const season = s.seasonString || (s.season ? `S${String(s.season).padStart(2, "0")}` : "—");
      const date = new Date(s.lastUpdated || Date.now()).toISOString().split("T")[0];
      md += `| **${s.title}** | ${season} | ${s.episode} | ${date} |\n`;
    });
  }

  return md;
}

// Settings Toggle & Event Handlers
document.getElementById("btn-toggle-settings").addEventListener("click", () => {
  const panel = document.getElementById("settings-panel");
  panel.classList.toggle("hidden");
});

document.getElementById("btn-close-settings").addEventListener("click", () => {
  document.getElementById("settings-panel").classList.add("hidden");
});

// Save & Connect Google Sheets Webhook
document.getElementById("btn-save-sheets").addEventListener("click", async () => {
  const input = document.getElementById("sheets-url-input");
  const statusEl = document.getElementById("sheets-test-status");
  let url = input.value.trim();

  if (!url) {
    await chrome.storage.local.remove("sheets_webhook_url");
    sheetsWebhookUrl = "";
    updateSheetsBadge();
    statusEl.innerHTML = "<span style='color: #94a3b8;'>Disconnected from Google Sheets</span>";
    showToast("Google Sheets disconnected");
    return;
  }

  // Ensure URL ends in /exec
  if (url.includes("/macros/s/") && !url.endsWith("/exec")) {
    url = url.replace(/\/+$/, "") + "/exec";
    input.value = url;
  }

  if (!url.startsWith("https://script.google.com/macros/s/")) {
    statusEl.innerHTML = "<span style='color: #f87171;'>⚠️ URL must start with https://script.google.com/macros/s/...</span>";
    return;
  }

  statusEl.innerHTML = "<span style='color: #a5b4fc;'>Testing connection...</span>";

  const res = await chrome.runtime.sendMessage({
    type: "TEST_SHEETS_WEBHOOK",
    url: url
  });

  if (res && res.success) {
    const finalUrl = res.normalizedUrl || url;
    await chrome.storage.local.set({ sheets_webhook_url: finalUrl });
    sheetsWebhookUrl = finalUrl;
    input.value = finalUrl;
    updateSheetsBadge();
    statusEl.innerHTML = "<span style='color: #a5b4fc;'>✓ Connected! Syncing shows from Google Sheet...</span>";

    // Immediate pull to load all shows and timestamps from the cloud
    const pullRes = await chrome.runtime.sendMessage({ type: "PULL_FROM_SHEETS" });
    if (pullRes && pullRes.success) {
      statusEl.innerHTML = `<span style='color: #34d399;'>✓ Connected & Synced! (${pullRes.total} shows loaded)</span>`;
      showToast(`Connected! Synced ${pullRes.total} shows`);
    } else {
      statusEl.innerHTML = "<span style='color: #34d399;'>✓ Connected & Saved!</span>";
      showToast("Google Sheets Connected!");
    }
    await loadData();
  } else {
    statusEl.innerHTML = `<span style='color: #f87171;'>⚠️ Connection failed: ${escapeHtml(res.error || "Check permissions (Who has access: Anyone)")}</span>`;
  }
});

// Minimum duration change handler
document.getElementById("min-duration-input").addEventListener("change", async (e) => {
  const minutes = Math.max(1, parseInt(e.target.value, 10) || 7);
  const seconds = minutes * 60;
  await chrome.storage.local.set({ minDurationSeconds: seconds });
  showToast(`Min video length set to ${minutes}m (Reels filtered)`);
});

// Sync All Shows (Two-Way Sync: Push local changes & Pull from Google Sheets)
document.getElementById("btn-sync-all").addEventListener("click", async () => {
  if (!sheetsWebhookUrl) {
    showToast("Please connect your Google Sheet in ⚙️ Settings first!");
    document.getElementById("settings-panel").classList.remove("hidden");
    return;
  }

  const btn = document.getElementById("btn-sync-all");
  btn.textContent = "⏳ Syncing...";
  btn.disabled = true;

  const res = await chrome.runtime.sendMessage({ type: "TWO_WAY_SYNC" });

  btn.textContent = "🔄 Sync Sheets";
  btn.disabled = false;

  if (res && res.success) {
    const pulledCount = res.total || 0;
    const pushedCount = res.pushed || 0;
    let msg = `✓ Synced! (${pulledCount} shows active`;
    if (pushedCount > 0) msg += `, ${pushedCount} pushed`;
    msg += ")";
    showToast(msg);
    await loadData();
  } else {
    showToast(`Sync failed: ${res.error || res.reason || "Check Webhook URL in settings"}`);
  }
});

// Manual "Track Current Tab" Toggle & Handler
document.getElementById("btn-track-current").addEventListener("click", async () => {
  const panel = document.getElementById("manual-track-panel");
  panel.classList.toggle("hidden");

  if (!panel.classList.contains("hidden")) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_METADATA" }, (response) => {
        if (response) {
          if (response.domTitle) {
            document.getElementById("manual-title-input").value = response.domTitle;
          } else if (response.rawTitle) {
            document.getElementById("manual-title-input").value = response.rawTitle.split(" - ")[0].trim();
          }
          if (response.domEpisode) {
            document.getElementById("manual-episode-input").value = response.domEpisode;
          }
        }
      });
    }
  }
});

document.getElementById("btn-close-manual").addEventListener("click", () => {
  document.getElementById("manual-track-panel").classList.add("hidden");
});

document.getElementById("btn-save-manual").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    showToast("No active tab found");
    return;
  }

  const title = document.getElementById("manual-title-input").value.trim();
  const season = parseInt(document.getElementById("manual-season-input").value, 10) || null;
  const epText = document.getElementById("manual-episode-input").value.trim();

  if (!title) {
    showToast("Please enter a show title");
    return;
  }

  const episodeString = epText || "Episode 1";
  const epNumMatch = epText.match(/\d+/);
  const episodeNum = epNumMatch ? parseInt(epNumMatch[0], 10) : null;

  await chrome.runtime.sendMessage({
    type: "SAVE_MANUAL_OVERRIDE",
    tabId: tab.id,
    url: tab.url,
    title: title,
    season: season,
    episode: episodeString,
    episodeNum: episodeNum
  });

  document.getElementById("manual-track-panel").classList.add("hidden");
  showToast(`🎯 Tracking "${title} ${episodeString}" on current tab!`);
});

// Copy Markdown to clipboard
document.getElementById("btn-copy-md").addEventListener("click", async () => {
  const md = generateMarkdown();
  try {
    await navigator.clipboard.writeText(md);
    showToast("📋 Markdown copied to clipboard!");
  } catch (err) {
    showToast("Failed to copy");
  }
});

// Export note as file download
document.getElementById("btn-export-file").addEventListener("click", () => {
  const md = generateMarkdown();
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "Series-Tracker.md";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("📥 Exported Series-Tracker.md");
});

// Search input
document.getElementById("search-input").addEventListener("input", (e) => {
  searchQuery = e.target.value.trim();
  render();
});

// Filter tabs
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    currentFilter = tab.dataset.filter;
    render();
  });
});

function escapeHtml(str) {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Live-update popup when another tab saves progress or finishes syncing
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.tracker_shows) {
    allShows = changes.tracker_shows.newValue || {};
    const activeEl = document.activeElement;
    if (!activeEl || !activeEl.classList.contains("anchor-input")) {
      render();
    }
  }
});

// Initialize on popup open
document.addEventListener("DOMContentLoaded", loadData);
