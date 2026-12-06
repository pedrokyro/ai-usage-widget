// Cloudflare Worker: the cloud middle-man for the AI usage widget.
// It runs in YOUR Cloudflare account and only stores what your own computers send.
//
//   POST /push    a computer sends its daily token counts + limits + manual.json
//   GET  /stats   the iPhone widget asks for the finished numbers (?tz=Area/City)
//   GET  /health  no key needed; just says the Worker is up
//
// Every other request needs your secret key, either as a header
// "Authorization: Bearer <key>" or as ?key=<key> in the URL.
// Data is kept in Cloudflare KV storage (bound as env.USAGE).

// Tools are shown in this order; any other tool name comes after, alphabetically.
const ORDER = ["claude", "codex", "grok", "cursor"];
const MAX_BODY = 512 * 1024;            // pushes are tiny; refuse anything huge

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") return json({ ok: true });

    // ---- 1. Check the secret key ----
    const header = request.headers.get("Authorization") || "";
    const key = header.startsWith("Bearer ") ? header.slice(7) : url.searchParams.get("key");
    if (!env.SECRET || !key || !(await sameText(key, env.SECRET))) {
      return json({ error: "unauthorized" }, 401);
    }

    // ---- 2. A computer pushes its numbers ----
    if (request.method === "POST" && url.pathname === "/push") {
      const text = await request.text();
      if (text.length > MAX_BODY) return json({ error: "too big" }, 413);
      let body;
      try { body = JSON.parse(text); } catch { return json({ error: "bad json" }, 400); }
      const machine = String(body.machine || "").replace(/[^\w.-]/g, "").slice(0, 64);
      if (!machine || typeof body.tools !== "object" || body.tools === null) {
        return json({ error: "need machine and tools" }, 400);
      }

      await env.USAGE.put("machine:" + machine, JSON.stringify({
        machine,
        version: body.version || "",
        tools: cleanTools(body.tools),
        limits: cleanLimits(body.limits),
        updated: new Date().toISOString(),
      }));

      // manual.json: keep whichever computer's copy was edited most recently
      if (body.manual && typeof body.manual === "object") {
        const stored = JSON.parse((await env.USAGE.get("manual")) || "{}");
        const edited = Number(body.manual_updated) || 0;
        if (edited >= (stored.edited || 0)) {
          await env.USAGE.put("manual", JSON.stringify({ edited, data: body.manual }));
        }
      }
      return json({ ok: true });
    }

    // ---- 3. The widget asks for the stats ----
    if (request.method === "GET" && url.pathname === "/stats") {
      let tz = url.searchParams.get("tz") || "UTC";
      try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { tz = "UTC"; }
      return json(await buildStats(env, tz));
    }

    return json({ error: "not found" }, 404);
  },
};

// Merge every computer's counts, then work out total / peak / streak per tool.
export async function buildStats(env, tz, now = new Date()) {
  const merged = {};                // { claude: { "2026-12-06": 123 }, ... }
  const autoLimits = {};            // newest automatic limit per tool, across computers
  const machines = [];

  let cursor;
  do {
    const page = await env.USAGE.list({ prefix: "machine:", cursor });
    for (const { name } of page.keys) {
      const data = JSON.parse((await env.USAGE.get(name)) || "{}");
      machines.push({ machine: data.machine, updated: data.updated, version: data.version });
      for (const [tool, days] of Object.entries(data.tools || {})) {
        merged[tool] = merged[tool] || {};
        for (const [day, tokens] of Object.entries(days || {})) {
          merged[tool][day] = (merged[tool][day] || 0) + tokens;   // add up across computers
        }
      }
      for (const [tool, lim] of Object.entries(data.limits || {})) {
        if (!autoLimits[tool] || (lim.checked_at || "") > (autoLimits[tool].checked_at || "")) {
          autoLimits[tool] = lim;
        }
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const manual = (JSON.parse((await env.USAGE.get("manual")) || "{}").data) || {};
  const today = localDate(now, tz);
  const tools = {};

  // Counted tools first, then hand-typed totals for tools with no logs
  for (const [tool, days] of Object.entries(merged)) tools[tool] = summarise(days, today);
  for (const [tool, s] of Object.entries(manual.tools || {})) {
    if (!tools[tool] && s && (s.total || s.peak || s.streak)) {
      tools[tool] = { total: s.total || 0, peak: s.peak || 0, streak: s.streak || 0, today: 0, manual: true };
    }
  }

  // Limit bars: automatic beats manual. Reset dates become "4d" / "today".
  const limits = {};
  const manualLimits = manual.limits || {};
  for (const tool of new Set([...Object.keys(autoLimits), ...Object.keys(manualLimits)])) {
    const auto = autoLimits[tool];
    const lim = auto || manualLimits[tool];
    if (!lim || (!auto && !lim.percent && !lim.resets_at)) continue;   // untouched manual entry
    limits[tool] = {
      percent: clamp(Number(lim.percent) || 0),
      resets: lim.resets_at ? daysUntil(lim.resets_at, today) : "",
      source: auto ? "auto" : "manual",
    };
  }

  const order = sortTools([...new Set([...Object.keys(tools), ...Object.keys(limits)])]);
  return { today, tz, order, tools, limits, machines };
}

export function summarise(days, today) {
  const values = Object.values(days);
  const total = values.reduce((a, b) => a + b, 0);
  const peak = values.length ? Math.max(...values) : 0;

  // Streak: days in a row with usage, counting back from today
  // (or from yesterday, if you haven't used it yet today)
  let streak = 0;
  let d = today;
  if (!days[d]) d = addDays(d, -1);
  while (days[d] > 0) {
    streak++;
    d = addDays(d, -1);
  }
  return { total, peak, streak, today: days[today] || 0 };
}

// ---- input cleaning (never trust what's posted) ----
function cleanTools(tools) {
  const out = {};
  for (const [tool, days] of Object.entries(tools).slice(0, 20)) {
    const name = tool.replace(/[^\w-]/g, "").slice(0, 32);
    if (!name || typeof days !== "object" || days === null) continue;
    out[name] = {};
    for (const [day, n] of Object.entries(days)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(n) && n > 0) out[name][day] = Math.round(n);
    }
  }
  return out;
}
function cleanLimits(limits) {
  const out = {};
  if (!limits || typeof limits !== "object") return out;
  for (const [tool, lim] of Object.entries(limits).slice(0, 20)) {
    if (!lim || typeof lim !== "object") continue;
    out[tool.replace(/[^\w-]/g, "").slice(0, 32)] = {
      percent: clamp(Number(lim.percent) || 0),
      resets_at: /^\d{4}-\d{2}-\d{2}$/.test(lim.resets_at || "") ? lim.resets_at : "",
      checked_at: String(lim.checked_at || "").slice(0, 40),
    };
  }
  return out;
}

// ---- small helpers (dates are "YYYY-MM-DD" strings) ----
function sortTools(names) {
  return names.sort((a, b) => {
    const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a.localeCompare(b);
  });
}
function clamp(n) { return Math.max(0, Math.min(100, Math.round(n))); }
export function localDate(date, tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(date); // en-CA gives YYYY-MM-DD
}
export function addDays(day, n) {
  const t = new Date(day + "T12:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
export function daysUntil(target, today) {
  const diff = Math.round((new Date(target + "T12:00:00Z") - new Date(today + "T12:00:00Z")) / 86400000);
  if (diff <= 0) return "today";
  return diff + "d";
}
// Compare two secrets without leaking timing information
async function sameText(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
