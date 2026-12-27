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

  // Path + query of a URL, reading a hash route (#watch/tv/50004?s=1&e=6) as the real route.
  // Same rule as routeOf() in parser.js, kept small here so the page script stays lightweight.
  function pageRoute(url) {
    const parsed = new URL(url);
    const params = new URLSearchParams(parsed.search);
    let path = parsed.pathname;
    if (/^#!?(?:\/|(?:watch|tv|movies?|films?|series|shows?|anime|episodes?|play|embed|title|details?)\b)/i.test(parsed.hash)) {
      const route = parsed.hash.replace(/^#!?/, "");
      const qIndex = route.indexOf("?");
      path = (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")) +
        (qIndex >= 0 ? route.slice(0, qIndex) : route).replace(/^\/*/, "/");
      if (qIndex >= 0) {
        for (const [name, value] of new URLSearchParams(route.slice(qIndex + 1))) params.set(name, value);
      }
    }
    return { path, params };
  }

  // True when a URL clearly points to a movie (not a series/episode)
  function isMoviePageUrl(url) {
    try {
      const { path: rawPath, params } = pageRoute(url);
      const path = rawPath.toLowerCase();
      if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return false;
      if (/(?:^|\/)(?:movies?|films?|watch-movie|embed-movie|movie-embed)(?:\/|$)/.test(path)) return true;
      const typeParam = (params.get("type") || params.get("media") || "").toLowerCase();
      if (typeParam === "movie" || typeParam === "film") return true;
    } catch (e) {
      // ignore invalid URL
    }
    return false;
  }

  // True when a URL clearly points to a TV series/anime episode
  function isSeriesPageUrl(url) {
    try {
      const { path: rawPath, params } = pageRoute(url);
      const path = rawPath.toLowerCase();
      if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return true;
      if (/^\d{1,4}$/.test(params.get("episode") || "")) return true;
      if (/^\d{1,4}$/.test(params.get("s") || "") && /^\d{1,4}$/.test(params.get("e") || "")) return true;
    } catch (e) {
      // ignore invalid URL
    }
    return false;
  }

  // Extract a formatted season/episode token from an embed player iframe URL
  function episodeFromEmbedUrl(url) {
    try {
      const parsed = new URL(url);
      const params = parsed.searchParams;
      const num = (name) => (/^\d{1,4}$/.test(params.get(name) || "") ? parseInt(params.get(name), 10) : null);
      const season = num("season") ?? num("s");
      const episode = num("episode") ?? num("e");
      if (episode !== null) {
        return season !== null ? `S${season}E${episode}` : `Episode ${episode}`;
      }
      const tvPath = parsed.pathname.match(/\/(?:tv|series|shows?|anime)\/[^/]+\/(\d{1,2})\/(\d{1,4})\/?$/i);
      if (tvPath) {
        return `S${parseInt(tvPath[1], 10)}E${parseInt(tvPath[2], 10)}`;
      }
    } catch (e) {
      // ignore invalid URL
    }
    return "";
  }

  // Player <iframe>s that look like the episode/movie embed, best first (media embed URL, then size).
  function findPlayerIframes() {
    const candidates = [];
    for (const iframe of document.querySelectorAll("iframe[src]")) {
      const src = iframe.getAttribute("src") || "";
      if (!src || /^about:|^javascript:/i.test(src) || isNoiseUrl(src)) continue;
      let absSrc = src;
      try {
        absSrc = new URL(src, window.location.href).href;
      } catch (e) {
        continue;
      }
      const rect = iframe.getBoundingClientRect ? iframe.getBoundingClientRect() : { width: 0, height: 0 };
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      const isLarge = rect.width >= 200 && rect.height >= 120;
      const allowsFs = iframe.hasAttribute("allowfullscreen") || /fullscreen/i.test(iframe.getAttribute("allow") || "");
      const looksLikeMediaEmbed = isMoviePageUrl(absSrc) || isSeriesPageUrl(absSrc) || /\/(?:embed|player)\//i.test(absSrc);
      if (!isLarge && !allowsFs && !looksLikeMediaEmbed) continue;
      candidates.push({ iframe, absSrc, area, looksLikeMediaEmbed });
    }
    candidates.sort((a, b) => Number(b.looksLikeMediaEmbed) - Number(a.looksLikeMediaEmbed) || b.area - a.area);
    return candidates;
  }

  // Scrape rich metadata from common streaming site DOM structures
  function scrapeDomMetadata() {
    let domTitle = "";
    let domEpisode = "";
    let domMediaType = "";
    const playerIframes = findPlayerIframes();
    // Sent with every check so the worker parses the same embed URL for resume as for tracking.
    const embedUrl = playerIframes.length ? playerIframes[0].absSrc : "";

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

    // Helper: pick the first candidate heading/meta that looks like a real show/movie title
    function isUsableTitleCandidate(text) {
      const cleaned = (text || "").replace(/\s+/g, " ").trim();
      if (cleaned.length < 2 || cleaned.length > 140) return false;
      if (typeof isPlaceholderOrSiteTitle === "function" && isPlaceholderOrSiteTitle(cleaned, window.location.href)) {
        return false;
      }
      return !(typeof isSectionHeading === "function" && isSectionHeading(cleaned)); // "Cast", "Trailers"
    }

    function isInsideChromeContainer(el) {
      return Boolean(el && el.closest && el.closest("header, nav, footer, [role='banner'], [role='navigation']"));
    }

    // 1. Check common show title headings & breadcrumbs (skipping placeholders/site logos)
    const specificTitleSelectors = [
      "h1.film-name a",
      "h1.film-name",
      "h2.film-name",
      ".heading-name a",
      ".heading-name",
      ".anime-title",
      ".detail-title",
      ".detail-info .title",
      "[data-testid*='title' i]"
    ];

    for (const sel of specificTitleSelectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const text = (el.textContent || "").replace(/\s+/g, " ").trim();
        if (isUsableTitleCandidate(text)) {
          domTitle = text;
          break;
        }
      }
      if (domTitle) break;
    }

    // 1b. Modern React/Tailwind SPAs often render plain <h1> inside <main> without legacy class names
    if (!domTitle) {
      const headingSelectors = ["main h1", "article h1", "h1", "main h2"];
      for (const sel of headingSelectors) {
        const els = document.querySelectorAll(sel);
        for (const el of els) {
          if (isInsideChromeContainer(el)) continue;
          const text = (el.textContent || "").replace(/\s+/g, " ").trim();
          if (isUsableTitleCandidate(text)) {
            domTitle = text;
            break;
          }
        }
        if (domTitle) break;
      }
    }

    // 1c. Fallback to Open Graph / Twitter title meta tags
    if (!domTitle) {
      const metaSelectors = ["meta[property='og:title']", "meta[name='twitter:title']"];
      for (const sel of metaSelectors) {
        const content = document.querySelector(sel)?.getAttribute("content") || "";
        const text = content.replace(/\s+/g, " ").trim();
        if (isUsableTitleCandidate(text)) {
          domTitle = text;
          break;
        }
      }
    }

    // 1d. Fallback to breadcrumbs and schema.org itemprop='name' (skipping "Home" / nav labels)
    if (!domTitle) {
      const fallbackSelectors = [
        ".breadcrumb li:nth-last-child(2) a",
        ".breadcrumb li:nth-last-child(2)",
        "[itemprop='name']"
      ];
      for (const sel of fallbackSelectors) {
        const els = document.querySelectorAll(sel);
        for (const el of els) {
          if (isInsideChromeContainer(el)) continue;
          const text = (el.textContent || "").replace(/\s+/g, " ").trim();
          if (isUsableTitleCandidate(text)) {
            domTitle = text;
            break;
          }
        }
        if (domTitle) break;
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

    // 3. Fallback to primary player <iframe> metadata (some SPAs render only a full-screen embed iframe)
    if (!domTitle || !domMediaType || (!domEpisode && domMediaType !== "movie")) {
      for (const { iframe, absSrc } of playerIframes) {
        if (!domTitle) {
          const iframeTitle = (iframe.getAttribute("title") || "").replace(/\s+/g, " ").trim();
          if (isUsableTitleCandidate(iframeTitle)) {
            domTitle = iframeTitle;
          }
        }
        if (!domMediaType) {
          if (isMoviePageUrl(absSrc)) {
            domMediaType = "movie";
          } else if (isSeriesPageUrl(absSrc)) {
            domMediaType = "series";
          }
        }
        if (!domEpisode && domMediaType !== "movie") {
          const embedEp = episodeFromEmbedUrl(absSrc);
          if (embedEp) {
            domEpisode = embedEp;
          }
        }
        if (domTitle && domMediaType && (domMediaType === "movie" || domEpisode)) break;
      }
    }

    return { domTitle, domEpisode, domMediaType, embedUrl };
  }

  let lastCheckedUrl = "";
  let resumeCheckTimer = null;
  let shownWhileVisibleForUrl = "";
  let resumeRetryCount = 0;

  // Wait for DOM readiness
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  function hasUsablePageTitle(rawTitle, domTitle) {
    const check = (t) => {
      const cleaned = (t || "").replace(/\s+/g, " ").trim();
      if (cleaned.length < 2) return false;
      if (typeof isPlaceholderOrSiteTitle === "function" && isPlaceholderOrSiteTitle(cleaned, window.location.href)) {
        return false;
      }
      return true;
    };
    return check(domTitle) || check(rawTitle);
  }

  function scheduleResumeCheck(forceReset = false) {
    const currentUrl = window.location.href;
    if (!forceReset && currentUrl === lastCheckedUrl && shownWhileVisibleForUrl === currentUrl) {
      return;
    }

    if (currentUrl !== lastCheckedUrl) {
      lastCheckedUrl = currentUrl;
      shownWhileVisibleForUrl = "";
      resumeRetryCount = 0;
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
      resumeCheckTimer = null;
      if (document.hidden || window.location.href !== currentUrl) return;
      try {
        const { domTitle, domEpisode, domMediaType, embedUrl } = scrapeDomMetadata();
        const titleReady = hasUsablePageTitle(document.title, domTitle);
        const response = await chrome.runtime.sendMessage({
          type: "CHECK_RESUME",
          rawTitle: document.title,
          url: window.location.href,
          domTitle: domTitle,
          domEpisode: domEpisode,
          domMediaType: domMediaType,
          embedUrl: embedUrl
        });

        if (response && response.canResume && response.show) {
          shownWhileVisibleForUrl = currentUrl;
          showResumeNotification(response.show);
        } else if (titleReady || resumeRetryCount >= 4) {
          // Lock once the SPA title has resolved (or after ~10s of waiting)
          shownWhileVisibleForUrl = currentUrl;
        } else {
          resumeRetryCount++;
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

    // Re-check when an SPA switches shows/episodes without a full page reload
    window.addEventListener("popstate", () => scheduleResumeCheck(false));
    window.addEventListener("hashchange", () => scheduleResumeCheck(false));
    const spaTimer = setInterval(() => {
      try {
        if (!chrome.runtime || !chrome.runtime.id) {
          clearInterval(spaTimer);
          return;
        }
      } catch (e) {
        clearInterval(spaTimer);
        return;
      }
      if (window.location.href !== lastCheckedUrl) {
        scheduleResumeCheck(false);
      } else if (!resumeCheckTimer && !document.hidden && shownWhileVisibleForUrl !== window.location.href && resumeRetryCount < 4) {
        // Retry once an async SPA title (e.g. TMDB fetch) finishes populating. Only when no check is
        // already waiting: this 1.5 s tick used to cancel the 1.8 s check every time, so it never ran.
        const { domTitle } = scrapeDomMetadata();
        if (hasUsablePageTitle(document.title, domTitle)) {
          scheduleResumeCheck(false);
        }
      }
    }, 1500);
  }

  // Respond to metadata queries from popup
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "GET_PAGE_METADATA") {
      const { domTitle, domEpisode, domMediaType, embedUrl } = scrapeDomMetadata();
      sendResponse({
        url: window.location.href,
        rawTitle: document.title,
        domTitle: domTitle,
        domEpisode: domEpisode,
        domMediaType: domMediaType,
        embedUrl: embedUrl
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
      .btn-jump:disabled {
        opacity: 0.7;
        cursor: default;
        transform: none;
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
        <span class="subtext" id="spt-subtext">Resume from <b>${escapeHtml(show.formattedTime)}</b>${escapeHtml(anchorStr)}</span>
      </div>
      <button class="btn-jump" id="spt-jump-btn">Jump</button>
      <button class="btn-close" id="spt-close-btn" title="Dismiss">
        <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
      </button>
    `;

    shadow.appendChild(style);
    shadow.appendChild(pill);
    document.body.appendChild(host);

    // Auto dismiss after 14 seconds (replaced by a shorter timer once Jump is clicked)
    let autoDismissTimer = setTimeout(() => {
      dismissNotification(host, pill);
    }, 14000);

    const subtext = shadow.getElementById("spt-subtext");
    const showFeedback = (text, dismissAfterMs) => {
      subtext.textContent = text;
      clearTimeout(autoDismissTimer);
      if (dismissAfterMs) {
        autoDismissTimer = setTimeout(() => dismissNotification(host, pill), dismissAfterMs);
      }
    };

    // Jump button handler: wait for the worker's answer instead of assuming the seek worked
    const jumpBtn = shadow.getElementById("spt-jump-btn");
    jumpBtn.addEventListener("click", async () => {
      jumpBtn.disabled = true;
      jumpBtn.textContent = "…";
      let res = null;
      try {
        res = await chrome.runtime.sendMessage({ type: "TRIGGER_SEEK", targetTime: show.currentTime });
      } catch (err) {
        res = null; // extension reloaded or worker unreachable
      }
      const time = show.formattedTime || "";
      if (res && res.status === "jumped") {
        jumpBtn.style.display = "none";
        showFeedback(`Jumped to ${time}`, 1800);
      } else if (res && res.status === "queued") {
        // Click-to-play embeds: the player frame holds the seek for 60 s and applies it on Play
        jumpBtn.style.display = "none";
        showFeedback(`Queued — click Play to jump to ${time}`, 5000);
      } else {
        jumpBtn.disabled = false;
        jumpBtn.textContent = "Jump";
        showFeedback("Couldn't reach the player. Press Play, then Jump again.", 14000);
      }
    });

    // Close button handler
    const closeBtn = shadow.getElementById("spt-close-btn");
    closeBtn.addEventListener("click", () => {
      clearTimeout(autoDismissTimer);
      dismissNotification(host, pill);
    });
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
