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

  // Long-form video sites that are not streaming sites. Never auto-tracked unless Mark turns on
  // Settings > Auto-track YouTube/Twitch or tracks the tab by hand with Track Tab: a 40-minute
  // podcast titled "Episode 400" must not become a series.
  const OPT_IN_VIDEO_HOSTS = ["youtube.com", "youtu.be", "youtube-nocookie.com", "twitch.tv"];

  function hostnameOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch (e) {
      return "";
    }
  }

  function isOptInVideoSite(url) {
    const host = hostnameOf(url);
    return Boolean(host) && OPT_IN_VIDEO_HOSTS.some((domain) => hostMatches(host, domain));
  }

  // "https://www.Example.com/watch/1" or "example.com" → "example.com"; "" when it isn't a host.
  function normalizeSiteHost(input) {
    let text = String(input || "").trim().toLowerCase();
    if (!text) return "";
    if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = "https://" + text;
    const host = hostnameOf(text).replace(/^www\./, "");
    return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) ? host : "";
  }

  // True when the URL's host is on Mark's Ignored Sites list (subdomains included, real hostnames
  // only, so ignoring "x.com" never ignores "netflix.com").
  function isIgnoredSite(url, ignoredSites) {
    const host = hostnameOf(url);
    if (!host || !Array.isArray(ignoredSites)) return false;
    return ignoredSites.some((site) => {
      const domain = normalizeSiteHost(site);
      return Boolean(domain) && hostMatches(host, domain);
    });
  }

  const KNOWN_SITE_NAMES =
    /^(watch online|online free|free online|fmovies|hianime|123movies|goku|bflix|solarmovie|soap2day|bilibili|zoro|youtube|popcornmovies|cinejoy|shuttletv|movy|miruro|sflix|flixhq|hurawatch|braflix|vidsrc|vidplay|watchseries|moviebox|netmirror|gomovies|yesmovies|putlocker|aniwave|9anime|gogoanime|animepahe|cinelite|atlantic|arrowtv|111flix|bingebox|7movies)(?:\.[a-z]{2,6})?$/i;

  const GENERIC_TITLES =
    /^(home|tv shows?|movies?|anime|series|watch|watching|browse|search|episodes?|log in|sign in|player|video player|embed player|stream player|404|not found|page not found|error)$/i;

  const PLACEHOLDER_TITLES =
    /^(loading(?:\.{1,3}|…)?|untitled|about:blank|just a moment(?:\.{1,3}|…)?|please wait(?:\.{1,3}|…)?|redirecting(?:\.{1,3}|…)?)$/i;

  // Headings of a page section, not of the show. Only used to pick a heading: a stored show that is
  // really called "Popular" stays, and the tab title still names it.
  const SECTION_HEADINGS =
    /^(?:(?:(?:top|main|full|series|movie)\s+)?cast(?:\s*(?:&|and)\s*(?:crew|characters))?|crew|trailers?(?:\s*(?:&|and)\s*(?:clips|teasers|more|videos))?|teasers?|clips|you\s+(?:may|might)\s+(?:also\s+)?like|more\s+like\s+this|recommend(?:ed|ations)(?:\s+for\s+you)?|related(?:\s+(?:movies|shows|series|videos|titles))?|similar(?:\s+(?:movies|shows|series|videos|titles))?|comments?|leave\s+a\s+comment|reviews?|(?:all|full|latest|more)\s+episodes|episodes?\s+(?:list|guide)|seasons(?:\s*(?:&|and)\s*episodes)?|overview|synopsis|storyline|description|details|information|genres?|trending(?:\s+now)?|popular(?:\s+now)?|up\s+next|next\s+episode|(?:select\s+)?servers?|downloads?|share|gallery|characters)(?:\s*\(\d+\))?\s*:?$/i;

  function isSectionHeading(text) {
    return SECTION_HEADINGS.test(String(text || "").replace(/\s+/g, " ").trim());
  }

  // Words that only ever appear in streaming-site boilerplate taglines/player labels
  const BOILERPLATE_WORDS = new Set([
    "player", "watch", "watching", "stream", "streaming", "online", "free",
    "hd", "fhd", "uhd", "4k", "1080p", "720p", "movies", "movie", "films", "film",
    "tv", "shows", "show", "series", "anime", "episodes", "episode", "videos", "video",
    "full", "best", "latest", "unlimited", "official", "site", "web", "app", "embed",
    "beta", "in", "and", "for", "on", "at", "to", "of", "the", "with", "without",
    "no", "ads", "sub", "dub", "subbed", "dubbed", "english", "eng", "now"
  ]);

  const STRONG_SITE_SIGNALS = new Set([
    "online", "free", "hd", "fhd", "uhd", "4k", "1080p", "720p",
    "streaming", "stream", "watching", "watch", "embed", "subbed", "dubbed", "ads"
  ]);

  function looksLikeUrlTitle(trimmed, url) {
    if (/^https?:\/\//i.test(trimmed)) return true;
    // Domain + path (e.g. "epsilonmovies.example/watch/tv/500003?s=1&e=2")
    if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*/i.test(trimmed)) return true;
    // Bare domain (e.g. "zetacine.example", "alphastream.example")
    if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z]{2,10})$/i.test(trimmed)) return true;
    if (url) {
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
        const lower = trimmed.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
        if (lower === host || lower.startsWith(host + "/")) return true;
      } catch (e) {
        // ignore invalid URL
      }
    }
    return false;
  }

  // True when a title is only the site's own name, a raw URL, a generic nav label,
  // a "<site> Player" label, or a boilerplate tagline like "Movies & TV Shows in HD Online".
  function isPlaceholderOrSiteTitle(title, url) {
    const trimmed = (title || "").trim();
    if (!trimmed || trimmed.length < 2) return true;
    if (looksLikeUrlTitle(trimmed, url)) return true;
    if (GENERIC_TITLES.test(trimmed) || PLACEHOLDER_TITLES.test(trimmed) || KNOWN_SITE_NAMES.test(trimmed)) {
      return true;
    }

    let hostLabel = "";
    if (url) {
      try {
        hostLabel = new URL(url).hostname.replace(/^www\./, "").split(".")[0].toLowerCase();
      } catch (e) {
        // ignore invalid URL
      }
    }

    const squeezed = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (hostLabel.length >= 3 && squeezed === hostLabel) return true;

    // Split into words and check if everything is just site name + streaming boilerplate
    const words = trimmed.toLowerCase().match(/[a-z0-9]+/g) || [];
    if (words.length === 0) return true;

    let hasSiteOrHostWord = false;
    let hasStrongSignal = false;
    let hasPlayerWord = false;
    const remainingWords = [];

    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      // Match adjacent split host words (e.g. "Theta TV" on thetatv.example) without matching partial substrings like "Epsilon" on epsilonmovies.example
      if (hostLabel.length >= 3 && i + 1 < words.length && (w + words[i + 1]) === hostLabel) {
        hasSiteOrHostWord = true;
        i++;
        continue;
      }
      if (hostLabel.length >= 3 && (w === hostLabel || w.includes(hostLabel))) {
        const rest = w.replace(hostLabel, "");
        if (!rest || BOILERPLATE_WORDS.has(rest)) {
          hasSiteOrHostWord = true;
          continue;
        }
      }
      if (KNOWN_SITE_NAMES.test(w)) {
        hasSiteOrHostWord = true;
        continue;
      }
      if (w === "player") hasPlayerWord = true;
      if (STRONG_SITE_SIGNALS.has(w)) hasStrongSignal = true;
      if (!BOILERPLATE_WORDS.has(w)) {
        remainingWords.push(w);
      }
    }

    if (remainingWords.length === 0) {
      // Never block real titles like "The Player" or "The Show" unless paired with a site/host/streaming cue
      if (hasSiteOrHostWord || hasStrongSignal) return true;
      if (hasPlayerWord && words.some((w) => w === "video" || w === "embed" || w === "stream" || w === "tv" || w === "movie" || w === "movies")) {
        return true;
      }
      if (/\bmovies?\s*(?:&|and)\s*tv\b/i.test(trimmed) || /\btv\s+shows?\b/i.test(trimmed)) {
        return true;
      }
    }

    return false;
  }

  globalThis.NOISE_HOSTS = NOISE_HOSTS;
  globalThis.NOISE_PATHS = NOISE_PATHS;
  globalThis.hostMatches = hostMatches;
  globalThis.isNoiseUrl = isNoiseUrl;
  globalThis.OPT_IN_VIDEO_HOSTS = OPT_IN_VIDEO_HOSTS;
  globalThis.hostnameOf = hostnameOf;
  globalThis.isOptInVideoSite = isOptInVideoSite;
  globalThis.normalizeSiteHost = normalizeSiteHost;
  globalThis.isIgnoredSite = isIgnoredSite;
  globalThis.KNOWN_SITE_NAMES = KNOWN_SITE_NAMES;
  globalThis.GENERIC_TITLES = GENERIC_TITLES;
  globalThis.PLACEHOLDER_TITLES = PLACEHOLDER_TITLES;
  globalThis.isPlaceholderOrSiteTitle = isPlaceholderOrSiteTitle;
  globalThis.isSectionHeading = isSectionHeading;
})();
