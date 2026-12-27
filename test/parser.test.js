/**
 * Stream Progress Tracker - parser unit tests, plus content-timing.js and apps-script.js (zero dependencies).
 * Run from anywhere:  node test/parser.test.js
 * Exit code 1 when any test fails, so a failure can't be missed in a script.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

require(path.join(__dirname, "..", "filters.js"));
const P = require(path.join(__dirname, "..", "parser.js"));

const results = { passed: 0, failed: [] };

function test(name, fn) {
  try {
    fn();
    results.passed++;
  } catch (err) {
    results.failed.push({ name, err });
  }
}

// parseTitleAndEpisode(rawTitle, url, domTitle, domEpisode, override, domMediaType, frameUrl, options)
function parse(rawTitle, url, extra = {}) {
  return P.parseTitleAndEpisode(
    rawTitle,
    url,
    extra.domTitle || "",
    extra.domEpisode || "",
    extra.override || null,
    extra.domMediaType || "",
    extra.frameUrl || "",
    extra.options || {}
  );
}

// ---------------------------------------------------------------------------
// URL patterns seen on streaming sites. Hosts, titles and IDs in these tests are invented: never paste
// a real watch list here, this file is public.
// ---------------------------------------------------------------------------

test("alphastream.example: site suffix stripped, S/E from title", () => {
  const p = parse("Briefcase Season 2 Episode 6 - AlphaStream", "https://alphastream.example/tv/briefcase/2/6");
  assert.equal(p.showTitle, "Briefcase");
  assert.equal(p.season, 2);
  assert.equal(p.episodeNum, 6);
  assert.equal(p.mediaType, "series");
  assert.equal(p.isTrackable, true);
});

test("betaanime.example: ?ep=209 is the episode when nothing better exists", () => {
  const p = parse("Kitsune: Second Wind | BetaAnime", "https://www.betaanime.example/watch?id=5005&ep=209");
  assert.equal(p.showTitle, "Kitsune: Second Wind");
  assert.equal(p.episodeNum, 209);
  assert.equal(p.episode, "Episode 209");
});

test("gammaview.example: /tv/{slug}/{s}/{e} path", () => {
  const p = parse("Drifter - GammaView", "https://gammaview.example/tv/drifter-500002/2/7");
  assert.equal(p.showTitle, "Drifter");
  assert.equal(p.season, 2);
  assert.equal(p.episodeNum, 7);
  assert.equal(p.episode, "S02E07");
});

test("deltawatch.example: /watch/{id}?s=2&e=7", () => {
  const p = parse("The Observer", "https://deltawatch.example/watch/500002?s=2&e=7");
  assert.equal(p.showTitle, "The Observer");
  assert.equal(p.season, 2);
  assert.equal(p.episodeNum, 7);
  assert.equal(p.mediaType, "series");
});

test("deltawatch.example movie: generic /watch/5006 + player-cdn.example embed frame = Movie", () => {
  const p = parse("The 12 Year-Old Captain", "https://deltawatch.example/watch/5006", {
    frameUrl: "https://player-cdn.example/embed/movie/5007"
  });
  assert.equal(p.mediaType, "movie");
  assert.equal(p.episode, "Movie");
  assert.equal(p.season, null);
  assert.equal(p.showTitle, "The 12 Year-Old Captain");
  assert.equal(p.isTrackable, true);
});

test("epsilonmovies.example: /watch/tv/{id}?s=1&e=2 with middle-dot site suffix", () => {
  const p = parse("Night Campus · EpsilonMovies", "https://epsilonmovies.example/watch/tv/500003?s=1&e=2");
  assert.equal(p.showTitle, "Night Campus");
  assert.equal(p.season, 1);
  assert.equal(p.episodeNum, 2);
});

test("epsilonmovies.example: raw URL tab title is a placeholder, DOM title wins", () => {
  const p = parse("epsilonmovies.example/watch/tv/500003?s=1&e=2", "https://epsilonmovies.example/watch/tv/500003?s=1&e=2", {
    domTitle: "Night Campus"
  });
  assert.equal(p.showTitle, "Night Campus");
});

test("zetacine.example: 'Watching X' prefix and site name stripped", () => {
  const p = parse("Watching The Long Case S1 E1 | ZetaCine", "https://zetacine.example/tv/the-long-case/1/1");
  assert.equal(p.showTitle, "The Long Case");
  assert.equal(p.season, 1);
  assert.equal(p.episodeNum, 1);
});

test("etabox.example: series page", () => {
  const p = parse("Prairie Boss S04E06 - EtaBox", "https://etabox.example/tv/prairie-boss/4/6");
  assert.equal(p.showTitle, "Prairie Boss");
  assert.equal(p.episode, "S04E06");
});

test("thetatv.example: 'ThetaTV Player' label is never a title", () => {
  assert.equal(isPlaceholderOrSiteTitle("ThetaTV Player", "https://thetatv.example/watch/tv/1"), true);
  const p = parse("ThetaTV Player", "https://thetatv.example/tv/the-final-roster/2/8", { domTitle: "The Final Roster" });
  assert.equal(p.showTitle, "The Final Roster");
  assert.equal(p.episode, "S02E08");
});

test("iotamovies.example: /movie/{slug} is a movie, never Episode 1", () => {
  const p = parse("The Paper Theorem - IotaMovies", "https://iotamovies.example/movie/the-paper-theorem-1234");
  assert.equal(p.mediaType, "movie");
  assert.equal(p.episode, "Movie");
  assert.equal(p.showTitle, "The Paper Theorem");
});

test("kappavideo.example: episode tokens stripped from the show title", () => {
  const p = parse("Silver Thistle S2 E1 - KappaVideo", "https://www.kappavideo.example/en/play/5000009/12345678");
  assert.equal(p.showTitle, "Silver Thistle");
  assert.equal(p.season, 2);
  assert.equal(p.episodeNum, 1);
});

test("lambdaplay.example: hash-routed SPA #watch/tv/{id}?s=1&e=6", () => {
  const url = "https://lambdaplay.example/#watch/tv/50004?s=1&e=6";
  assert.deepEqual(P.episodeFromUrl(url), { season: 1, episode: 6 });
  assert.equal(P.isSeriesUrl(url), true);
  assert.equal(P.isMovieUrl(url), false);
  const p = parse("Drifter", url);
  assert.equal(p.episode, "S01E06");
  assert.equal(p.mediaType, "series");
  assert.equal(p.isTrackable, true);
});

test("hash-routed movie page (#/movie/{id}) is a movie", () => {
  assert.equal(P.isMovieUrl("https://lambdaplay.example/#/movie/5006"), true);
  assert.equal(P.isMovieUrl("https://lambdaplay.example/#comments"), false, "a plain fragment is not a route");
});

test("overrideKey reads the hash route (Track Tab carries to the next episode)", () => {
  const a = P.overrideKey("https://lambdaplay.example/#watch/tv/50004?s=1&e=6");
  const b = P.overrideKey("https://lambdaplay.example/#watch/tv/50004?s=1&e=7");
  assert.ok(a, "a hash-routed show page must get a key");
  assert.equal(a, b);
  assert.notEqual(a, P.overrideKey("https://lambdaplay.example/#watch/tv/5010?s=1&e=1"));
});

test("omegaseries.example: /s/{slug}-{tmdb}?w=1&s=1&e=3 reads S01E03", () => {
  const p = parse("Vexel", "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=3");
  assert.equal(p.showTitle, "Vexel");
  assert.equal(p.season, 1);
  assert.equal(p.episodeNum, 3);
});

// ---------------------------------------------------------------------------
// "Show - Episode Title" stays one show
// ---------------------------------------------------------------------------

test("omegaseries.example 'Vexel - Lost Harbor': URL slug proves the show is Vexel", () => {
  const p = parse("Vexel - Lost Harbor", "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=3");
  assert.equal(p.showTitle, "Vexel");
  assert.equal(p.showId, "vexel");
  assert.equal(p.episode, "S01E03");
});

test("'Vexel - Lost Harbor' on a slug-less URL folds into the tracked show Vexel", () => {
  const knownShows = { vexel: { id: "vexel", title: "Vexel", mediaType: "series", url: "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=2" } };
  const p = parse("Vexel - Lost Harbor", "https://deltawatch.example/watch/50001?s=1&e=3", { options: { knownShows } });
  assert.equal(p.showTitle, "Vexel");
});

test("kappavideo.example 'Silver Thistle - The First Spark' folds into tracked Silver Thistle", () => {
  const knownShows = { "silver-thistle": { id: "silver-thistle", title: "Silver Thistle", mediaType: "series", url: "" } };
  const p = parse("Silver Thistle - The First Spark", "https://www.kappavideo.example/en/play/5000009/12345678", {
    domEpisode: "S2 E1",
    options: { knownShows }
  });
  assert.equal(p.showTitle, "Silver Thistle");
  assert.equal(p.episodeNum, 1);
});

test("episode name after the episode token is dropped ('Silver Thistle S2 E1 - The First Spark')", () => {
  const p = parse("Silver Thistle S2 E1 - The First Spark", "https://www.kappavideo.example/en/play/5000009/12345678");
  assert.equal(p.showTitle, "Silver Thistle");
  assert.equal(p.season, 2);
  assert.equal(p.episodeNum, 1);
});

test("no evidence, no split: an unknown 'A - B' series title is left alone", () => {
  const p = parse("Some Show - Something", "https://deltawatch.example/watch/555?s=1&e=1");
  assert.equal(p.showTitle, "Some Show - Something");
});

test("colon spin-offs are not folded into the parent show ('Kitsune: Second Wind' vs tracked 'Kitsune')", () => {
  const knownShows = { kitsune: { id: "kitsune", title: "Kitsune", mediaType: "series", url: "https://www.betaanime.example/watch?id=20&ep=5" } };
  const p = parse("Kitsune: Second Wind", "https://www.betaanime.example/watch?id=5005&ep=209", { options: { knownShows } });
  assert.equal(p.showTitle, "Kitsune: Second Wind");
});

test("movie pages never fold a subtitle, even when the prefix is a tracked show", () => {
  const knownShows = { "brave-five": { id: "brave-five", title: "Brave Five", mediaType: "series", url: "" } };
  const p = parse("Brave Five: Return of the Iron Comet", "https://iotamovies.example/movie/brave-five-return-of-the-iron-comet-5006", {
    options: { knownShows }
  });
  assert.equal(p.showTitle, "Brave Five: Return of the Iron Comet");
  assert.equal(p.mediaType, "movie");
});

test("URL slug naming the full title keeps it whole", () => {
  assert.equal(
    P.canonicalSeriesTitle("Skyline: The Last Cartographer", { pageUrl: "https://omegaseries.example/s/skyline-the-last-cartographer-511?s=1&e=1" }),
    "Skyline: The Last Cartographer"
  );
});

test("stored duplicate 'Silver Thistle - The First Spark' merges into Silver Thistle with previousTitle", () => {
  const { shows } = P.normalizeAndDedupeShowsMap({
    "silver-thistle-the-first-spark": {
      title: "Silver Thistle - The First Spark", mediaType: "series", season: 2, episodeNum: 1, episode: "S02E01",
      url: "https://www.kappavideo.example/en/play/5000009/12345678", currentTime: 36, duration: 1429, lastUpdated: 200
    },
    "silver-thistle": {
      title: "Silver Thistle", mediaType: "series", season: 1, episodeNum: 170, episode: "S01E170",
      url: "https://www.kappavideo.example/en/play/1000/1", currentTime: 600, duration: 1429, lastUpdated: 100
    }
  });
  assert.deepEqual(Object.keys(shows), ["silver-thistle"]);
  const merged = shows["silver-thistle"];
  assert.equal(merged.title, "Silver Thistle");
  assert.equal(merged.episode, "S02E01", "newest progress wins");
  assert.equal(merged.previousTitle, "Silver Thistle - The First Spark", "Sheet row gets renamed, not duplicated");
  assert.equal(merged.syncStatus, "pending");
});

// ---------------------------------------------------------------------------
// The show's name, not the episode's or a page section's
// ---------------------------------------------------------------------------

test("an episode name in the heading loses to the show named in the URL", () => {
  const url = "https://www.betaanime.example/watch/f3iFlWCJtx7zrIhtEf4JWIy022yp7pVc/kitsune-tales?ep=2&audio=sub";
  for (const heading of ["The Baker's Errand", "Secret of the Kitsune Tale", "2 - A Fox and The Lantern"]) {
    const p = parse(`${heading} | BetaAnime`, url, { domTitle: heading });
    assert.equal(p.showTitle, "Kitsune Tales", heading);
    assert.equal(p.episodeNum, 2);
  }
});

test("the tab title wins over the URL's spelling when it names the same show", () => {
  const p = parse("Kitsune: Second Wind | BetaAnime", "https://www.betaanime.example/watch/kitsune-second-wind-5005?ep=2", {
    domTitle: "The Baker's Errand"
  });
  assert.equal(p.showTitle, "Kitsune: Second Wind");
});

test("a tracked show gives its own spelling when only the URL names it", () => {
  const knownShows = { "kitsune-second-wind": { id: "kitsune-second-wind", title: "Kitsune: Second Wind", mediaType: "series", url: "" } };
  const p = parse("The Baker's Errand", "https://www.betaanime.example/watch/kitsune-second-wind-5005?ep=2", { options: { knownShows } });
  assert.equal(p.showTitle, "Kitsune: Second Wind");
});

test("a heading that matches the URL, or can't be compared with it, is kept", () => {
  const title = (heading, url) => parse(heading, url, { domTitle: heading }).showTitle;
  assert.equal(title("Tom Barlow's Jack Finch", "https://omegaseries.example/s/tom-barlow-s-jack-finch-50004?s=1&e=6"), "Tom Barlow's Jack Finch");
  assert.equal(title("Tom Barlow's Jack Finch", "https://omegaseries.example/s/jack-finch-50004?s=1&e=6"), "Tom Barlow's Jack Finch");
  assert.equal(title("Law & Harbor", "https://omegaseries.example/s/law-and-harbor-50004?s=1&e=6"), "Law & Harbor");
  assert.equal(title("Café Tōrin", "https://omegaseries.example/s/cafe-torin-50004?s=1&e=6"), "Café Tōrin");
  assert.equal(title("狐の物語", "https://omegaseries.example/s/kitsune-tales-50004?s=1&e=6"), "Kitsune Tales", "no Latin letters: the URL names it");
  assert.equal(title("Pilot Light", "https://omegaseries.example/genre/sci-fi/watch/50004?s=1&e=6"), "Pilot Light", "a genre is not a show");
  assert.equal(title("Pilot Light", "https://omegaseries.example/tv/the-200/1/6"), "Pilot Light", "'the' is not a show");
});

test("a section heading ('Cast') is never the title", () => {
  const url = "https://omegaseries.example/m/beetle-man-long-road-home-600009";
  const p = parse("Beetle-Man: Long Road Home - OmegaSeries", url, { domTitle: "Cast", domMediaType: "movie" });
  assert.equal(p.showTitle, "Beetle-Man: Long Road Home");
  assert.equal(parse("OmegaSeries", url, { domTitle: "Cast", domMediaType: "movie" }).showTitle, "Beetle Man Long Road Home");
  for (const heading of ["Cast", "Cast & Crew", "Trailers", "You May Also Like", "Comments (12)"]) {
    assert.equal(isSectionHeading(heading), true, heading);
  }
  for (const title of ["Cast Adrift", "The Crew", "Outcast", "Trailer Park Kings"]) assert.equal(isSectionHeading(title), false, title);
});

test("a title read from the URL drops the site's ID ('vexel-50001' is Vexel)", () => {
  const p = parse("OmegaSeries", "https://omegaseries.example/s/vexel-50001", { domEpisode: "S1E4", domMediaType: "series" });
  assert.equal(p.showTitle, "Vexel");
  assert.equal(p.showId, "vexel");
});

test("a title that is already tracked keeps its name, whatever the URL says", () => {
  const url = "https://omegaseries.example/s/paper-castle-50004?s=1&e=6";
  const knownShows = { "la-torre-de-papel": { id: "la-torre-de-papel", title: "La Torre de Papel", mediaType: "series", season: 1, episodeNum: 5, url } };
  assert.equal(parse("La Torre de Papel", url, { options: { knownShows } }).showTitle, "La Torre de Papel");
});

test("once the show itself is tracked, an old card named after an episode no longer wins", () => {
  const url = "https://www.betaanime.example/watch/kitsune-tales?ep=2";
  const card = (title) => ({ id: P.slugify(title), title, mediaType: "series", season: null, episodeNum: 2, url });
  const knownShows = { "the-bakers-errand": card("The Baker's Errand"), "kitsune-tales": card("Kitsune Tales") };
  assert.equal(parse("The Baker's Errand", url, { options: { knownShows } }).showTitle, "Kitsune Tales");
});

test("an opaque token in the URL never becomes the title", () => {
  for (const token of ["dQw4w9WgXcQ", "abcdefgh", "550e8400-e29b-41d4-a716-446655440000", "fGhIjKlMnOpQrStUvWx", "index.html"]) {
    const p = parse("Pilot Light", `https://omegaseries.example/watch/${token}?s=1&e=6`, { domTitle: "Pilot Light" });
    assert.equal(p.showTitle, "Pilot Light", token);
  }
});

test("words plus an ID are a name, not a random token", () => {
  assert.equal(P.isRandomIdSegment("beetle-man-long-road-home-600009"), false);
  assert.equal(P.isRandomIdSegment("butterscotchville-600009"), false);
  assert.equal(P.isRandomIdSegment("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(P.isRandomIdSegment("f3iFlWCJtx7zrIhtEf4JWIy022yp7pVc"), true);
});

test("'FinchS1 E3 Episode Name' (glued heading) is the show Finch", () => {
  const url = "https://lambdaplay.example/#watch/tv/50004?s=1&e=3";
  for (const heading of ["Tom Barlow's Jack FinchS1 Black Harbor", "Tom Barlow's Jack FinchS1 E3 Black Harbor", "Tom Barlow's Jack FinchS1E3Black Harbor"]) {
    const p = parse("LambdaPlay", url, { domTitle: heading });
    assert.equal(p.showTitle, "Tom Barlow's Jack Finch", heading);
    assert.equal(p.episode, "S01E03");
  }
  assert.equal(parse("LambdaPlay", url, { domTitle: "ChronoS2 Protocol" }).showTitle, "ChronoS2 Protocol", "not the URL's season");
});

// ---------------------------------------------------------------------------
// A movie and a series with the same name
// ---------------------------------------------------------------------------

const drifterSeries = { id: "drifter", title: "Drifter", mediaType: "series", season: 2, episodeNum: 7, url: "https://deltawatch.example/watch/500002?s=2&e=7" };
const drifterMovie = { id: "drifter", title: "Drifter", mediaType: "movie", season: null, episodeNum: null, url: "https://iotamovies.example/movie/9001" };

test("a movie named like a tracked series gets its own card, on every report", () => {
  const url = "https://iotamovies.example/movie/9001";
  const first = parse("Drifter", url, { options: { knownShows: { drifter: drifterSeries } } });
  assert.deepEqual([first.showTitle, first.showId, first.mediaType], ["Drifter Movie", "drifter-movie", "movie"]);
  const own = { ...drifterMovie, id: "drifter-movie", title: "Drifter Movie" };
  assert.equal(parse("Drifter", url, { options: { knownShows: { drifter: drifterSeries, "drifter-movie": own } } }).showId, "drifter-movie");
});

test("a series named like a tracked movie gets its own card", () => {
  const p = parse("Drifter", "https://deltawatch.example/watch/500002?s=2&e=7", { options: { knownShows: { drifter: drifterMovie } } });
  assert.deepEqual([p.showTitle, p.mediaType, p.episode], ["Drifter TV Series", "series", "S02E07"]);
});

test("a card saved with the wrong type is still corrected, not split", () => {
  const movieUrl = "https://deltawatch.example/watch/9001";
  const guessed = { ...drifterMovie, mediaType: "series", episodeNum: 1, url: movieUrl };
  assert.equal(parse("Drifter", movieUrl, { domMediaType: "movie", options: { knownShows: { drifter: guessed } } }).showId, "drifter");
  const otherPage = { ...guessed, url: "https://site.example/watch/77" };
  assert.equal(parse("Drifter", movieUrl, { domMediaType: "movie", options: { knownShows: { drifter: otherPage } } }).showId, "drifter", "only ever 'Episode 1'");
});

test("a season and episode in the URL beat a page that tags itself a movie", () => {
  const p = parse("Vexel", "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=4", { domTitle: "Vexel", domMediaType: "movie" });
  assert.deepEqual([p.showTitle, p.mediaType, p.episode], ["Vexel", "series", "S01E04"]);
});

// ---------------------------------------------------------------------------
// Series vs movie completion
// ---------------------------------------------------------------------------

test("series at 90%+ stays watching with episodeCompleted", () => {
  const r = P.computePlaybackStatus({ mediaType: "series", progressPercent: 97, existingShow: { status: "watching" }, sameEpisode: true });
  assert.deepEqual(r, { status: "watching", episodeCompleted: true });
});

test("series below 90% is not episode-done", () => {
  assert.deepEqual(P.computePlaybackStatus({ mediaType: "series", progressPercent: 53, existingShow: null, sameEpisode: false }), {
    status: "watching",
    episodeCompleted: false
  });
});

test("movie at 90%+ is completed", () => {
  assert.deepEqual(P.computePlaybackStatus({ mediaType: "movie", progressPercent: 98, existingShow: null, sameEpisode: false }), {
    status: "completed",
    episodeCompleted: false
  });
});

test("a series marked ✓ Done stays done during the same episode, reopens on the next", () => {
  const done = { status: "completed" };
  assert.equal(P.computePlaybackStatus({ mediaType: "series", progressPercent: 99, existingShow: done, sameEpisode: true }).status, "completed");
  assert.equal(P.computePlaybackStatus({ mediaType: "series", progressPercent: 4, existingShow: done, sameEpisode: false }).status, "watching");
});

// ---------------------------------------------------------------------------
// +1 Ep
// ---------------------------------------------------------------------------

test("advanceShowEpisode: S01E02 → S01E03 at 00:00, URL ?e= rewritten", () => {
  const patch = P.advanceShowEpisode({
    season: 1, episodeNum: 2, episode: "S01E02", currentTime: 3099, progressPercent: 97, episodeCompleted: true,
    url: "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=2"
  });
  assert.equal(patch.episodeNum, 3);
  assert.equal(patch.episode, "S01E03");
  assert.equal(patch.currentTime, 0);
  assert.equal(patch.episodeCompleted, false);
  assert.equal(patch.status, "watching");
  assert.equal(patch.url, "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=3");
});

test("advanceEpisodeUrl handles hash routes, /tv/x/s/e paths and ?ep=", () => {
  assert.equal(P.advanceEpisodeUrl("https://lambdaplay.example/#watch/tv/50004?s=1&e=6", 6, 7), "https://lambdaplay.example/#watch/tv/50004?s=1&e=7");
  assert.equal(P.advanceEpisodeUrl("https://gammaview.example/tv/drifter-500002/2/7", 7, 8), "https://gammaview.example/tv/drifter-500002/2/8");
  assert.equal(P.advanceEpisodeUrl("https://www.betaanime.example/watch?id=5005&ep=209", 209, 210), "https://www.betaanime.example/watch?id=5005&ep=210");
  // ?ep= that is an internal ID (not the tracked episode) is never touched
  assert.equal(P.advanceEpisodeUrl("https://site.example/watch?ep=88231", 4, 5), "https://site.example/watch?ep=88231");
  // nothing episode-like in the URL: unchanged
  assert.equal(P.advanceEpisodeUrl("https://www.kappavideo.example/en/play/5000009/12345678", 1, 2), "https://www.kappavideo.example/en/play/5000009/12345678");
});

test("advanceShowEpisode without a season uses 'Episode N'", () => {
  const patch = P.advanceShowEpisode({ season: null, episodeNum: 209, episode: "Episode 209", url: "https://www.betaanime.example/watch?id=5005&ep=209" });
  assert.equal(patch.episode, "Episode 210");
  assert.equal(patch.url, "https://www.betaanime.example/watch?id=5005&ep=210");
});

// ---------------------------------------------------------------------------
// Titles that must survive untouched
// ---------------------------------------------------------------------------

test("real hyphenated titles are kept (movie pages)", () => {
  assert.equal(parse("Beetle-Man", "https://iotamovies.example/movie/beetle-man-508").showTitle, "Beetle-Man");
  assert.equal(
    parse("The 12 Year-Old Captain", "https://iotamovies.example/movie/the-12-year-old-captain-5007").showTitle,
    "The 12 Year-Old Captain"
  );
  assert.equal(
    parse("Brave Five: Return of the Iron Comet", "https://iotamovies.example/movie/brave-five-return-of-the-iron-comet-5006").showTitle,
    "Brave Five: Return of the Iron Comet"
  );
});

test("numbers in titles are not read as episodes ('The 200', 'Turbo 2')", () => {
  assert.equal(P.episodeFromText("The 200").episode, null);
  assert.equal(P.episodeFromText("Turbo 2").episode, null);
});

// ---------------------------------------------------------------------------
// Noise / anti-reels filter
// ---------------------------------------------------------------------------

test("noise hosts are matched by real hostname", () => {
  assert.equal(isNoiseUrl("https://x.com/someone/status/1"), true);
  assert.equal(isNoiseUrl("https://www.netflix.com/watch/81234567"), false, "Netflix must not match x.com");
  assert.equal(isNoiseUrl("https://alphastream.example/tv/x?ref=reddit.com"), false, "a reddit link in the query is not reddit");
  assert.equal(isNoiseUrl("https://www.youtube.com/shorts/abc123"), true);
  assert.equal(isNoiseUrl("https://www.tiktok.com/@a/video/1"), true);
  assert.equal(isNoiseUrl("https://clips.twitch.tv/SomeClip"), true);
});

test("YouTube 'Episode 400' podcast is not auto-tracked unless opted in or Track Tab", () => {
  const url = "https://www.youtube.com/watch?v=abc123XYZ";
  const parsed = parse("Some Podcast Episode 400 - Guest Name - YouTube", url);
  assert.equal(parsed.episodeNum, 400, "the title alone looks like a series episode");
  assert.deepEqual(P.autoTrackDecision(url), { allowed: false, reason: "opt-in" });
  assert.equal(P.autoTrackDecision(url, { hasOverride: true }).allowed, true, "Track Tab wins");
  assert.equal(P.autoTrackDecision(url, { autoTrackVideoSites: true }).allowed, true, "Settings opt-in wins");
  assert.equal(P.autoTrackDecision("https://www.twitch.tv/videos/123456").reason, "opt-in");
  assert.equal(P.autoTrackDecision("https://alphastream.example/tv/vexel-50001/1/3").allowed, true, "streaming sites are unaffected");
});

test("Ignored Sites: host and subdomains blocked, page or player frame, by real hostname", () => {
  const ignoredSites = ["Example-Stream.example", "https://www.player-host.example/embed/1"];
  assert.equal(P.autoTrackDecision("https://example-stream.example/watch/1", { ignoredSites }).reason, "ignored");
  assert.equal(P.autoTrackDecision("https://cdn.example-stream.example/watch/1", { ignoredSites }).reason, "ignored");
  assert.equal(
    P.autoTrackDecision("https://alphastream.example/tv/x", { frameUrl: "https://player-host.example/e/9", ignoredSites }).reason,
    "ignored",
    "an ignored player frame blocks the page too"
  );
  assert.equal(P.autoTrackDecision("https://notexample-stream.example/watch/1", { ignoredSites }).allowed, true);
  assert.equal(isIgnoredSite("https://www.netflix.com/watch/1", ["x.com"]), false, "ignoring x.com never ignores netflix.com");
  assert.equal(P.autoTrackDecision("https://example-stream.example/watch/1", { ignoredSites, hasOverride: true }).reason, "ignored");
  assert.equal(normalizeSiteHost(" HTTPS://WWW.OmegaSeries.example/s/vexel "), "omegaseries.example");
  assert.equal(normalizeSiteHost("not a site"), "");
});

// ---------------------------------------------------------------------------
// ✏️ edit
// ---------------------------------------------------------------------------

test("edit: rename keeps the Sheet's title in previousTitle; a second rename keeps the first", () => {
  const show = {
    id: "silver-thistle-the-first-spark", title: "Silver Thistle - The First Spark", mediaType: "series",
    season: 2, seasonString: "S02", episode: "S02E01", episodeNum: 1, currentTime: 600, episodeCompleted: true,
    url: "https://www.kappavideo.example/en/play/2048/111", syncStatus: "synced"
  };
  const once = P.applyShowEdit(show, { title: "Silver Thistle", mediaType: "series", season: 2, episodeNum: 1, url: show.url }, 5);
  assert.equal(once.previousTitle, "Silver Thistle - The First Spark");
  assert.equal(once.syncStatus, "pending");
  assert.equal(once.currentTime, 600, "time is kept");
  assert.equal(once.episodeCompleted, true, "same episode keeps Ep Done");
  const twice = P.applyShowEdit(once, { title: "Silver Thistle (TV)", mediaType: "series", season: 2, episodeNum: 1 }, 6);
  assert.equal(twice.previousTitle, "Silver Thistle - The First Spark", "the Sheet still has the first title");
});

test("edit: season/episode relabel; changing the episode clears Ep Done; movie ↔ series records previousMediaType", () => {
  const show = { title: "Vexel", mediaType: "series", season: 1, episodeNum: 2, episode: "S01E02", episodeCompleted: true, url: "https://x.example/tv/vexel/1/2" };
  const next = P.applyShowEdit(show, { title: "Vexel", mediaType: "series", season: "1", episodeNum: "3" });
  assert.equal(next.episode, "S01E03");
  assert.equal(next.seasonString, "S01");
  assert.equal(next.episodeCompleted, false);
  assert.equal("previousTitle" in next, false);
  const movie = P.applyShowEdit(show, { title: "Vexel", mediaType: "movie" });
  assert.equal(movie.episode, "Movie");
  assert.equal(movie.season, null);
  assert.equal(movie.previousMediaType, "series");
  const noSeason = P.applyShowEdit(show, { title: "Vexel", mediaType: "series", season: "", episodeNum: "4" });
  assert.equal(noSeason.episode, "Episode 4");
  assert.equal(noSeason.seasonString, "—");
});

test("edit validation: title required, resume link must be http(s)", () => {
  assert.equal(P.validateShowEdit({ title: "  " }), "Title can't be empty");
  assert.match(P.validateShowEdit({ title: "Vexel", url: "javascript:alert(1)" }), /http/);
  assert.equal(P.validateShowEdit({ title: "Vexel", url: "" }), "");
  assert.equal(P.validateShowEdit({ title: "Vexel", url: "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=3" }), "");
});

// ---------------------------------------------------------------------------
// Sheet sync bookkeeping
// ---------------------------------------------------------------------------

test("buildSyncPayload: clearAnchor only when the anchor was cleared by hand; clientId for batch replies", () => {
  const base = {
    id: "vexel", title: "Vexel", mediaType: "series", season: 1, seasonString: "S01", episode: "S01E03", episodeNum: 3,
    currentTime: 1723, formattedTime: "28:43", duration: 3000, formattedDuration: "50:00", progressPercent: 57,
    status: "watching", sceneAnchor: "", url: "https://omegaseries.example/s/vexel-50001?w=1&s=1&e=3", lastUpdated: 1766224800000
  };
  const plain = P.buildSyncPayload(base);
  assert.equal("clearAnchor" in plain, false, "an empty anchor alone is not a clear");
  assert.equal("clientId" in plain, false);
  assert.equal(plain.episodeString, "S01E03");
  const cleared = P.buildSyncPayload({ ...base, clearAnchorPending: true }, "vexel");
  assert.equal(cleared.clearAnchor, true);
  assert.equal(cleared.clientId, "vexel");
  assert.equal("clearAnchor" in P.buildSyncPayload({ ...base, clearAnchorPending: true, sceneAnchor: "new cue" }), false);
  const movie = P.buildSyncPayload({ ...base, title: "Beetle-Man", mediaType: "movie", url: "https://iotamovies.example/movie/beetle-man" });
  assert.equal(movie.episodeString, "Movie");
  assert.equal(movie.season, null);
});

test("retry alarm runs only while something waits for the Sheet", () => {
  assert.equal(P.needsSyncRetry({ a: { syncStatus: "synced" } }, {}), false);
  assert.equal(P.needsSyncRetry({ a: { syncStatus: "error" } }, {}), true);
  assert.equal(P.needsSyncRetry({ a: { syncStatus: "pending" } }, {}), true);
  assert.equal(P.needsSyncRetry({}, { gone: { syncedRemote: false } }), true);
  assert.equal(P.needsSyncRetry({}, { gone: { syncedRemote: true } }), false);
  assert.equal(P.showNeedsPush({ syncStatus: "synced", lastUpdated: 5, lastSyncedAt: 4 }), true, "changed after the last sync");
  assert.equal(P.showNeedsPush({ syncStatus: "synced", lastUpdated: 4, lastSyncedAt: 5 }), false);
});

test("pruneDeletedShows drops synced tombstones older than 90 days, keeps unsynced ones", () => {
  const now = Date.UTC(2026, 11, 20);
  const day = 24 * 60 * 60 * 1000;
  const { deletedShows, removed } = P.pruneDeletedShows(
    {
      oldSynced: { syncedRemote: true, deletedAt: now - 91 * day },
      oldUnsynced: { syncedRemote: false, deletedAt: now - 200 * day },
      recentSynced: { syncedRemote: true, deletedAt: now - 10 * day }
    },
    now
  );
  assert.equal(removed, 1);
  assert.deepEqual(Object.keys(deletedShows).sort(), ["oldUnsynced", "recentSynced"]);
});

// ---------------------------------------------------------------------------
// isSameEpisode
// ---------------------------------------------------------------------------

test("isSameEpisode: series compares season + episode", () => {
  const show = { mediaType: "series", season: 1, episodeNum: 2, url: "https://deltawatch.example/watch/50001?s=1&e=2" };
  assert.equal(P.isSameEpisode(show, { mediaType: "series", season: 1, episodeNum: 2 }, show.url), true);
  assert.equal(P.isSameEpisode(show, { mediaType: "series", season: 1, episodeNum: 3 }, show.url), false);
  assert.equal(P.isSameEpisode(show, { mediaType: "series", season: 2, episodeNum: 2 }, show.url), false);
});

test("isSameEpisode: hash routes are part of the page, plain fragments are not", () => {
  const show = { mediaType: "series", season: null, episodeNum: null, url: "https://lambdaplay.example/#watch/tv/50004?s=1&e=6" };
  const unknownEp = { mediaType: "series", season: null, episodeNum: null };
  assert.equal(P.isSameEpisode(show, unknownEp, "https://lambdaplay.example/#watch/tv/50004?s=1&e=6"), true);
  assert.equal(P.isSameEpisode(show, unknownEp, "https://lambdaplay.example/#watch/tv/50004?s=1&e=7"), false, "another episode's route");
  const plain = { mediaType: "series", season: null, episodeNum: null, url: "https://alphastream.example/watch/briefcase" };
  assert.equal(P.isSameEpisode(plain, unknownEp, "https://alphastream.example/watch/briefcase#comments"), true);
});

test("isSameEpisode: movies always match their own saved movie", () => {
  const show = { mediaType: "movie", url: "https://iotamovies.example/movie/x-1" };
  assert.equal(P.isSameEpisode(show, { mediaType: "movie" }, "https://other.example/movie/x"), true);
  assert.equal(P.isSameEpisode(show, { mediaType: "series", isSeries: true, episodeNum: 1 }, "https://other.example/tv/x"), false);
});

// ---------------------------------------------------------------------------
// Normalization / dedupe of stored records
// ---------------------------------------------------------------------------

test("normalizeAndDedupeShowsMap merges site-suffixed duplicates into one card", () => {
  const { shows } = P.normalizeAndDedupeShowsMap({
    a: { title: "Night Campus · EpsilonMovies", url: "https://epsilonmovies.example/watch/tv/500003?s=1&e=1", currentTime: 100, duration: 3000, lastUpdated: 1 },
    b: { title: "Night Campus", url: "https://epsilonmovies.example/watch/tv/500003?s=1&e=2", currentTime: 200, duration: 3000, lastUpdated: 2 }
  });
  assert.deepEqual(Object.keys(shows), ["night-campus"]);
  assert.equal(shows["night-campus"].currentTime, 200);
});

// ---------------------------------------------------------------------------
// Content-script timing (content-top.js, content-video.js) and the Apps Script
// ---------------------------------------------------------------------------

require(path.join(__dirname, "content-timing.js"))(test);
require(path.join(__dirname, "apps-script.js"))(test);

// ---------------------------------------------------------------------------
// This folder is published: test data must stay invented
// ---------------------------------------------------------------------------

test("test data: every URL uses a reserved .example host or a big public platform", () => {
  const allowed = /(?:\.example|^(?:www\.|clips\.)?(?:youtube\.com|twitch\.tv|tiktok\.com|netflix\.com|x\.com))$/i;
  for (const file of fs.readdirSync(__dirname)) {
    const text = fs.readFileSync(path.join(__dirname, file), "utf8");
    const hosts = [...text.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)].map((match) => match[1]);
    assert.deepEqual(hosts.filter((host) => !allowed.test(host)), [], file);
  }
});

// ---------------------------------------------------------------------------

for (const { name, err } of results.failed) {
  console.log(`FAIL  ${name}\n      ${String(err && err.message ? err.message : err).split("\n").join("\n      ")}`);
}
console.log(`\n${results.passed} passed, ${results.failed.length} failed`);
process.exitCode = results.failed.length ? 1 : 0;
