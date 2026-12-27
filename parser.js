/**
 * Stream Progress Tracker - pure parsing & show normalization helpers.
 *
 * No chrome.* calls in here, so the same file runs in two places:
 *   - the MV3 service worker: importScripts("filters.js", "parser.js")
 *   - Node, for the unit tests:  node test/parser.test.js
 * It relies on filters.js globals (isPlaceholderOrSiteTitle, isSectionHeading, KNOWN_SITE_NAMES, isNoiseUrl).
 */

// Node has no importScripts: load the shared filter list the same way the worker does.
if (typeof module !== "undefined" && module.exports && typeof globalThis.isPlaceholderOrSiteTitle !== "function") {
  require("./filters.js");
}

// Format seconds into MM:SS or HH:MM:SS
function formatSeconds(totalSeconds) {
  if (!totalSeconds || isNaN(totalSeconds) || totalSeconds < 0) return "00:00";
  const s = Math.floor(totalSeconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

// Generate URL/slug-friendly ID from title
function slugify(text) {
  const slug = (text || "show")
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
  return slug || encodeURIComponent(text || "show");
}

const GENERIC_PATH_SEGMENTS =
  /^(watch|embed|video|videos|play|player|tv|series|show|shows|movie|movies|film|films|anime|episode|episodes|season|seasons|detail|details|info|title|stream|streams|en|es|fr|de|jp|ja|zh|ko|id|th|vi|pt|ru|ar|v|p|s|e|#)$/i;

// Hash-routed SPAs keep the real page route after "#", e.g. https://lambdaplay.example/#watch/tv/50004?s=1&e=6.
// A hash only counts as a route when it starts with "#/", "#!/" or a media word; "#comments" or
// "#t=120" stay plain fragments.
const HASH_ROUTE = /^#!?(?:\/|(?:watch|tv|movies?|films?|series|shows?|anime|episodes?|play|embed|title|details?)\b)/i;

function isHashRoute(hash) {
  return Boolean(hash) && HASH_ROUTE.test(hash);
}

// The path and query params a URL really points at, reading the hash route too when there is one.
// Returns null for an unparseable URL.
function routeOf(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return null;
  }
  const params = new URLSearchParams(parsed.search);
  let path = parsed.pathname;
  const hashRoute = isHashRoute(parsed.hash);
  if (hashRoute) {
    const route = parsed.hash.replace(/^#!?/, "");
    const qIndex = route.indexOf("?");
    const routePath = (qIndex >= 0 ? route.slice(0, qIndex) : route).replace(/^\/*/, "/");
    const routeQuery = qIndex >= 0 ? route.slice(qIndex + 1) : "";
    path = (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")) + routePath;
    for (const [name, value] of new URLSearchParams(routeQuery)) params.set(name, value);
  }
  return { host: parsed.hostname, path, params, hashRoute };
}

// The URL minus a plain "#fragment". A hash route is part of which page this is, so it stays.
function pageKeyUrl(url) {
  const raw = url || "";
  const route = routeOf(raw);
  return route && route.hashRoute ? raw : raw.split("#")[0];
}

// "some-show-name-50004": real words, with or without the site's ID, not an opaque token.
function isWordSlug(seg) {
  const parts = (seg || "").split(/[-_\s]+/).filter(Boolean);
  const words = parts.filter((part) => /^(?:[a-z]{2,}|[A-Z][a-z]+)$/.test(part));
  if (!words.length || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg)) return false;
  return words.length >= 2 || (parts.length > 1 && parts.every((part) => words.includes(part) || /^\d+$/.test(part)));
}

function isRandomIdSegment(seg) {
  const s = (seg || "").trim();
  if (!s) return true;
  if (/^\d+$/.test(s)) return true;
  if (isWordSlug(s)) return false;
  // Long opaque IDs without spaces (e.g. Firebase/UUID tokens)
  if (!/\s/.test(s) && s.length >= 16 && /[a-z]/.test(s) && /[A-Z0-9]/.test(s)) return true;
  if (/^[0-9a-f]{12,}$/i.test(s)) return true;
  return false;
}

function isSiteSegment(seg, hostLabel, url) {
  const trimmed = (seg || "").trim();
  if (!trimmed) return false;
  if (isPlaceholderOrSiteTitle(trimmed, url)) return true;
  const stripped = trimmed.replace(/^(?:now\s+)?(?:watch(?:ing)?|stream(?:ing)?|free)\s+(?:free\s+)?(?:on\s+)?/i, "").trim();
  if (KNOWN_SITE_NAMES.test(trimmed) || KNOWN_SITE_NAMES.test(stripped)) return true;
  const squeezed = stripped.toLowerCase().replace(/[^a-z0-9]/g, "");
  return Boolean(
    hostLabel &&
      hostLabel.length >= 3 &&
      squeezed.length >= 3 &&
      (squeezed === hostLabel || (squeezed.includes(hostLabel) && squeezed.length <= hostLabel.length + 10))
  );
}

// Drop trailing/leading " - AlphaStream" / " · EpsilonMovies" / " | ZetaCine" site labels matching host, known sites, or boilerplate.
function stripSiteName(title, url) {
  let label = "";
  try {
    label = new URL(url).hostname.replace(/^www\./, "").split(".")[0].toLowerCase();
  } catch (e) {
    // no usable host: only the known-site & boilerplate checks apply
  }
  const segments = (title || "").split(/\s+[-–—·•]\s+|\s*\|\s*/);
  while (segments.length > 1 && isSiteSegment(segments[segments.length - 1], label, url)) {
    segments.pop();
  }
  while (segments.length > 1 && isSiteSegment(segments[0], label, url)) {
    segments.shift();
  }
  return segments.join(" - ");
}

function cleanTitle(rawTitle, url) {
  const trimmed = (rawTitle || "").trim();
  if (!trimmed || isPlaceholderOrSiteTitle(trimmed, url)) return "";

  const strippedOnce = stripSiteName(trimmed, url)
    .replace(/\b(Watch Online|Online Free|Free Online|Full Movie|Full HD|English Subbed|English Dubbed|Subbed|Dubbed)\b/gi, "")
    .replace(/^\s*(?:Now\s+)?(?:Watch(?:ing)?|Stream(?:ing)?)(?:\s+Free)?\s+(?=[A-Za-z0-9])/i, "")
    .replace(/\s+(?:Watch|Stream)\s+(?:Online|Free|Now|HD)\s*$/i, "")
    .replace(/\[.*?\]|\(.*?\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const result = stripSiteName(strippedOnce, url)
    .replace(/^[\s\-_:,–—·•|]+/, "")
    .replace(/[\s\-_:,–—·•|]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return isPlaceholderOrSiteTitle(result, url) ? "" : result;
}

// Season/episode written in text. \b stops "The 200" reading as "E 200" and "Turbo 2" as "E 2".
function episodeFromText(text) {
  const found = { season: null, episode: null };
  if (!text) return found;
  const both = text.match(/\b(?:Season|S)\s*(\d+)[\s_.:,-]*(?:Episode|Ep|E)\s*(\d+)\b/i);
  if (both) return { season: parseInt(both[1], 10), episode: parseInt(both[2], 10) };
  const season = text.match(/\b(?:Season|S)\s*(\d+)\b/i);
  const episode = text.match(/\b(?:Episode|Ep|E)\s*(\d+)\b/i);
  if (season) found.season = parseInt(season[1], 10);
  if (episode) found.episode = parseInt(episode[1], 10);
  return found;
}

// Season/episode written in the URL. Separate from ?ep=, which some sites use for an internal ID.
function episodeFromUrl(url) {
  const found = { season: null, episode: null };
  const route = routeOf(url);
  if (!route) return found;
  const params = route.params;
  const number = (name) => (/^\d{1,4}$/.test(params.get(name) || "") ? parseInt(params.get(name), 10) : null);
  found.season = number("season");
  found.episode = number("episode");
  if (found.episode !== null) return found;

  // Short query params like ?s=4&e=3 (used by some SPA streaming sites).
  // Require both s & e, or e on a watch/series path, so unrelated ?s= search queries don't match.
  const shortS = number("s");
  const shortE = number("e");
  if (shortE !== null && (shortS !== null || /\/(?:watch|tv|series|shows?|anime|episodes?)\b/i.test(route.path))) {
    found.season = found.season ?? shortS;
    found.episode = shortE;
    return found;
  }

  const path = route.path;
  const tvPath = path.match(/\/(?:tv|series|shows?|anime)\/[^/]+\/(\d{1,2})\/(\d{1,4})\/?$/i);
  if (tvPath) return { season: parseInt(tvPath[1], 10), episode: parseInt(tvPath[2], 10) };

  const seasonEp = path.match(/(?:^|[^a-z0-9])(?:season|s)[-_./]?(\d+)[-_./]?(?:episode|ep|e)[-_./]?(\d+)(?![a-z0-9])/i);
  if (seasonEp) return { season: parseInt(seasonEp[1], 10), episode: parseInt(seasonEp[2], 10) };

  const epOnly = path.match(/(?:^|[^a-z0-9])(?:episode|ep)[-_./]?(\d+)(?![a-z0-9])/i);
  if (epOnly) found.episode = parseInt(epOnly[1], 10);
  return found;
}

// Key that survives moving to the next episode of the same show, or null when the URL
// has nothing that identifies a show (e.g. /watch/123), so Track Tab can't leak across shows.
function overrideKey(url) {
  const route = routeOf(url);
  if (!route) return null;
  const path = route.path
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/(?:\/\d{1,4}){1,2}$/, "")
    .replace(/(^|[^a-z0-9])(?:season|episode|ep|s|e)[-_.]?\d+(?![a-z0-9])/g, "$1#");
  const identifies = path
    .split("/")
    .filter(Boolean)
    .some((segment) => !GENERIC_PATH_SEGMENTS.test(segment) && /[a-z0-9]{2,}/.test(segment));
  return identifies ? `key:${route.host}${path}` : null;
}

// Exact URL first (the episode Mark typed still applies), then same show on another episode.
function findOverride(overrides, url) {
  if (overrides[url]) return { ...overrides[url], exact: true };
  const key = overrideKey(url);
  return key && overrides[key] ? { ...overrides[key], exact: false } : null;
}

// True when a URL path or query explicitly identifies a movie page (never matches /tv/, /series/, /anime/)
function isMovieUrl(url) {
  if (!url) return false;
  const route = routeOf(url);
  if (!route) return false;
  const path = route.path.toLowerCase();
  if (/\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(path)) return false;
  if (/(?:^|\/)(?:movies?|films?|watch-movie|embed-movie|movie-embed)(?:\/|$)/.test(path)) return true;
  const typeParam = (route.params.get("type") || route.params.get("media") || "").toLowerCase();
  return typeParam === "movie" || typeParam === "film";
}

// True when a URL path explicitly identifies a series/TV/anime page
function isSeriesUrl(url) {
  if (!url) return false;
  const route = routeOf(url);
  return Boolean(route) && /\/(?:tv|series|shows?|anime|episodes?)(?:\/|$)/.test(route.path.toLowerCase());
}

// Show slugs a URL carries: /s/vexel-50001 → "vexel", /tv/5010-paper-castle → "paper-castle",
// /watch/kitsune-second-wind-episode-209 → "kitsune-second-wind". IDs and generic words are skipped.
function urlTitleSlugs(url) {
  const route = routeOf(url);
  if (!route) return [];
  const slugs = [];
  for (const rawSeg of route.path.split("/")) {
    let seg;
    try {
      seg = decodeURIComponent(rawSeg).toLowerCase();
    } catch (e) {
      seg = rawSeg.toLowerCase();
    }
    if (!seg || GENERIC_PATH_SEGMENTS.test(seg) || isRandomIdSegment(seg)) continue;
    const core = seg
      .replace(/\.(?:html?|php|aspx?)$/, "")
      .replace(/[-_](?:season|s)[-_]?\d+.*$/, "")
      .replace(/[-_](?:episode|ep|e)[-_]?\d+.*$/, "")
      .replace(/[-_]\d{2,}$/, "")
      .replace(/^\d{2,}[-_]/, "");
    const slug = slugify(core.replace(/[-_]+/g, " "));
    if (slug && /[a-z]/.test(slug)) slugs.push(slug);
  }
  return slugs;
}

const SMALL_WORDS = new Set(["a", "an", "and", "at", "for", "in", "of", "on", "or", "the", "to", "with"]);

// "beetle-man-long-road-home-600009" → "Beetle Man Long Road Home". A trailing number is the site's ID,
// unless it looks like a year or nothing but "the" is left without it ("the-200" is a title).
function nameFromSlug(rawSeg) {
  let slug;
  try {
    slug = decodeURIComponent(rawSeg);
  } catch (e) {
    slug = rawSeg;
  }
  slug = slug
    .replace(/\.(?:html?|php|aspx?)$/i, "")
    .replace(/[-_](?:season|s)[-_]?\d+.*$/i, "")
    .replace(/[-_](?:episode|ep|e)[-_]?\d+.*$/i, "");
  const withoutId = slug.replace(/^\d{3,}[-_](?=\D)/, "").replace(/[-_](?!(?:19|20)\d\d$)\d{3,}$/, "");
  if (titleWords(withoutId).some((word) => /[a-z]/.test(word))) slug = withoutId;
  return slug
    .replace(/[-_\s]+/g, " ")
    .trim()
    .replace(/(\w) s(?= |$)/g, "$1's")
    .split(" ")
    .map((word, i) => (i > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");
}

// The words that tell titles apart: lower case, no accents, no "the"/"and".
function titleWords(text) {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && word !== "s" && !SMALL_WORDS.has(word));
}

function squeezeTitle(text) {
  return titleWords((text || "").replace(/['’]/g, "")).join("");
}

// Same show, allowing for a shorter or longer form: "Tom Barlow's Jack Finch" and "jack-finch".
// Whole words only: "Secret of the Kitsune Tale" is not "Kitsune Tales".
function isSameName(a, b) {
  if (squeezeTitle(a) === squeezeTitle(b)) return true;
  const wordsA = titleWords(a);
  const wordsB = titleWords(b);
  if (!wordsA.length || !wordsB.length) return false;
  return wordsA.every((word) => wordsB.includes(word)) || wordsB.every((word) => wordsA.includes(word));
}

// The show a URL names in the last part of its path (/watch/{id}/kitsune-tales?ep=2, /s/vexel-50001),
// or "" when that part is an ID, a generic word, or a single word that could be anything.
function showNameFromUrl(url, knownShows) {
  const route = routeOf(url);
  if (!route) return "";
  const segments = route.path.split("/").filter(Boolean);
  while (segments.length && /^(?:\d{1,4}|(?:season|episode|ep|s|e)s?(?:[-_]?\d+.*)?)$/i.test(segments[segments.length - 1])) {
    segments.pop();
  }
  const seg = segments.pop() || "";
  if (GENERIC_PATH_SEGMENTS.test(seg) || isRandomIdSegment(seg)) return "";
  const name = nameFromSlug(seg);
  if (!titleWords(name).some((word) => /^[a-z]{2,}$/.test(word))) return "";
  if (isPlaceholderOrSiteTitle(name, url) || isSectionHeading(name) || /^index$/i.test(name)) return "";
  const known = knownSeriesList(knownShows).find((show) => squeezeTitle(show.title) === squeezeTitle(name));
  if (known) return known.title;
  const followsId = segments.length > 0 && isRandomIdSegment(segments[segments.length - 1]);
  return isWordSlug(seg) || (followsId && /^[a-z]{3,}$/.test(seg)) ? name : "";
}

// Numeric media IDs in a URL (usually TMDB/AniList IDs): /watch/500002, /s/vexel-50001, ?id=5005.
function mediaIdsFromUrl(url) {
  const route = routeOf(url);
  if (!route) return [];
  const ids = new Set();
  for (const seg of route.path.split("/")) {
    const m = seg.match(/^(\d{3,})$/) || seg.match(/[-_](\d{3,})$/) || seg.match(/^(\d{3,})[-_]/);
    if (m) ids.add(m[1]);
  }
  for (const name of ["id", "tmdb", "tmdb_id", "tmdbId"]) {
    const value = route.params.get(name);
    if (value && /^\d{3,}$/.test(value)) ids.add(value);
  }
  return Array.from(ids);
}

// "Silver Thistle S2 E1 - The First Spark": whatever follows the episode token is that episode's
// own name, so the show name is only the part before it (season/episode tokens are stripped later).
const EPISODE_TOKEN_THEN_NAME =
  /^(.*?\b(?:(?:Season|S)\s*\d+[\s_.:,-]*)?(?:Episode|Ep|E)\s*\d+)\b\s*[-–—:|]\s*\S/i;

function cutEpisodeNameAfterToken(text) {
  const match = (text || "").match(EPISODE_TOKEN_THEN_NAME);
  return match && match[1].trim().length >= 2 ? match[1] : text || "";
}

// "FinchS1 E3 Episode Name" (a heading whose parts lost their spacing) → "Finch S1E3": what follows
// is the episode's name. "FinchS1 Episode Name" counts only when the URL is on that season too.
function splitGluedEpisode(text, urlSeason) {
  const match = (text || "").match(/^(.*?[a-z0-9)!?.'’])S(\d{1,2})(?:\s*E(\d{1,4})|(?=\s|$))/);
  if (!match || (!match[3] && parseInt(match[2], 10) !== urlSeason)) return text;
  return `${match[1]} S${match[2]}${match[3] ? `E${match[3]}` : ""}`;
}

const TITLE_SEPARATOR = /\s+[-–—]\s+|:\s+/g;

function knownSeriesList(knownShows) {
  const list = Array.isArray(knownShows) ? knownShows : Object.values(knownShows || {});
  return list.filter((show) => show && show.title && show.mediaType !== "movie");
}

// Folds "Show - Episode Title" back into "Show" on series pages, but only with evidence, so real
// titles like "Beetle-Man" (no spaced dash) or "Kitsune: Second Wind" survive:
//   - the URL slug names the shorter title (omegaseries.example/s/vexel-50001 → "Vexel"), or
//   - "Show - ..." where "Show" is already a tracked series, or
//   - "Show: ..." where "Show" is a tracked series with the same media ID in its URL.
// A colon needs the stronger proof because spin-offs are named that way (Harbor Unit: Night Shift).
function canonicalSeriesTitle(title, context = {}) {
  const full = (title || "").trim();
  if (!full) return full;
  const urls = [context.pageUrl, context.frameUrl].filter(Boolean);
  const slugs = new Set(urls.flatMap(urlTitleSlugs));
  if (slugs.has(slugify(full))) return full;

  const splits = [];
  for (const match of full.matchAll(TITLE_SEPARATOR)) {
    const prefix = full.slice(0, match.index).trim();
    if (prefix.length >= 2) splits.push({ prefix, colon: match[0].trim() === ":" });
  }
  if (!splits.length) return full;
  // Longest first: "Kitsune: Second Wind - Title" must try "Kitsune: Second Wind" before "Kitsune".
  splits.sort((a, b) => b.prefix.length - a.prefix.length);

  const known = knownSeriesList(context.knownShows);
  const pageIds = new Set(urls.flatMap(mediaIdsFromUrl));
  for (const { prefix, colon } of splits) {
    const prefixSlug = slugify(prefix);
    if (slugs.has(prefixSlug)) return prefix;
    const match = known.find((show) => slugify(show.title) === prefixSlug);
    if (!match) continue;
    if (!colon) return match.title;
    if (mediaIdsFromUrl(match.url || "").some((id) => pageIds.has(id))) return match.title;
  }
  return full;
}

// A movie and a series can share a name, but a show is stored by its name. The second one gets its
// own card ("Drifter Movie") instead of overwriting the first and moving its Sheet row. A card that
// was only guessed to be the other type (same page, or never more than "Episode 1") is corrected.
function separateNamesake(title, mediaType, pageUrl, knownShows) {
  const list = Array.isArray(knownShows) ? knownShows : Object.values(knownShows || {});
  const find = (name) => list.find((show) => show && show.title && slugify(show.title) === slugify(name));
  const typeOf = (show) => (show.mediaType === "movie" ? "movie" : "series");
  const type = mediaType === "movie" ? "movie" : "series";
  const ownName = `${title} ${type === "movie" ? "Movie" : "TV Series"}`;

  const namesake = find(title);
  if (namesake && typeOf(namesake) === type) return title;
  const own = find(ownName);
  if (own && typeOf(own) === type) return own.title;
  if (!namesake || pageKeyUrl(namesake.url) === pageKeyUrl(pageUrl)) return title;

  const fromUrl = episodeFromUrl(namesake.url || "");
  const urlSaysSeries = fromUrl.episode !== null || fromUrl.season !== null || isSeriesUrl(namesake.url);
  const certain =
    typeOf(namesake) === "movie" ? !urlSaysSeries : urlSaysSeries || Boolean(namesake.season) || namesake.episodeNum > 1;
  return certain ? ownName : title;
}

// True when the page title explicitly advertises a full movie
function isMovieTitleHint(rawTitle, domTitle) {
  const combined = `${rawTitle || ""} ${domTitle || ""}`;
  return /\b(?:full\s+movie|watch\s+movie|movie\s+online)\b/i.test(combined);
}

// Clean title and extract season/episode/movie info.
// options.knownShows: the tracked shows (map or array), used to fold "Show - Episode Title" into "Show".
function parseTitleAndEpisode(rawTitle, url, domTitle, domEpisode, manualOverride, domMediaType, frameUrl = "", options = {}) {
  const pageUrl = url || "";
  const fromUrl = episodeFromUrl(pageUrl);
  rawTitle = splitGluedEpisode(rawTitle, fromUrl.season);
  domTitle = isSectionHeading(domTitle) ? "" : splitGluedEpisode(domTitle, fromUrl.season);
  const urlIsMovie = isMovieUrl(pageUrl);
  const urlIsSeries = isSeriesUrl(pageUrl);
  const fromTitle = episodeFromText(cleanTitle(rawTitle, pageUrl));
  const fromDom = urlIsMovie ? { season: null, episode: null } : episodeFromText(domEpisode);
  const fromDomTitle = episodeFromText(domTitle);

  // Embedded player iframe URLs (e.g. player-cdn.example/embed/movie/5009 or player-host.example/embed/tv/...) carry
  // movie/series signals even when the host SPA URL is a generic /watch/{id}.
  const frameIsMovie = Boolean(frameUrl && !urlIsSeries && fromUrl.episode === null && fromUrl.season === null && isMovieUrl(frameUrl));
  const fromFrameUrl = urlIsMovie || frameIsMovie ? { season: null, episode: null } : episodeFromUrl(frameUrl);
  const frameIsSeries = Boolean(
    frameUrl &&
      !urlIsMovie &&
      (fromFrameUrl.episode !== null || fromFrameUrl.season !== null || isSeriesUrl(frameUrl))
  );

  const firstOf = (field) =>
    [fromTitle, fromUrl, fromDom, fromDomTitle, fromFrameUrl]
      .map((source) => source[field])
      .find((value) => value !== null);

  let season = firstOf("season") ?? null;
  let episode = firstOf("episode") ?? null;

  // ?ep= is the last resort: on some sites it is an internal ID, and the page's own
  // active-episode button (fromDom above) is the better answer when there is one.
  if (episode === null && !urlIsMovie && !frameIsMovie) {
    try {
      const ep = new URL(pageUrl).searchParams.get("ep");
      if (ep && /^\d{1,4}$/.test(ep)) episode = parseInt(ep, 10);
    } catch (e) {
      // ignore
    }
  }

  // Some sites tag every page as a movie: a season and episode in the URL are the better proof.
  const domSaysMovie = domMediaType === "movie" && (fromUrl.season === null || fromUrl.episode === null);

  // Classify mediaType: manual override > explicit page movie/DOM > series tokens > player iframe movie/series > movie title hint
  let mediaType = null;
  if (manualOverride && (manualOverride.mediaType === "movie" || manualOverride.mediaType === "series")) {
    mediaType = manualOverride.mediaType;
  } else if (urlIsMovie || domSaysMovie) {
    mediaType = "movie";
  } else if (episode !== null || season !== null || domMediaType === "series") {
    mediaType = "series";
  } else if (frameIsMovie) {
    mediaType = "movie";
  } else if (frameIsSeries) {
    mediaType = "series";
  } else if (isMovieTitleHint(rawTitle, domTitle)) {
    mediaType = "movie";
  } else if (manualOverride) {
    mediaType = "series";
  }

  if (mediaType === "movie") {
    season = null;
    episode = null;
  }

  const withoutTokens = (text) =>
    text
      .replace(/\b(?:Season|S)\s*\d+(?:[\s_.:,-]*(?:Episode|Ep|E)\s*\d+)?\b/gi, "")
      .replace(/\b(?:Episode|Ep|E)\s*\d+\b/gi, "")
      .replace(/\s+/g, " ")
      .replace(/[\s\-_:,–—·•|]+$/, "")
      .replace(/^[\s\-_:,–—·•|]+/, "")
      .trim();

  let showTitle = "";
  if (manualOverride && manualOverride.title) {
    showTitle = manualOverride.title.trim();
    if (mediaType !== "movie") {
      if (manualOverride.exact) {
        season = manualOverride.season || season;
        const manualEp = manualOverride.episodeNum;
        if (manualEp !== null && manualEp !== undefined) episode = manualEp;
      } else if (season === null) {
        season = manualOverride.season || null;
      }
    }
  } else {
    const isSeriesPage = mediaType === "series";
    const showName = (text) => withoutTokens(isSeriesPage ? cutEpisodeNameAfterToken(text) : text);
    const domName = showName(cleanTitle(domTitle, pageUrl));
    const tabName = showName(cleanTitle(rawTitle, pageUrl));
    const useDom = domName.length > 2 && !isPlaceholderOrSiteTitle(domName, pageUrl);
    const useTab = !isPlaceholderOrSiteTitle(tabName, pageUrl);
    if (useDom) {
      showTitle = domName;
    } else if (useTab) {
      showTitle = tabName;
    }
    // A heading that has nothing to do with the show in the URL is the episode's name. A title that is
    // already tracked stays (the site may use another language in its URLs), unless the URL's show
    // is tracked too.
    const urlName = isSeriesPage && showTitle ? showNameFromUrl(pageUrl, options.knownShows) : "";
    if (urlName) {
      const fitsUrl = (name) => [urlName, ...urlTitleSlugs(pageUrl)].some((slug) => isSameName(name, slug));
      const isTracked = (name) => knownSeriesList(options.knownShows).some((show) => slugify(show.title) === slugify(name));
      if (!fitsUrl(showTitle) && (!isTracked(showTitle) || isTracked(urlName))) {
        showTitle = useTab && fitsUrl(tabName) ? tabName : urlName;
      }
    }
    // Movie titles keep their subtitle ("Brave Five: Return of the Iron Comet").
    if (isSeriesPage && showTitle) {
      showTitle = canonicalSeriesTitle(showTitle, { pageUrl, frameUrl, knownShows: options.knownShows });
    }
  }

  // If title became too short or empty, extract a real show slug from URL (never generic segments like "tv" or random IDs)
  if (!showTitle || showTitle.length < 2) {
    try {
      const segments = (routeOf(pageUrl) || { path: "" }).path.split("/").filter(Boolean);
      for (let i = segments.length - 1; i >= 0; i--) {
        const rawSeg = segments[i];
        if (isRandomIdSegment(rawSeg) || GENERIC_PATH_SEGMENTS.test(rawSeg)) continue;
        const seg = nameFromSlug(rawSeg);
        if (
          seg.length >= 2 &&
          !GENERIC_PATH_SEGMENTS.test(seg) &&
          !isPlaceholderOrSiteTitle(seg, pageUrl)
        ) {
          showTitle = seg;
          break;
        }
      }
    } catch (e) {
      // ignore
    }
  }

  const hasRealTitle = Boolean(showTitle && showTitle.length >= 2 && !isPlaceholderOrSiteTitle(showTitle, pageUrl));
  if (!hasRealTitle) {
    showTitle = mediaType === "movie" ? "Unknown Movie" : "Unknown Series";
  } else if (!manualOverride && mediaType) {
    showTitle = separateNamesake(showTitle, mediaType, pageUrl, options.knownShows);
  }

  const seasonStr = mediaType === "movie" ? "—" : (season !== null ? `S${String(season).padStart(2, "0")}` : "—");
  let epString;
  if (mediaType === "movie") {
    epString = "Movie";
  } else if (manualOverride && manualOverride.exact && manualOverride.episode && manualOverride.episodeNum == null) {
    epString = manualOverride.episode;
  } else if (season !== null && episode !== null) {
    epString = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
  } else if (episode !== null) {
    epString = `Episode ${episode}`;
  } else if (manualOverride) {
    // Same show on a page where the episode can't be read: don't claim the old episode number.
    epString = "Episode ?";
  } else {
    epString = "Episode 1";
  }

  const isMovie = mediaType === "movie" && (Boolean(manualOverride) || hasRealTitle);
  const isSeries = mediaType === "series" && (Boolean(manualOverride) || (episode !== null && hasRealTitle));

  return {
    showTitle,
    mediaType: mediaType || "series",
    season,
    seasonString: seasonStr,
    episode: epString,
    episodeNum: episode,
    showId: slugify(showTitle),
    isMovie,
    isSeries,
    isTrackable: isMovie || isSeries
  };
}

// True only when the saved position really belongs to the episode (or movie) on this page.
function isSameEpisode(show, parsed, pageUrl) {
  if (!show || !parsed) return false;
  const bare = pageKeyUrl;
  if (show.mediaType === "movie" || parsed.mediaType === "movie") {
    if (show.mediaType === "movie" && parsed.mediaType === "movie") return true;
    // Allow resuming a saved movie on the exact same watch URL even if top-frame metadata
    // didn't detect a movie hint yet (e.g. manually reclassified movies or delayed embed load).
    if (show.mediaType === "movie" && !parsed.isSeries && bare(show.url) && bare(show.url) === bare(pageUrl)) {
      return true;
    }
    return false;
  }
  const hasParsedEp = parsed.episodeNum !== null && parsed.episodeNum !== undefined;
  const hasShowEp = show.episodeNum !== null && show.episodeNum !== undefined;
  if (hasParsedEp && hasShowEp) {
    if (parsed.episodeNum !== show.episodeNum) return false;
    const bothHaveSeason =
      parsed.season !== null && parsed.season !== undefined && show.season !== null && show.season !== undefined;
    return !bothHaveSeason || parsed.season === show.season;
  }
  return Boolean(bare(show.url) && bare(show.url) === bare(pageUrl));
}

// Whether a playing video may be tracked automatically:
//   - social/short-video sites: never (isNoiseUrl)
//   - a site on Mark's Ignored Sites list (page or player frame): never
//   - YouTube/Twitch: only with a Track Tab override or the Settings opt-in
function autoTrackDecision(pageUrl, { frameUrl = "", hasOverride = false, autoTrackVideoSites = false, ignoredSites = [] } = {}) {
  if (isNoiseUrl(pageUrl)) return { allowed: false, reason: "noise" };
  if (isIgnoredSite(pageUrl, ignoredSites) || (frameUrl && isIgnoredSite(frameUrl, ignoredSites))) {
    return { allowed: false, reason: "ignored" };
  }
  if (isOptInVideoSite(pageUrl) && !hasOverride && !autoTrackVideoSites) {
    return { allowed: false, reason: "opt-in" };
  }
  return { allowed: true, reason: "" };
}

// Movies finish themselves at 90%. A series only finishes when Mark clicks ✓ Done: at 90% the
// episode is marked done (Ep Done pill + "+1 Ep") and the show stays in Watching mid-season.
function computePlaybackStatus({ mediaType, progressPercent, existingShow, sameEpisode }) {
  const reachedEnd = Number(progressPercent) >= 90;
  if (mediaType === "movie") {
    return { status: reachedEnd ? "completed" : "watching", episodeCompleted: false };
  }
  // A series Mark marked ✓ Done stays done while the same episode keeps playing (end credits);
  // any other episode puts it back in Watching.
  const keepManualDone = Boolean(existingShow && existingShow.status === "completed" && sameEpisode);
  return { status: keepManualDone ? "completed" : "watching", episodeCompleted: reachedEnd };
}

function episodeLabel(season, episodeNum) {
  if (episodeNum === null || episodeNum === undefined) return "Episode ?";
  if (season !== null && season !== undefined) {
    return `S${String(season).padStart(2, "0")}E${String(episodeNum).padStart(2, "0")}`;
  }
  return `Episode ${episodeNum}`;
}

// Rewrites the episode number in a resume URL (?e=6 → ?e=7, /tv/x/1/6 → /tv/x/1/7, hash routes too),
// but only where the URL provably carries this episode. Otherwise returns the URL unchanged.
function advanceEpisodeUrl(url, currentEp, nextEp) {
  if (!url || currentEp === null || currentEp === undefined) return url;
  const route = routeOf(url);
  if (!route) return url;
  const fromUrl = episodeFromUrl(url);

  for (const name of ["episode", "e", "ep"]) {
    const value = route.params.get(name);
    if (!value || !/^\d{1,4}$/.test(value) || parseInt(value, 10) !== currentEp) continue;
    // ?ep= is an internal ID on some sites: only trust it when it equals the tracked episode (checked above).
    const re = new RegExp(`([?&]${name}=)0*${currentEp}(?=&|#|$)`);
    if (re.test(url)) return url.replace(re, `$1${nextEp}`);
  }

  if (fromUrl.episode !== currentEp) return url;
  const tvPath = new RegExp(`(/(?:tv|series|shows?|anime)/[^/?#]+/\\d{1,2}/)0*${currentEp}(/?)(?=[?#]|$)`, "i");
  if (tvPath.test(url)) return url.replace(tvPath, `$1${nextEp}$2`);
  const named = new RegExp(`((?:^|[^a-z0-9])(?:episode|ep|e)[-_./]?)0*${currentEp}(?![0-9])`, "i");
  if (named.test(url)) return url.replace(named, `$1${nextEp}`);
  return url;
}

// The "+1 Ep" button: next episode, back to 00:00, still watching.
function advanceShowEpisode(show) {
  const parsedEp = episodeFromText(show.episode || "").episode;
  const current = Number.isInteger(show.episodeNum) ? show.episodeNum : parsedEp;
  const next = Number.isInteger(current) ? current + 1 : 1;
  const season = Number.isInteger(show.season) ? show.season : null;
  return {
    episodeNum: next,
    episode: episodeLabel(season, next),
    seasonString: season !== null ? `S${String(season).padStart(2, "0")}` : show.seasonString || "—",
    currentTime: 0,
    formattedTime: "00:00",
    progressPercent: 0,
    episodeCompleted: false,
    status: "watching",
    url: Number.isInteger(current) ? advanceEpisodeUrl(show.url || "", current, next) : show.url || ""
  };
}

// Normalize a stored or remote show object (clean site suffixes, drop placeholders, canonicalize ID, repair stale percent)
function normalizeShowRecord(show) {
  if (!show || typeof show !== "object") return null;
  const rawTitle = (show.title || "").trim();
  if (!rawTitle || isPlaceholderOrSiteTitle(rawTitle, show.url || "")) return null;

  const cleaned = cleanTitle(rawTitle, show.url || "");
  const finalTitle = cleaned.length >= 2 ? cleaned : rawTitle;
  if (!finalTitle || isPlaceholderOrSiteTitle(finalTitle, show.url || "")) return null;

  const canonicalId = slugify(finalTitle);
  const movie =
    show.mediaType === "movie" ||
    String(show.episode || "").trim().toLowerCase() === "movie" ||
    isMovieUrl(show.url || "");

  const curSec = Number(show.currentTime) || 0;
  const durSec = Number(show.duration) || 0;
  let progressPercent = Number(show.progressPercent);
  if (!Number.isFinite(progressPercent) || progressPercent < 0) {
    progressPercent = 0;
  }
  if (durSec > 0 && curSec > 0) {
    const computedPct = Math.min(100, Math.round((curSec / durSec) * 100));
    if ((progressPercent === 0 && computedPct > 0) || Math.abs(computedPct - progressPercent) > 2) {
      progressPercent = computedPct;
    }
  }

  const normalized = {
    ...show,
    id: canonicalId,
    title: finalTitle,
    mediaType: movie ? "movie" : "series",
    progressPercent,
    formattedTime: show.formattedTime || formatSeconds(curSec),
    formattedDuration: show.formattedDuration || formatSeconds(durSec)
  };

  if (movie) {
    if (show.mediaType && show.mediaType !== "movie") {
      normalized.previousMediaType = show.mediaType;
      normalized.syncStatus = "pending";
    }
    normalized.season = null;
    normalized.seasonString = "—";
    normalized.episode = "Movie";
    normalized.episodeNum = null;
  }

  if (rawTitle && rawTitle !== finalTitle) {
    normalized.previousTitle = normalized.previousTitle || rawTitle;
    normalized.syncStatus = "pending";
  }

  if (show.unmigratedInWatching) {
    normalized.previousMediaType = "series";
    normalized.syncStatus = "pending";
    delete normalized.unmigratedInWatching;
  }

  return normalized;
}

function mergeDuplicateShows(existing, incoming) {
  const existingTime = existing.lastUpdated || 0;
  const incomingTime = incoming.lastUpdated || 0;
  const incomingWins =
    incomingTime > existingTime ||
    (incomingTime === existingTime && (incoming.currentTime || 0) >= (existing.currentTime || 0));

  const winner = incomingWins ? incoming : existing;
  const loser = incomingWins ? existing : incoming;

  const merged = {
    ...loser,
    ...winner,
    sceneAnchor: winner.sceneAnchor || loser.sceneAnchor || "",
    url: winner.url || loser.url || ""
  };

  if (loser.previousTitle || (loser.title && loser.title !== merged.title)) {
    merged.previousTitle = merged.previousTitle || loser.previousTitle || loser.title;
    merged.syncStatus = "pending";
  }
  if (loser.previousMediaType && !merged.previousMediaType) {
    merged.previousMediaType = loser.previousMediaType;
    merged.syncStatus = "pending";
  }

  return merged;
}

function normalizeAndDedupeShowsMap(showsMap) {
  const out = {};
  let changed = false;
  const normalized = [];

  for (const [key, rawShow] of Object.entries(showsMap || {})) {
    const norm = normalizeShowRecord(rawShow);
    if (!norm) {
      changed = true;
      continue;
    }
    if (
      key !== norm.id ||
      rawShow.title !== norm.title ||
      rawShow.mediaType !== norm.mediaType ||
      rawShow.episode !== norm.episode ||
      rawShow.progressPercent !== norm.progressPercent
    ) {
      changed = true;
    }
    normalized.push(norm);
  }

  // Fold "Show - Episode Title" cards saved by older versions into their show. previousTitle is
  // the title the Sheet row still has, so the next sync updates that row instead of adding one.
  for (const norm of normalized) {
    if (norm.mediaType === "movie") continue;
    const others = normalized.filter((other) => other !== norm);
    const canonical = canonicalSeriesTitle(norm.title, { pageUrl: norm.url, knownShows: others });
    if (canonical && canonical !== norm.title) {
      norm.previousTitle = norm.previousTitle || norm.title;
      norm.title = canonical;
      norm.id = slugify(canonical);
      norm.syncStatus = "pending";
      changed = true;
    }
  }

  for (const norm of normalized) {
    if (!out[norm.id]) {
      out[norm.id] = norm;
    } else {
      out[norm.id] = mergeDuplicateShows(out[norm.id], norm);
      changed = true;
    }
  }

  return { shows: out, changed };
}

// ---------------------------------------------------------------------------
// ✏️ edit on a card
// ---------------------------------------------------------------------------

function validateShowEdit(edits) {
  if (!String((edits && edits.title) || "").trim()) return "Title can't be empty";
  const url = String((edits && edits.url) || "").trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) return "Resume link must start with http:// or https://";
  return "";
}

// previousTitle / previousMediaType keep what the Sheet row still says, so the next sync renames
// or moves that row in place instead of adding a second one.
function applyShowEdit(show, edits, now = Date.now()) {
  const title = String(edits.title || "").trim();
  const mediaType = edits.mediaType === "movie" ? "movie" : "series";
  const oldType = show.mediaType === "movie" ? "movie" : "series";
  const toPositiveInt = (value) => {
    const n = parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const edited = {
    ...show,
    title,
    mediaType,
    url: edits.url !== undefined ? String(edits.url).trim() : show.url,
    syncStatus: "pending",
    lastUpdated: now
  };
  if (title !== show.title) edited.previousTitle = show.previousTitle || show.title;
  if (mediaType !== oldType) edited.previousMediaType = show.previousMediaType || oldType;

  if (mediaType === "movie") {
    Object.assign(edited, { season: null, seasonString: "—", episode: "Movie", episodeNum: null, episodeCompleted: false });
    return edited;
  }

  const season = toPositiveInt(edits.season);
  const episodeNum = toPositiveInt(edits.episodeNum);
  const keptLabel = oldType === "series" && show.episode && show.episode !== "Movie" ? show.episode : "Episode 1";
  const episodeChanged = season !== (show.season ?? null) || episodeNum !== (show.episodeNum ?? null) || oldType === "movie";
  Object.assign(edited, {
    season,
    seasonString: season ? `S${String(season).padStart(2, "0")}` : "—",
    episodeNum,
    episode: episodeNum !== null ? episodeLabel(season, episodeNum) : keptLabel
  });
  // "Ep Done" belonged to the episode it was set on.
  if (episodeChanged) edited.episodeCompleted = false;
  return edited;
}

// ---------------------------------------------------------------------------
// Sheet sync bookkeeping
// ---------------------------------------------------------------------------

// The POST body for one show. clientId lets a batch reply be matched back to its show;
// clearAnchor tells the Sheet that a blank Scene Anchor is deliberate.
function buildSyncPayload(show, clientId) {
  const isMovie = show.mediaType === "movie" || isMovieUrl(show.url);
  const payload = {
    showTitle: show.title,
    previousTitle: show.previousTitle || "",
    mediaType: isMovie ? "movie" : "series",
    previousMediaType: show.previousMediaType || "",
    season: isMovie ? null : show.season,
    seasonString: isMovie ? "—" : (show.seasonString || (show.season ? `S${String(show.season).padStart(2, "0")}` : "—")),
    episode: isMovie ? null : show.episodeNum,
    episodeString: isMovie ? "Movie" : show.episode,
    currentTime: show.currentTime,
    currentTimeFormatted: show.formattedTime,
    duration: show.duration,
    durationFormatted: show.formattedDuration,
    progressPercent: show.progressPercent || 0,
    status: show.status || "",
    sceneAnchor: show.sceneAnchor || "",
    url: show.url,
    updatedAt: new Date(show.lastUpdated || Date.now()).toISOString()
  };
  if (show.clearAnchorPending && !show.sceneAnchor) payload.clearAnchor = true;
  if (clientId !== undefined) payload.clientId = clientId;
  return payload;
}

// Whether a show still has to reach the Sheet.
function showNeedsPush(show) {
  return Boolean(show) && (show.syncStatus !== "synced" || (show.lastUpdated || 0) > (show.lastSyncedAt || 0));
}

// The 5-minute retry alarm only runs while something is waiting for the Sheet.
function needsSyncRetry(shows, deletedShows) {
  return (
    Object.values(shows || {}).some((s) => s && (s.syncStatus === "pending" || s.syncStatus === "error")) ||
    Object.values(deletedShows || {}).some((d) => d && !d.syncedRemote)
  );
}

// A synced deletion tombstone only stops a stale Sheet row from coming back; after 90 days that
// can't happen any more. Unsynced ones stay until the Sheet confirms the delete.
const TOMBSTONE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
function pruneDeletedShows(deletedShows, now = Date.now(), maxAgeMs = TOMBSTONE_MAX_AGE_MS) {
  const kept = {};
  let removed = 0;
  for (const [id, entry] of Object.entries(deletedShows || {})) {
    if (entry && entry.syncedRemote && (entry.deletedAt || 0) < now - maxAgeMs) {
      removed++;
      continue;
    }
    kept[id] = entry;
  }
  return { deletedShows: kept, removed };
}

// One-time cleanup of what versions before the noise filter stored. Keeps a copy of the old list.
function cleanStoredShows(shows, minDurationSeconds) {
  const cleaned = {};
  for (const show of Object.values(shows)) {
    if (isNoiseUrl(show.url)) continue;
    if (show.duration && show.duration < minDurationSeconds) continue;
    const parsed = parseTitleAndEpisode(show.title, show.url);
    if (!parsed.isSeries) continue;

    const rebuilt = {
      ...show,
      id: parsed.showId,
      title: parsed.showTitle,
      season: parsed.season,
      seasonString: parsed.seasonString,
      episode: parsed.episode,
      episodeNum: parsed.episodeNum
    };
    const other = cleaned[parsed.showId];
    if (!other) {
      cleaned[parsed.showId] = rebuilt;
    } else {
      // Same show stored twice: the newest position wins, a typed scene anchor is never lost.
      const newer = (rebuilt.lastUpdated || 0) >= (other.lastUpdated || 0) ? rebuilt : other;
      const older = newer === rebuilt ? other : rebuilt;
      cleaned[parsed.showId] = { ...newer, sceneAnchor: newer.sceneAnchor || older.sceneAnchor };
    }
  }
  return cleaned;
}

const PARSER_EXPORTS = {
  formatSeconds,
  slugify,
  GENERIC_PATH_SEGMENTS,
  isRandomIdSegment,
  isHashRoute,
  routeOf,
  pageKeyUrl,
  urlTitleSlugs,
  mediaIdsFromUrl,
  cutEpisodeNameAfterToken,
  canonicalSeriesTitle,
  autoTrackDecision,
  validateShowEdit,
  applyShowEdit,
  buildSyncPayload,
  showNeedsPush,
  needsSyncRetry,
  TOMBSTONE_MAX_AGE_MS,
  pruneDeletedShows,
  computePlaybackStatus,
  episodeLabel,
  advanceEpisodeUrl,
  advanceShowEpisode,
  isSiteSegment,
  stripSiteName,
  cleanTitle,
  episodeFromText,
  episodeFromUrl,
  overrideKey,
  findOverride,
  isMovieUrl,
  isSeriesUrl,
  isMovieTitleHint,
  parseTitleAndEpisode,
  isSameEpisode,
  normalizeShowRecord,
  mergeDuplicateShows,
  normalizeAndDedupeShowsMap,
  cleanStoredShows
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = PARSER_EXPORTS;
}
