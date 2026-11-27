/**
 * Stream Progress Tracker - Top Frame Content Script
 * Injected only in the top-level window. Displays an isolated floating "Resume" overlay
 * and extracts rich DOM metadata from streaming sites.
 */

(function () {
  if (window.__streamTrackerTopInjected) return;
  window.__streamTrackerTopInjected = true;

  // Blacklist social media & short-video platforms
  if (isNoiseUrl(window.location.href)) return;

  // True when the current page URL clearly points to a movie (not a series/episode)
  function isMoviePageUrl(url) {
    try {
      const parsed = new URL(url);
      const path = parsed.pathname.toLowerCase();
      if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return false;
      if (/(?:^|\/)(?:movies?|films?|watch-movie)(?:\/|$)/.test(path)) return true;
      const typeParam = (parsed.searchParams.get("type") || parsed.searchParams.get("media") || "").toLowerCase();
      if (typeParam === "movie" || typeParam === "film") return true;
    } catch (e) {
      // ignore invalid URL
    }
    return false;
  }

  // Scrape rich metadata from common streaming site DOM structures
  function scrapeDomMetadata() {
    let domTitle = "";
    let domEpisode = "";
    let domMediaType = "";

    const urlIsMovie = isMoviePageUrl(window.location.href);
    if (urlIsMovie) {
      domMediaType = "movie";
    }

    // Check explicit movie/TV metadata tags in the DOM
    if (!domMediaType) {
      const ogType = document.querySelector("meta[property='og:type']")?.getAttribute("content") || "";
      if (/^video\.movie$/i.test(ogType.trim())) {
        domMediaType = "movie";
      } else if (/^video\.(?:episode|tv_show)$/i.test(ogType.trim())) {
        domMediaType = "series";
      }
    }

    // 1. Check common show title headings & breadcrumbs
    const titleSelectors = [
      "h1.film-name a",
      "h1.film-name",
      "h2.film-name",
      ".heading-name a",
      ".heading-name",
      ".anime-title",
      ".detail-title",
      ".detail-info .title",
      ".breadcrumb li:nth-last-child(2) a",
      ".breadcrumb li:nth-last-child(2)",
      "[itemprop='name']"
    ];

    for (const sel of titleSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim().length > 1) {
        domTitle = el.textContent.trim();
        break;
      }
    }

    // 2. Check active episode buttons / items (skip on explicit movie pages so server "1" buttons aren't read as Episode 1)
    if (!urlIsMovie && domMediaType !== "movie") {
      const epSelectors = [
        ".episodes .active",
        ".ep-item.active",
        ".ssl-item.active",
        "[data-number].active",
        "button.btn-episode.active",
        "a.active[title*='Episode']",
        "a.active[data-number]",
        ".episodes-ul li.active",
        "li.active a[href*='ep-']"
      ];

      for (const sel of epSelectors) {
        const el = document.querySelector(sel);
        if (el) {
          const dataNum = el.getAttribute("data-number") || el.getAttribute("data-k");
          if (dataNum && /^\d+$/.test(dataNum)) {
            domEpisode = `Episode ${dataNum}`;
            break;
          }
          const text = el.textContent.trim();
          if (/(?:Episode|Ep)\s*\d+/i.test(text) || /^\d+$/.test(text)) {
            domEpisode = /^\d+$/.test(text) ? `Episode ${text}` : text;
            break;
          }
        }
      }
    }

    // If DOM shows a breadcrumb/badge explicitly saying Movies/Movie and no episode was found
    if (!domMediaType && !domEpisode) {
      const crumbText = Array.from(document.querySelectorAll(".breadcrumb a, .breadcrumb li, .type, .media-type"))
        .map((el) => el.textContent.trim())
        .join(" ");
      if (/\bMovies?\b/i.test(crumbText) && !/\b(?:TV|Series|Anime|Shows?)\b/i.test(crumbText)) {
        domMediaType = "movie";
      }
    }

    return { domTitle, domEpisode, domMediaType };
  }

  let lastCheckedUrl = "";
  let resumeCheckTimer = null;
  let shownWhileVisibleForUrl = "";

  // Wait for DOM readiness
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  function scheduleResumeCheck(forceReset = false) {
    const currentUrl = window.location.href;
    if (!forceReset && currentUrl === lastCheckedUrl && shownWhileVisibleForUrl === currentUrl) {
      return;
    }

    if (currentUrl !== lastCheckedUrl) {
      lastCheckedUrl = currentUrl;
      shownWhileVisibleForUrl = "";
      const existing = document.getElementById("spt-resume-host");
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
    }

    // If opened in a background tab, wait until the user switches to it so the 14s pill isn't missed
    if (document.hidden) return;

    if (resumeCheckTimer) clearTimeout(resumeCheckTimer);
    // Delay slightly to allow SPA router, player scripts, and site title to settle
    resumeCheckTimer = setTimeout(async () => {
      if (document.hidden || window.location.href !== currentUrl) return;
      shownWhileVisibleForUrl = currentUrl;
      try {
        const { domTitle, domEpisode, domMediaType } = scrapeDomMetadata();
        const response = await chrome.runtime.sendMessage({
          type: "CHECK_RESUME",
          rawTitle: document.title,
          url: window.location.href,
          domTitle: domTitle,
          domEpisode: domEpisode,
          domMediaType: domMediaType
        });

        if (response && response.canResume && response.show) {
          showResumeNotification(response.show);
        }
      } catch (err) {
        // Context invalidated if extension updated
      }
    }, 1800);
  }

  function init() {
    scheduleResumeCheck(true);

    // Re-check when a background-opened tab becomes visible
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && shownWhileVisibleForUrl !== window.location.href) {
        scheduleResumeCheck(false);
      }
    });

    // Re-check when an SPA (like ShuttleTV) switches shows/episodes without a full page reload
    window.addEventListener("popstate", () => scheduleResumeCheck(false));
    window.addEventListener("hashchange", () => scheduleResumeCheck(false));
    setInterval(() => {
      if (window.location.href !== lastCheckedUrl) {
        scheduleResumeCheck(false);
      }
    }, 1500);
  }

  // Respond to metadata queries from popup
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "GET_PAGE_METADATA") {
      const { domTitle, domEpisode, domMediaType } = scrapeDomMetadata();
      sendResponse({
        url: window.location.href,
        rawTitle: document.title,
        domTitle: domTitle,
        domEpisode: domEpisode,
        domMediaType: domMediaType
      });
      return true;
    }
  });

  // Create isolated Shadow DOM overlay
  function showResumeNotification(show) {
    if (document.getElementById("spt-resume-host")) return;

    const host = document.createElement("div");
    host.id = "spt-resume-host";
    host.style.position = "fixed";
    host.style.bottom = "24px";
    host.style.right = "24px";
    host.style.zIndex = "2147483647"; // Above all video player overlays
    host.style.pointerEvents = "auto";

    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = `
      .pill {
        display: flex;
        align-items: center;
        gap: 12px;
        background: #0f172a;
        color: #f8fafc;
        padding: 10px 16px;
        border-radius: 9999px;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.6), 0 8px 10px -6px rgba(0, 0, 0, 0.6);
        border: 1px solid #334155;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        line-height: 1.4;
        animation: slideIn 0.3s cubic-bezier(0.16, 1, 0.3, 1);
        transition: opacity 0.3s ease, transform 0.3s ease;
      }
      @keyframes slideIn {
        from { opacity: 1; transform: translateY(16px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .icon {
        display: flex;
        align-items: center;
        color: #6366f1;
      }
      .icon svg {
        width: 18px;
        height: 18px;
        fill: currentColor;
      }
      .text-group {
        display: flex;
        flex-direction: column;
      }
      .title {
        font-weight: 600;
        color: #f1f5f9;
        font-size: 12px;
        max-width: 220px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .subtext {
        font-size: 11px;
        color: #94a3b8;
      }
      .btn-jump {
        background: #6366f1;
        color: #ffffff;
        border: none;
        padding: 6px 14px;
        border-radius: 9999px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.2s ease, transform 0.1s ease;
      }
      .btn-jump:hover {
        background: #4f46e5;
        transform: scale(1.04);
      }
      .btn-jump:active {
        transform: scale(0.96);
      }
      .btn-close {
        background: transparent;
        border: none;
        color: #64748b;
        cursor: pointer;
        display: flex;
        align-items: center;
        padding: 4px;
        border-radius: 50%;
        transition: color 0.2s ease;
      }
      .btn-close:hover {
        color: #cbd5e1;
      }
      .btn-close svg {
        width: 14px;
        height: 14px;
        fill: currentColor;
      }
    `;

    const pill = document.createElement("div");
    pill.className = "pill";

    const episodeStr = show.mediaType === "movie"
      ? " • Movie"
      : (show.episode ? ` • ${show.episode}` : "");
    const anchorStr = show.sceneAnchor ? ` ("${show.sceneAnchor}")` : "";

    pill.innerHTML = `
      <div class="icon">
        <svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z"/></svg>
      </div>
      <div class="text-group">
        <span class="title">${escapeHtml(show.title)}${escapeHtml(episodeStr)}</span>
        <span class="subtext">Resume from <b>${show.formattedTime}</b>${escapeHtml(anchorStr)}</span>
      </div>
      <button class="btn-jump" id="spt-jump-btn">Jump</button>
      <button class="btn-close" id="spt-close-btn" title="Dismiss">
        <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
      </button>
    `;

    shadow.appendChild(style);
    shadow.appendChild(pill);
    document.body.appendChild(host);

    // Jump button handler
    const jumpBtn = shadow.getElementById("spt-jump-btn");
    jumpBtn.addEventListener("click", () => {
      chrome.runtime.sendMessage({
        type: "TRIGGER_SEEK",
        targetTime: show.currentTime
      });
      dismissNotification(host, pill);
    });

    // Close button handler
    const closeBtn = shadow.getElementById("spt-close-btn");
    closeBtn.addEventListener("click", () => {
      dismissNotification(host, pill);
    });

    // Auto dismiss after 14 seconds
    setTimeout(() => {
      dismissNotification(host, pill);
    }, 14000);
  }

  function dismissNotification(host, pill) {
    if (!host || !host.parentNode) return;
    pill.style.opacity = "0";
    pill.style.transform = "translateY(16px)";
    setTimeout(() => {
      if (host.parentNode) {
        host.parentNode.removeChild(host);
      }
    }, 300);
  }

  function escapeHtml(str) {
    if (!str) return "";
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
})();
