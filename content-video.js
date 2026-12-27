/**
 * Stream Progress Tracker - Video Frame Content Script
 * Runs in ALL frames (including embedded player iframes) to track HTML5 video.
 */

(function () {
  // Prevent duplicate execution in the same frame
  if (window.__streamTrackerVideoInjected) return;
  window.__streamTrackerVideoInjected = true;

  // 1. Blacklist social media & short-video platforms to prevent noise/reels pollution
  if (isNoiseUrl(window.location.href)) return;

  let activeVideo = null;
  const trackedVideos = new Set();
  const videoState = new WeakMap();
  let minDurationSeconds = 420; // Default 7 minutes (420s) - filters out reels, shorts & ads
  const REPORT_INTERVAL_MS = 8000; // Report every 8 seconds during active playback
  const SCAN_INTERVAL_MS = 3000; // Keep scanning while tab is visible so delayed/background players are never missed
  const SCAN_DEBOUNCE_MS = 500; // At most one full DOM/shadow sweep per 500 ms from DOM mutations
  const PENDING_SEEK_TTL_MS = 60000; // A queued Resume "Jump" waits up to 60 s for the user to press Play
  let scanTimer = null;
  let scanDebounceTimer = null;
  let observer = null;
  let pendingSeek = null; // { time, expiresAt }

  function isContextAlive() {
    try {
      return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  function teardownIfOrphaned() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    if (scanDebounceTimer) {
      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = null;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  // Load user settings if defined
  if (isContextAlive()) {
    chrome.storage.local.get(["minDurationSeconds"], (result) => {
      if (chrome.runtime.lastError) return;
      if (result && typeof result.minDurationSeconds === "number") {
        minDurationSeconds = result.minDurationSeconds;
      }
    });

    // Listen for settings changes
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.minDurationSeconds) {
        minDurationSeconds = changes.minDurationSeconds.newValue;
      }
    });
  }

  function isValidEpisodeVideo(video) {
    if (!video || !video.isConnected) return false;
    const duration = video.duration;
    return Number.isFinite(duration) && duration >= minDurationSeconds;
  }

  // An episode-length video is already playing, so there is nothing new to discover.
  function hasActivePlayingVideo() {
    for (const video of trackedVideos) {
      if (video.isConnected && !video.paused && !video.ended && isValidEpisodeVideo(video)) return true;
    }
    return false;
  }

  // Resume "Jump" that arrived before the player was ready (click-to-play embeds, slow loads).
  function queuePendingSeek(time) {
    pendingSeek = { time, expiresAt: Date.now() + PENDING_SEEK_TTL_MS };
  }

  // Applies a queued seek once a real episode video has metadata. Short videos (ads, previews)
  // never take it, because isValidEpisodeVideo needs the full minimum duration.
  function tryApplyPendingSeek(video) {
    if (!pendingSeek) return false;
    if (Date.now() > pendingSeek.expiresAt) {
      pendingSeek = null;
      return false;
    }
    if (!video || video.readyState < 1 || !isValidEpisodeVideo(video)) return false;
    const target = pendingSeek.time;
    pendingSeek = null;
    try {
      if (Math.abs(video.currentTime - target) > 2) video.currentTime = target;
      return true;
    } catch (err) {
      return false;
    }
  }

  function getState(video) {
    let state = videoState.get(video);
    const src = video.currentSrc || video.src || "";
    if (!state) {
      state = { lastReportedTime: 0, lastReportedAt: 0, lastSrc: src, inFlight: false };
      videoState.set(video, state);
    } else if (src && state.lastSrc && state.lastSrc !== src) {
      // Video element reused for a new server or SPA episode: reset throttle state
      state.lastReportedTime = 0;
      state.lastReportedAt = 0;
      state.lastSrc = src;
      state.inFlight = false;
    } else if (src && !state.lastSrc) {
      state.lastSrc = src;
    }
    return state;
  }

  // Check and report progress for a specific video element
  function reportProgress(video, force = false, options = {}) {
    if (!video) return;
    if (!isContextAlive()) {
      teardownIfOrphaned();
      return;
    }

    const currentTime = video.currentTime;
    const duration = video.duration;

    // Filter out invalid/infinite durations or short videos/reels/previews/ads
    if (!Number.isFinite(duration) || duration < minDurationSeconds) return;
    if (!Number.isFinite(currentTime) || currentTime < 2) return;

    // Only promote long, valid episode videos to activeVideo so ads never hijack tracking
    activeVideo = video;

    const state = getState(video);
    if (!force && state.inFlight) return;

    const now = Date.now();
    const timeDelta = Math.abs(currentTime - state.lastReportedTime);
    const isFirstReport = state.lastReportedAt === 0;

    // Report if forced (pause/unload/seek/tab-switch/flush), first valid tick, or interval elapsed and video moved
    if (force || isFirstReport || (now - state.lastReportedAt >= REPORT_INTERVAL_MS && timeDelta >= 2)) {
      const syncToSheets = options.syncToSheets !== undefined ? Boolean(options.syncToSheets) : force;
      const reason = options.reason || (force ? "forced" : "timeupdate");
      state.inFlight = true;

      try {
        chrome.runtime.sendMessage(
          {
            type: "VIDEO_UPDATE",
            currentTime: currentTime,
            duration: duration,
            isPaused: video.paused,
            isEnded: video.ended,
            frameUrl: window.location.href,
            forceSync: syncToSheets,
            skipSheetSync: options.syncToSheets === false,
            reason: reason
          },
          (response) => {
            state.inFlight = false;
            if (!isContextAlive()) {
              teardownIfOrphaned();
              return;
            }
            if (chrome.runtime.lastError || !response || !response.received) {
              // Transient MV3 service worker wake/close race: keep lastReportedAt unchanged so the next
              // tick retries immediately, and explicitly retry forced events (pause/seek/ended) once.
              if (force && !options.retried) {
                setTimeout(() => {
                  reportProgress(video, force, { ...options, retried: true });
                }, 600);
              }
              return;
            }
            state.lastReportedTime = currentTime;
            state.lastReportedAt = Date.now();
          }
        );
      } catch (err) {
        state.inFlight = false;
        teardownIfOrphaned();
      }
    }
  }

  function reportAllValidVideos(force = false, options = {}) {
    if (!isContextAlive()) {
      teardownIfOrphaned();
      return;
    }
    for (const video of Array.from(trackedVideos)) {
      if (!video.isConnected) {
        trackedVideos.delete(video);
        continue;
      }
      if (isValidEpisodeVideo(video) && video.currentTime >= 2) {
        reportProgress(video, force, options);
      }
    }
  }

  // Hook event listeners to a video element (each video reports itself, never via a shared global)
  function attachVideoListeners(video) {
    if (!video || video.__streamTrackerBound) return;
    video.__streamTrackerBound = true;
    trackedVideos.add(video);

    // A queued Resume jump lands on the first of these once the user presses Play.
    video.addEventListener("loadedmetadata", () => tryApplyPendingSeek(video));
    video.addEventListener("canplay", () => tryApplyPendingSeek(video));
    video.addEventListener("timeupdate", () => reportProgress(video, false, { reason: "timeupdate" }));
    video.addEventListener("play", () => reportProgress(video, false, { reason: "play" }));
    video.addEventListener("playing", () => {
      if (tryApplyPendingSeek(video)) return; // the seek's own "seeked" event reports the new time
      reportProgress(video, false, { reason: "playing" });
    });
    video.addEventListener("durationchange", () => {
      if (!video.paused) reportProgress(video, false, { reason: "durationchange" });
    });
    video.addEventListener("pause", () => reportProgress(video, true, { reason: "pause", syncToSheets: true }));
    video.addEventListener("ended", () => reportProgress(video, true, { reason: "ended", syncToSheets: true }));
    video.addEventListener("seeked", () => reportProgress(video, true, { reason: "seeked", syncToSheets: true }));

    // Player that appeared after the Jump click and already has metadata
    if (tryApplyPendingSeek(video)) return;

    // If already playing (or paused partway through, e.g. after extension reload) with valid duration, report right away
    if (isValidEpisodeVideo(video) && video.currentTime >= 2) {
      reportProgress(video, true, { reason: "attach", syncToSheets: false });
    }
  }

  function collectVideos(root, results, depth = 0) {
    if (!root || depth > 4) return;
    try {
      const direct = root.querySelectorAll("video");
      for (let i = 0; i < direct.length; i++) {
        results.push(direct[i]);
      }
      const allElements = root.querySelectorAll("*");
      const limit = Math.min(allElements.length, 12000);
      for (let i = 0; i < limit; i++) {
        const el = allElements[i];
        if (el.shadowRoot) {
          collectVideos(el.shadowRoot, results, depth + 1);
        }
      }
    } catch (e) {
      // ignore detached/inaccessible roots
    }
  }

  // Find videos in regular DOM and nested open shadow roots (the full, expensive sweep)
  function findVideos() {
    if (!isContextAlive()) {
      teardownIfOrphaned();
      return;
    }
    const videos = [];
    collectVideos(document, videos, 0);
    videos.forEach((video) => {
      attachVideoListeners(video);
    });
  }

  // Many sites mutate the DOM constantly (ads, comments, timers): coalesce mutation-driven sweeps
  // into at most one per SCAN_DEBOUNCE_MS instead of one per mutation batch.
  function scheduleFullScan() {
    if (scanDebounceTimer) return;
    scanDebounceTimer = setTimeout(() => {
      scanDebounceTimer = null;
      findVideos();
    }, SCAN_DEBOUNCE_MS);
  }

  function pickBestVideoForSeek() {
    if (activeVideo && activeVideo.isConnected) return activeVideo;
    let best = null;
    for (const video of trackedVideos) {
      if (!video.isConnected) continue;
      if (!best || (Number.isFinite(video.duration) && video.duration > (best.duration || 0))) {
        best = video;
      }
    }
    return best;
  }

  // Listen for commands dispatched from background / top frame / popup
  if (isContextAlive()) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === "EXECUTE_SEEK" && typeof message.targetTime === "number") {
        findVideos();
        const targetVideo = pickBestVideoForSeek();
        if (targetVideo && targetVideo.readyState >= 1 && isValidEpisodeVideo(targetVideo)) {
          try {
            targetVideo.currentTime = message.targetTime;
            targetVideo.play().catch(() => {});
            pendingSeek = null;
            sendResponse({ success: true, status: "jumped", currentTime: targetVideo.currentTime });
            return false;
          } catch (err) {
            // fall through and queue it
          }
        }
        // Player not ready yet (click-to-play embed, still loading, only an ad so far): queue the
        // seek for the next loadedmetadata/canplay/playing. This frame stays silent on purpose: the
        // message goes to every frame and the first reply wins, so only a frame that really jumped
        // answers. The worker reads "no reply" as "queued".
        queuePendingSeek(message.targetTime);
        return false;
      }

      if (message.type === "REQUEST_PROGRESS_REPORT") {
        findVideos();
        const syncToSheets = Boolean(message.forceSync);
        reportAllValidVideos(true, { syncToSheets, reason: "flush" });
        sendResponse({ received: true });
        return true;
      }
    });
  }

  // Frame-level lifecycle hooks (bound once per frame, not duplicated per video)
  window.addEventListener("pagehide", () => reportAllValidVideos(true, { reason: "pagehide", syncToSheets: true }));
  window.addEventListener("beforeunload", () => reportAllValidVideos(true, { reason: "beforeunload", syncToSheets: true }));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      // Save exact timestamp immediately when switching away to another series tab
      reportAllValidVideos(true, { reason: "visibilityhide", syncToSheets: true });
    } else {
      // Re-scan and immediately register/update this tab when switching back to it
      findVideos();
      reportAllValidVideos(true, { reason: "visibilityshow", syncToSheets: false });
    }
  });

  // Initial scan
  findVideos();

  // Keep a scan running while the tab is visible so lazy-loaded/Shadow-DOM players started after
  // 15+ seconds are still discovered. Skipped while an episode is already playing: that video is
  // tracked, and a full shadow-DOM sweep every 3 s would only burn CPU during playback.
  scanTimer = setInterval(() => {
    if (!isContextAlive()) {
      teardownIfOrphaned();
      return;
    }
    if (hasActivePlayingVideo()) return;
    if (!document.hidden) findVideos();
  }, SCAN_INTERVAL_MS);

  // Dynamic DOM observation for newly injected players. Added <video> elements (or subtrees holding
  // one) are attached directly; a full sweep (for players hidden in shadow roots) is debounced and
  // skipped while an episode is playing.
  observer = new MutationObserver((mutations) => {
    if (!isContextAlive()) {
      teardownIfOrphaned();
      return;
    }
    let addedElement = false;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        addedElement = true;
        if (node.nodeName === "VIDEO") {
          attachVideoListeners(node);
        } else if (node.getElementsByTagName) {
          for (const video of node.getElementsByTagName("video")) attachVideoListeners(video);
        }
      }
    }
    if (addedElement && !hasActivePlayingVideo()) scheduleFullScan();
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener("DOMContentLoaded", () => {
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
    });
  }
})();
