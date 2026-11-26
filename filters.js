/**
 * Stream Progress Tracker - shared noise filter.
 * Loaded by the background worker and by both content scripts, so there is one list to maintain.
 * Wrapped in an idempotent IIFE so multiple content script injections in the same frame
 * do not throw "Identifier 'NOISE_HOSTS' has already been declared".
 */

(function () {
  if (typeof globalThis.isNoiseUrl === "function") return;

  const NOISE_HOSTS = [
    "facebook.com",
    "fb.com",
    "fb.watch",
    "instagram.com",
    "tiktok.com",
    "twitter.com",
    "x.com",
    "reddit.com",
    "threads.net",
    "pinterest.com",
    "pin.it",
    "clips.twitch.tv"
  ];

  // Sites that are fine in general but carry short clips under one path.
  const NOISE_PATHS = [
    { host: "youtube.com", path: "/shorts" },
    { host: "twitch.tv", path: "/clip" }
  ];

  function hostMatches(hostname, domain) {
    return hostname === domain || hostname.endsWith("." + domain);
  }

  // Compares real hostnames, not text in the URL: "x.com" must not match "netflix.com",
  // and "?ref=reddit.com" must not block the site carrying that link.
  function isNoiseUrl(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (e) {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (NOISE_HOSTS.some((domain) => hostMatches(hostname, domain))) return true;
    return NOISE_PATHS.some(
      (rule) =>
        hostMatches(hostname, rule.host) &&
        (pathname === rule.path || pathname.startsWith(rule.path + "/") || pathname.includes(rule.path + "/"))
    );
  }

  globalThis.NOISE_HOSTS = NOISE_HOSTS;
  globalThis.NOISE_PATHS = NOISE_PATHS;
  globalThis.hostMatches = hostMatches;
  globalThis.isNoiseUrl = isNoiseUrl;
})();
