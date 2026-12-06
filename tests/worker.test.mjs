// Tests for worker/worker.js, run against an in-memory copy of Cloudflare KV.
// Run:  node --test tests/

import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { summarise, daysUntil } from "../worker/worker.js";

const SECRET = "test-secret";

function memoryKV() {
  const store = new Map();
  return {
    store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, v); },
    async list({ prefix = "" } = {}) {
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

function call(env, path, { method = "GET", body, key = SECRET } = {}) {
  const headers = key ? { Authorization: "Bearer " + key } : {};
  return worker.fetch(new Request("https://w.example" + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  }), env);
}

test("wrong or missing key is refused", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  assert.equal((await call(env, "/stats", { key: "nope" })).status, 401);
  assert.equal((await call(env, "/stats", { key: "" })).status, 401);
  assert.equal((await worker.fetch(new Request("https://w.example/stats?key=" + SECRET), env)).status, 200);
});

test("health needs no key", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  assert.equal((await call(env, "/health", { key: "" })).status, 200);
});

test("two computers are merged: total, peak and streak", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  await call(env, "/push", { method: "POST", body: { machine: "laptop", tools: {
    claude: { "2026-12-04": 100, "2026-12-05": 200 } } } });
  await call(env, "/push", { method: "POST", body: { machine: "mini", tools: {
    claude: { "2026-12-05": 300, "2026-12-06": 50 }, grok: { "2026-12-06": 7 } } } });

  const stats = await (await call(env, "/stats?tz=UTC")).json();
  // We can't control "today" here, so check totals/peaks and the order
  assert.equal(stats.tools.claude.total, 650);
  assert.equal(stats.tools.claude.peak, 500);       // 200 + 300 on the same day
  assert.equal(stats.tools.grok.total, 7);
  assert.deepEqual(stats.order, ["claude", "grok"]);
  assert.equal(stats.machines.length, 2);
});

test("pushing again replaces that computer's numbers (no double counting)", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  for (let i = 0; i < 3; i++) {
    await call(env, "/push", { method: "POST", body: { machine: "laptop", tools: { claude: { "2026-12-05": 100 } } } });
  }
  const stats = await (await call(env, "/stats")).json();
  assert.equal(stats.tools.claude.total, 100);
});

test("streak counts back from today, or from yesterday if today is empty", () => {
  const days = { "2026-12-03": 1, "2026-12-04": 1, "2026-12-05": 1 };
  assert.equal(summarise(days, "2026-12-05").streak, 3);
  assert.equal(summarise(days, "2026-12-06").streak, 3);   // nothing yet today
  assert.equal(summarise(days, "2026-12-07").streak, 0);   // missed a whole day
  assert.equal(summarise(days, "2026-12-05").today, 1);
});

test("automatic limits beat manual ones; the newest automatic one wins", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  await call(env, "/push", { method: "POST", body: { machine: "a", tools: {},
    limits: { codex: { percent: 10, resets_at: "2099-01-01", checked_at: "2026-12-06T01:00:00Z" } },
    manual: { limits: { codex: { percent: 99, resets_at: "" }, grok: { percent: 40, resets_at: "2099-01-01" },
                        cursor: { percent: 0, resets_at: "" } } }, manual_updated: 100 } });
  await call(env, "/push", { method: "POST", body: { machine: "b", tools: {},
    limits: { codex: { percent: 20, resets_at: "2099-01-01", checked_at: "2026-12-06T02:00:00Z" } } } });

  const { limits } = await (await call(env, "/stats")).json();
  assert.equal(limits.codex.percent, 20);
  assert.equal(limits.codex.source, "auto");
  assert.equal(limits.grok.percent, 40);
  assert.equal(limits.grok.source, "manual");
  assert.equal(limits.cursor, undefined);                  // untouched manual entry is hidden
});

test("the most recently edited manual.json wins across computers", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  const push = (machine, edited, percent) => call(env, "/push", { method: "POST", body: {
    machine, tools: {}, manual: { limits: { grok: { percent, resets_at: "" } } }, manual_updated: edited } });
  await push("a", 200, 55);
  await push("b", 100, 5);                                  // older edit: ignored
  const { limits } = await (await call(env, "/stats")).json();
  assert.equal(limits.grok.percent, 55);
});

test("manual totals show tools with no local logs", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  await call(env, "/push", { method: "POST", body: { machine: "a", tools: {},
    manual: { tools: { cursor: { total: 5000, peak: 900, streak: 2 } } }, manual_updated: 1 } });
  const stats = await (await call(env, "/stats")).json();
  assert.equal(stats.tools.cursor.total, 5000);
  assert.deepEqual(stats.order, ["cursor"]);
});

test("bad input is cleaned or refused", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  assert.equal((await call(env, "/push", { method: "POST", body: { tools: {} } })).status, 400);
  await call(env, "/push", { method: "POST", body: { machine: "a/../b", tools: {
    claude: { "2026-12-05": 10, "not-a-day": 5, "2026-12-06": -4, "2026-12-07": "x" } } } });
  const saved = JSON.parse(env.USAGE.store.get("machine:a..b"));
  assert.deepEqual(saved.tools.claude, { "2026-12-05": 10 });
  const big = { machine: "a", tools: { claude: { pad: "x".repeat(600 * 1024) } } };
  assert.equal((await call(env, "/push", { method: "POST", body: big })).status, 413);
});

test("an unknown time zone falls back to UTC", async () => {
  const env = { USAGE: memoryKV(), SECRET };
  const stats = await (await call(env, "/stats?tz=Not/AZone")).json();
  assert.equal(stats.tz, "UTC");
});

test("reset countdown", () => {
  assert.equal(daysUntil("2026-12-10", "2026-12-06"), "4d");
  assert.equal(daysUntil("2026-12-06", "2026-12-06"), "today");
  assert.equal(daysUntil("2026-12-01", "2026-12-06"), "today");
});
