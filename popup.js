/**
 * Stream Progress Tracker - Popup Dashboard Logic (with Google Sheets Integration)
 */

let allShows = {};
let currentFilter = "watching";
let currentMediaFilter = "all";
let manualMediaType = "series";
let searchQuery = "";
let sheetsWebhookUrl = "";
let editingShowId = null; // card open in ✏️ edit mode
let editDraft = null; // what Mark has typed there so far (survives re-renders)
let tabStatusTimer = null;

function isMovieShow(show) {
  return show && (show.mediaType === "movie" || String(show.episode || "").toLowerCase() === "movie");
}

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
async function loadData(options = {}) {
  const isInitial = Boolean(options && options.initial);
  const data = await chrome.storage.local.get([
    "tracker_shows",
    "sheets_webhook_url",
    "minDurationSeconds",
    "lastSheetsPullAt",
    "auto_track_video_sites",
    "tracker_ignored_sites"
  ]);

  allShows = data.tracker_shows || {};
  sheetsWebhookUrl = data.sheets_webhook_url || "";

  const autoTrackBox = document.getElementById("auto-track-video-sites");
  if (autoTrackBox) autoTrackBox.checked = Boolean(data.auto_track_video_sites);
  renderIgnoredSites(data.tracker_ignored_sites || []);

  // Update Settings UI values
  const urlInput = document.getElementById("sheets-url-input");
  if (urlInput) urlInput.value = sheetsWebhookUrl;

  const durationInput = document.getElementById("min-duration-input");
  if (durationInput && data.minDurationSeconds) {
    durationInput.value = Math.round(data.minDurationSeconds / 60);
  }

  updateSheetsBadge();
  render();

  if (!isInitial) return;

  // 1. Ask open streaming tabs for their live right-now <video> timestamp so the popup is never 8s stale
  chrome.runtime.sendMessage({ type: "FLUSH_OPEN_TABS", forceSync: false }, (flushRes) => {
    if (chrome.runtime.lastError) return;
    if (flushRes && flushRes.success && flushRes.shows) {
      allShows = flushRes.shows;
      render();
    }

    // 2. Auto-pull from Google Sheets if local list is empty or >60s since last pull
    const now = Date.now();
    const lastPull = data.lastSheetsPullAt || 0;
    const isShowsEmpty = Object.keys(allShows).length === 0;

    if (sheetsWebhookUrl && (isShowsEmpty || now - lastPull > 60000)) {
      chrome.runtime.sendMessage({ type: "PULL_FROM_SHEETS" }, (res) => {
        if (chrome.runtime.lastError) return;
        if (res && res.success && res.shows) {
          allShows = res.shows;
          render();
        }
      });
    }
  });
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

// Re-render without jumping: live progress updates re-draw the list every few seconds.
function render() {
  const scroller = document.scrollingElement || document.documentElement;
  const saved = { body: document.body.scrollTop, root: scroller.scrollTop };
  captureEditDraft();
  renderList();
  document.body.scrollTop = saved.body;
  scroller.scrollTop = saved.root;
}

// ✏️ edit form helpers
function readEditForm(form) {
  return {
    id: form.dataset.id,
    title: form.querySelector(".edit-title").value,
    mediaType: form.querySelector(".edit-type").value,
    season: form.querySelector(".edit-season").value,
    episodeNum: form.querySelector(".edit-episode").value,
    url: form.querySelector(".edit-url").value
  };
}

function captureEditDraft() {
  const form = document.querySelector(".edit-form");
  if (form) editDraft = readEditForm(form);
}

function editFormHtml(show) {
  const d =
    editDraft && editDraft.id === show.id
      ? editDraft
      : {
          title: show.title || "",
          mediaType: isMovieShow(show) ? "movie" : "series",
          season: show.season || "",
          episodeNum: show.episodeNum || "",
          url: show.url || ""
        };
  const movie = d.mediaType === "movie";
  return `
    <div class="edit-form" data-id="${escapeHtml(show.id)}">
      <div class="edit-form-title">✏️ Edit</div>
      <input type="text" class="edit-title" value="${escapeHtml(String(d.title))}" placeholder="Title" />
      <div class="edit-row">
        <select class="edit-type" aria-label="Series or movie">
          <option value="series"${movie ? "" : " selected"}>📺 Series</option>
          <option value="movie"${movie ? " selected" : ""}>🎬 Movie</option>
        </select>
        <input type="number" class="edit-season${movie ? " hidden" : ""}" min="1" placeholder="Season" title="Season" aria-label="Season" value="${escapeHtml(String(d.season))}" />
        <input type="number" class="edit-episode${movie ? " hidden" : ""}" min="1" placeholder="Episode" title="Episode" aria-label="Episode" value="${escapeHtml(String(d.episodeNum))}" />
      </div>
      <input type="url" class="edit-url" value="${escapeHtml(String(d.url))}" placeholder="Resume link (https://...)" title="Resume link" aria-label="Resume link" />
      <div class="edit-actions">
        <button class="btn btn-secondary btn-edit-cancel">Cancel</button>
        <button class="btn btn-primary btn-edit-save">Save</button>
      </div>
    </div>
  `;
}

function closeEdit() {
  editingShowId = null;
  editDraft = null;
  render();
}

async function saveEdit(form) {
  const draft = readEditForm(form);
  const saveBtn = form.querySelector(".btn-edit-save");
  saveBtn.disabled = true;
  const res = await chrome.runtime.sendMessage({
    type: "EDIT_SHOW",
    showId: draft.id,
    edits: {
      title: draft.title,
      mediaType: draft.mediaType,
      season: draft.season,
      episodeNum: draft.episodeNum,
      url: draft.url
    }
  });
  if (!res || !res.success) {
    saveBtn.disabled = false;
    showToast((res && res.reason) || "Couldn't save the edit");
    return;
  }
  editingShowId = null;
  editDraft = null;
  allShows = res.shows || allShows;
  render();
  const synced = res.sync && res.sync.success;
  showToast(sheetsWebhookUrl && !synced ? "✏️ Saved locally — Sheet sync failed, will retry" : "✏️ Saved");
}

// Render cards
function renderList() {
  const listEl = document.getElementById("shows-list");
  listEl.innerHTML = "";

  const shows = Object.values(allShows);

  // Update tab counters
  const watchingCount = shows.filter((s) => s.status !== "completed").length;
  const completedCount = shows.filter((s) => s.status === "completed").length;
  document.getElementById("count-watching").textContent = watchingCount;
  document.getElementById("count-completed").textContent = completedCount;

  // Status-filtered list (used for media type chip counters)
  const statusFiltered = shows.filter((show) => {
    if (currentFilter === "watching" && show.status === "completed") return false;
    if (currentFilter === "completed" && show.status !== "completed") return false;
    return true;
  });

  const seriesCount = statusFiltered.filter((s) => !isMovieShow(s)).length;
  const movieCount = statusFiltered.filter((s) => isMovieShow(s)).length;
  const seriesCountEl = document.getElementById("count-series");
  const moviesCountEl = document.getElementById("count-movies");
  if (seriesCountEl) seriesCountEl.textContent = seriesCount;
  if (moviesCountEl) moviesCountEl.textContent = movieCount;

  // Filter shows by status, media type, and search
  const filtered = statusFiltered.filter((show) => {
    const movie = isMovieShow(show);
    if (currentMediaFilter === "series" && movie) return false;
    if (currentMediaFilter === "movie" && !movie) return false;

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchTitle = (show.title || "").toLowerCase().includes(q);
      const matchEp = (show.episode || "").toLowerCase().includes(q);
      const matchAnchor = (show.sceneAnchor || "").toLowerCase().includes(q);
      const matchType = (movie ? "movie" : "series").includes(q);
      return matchTitle || matchEp || matchAnchor || matchType;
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

    if (show.id === editingShowId) {
      card.classList.add("editing");
      card.innerHTML = editFormHtml(show);
      listEl.appendChild(card);
      return;
    }

    const isCompleted = show.status === "completed";
    const computedPercent =
      show.duration > 0 && show.currentTime > 0
        ? Math.min(100, Math.round((show.currentTime / show.duration) * 100))
        : 0;
    const percent = Math.min(100, show.progressPercent > 0 ? show.progressPercent : computedPercent);
    const syncTag =
      show.syncStatus === "synced"
        ? `<span class="sync-tag" title="Synced to Google Sheet">✓ Synced</span>`
        : show.syncStatus === "error"
        ? `<span class="sync-tag sync-error" title="${escapeHtml(show.syncError || "Sync failed")}">⚠ Sync failed</span>`
        : sheetsWebhookUrl && show.syncStatus === "pending"
        ? `<span class="sync-tag sync-pending" title="Saved locally — syncs to Sheet on pause or every 3m">• Local</span>`
        : "";

    const isMovie = isMovieShow(show);
    const badgeClass = isMovie ? "episode-tag movie-tag" : "episode-tag";
    const badgeText = isMovie ? "🎬 Movie" : (show.episode || "Ep 1");
    const badgeTitle = isMovie ? "Click to switch to Series" : "Click to switch to Movie";

    // Series hit 90%: the episode is done but the show stays in Watching until ✓ Done.
    const episodeDone = !isMovie && !isCompleted && Boolean(show.episodeCompleted);
    const epDonePill = episodeDone ? `<span class="ep-done-pill" title="This episode was watched to 90%+">Ep Done</span>` : "";
    const nextEpButton =
      !isMovie && !isCompleted
        ? `<button class="btn btn-secondary btn-next-ep${episodeDone ? " ready" : ""}" data-id="${show.id}" title="Move to the next episode at 00:00">+1 Ep</button>`
        : "";

    card.innerHTML = `
      <div class="card-header">
        <span class="show-title" title="${escapeHtml(show.title)}">${escapeHtml(show.title)}</span>
        <button class="card-edit-btn btn-edit" data-id="${escapeHtml(show.id)}" title="Edit title, type, season, episode and resume link">✏️</button>
        ${epDonePill}
        <span class="${badgeClass}" data-id="${show.id}" title="${badgeTitle}">${escapeHtml(badgeText)}</span>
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
          ${nextEpButton}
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
  // Resume: focuses the tab if that page is already open, otherwise opens it
  document.querySelectorAll(".btn-resume").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const url = btn.dataset.url;
      if (!url) {
        showToast("No resume link saved for this show");
        return;
      }
      const res = await chrome.runtime.sendMessage({ type: "OPEN_RESUME", url });
      if (!res || !res.success) showToast((res && res.reason) || "Couldn't open the link");
    });
  });

  // ✏️ edit
  document.querySelectorAll(".btn-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      editingShowId = btn.dataset.id;
      editDraft = null;
      render();
      const input = document.querySelector(".edit-form .edit-title");
      if (input) input.focus();
    });
  });

  const editForm = document.querySelector(".edit-form");
  if (editForm) {
    editForm.querySelector(".edit-type").addEventListener("change", (e) => {
      const movie = e.target.value === "movie";
      editForm.querySelector(".edit-season").classList.toggle("hidden", movie);
      editForm.querySelector(".edit-episode").classList.toggle("hidden", movie);
    });
    editForm.querySelector(".btn-edit-cancel").addEventListener("click", closeEdit);
    editForm.querySelector(".btn-edit-save").addEventListener("click", () => saveEdit(editForm));
    editForm.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.tagName === "INPUT") saveEdit(editForm);
    });
  }

  // +1 Ep: next episode at 00:00, synced right away
  document.querySelectorAll(".btn-next-ep").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      const res = await chrome.runtime.sendMessage({ type: "ADVANCE_EPISODE", showId: btn.dataset.id });
      if (!res || !res.success) {
        btn.disabled = false;
        showToast(`Couldn't advance: ${(res && (res.reason || res.error)) || "unknown error"}`);
        return;
      }
      allShows = res.shows || allShows;
      render();
      const synced = res.sync && res.sync.success;
      showToast(
        sheetsWebhookUrl && !synced
          ? `▶ Now on ${res.show.episode} (saved locally — Sheet sync failed, will retry)`
          : `▶ Now on ${res.show.episode}`
      );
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
      const previous = ((allShows[showId] && allShows[showId].sceneAnchor) || "").trim();
      if (text === previous) return; // unchanged: no write, no sync
      // Emptying a saved anchor is a real clear: the Sheet's copy is blanked too.
      await updateShow(showId, { sceneAnchor: text, clearAnchorPending: !text });
      // If sheets connected, push updated anchor
      if (sheetsWebhookUrl) {
        chrome.runtime.sendMessage({ type: "SYNC_SHOW_TO_SHEETS", showId: showId });
      }
      showToast(text ? "Anchor saved!" : "Anchor cleared");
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

  // Toggle Series / Movie by clicking the badge
  document.querySelectorAll(".episode-tag").forEach((tag) => {
    tag.addEventListener("click", async () => {
      const showId = tag.dataset.id;
      const show = allShows[showId];
      if (!show) return;

      const currentlyMovie = isMovieShow(show);
      const nextType = currentlyMovie ? "series" : "movie";
      const updates =
        nextType === "movie"
          ? {
              mediaType: "movie",
              previousMediaType: "series",
              season: null,
              seasonString: "—",
              episode: "Movie",
              episodeNum: null,
              syncStatus: "pending"
            }
          : {
              mediaType: "series",
              previousMediaType: "movie",
              episode: "Episode 1",
              episodeNum: 1,
              syncStatus: "pending"
            };

      await updateShow(showId, updates);
      if (sheetsWebhookUrl) {
        chrome.runtime.sendMessage({ type: "SYNC_SHOW_TO_SHEETS", showId: showId });
      }
      showToast(nextType === "movie" ? `🎬 Marked "${show.title}" as Movie` : `📺 Marked "${show.title}" as Series`);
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
  if (shows.length === 0) return "# Watchlist\n\nNo series or movies currently tracked.\n";

  const series = shows.filter((s) => !isMovieShow(s));
  const movies = shows.filter((s) => isMovieShow(s));
  const watchingSeries = series.filter((s) => s.status !== "completed");
  const completedSeries = series.filter((s) => s.status === "completed");

  let md = "# Stream Progress Tracker\n\n";

  md += "## Series — Currently Watching\n\n";
  if (watchingSeries.length > 0) {
    md += "| Show | Season | Episode | Progress | Scene Anchor | Resume Link | Updated |\n";
    md += "| :--- | :---: | :---: | :---: | :--- | :---: | :---: |\n";
    watchingSeries.forEach((s) => {
      const season = s.seasonString || (s.season ? `S${String(s.season).padStart(2, "0")}` : "—");
      const anchor = s.sceneAnchor ? s.sceneAnchor.replace(/\|/g, "-") : "—";
      const link = s.url ? `[Resume](${s.url})` : "—";
      const date = new Date(s.lastUpdated || Date.now()).toISOString().split("T")[0];
      md += `| **${s.title}** | ${season} | ${s.episode} | \`${s.formattedTime} / ${s.formattedDuration}\` (${s.progressPercent}%) | ${anchor} | ${link} | ${date} |\n`;
    });
  } else {
    md += "*No active series.*\n";
  }

  if (completedSeries.length > 0) {
    md += "\n## Series — Completed\n\n";
    md += "| Show | Season | Final Episode | Completed Date |\n";
    md += "| :--- | :---: | :---: | :---: |\n";
    completedSeries.forEach((s) => {
      const season = s.seasonString || (s.season ? `S${String(s.season).padStart(2, "0")}` : "—");
      const date = new Date(s.lastUpdated || Date.now()).toISOString().split("T")[0];
      md += `| **${s.title}** | ${season} | ${s.episode} | ${date} |\n`;
    });
  }

  if (movies.length > 0) {
    md += "\n## Movies\n\n";
    md += "| Movie | Progress | Status | Scene Anchor | Resume Link | Updated |\n";
    md += "| :--- | :---: | :---: | :--- | :---: | :---: |\n";
    movies.forEach((m) => {
      const anchor = m.sceneAnchor ? m.sceneAnchor.replace(/\|/g, "-") : "—";
      const link = m.url ? `[Resume](${m.url})` : "—";
      const status = m.status === "completed" ? "Completed" : "Watching";
      const date = new Date(m.lastUpdated || Date.now()).toISOString().split("T")[0];
      md += `| **${m.title}** | \`${m.formattedTime} / ${m.formattedDuration}\` (${m.progressPercent}%) | ${status} | ${anchor} | ${link} | ${date} |\n`;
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

    // The script reports its version from 1.4.0 on; an older one still works but lacks the lock,
    // ping and batch sync until it is redeployed.
    const versionNote = res.scriptVersion
      ? ` · Apps Script v${escapeHtml(res.scriptVersion)}`
      : "";
    const outdatedNote = res.scriptVersion
      ? ""
      : "<br><span style='color: #fbbf24;'>⚠ This Apps Script is older than v1.4.0. Paste the new google-apps-script.js, then Deploy → Manage deployments → New version.</span>";

    // Immediate pull to load all shows and timestamps from the cloud
    const pullRes = await chrome.runtime.sendMessage({ type: "PULL_FROM_SHEETS" });
    if (pullRes && pullRes.success) {
      statusEl.innerHTML = `<span style='color: #34d399;'>✓ Connected & Synced! (${pullRes.total} shows loaded${versionNote})</span>${outdatedNote}`;
      showToast(`Connected! Synced ${pullRes.total} shows`);
    } else {
      statusEl.innerHTML = `<span style='color: #34d399;'>✓ Connected & Saved!${versionNote}</span>${outdatedNote}`;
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

// YouTube/Twitch opt-in (default off: a long podcast with "Episode 12" in its title isn't a series)
document.getElementById("auto-track-video-sites").addEventListener("change", async (e) => {
  await chrome.storage.local.set({ auto_track_video_sites: e.target.checked });
  showToast(e.target.checked ? "YouTube/Twitch videos will be auto-tracked" : "YouTube/Twitch: Track Tab only");
});

// Ignored Sites list
function renderIgnoredSites(sites) {
  const list = document.getElementById("ignored-sites-list");
  if (!list) return;
  list.innerHTML = "";
  if (!sites.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No ignored sites.";
    list.appendChild(empty);
    return;
  }
  sites.forEach((site) => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = site;
    const remove = document.createElement("button");
    remove.textContent = "✕";
    remove.title = `Track ${site} again`;
    remove.addEventListener("click", () => setSiteIgnored(site, false));
    item.append(name, remove);
    list.appendChild(item);
  });
}

async function setSiteIgnored(site, ignored) {
  const res = await chrome.runtime.sendMessage({ type: "SET_SITE_IGNORED", site, ignored });
  if (!res || !res.success) {
    showToast((res && res.reason) || "Couldn't update Ignored Sites");
    return null;
  }
  renderIgnoredSites(res.sites);
  showToast(ignored ? `🚫 Ignoring ${res.host}` : `${res.host} will be tracked again`);
  return res;
}

document.getElementById("btn-add-ignored-site").addEventListener("click", async () => {
  const input = document.getElementById("ignored-site-input");
  if (await setSiteIgnored(input.value, true)) input.value = "";
});

document.getElementById("ignored-site-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("btn-add-ignored-site").click();
});

document.getElementById("btn-ignore-current-site").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/i.test(tab.url || "")) {
    showToast("This tab isn't a website");
    return;
  }
  await setSiteIgnored(tab.url, true);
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

// Set manual track media type UI state
function setManualMediaType(type) {
  manualMediaType = type === "movie" ? "movie" : "series";
  document.querySelectorAll("#manual-type-toggle .type-toggle-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.type === manualMediaType);
  });
  const seriesFields = document.getElementById("manual-series-fields");
  const titleInput = document.getElementById("manual-title-input");
  if (seriesFields) seriesFields.classList.toggle("hidden", manualMediaType === "movie");
  if (titleInput) {
    titleInput.placeholder = manualMediaType === "movie"
      ? "Movie Title (e.g. The 12 Year-Old Captain)"
      : "Series Title (e.g. Silver Thistle)";
  }
}

document.querySelectorAll("#manual-type-toggle .type-toggle-btn").forEach((btn) => {
  btn.addEventListener("click", () => setManualMediaType(btn.dataset.type));
});

// Track Tab panel, pre-filled by the same parser that tracks (title, type, season, episode)
async function openTrackPanel() {
  document.getElementById("manual-track-panel").classList.remove("hidden");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const prefill = await chrome.runtime.sendMessage({
    type: "GET_TRACK_PREFILL",
    tabId: tab.id,
    url: tab.url || "",
    tabTitle: tab.title || ""
  });
  if (!prefill) return;
  setManualMediaType(prefill.mediaType);
  if (prefill.title) document.getElementById("manual-title-input").value = prefill.title;
  document.getElementById("manual-season-input").value = prefill.season || "";
  document.getElementById("manual-episode-input").value =
    prefill.domEpisode || (prefill.episodeNum ? String(prefill.episodeNum) : "");
}

document.getElementById("btn-track-current").addEventListener("click", () => {
  const panel = document.getElementById("manual-track-panel");
  if (!panel.classList.contains("hidden")) {
    panel.classList.add("hidden");
    return;
  }
  openTrackPanel();
});

// One-line status of the active tab: tracking / paused / ignored / not tracking
function scheduleTabStatusRefresh() {
  clearTimeout(tabStatusTimer);
  tabStatusTimer = setTimeout(refreshTabStatus, 400);
}

async function refreshTabStatus() {
  const el = document.getElementById("tab-status");
  if (!el) return;
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (e) {
    return;
  }
  if (!tab) return;
  const status = await chrome.runtime.sendMessage({ type: "GET_TAB_STATUS", tabId: tab.id, url: tab.url || "" });
  if (!status) return;

  const what = status.mediaType === "movie" ? status.title : `${status.title || ""} ${status.episode || ""}`.trim();
  const time = status.formattedTime ? ` (${status.formattedTime})` : "";
  const ignore = () => setSiteIgnored(tab.url, true).then(scheduleTabStatusRefresh);
  const unignore = () => setSiteIgnored(status.ignoredEntry || status.host, false).then(scheduleTabStatusRefresh);
  let text = "⚪ Not tracking this tab";
  let links = [];
  if (status.state === "tracking") text = `🟢 Tracking: ${what}${time}`;
  else if (status.state === "paused") text = `⏸ Paused: ${what}${time}`;
  else if (status.state === "ignored") {
    text = `🚫 Ignored site: ${status.ignoredEntry || status.host}`;
    links = [["Unignore", unignore]];
  } else if (status.state === "noise") text = "⚪ Not tracked here (short-video site)";
  else if (status.state === "optin") {
    text = "⚪ YouTube/Twitch isn't auto-tracked";
    links = [["Track", openTrackPanel]];
  } else if (status.state === "idle") {
    text = status.tagged ? "⚪ Tagged with Track Tab, waiting for the video" : "⚪ Not tracking this tab";
    links = [["Track", openTrackPanel], ["Ignore site", ignore]];
  }

  el.innerHTML = "";
  el.className = `tab-status state-${status.state}`;
  const label = document.createElement("span");
  label.className = "tab-status-text";
  label.textContent = text;
  label.title = text;
  el.appendChild(label);
  for (const [name, onClick] of links) {
    const link = document.createElement("button");
    link.className = "tab-status-link";
    link.textContent = name;
    link.addEventListener("click", onClick);
    el.appendChild(link);
  }
}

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
  const season = manualMediaType === "movie" ? null : (parseInt(document.getElementById("manual-season-input").value, 10) || null);
  const epText = document.getElementById("manual-episode-input").value.trim();

  if (!title) {
    showToast(manualMediaType === "movie" ? "Please enter a movie title" : "Please enter a show title");
    return;
  }

  const episodeString = manualMediaType === "movie" ? "Movie" : (epText || "Episode 1");
  const epNumMatch = epText.match(/\d+/);
  const episodeNum = manualMediaType === "movie" ? null : (epNumMatch ? parseInt(epNumMatch[0], 10) : null);

  const res = await chrome.runtime.sendMessage({
    type: "SAVE_MANUAL_OVERRIDE",
    tabId: tab.id,
    url: tab.url,
    tabTitle: tab.title || "",
    title: title,
    mediaType: manualMediaType,
    season: season,
    episode: episodeString,
    episodeNum: episodeNum
  });
  if (res && res.shows) {
    allShows = res.shows;
    render();
  }

  document.getElementById("manual-track-panel").classList.add("hidden");
  showToast(
    manualMediaType === "movie"
      ? `🎬 Tracking movie "${title}" on current tab!`
      : `🎯 Tracking "${title} ${episodeString}" on current tab!`
  );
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

// Media type filter chips
document.querySelectorAll(".type-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".type-chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    currentMediaFilter = chip.dataset.type;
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

// Live-update popup when another tab saves progress or finishes syncing.
// Not while Mark is typing an anchor or editing a card: the redraw would wipe what he typed.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.tracker_shows) {
    allShows = changes.tracker_shows.newValue || {};
    const activeEl = document.activeElement;
    const typingAnchor = activeEl && activeEl.classList.contains("anchor-input");
    if (!typingAnchor && !editingShowId) render();
    scheduleTabStatusRefresh();
  }
  if (changes.tracker_ignored_sites) {
    renderIgnoredSites(changes.tracker_ignored_sites.newValue || []);
    scheduleTabStatusRefresh();
  }
});

// Initialize on popup open
document.addEventListener("DOMContentLoaded", () => {
  const versionEl = document.getElementById("version-label");
  if (versionEl) versionEl.textContent = `v${chrome.runtime.getManifest().version} • Series & Movies`;
  loadData({ initial: true });
  refreshTabStatus();
});
