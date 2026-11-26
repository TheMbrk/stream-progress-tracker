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

  // Load user settings if defined
  chrome.storage.local.get(["minDurationSeconds"], (result) => {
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

  function isValidEpisodeVideo(video) {
    if (!video || !video.isConnected) return false;
    const duration = video.duration;
    return Number.isFinite(duration) && duration >= minDurationSeconds;
  }

  function getState(video) {
    let state = videoState.get(video);
    const src = video.currentSrc || video.src || "";
    if (!state) {
      state = { lastReportedTime: 0, lastReportedAt: 0, lastSrc: src };
      videoState.set(video, state);
    } else if (src && state.lastSrc && state.lastSrc !== src) {
      // Video element reused for a new server or SPA episode: reset throttle state
      state.lastReportedTime = 0;
      state.lastReportedAt = 0;
      state.lastSrc = src;
    } else if (src && !state.lastSrc) {
      state.lastSrc = src;
    }
    return state;
  }

  // Check and report progress for a specific video element
  function reportProgress(video, force = false) {
    if (!video) return;

    const currentTime = video.currentTime;
    const duration = video.duration;

    // Filter out invalid/infinite durations or short videos/reels/previews/ads
    if (!Number.isFinite(duration) || duration < minDurationSeconds) return;
    if (!Number.isFinite(currentTime) || currentTime < 2) return;

    // Only promote long, valid episode videos to activeVideo so ads never hijack tracking
    activeVideo = video;

    const state = getState(video);
    const now = Date.now();
    const timeDelta = Math.abs(currentTime - state.lastReportedTime);
    const isFirstReport = state.lastReportedAt === 0;

    // Report if forced (pause/unload/seek/tab-switch), first valid tick, or interval elapsed and video moved
    if (force || isFirstReport || (now - state.lastReportedAt >= REPORT_INTERVAL_MS && timeDelta >= 2)) {
      state.lastReportedTime = currentTime;
      state.lastReportedAt = now;

      try {
        chrome.runtime.sendMessage(
          {
            type: "VIDEO_UPDATE",
            currentTime: currentTime,
            duration: duration,
            isPaused: video.paused,
            isEnded: video.ended,
            frameUrl: window.location.href,
            forceSync: force
          },
          () => {
            if (chrome.runtime.lastError) {
              // Ignore transient worker wake errors
            }
          }
        );
      } catch (err) {
        // Context invalidated if extension reloaded
      }
    }
  }

  function reportAllValidVideos(force = false) {
    for (const video of Array.from(trackedVideos)) {
      if (!video.isConnected) {
        trackedVideos.delete(video);
        continue;
      }
      if (isValidEpisodeVideo(video) && video.currentTime >= 2) {
        reportProgress(video, force);
      }
    }
  }

  // Hook event listeners to a video element (each video reports itself, never via a shared global)
  function attachVideoListeners(video) {
    if (!video || video.__streamTrackerBound) return;
    video.__streamTrackerBound = true;
    trackedVideos.add(video);

    video.addEventListener("timeupdate", () => reportProgress(video, false));
    video.addEventListener("play", () => reportProgress(video, false));
    video.addEventListener("playing", () => reportProgress(video, false));
    video.addEventListener("durationchange", () => {
      if (!video.paused) reportProgress(video, false);
    });
    video.addEventListener("pause", () => reportProgress(video, true));
    video.addEventListener("ended", () => reportProgress(video, true));
    video.addEventListener("seeked", () => reportProgress(video, true));

    // If already playing (or paused partway through) with valid duration, report right away
    if (isValidEpisodeVideo(video) && video.currentTime >= 2) {
      reportProgress(video, false);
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
      const limit = Math.min(allElements.length, 2500);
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

  // Find videos in regular DOM and nested open shadow roots
  function findVideos() {
    const videos = [];
    collectVideos(document, videos, 0);
    videos.forEach((video) => {
      attachVideoListeners(video);
    });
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
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "EXECUTE_SEEK" && typeof message.targetTime === "number") {
      findVideos();
      const targetVideo = pickBestVideoForSeek();
      if (targetVideo) {
        try {
          targetVideo.currentTime = message.targetTime;
          targetVideo.play().catch(() => {});
          sendResponse({ success: true, currentTime: targetVideo.currentTime });
        } catch (err) {
          sendResponse({ success: false, error: err.toString() });
        }
      } else {
        sendResponse({ success: false, reason: "No active video found in this frame" });
      }
      return true;
    }

    if (message.type === "REQUEST_PROGRESS_REPORT") {
      findVideos();
      reportAllValidVideos(true);
      sendResponse({ received: true });
      return true;
    }
  });

  // Frame-level lifecycle hooks (bound once per frame, not duplicated per video)
  window.addEventListener("pagehide", () => reportAllValidVideos(true));
  window.addEventListener("beforeunload", () => reportAllValidVideos(true));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      // Save exact timestamp immediately when switching away to another series tab
      reportAllValidVideos(true);
    } else {
      // Re-scan and immediately register/update this tab when switching back to it
      findVideos();
      reportAllValidVideos(true);
    }
  });

  // Initial scan
  findVideos();

  // Keep a lightweight scan running while the tab is visible so background-opened tabs
  // or lazy-loaded/Shadow-DOM players started after 15+ seconds are still discovered.
  setInterval(() => {
    if (!document.hidden) {
      findVideos();
    }
  }, SCAN_INTERVAL_MS);

  // Dynamic DOM observation for newly injected players
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.addedNodes.length > 0) {
        findVideos();
        break;
      }
    }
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
