// Smoke tests for widget/ai-usage.js. Scriptable only exists on iPhone, so we
// fake just enough of its API to run the script and check what text it draws.
// Run:  node --test tests/

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../widget/ai-usage.js", import.meta.url), "utf8");

// A do-anything object: every method returns another one, every property can be set.
function stub(texts) {
  const target = function () {};
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === "addText") return (s) => { texts.push(String(s)); return stub(texts); };
      if (prop === "then") return undefined;            // not a Promise
      return () => stub(texts);
    },
    set(t, prop, value) { t[prop] = value; return true; },
    construct() { return stub(texts); },
    apply() { return stub(texts); },
  });
}

async function runWidget({ query = {}, parameter = null, keychain = {}, response, fail = false }) {
  const texts = [];
  const requested = [];
  const files = new Map();
  let widgetSet = false;
  const context = {
    console,
    Intl,
    JSON,
    Math,
    Date,
    String,
    encodeURIComponent,
    args: { queryParameters: query, widgetParameter: parameter },
    config: { runsInWidget: true },
    Keychain: {
      set: (k, v) => { keychain[k] = v; },
      get: (k) => keychain[k],
      contains: (k) => k in keychain,
    },
    FileManager: { local: () => ({
      cacheDirectory: () => "/cache",
      joinPath: (a, b) => a + "/" + b,
      writeString: (p, s) => files.set(p, s),
      readString: (p) => files.get(p),
      fileExists: (p) => files.has(p),
    }) },
    Request: class {
      constructor(url) { requested.push(url); }
      async loadJSON() { if (fail) throw new Error("offline"); return response; }
    },
    Script: { setWidget: () => { widgetSet = true; }, complete: () => {} },
    ListWidget: stub(texts), LinearGradient: stub(texts), DrawContext: stub(texts),
    Path: stub(texts), Alert: stub(texts), Color: stub(texts), Size: stub(texts),
    Rect: stub(texts), Font: stub(texts), SFSymbol: stub(texts),
  };
  // Scriptable allows top-level await, so wrap the script in an async function
  await vm.runInNewContext(`(async () => {\n${SOURCE}\n})()`, context);
  return { texts, requested, keychain, widgetSet };
}

const STATS = {
  order: ["claude", "codex", "grok"],
  tools: {
    claude: { total: 10_360_000_000, peak: 900_000_000, streak: 46, today: 1 },
    codex: { total: 17_647, peak: 17_647, streak: 1, today: 1 },
    grok: { total: 7_734_356, peak: 7_734_356, streak: 1, today: 1 },
  },
  limits: {
    claude: { percent: 80, resets: "4d", source: "auto" },
    codex: { percent: 16, resets: "today", source: "auto" },
  },
};

test("without settings it explains how to set up", async () => {
  const r = await runWidget({});
  assert.ok(r.widgetSet);
  assert.ok(r.texts.some((t) => t.includes("not set up")));
  assert.equal(r.requested.length, 0);
});

test("the setup QR link saves the settings in the Keychain", async () => {
  const r = await runWidget({ query: { url: "https://w.example/", key: "k&1" }, response: STATS });
  assert.ok(JSON.parse(r.keychain["ai-usage-widget"]).key === "k&1");
  assert.match(r.requested[0], /^https:\/\/w\.example\/stats\?tz=.+&key=k%261$/);
});

test("draws totals, streaks and limit bars", async () => {
  const r = await runWidget({ parameter: "https://w.example|key", response: STATS });
  for (const expected of ["Claude", "10.4B", "46d", "80%", "resets in 4d", "Codex", "17.6K", "16%",
                          "resets today", "Grok", "7.7M", "no limit data"]) {
    assert.ok(r.texts.includes(expected), `missing "${expected}" in ${JSON.stringify(r.texts)}`);
  }
});

test("a wrong key is explained", async () => {
  const r = await runWidget({ parameter: "https://w.example|bad", response: { error: "unauthorized" } });
  assert.ok(r.texts.some((t) => t.includes("Wrong key")));
});

test("offline with no saved copy shows the error instead of crashing", async () => {
  const r = await runWidget({ parameter: "https://w.example|key", fail: true });
  assert.ok(r.texts.some((t) => t.includes("can't connect")));
});
