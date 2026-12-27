/**
 * Stream Progress Tracker - timing cases for the two content scripts (zero dependencies).
 * Not run on its own: parser.test.js loads it, so  node test/parser.test.js  covers both.
 *
 * Each case runs the real filters.js + content script in a stubbed page with Node's fake timers,
 * then moves the clock by hand. Added for the v1.3.2 bug: the 1.5 s SPA
 * retry tick kept restarting the 1.8 s resume check, so the check never ran.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { mock } = require("node:test");

const source = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// Loads one content script into a fake page and hands it to `body`. Fake timers are always restored.
function withPage(script, { url, title, headings = {} }, body) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    const page = { sent: [], elements: [], mutate: null };
    const listen = { addListener() {} };
    const sandbox = {
      URL, URLSearchParams, Date, setTimeout, clearTimeout, setInterval, clearInterval,
      location: { href: url },
      addEventListener() {},
      document: {
        readyState: "complete",
        hidden: false,
        title,
        body: {},
        addEventListener() {},
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: (selector) => (selector === "*" ? page.elements : (headings[selector] || []).map((textContent) => ({ textContent })))
      },
      chrome: {
        runtime: {
          id: "test",
          onMessage: listen,
          sendMessage(message) {
            page.sent.push(message.type);
            page.last = message;
            return Promise.resolve({ canResume: false });
          }
        },
        storage: { local: { get() {} }, onChanged: listen }
      },
      MutationObserver: class {
        constructor(callback) {
          page.mutate = () => callback([{ addedNodes: [{ nodeType: 1, nodeName: "DIV" }] }]);
        }
        observe() {}
        disconnect() {}
      }
    };
    sandbox.window = sandbox;
    page.document = sandbox.document;
    vm.createContext(sandbox);
    for (const file of ["filters.js", script]) vm.runInContext(source(file), sandbox, { filename: file });
    body(page);
  } finally {
    mock.timers.reset();
  }
}

// Always move in 100 ms steps (every timer here is a multiple of that): one big mock tick jumps the
// clock to the end first, so a timer started along the way would be scheduled too late.
function advance(ms) {
  for (let t = 0; t < ms; t += 100) mock.timers.tick(100);
}

const EPISODE ={ url: "https://alphastream.example/tv/briefcase/2/6", title: "Briefcase Season 2 Episode 6" };
const resumeChecks = (page) => page.sent.filter((type) => type === "CHECK_RESUME").length;

module.exports = function addTimingCases(test) {
  test("content-top: the 1.5 s SPA tick never starves the 1.8 s resume check", () => {
    withPage("content-top.js", EPISODE, (page) => {
      advance(1700);
      assert.equal(resumeChecks(page), 0, "still settling");
      advance(100);
      assert.equal(resumeChecks(page), 1, "check runs at 1.8 s although the tick fired at 1.5 s");
    });
  });

  test("content-top: a title that loads late gets its own check, also not starved", () => {
    withPage("content-top.js", { ...EPISODE, title: "Loading..." }, (page) => {
      advance(1800);
      assert.equal(resumeChecks(page), 1, "first check, placeholder title");
      page.document.title = EPISODE.title;
      advance(3000); // tick at 3.0 s starts the retry, tick at 4.5 s must leave it alone
      assert.equal(resumeChecks(page), 2, "retry runs at 4.8 s");
    });
  });

  test("content-top: a 'Cast' section heading is skipped for the page's real title", () => {
    const headings = { "main h2": ["Cast", "Beetle-Man: Long Road Home"] };
    withPage("content-top.js", { ...EPISODE, title: "AlphaStream", headings }, (page) => {
      advance(1800);
      assert.equal(page.last.domTitle, "Beetle-Man: Long Road Home");
    });
  });

  test("content-video: constant page changes never starve the 0.5 s scan for hidden players", () => {
    withPage("content-video.js", EPISODE, (page) => {
      const listeners = [];
      const video = { isConnected: true, paused: true, readyState: 0, addEventListener: (name) => listeners.push(name) };
      const shadowRoot = { querySelectorAll: (selector) => (selector === "video" ? [video] : []) };
      page.elements.push({ shadowRoot });
      for (let ms = 0; ms < 600; ms += 100) {
        page.mutate();
        advance(100);
      }
      assert.ok(listeners.includes("timeupdate"), "player in a shadow root is tracked within 0.6 s");
    });
  });
};
