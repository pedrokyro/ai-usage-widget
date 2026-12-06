// AI Usage: a Scriptable widget (medium size) showing your AI coding-tool usage.
// https://github.com/pedrokyro/ai-usage-widget
//
// This file has NO secrets in it. Your Worker address + key come from either:
//   1. The setup QR code install.sh shows (it opens Scriptable and saves them in
//      Scriptable's Keychain on your phone), or
//   2. The widget's "Parameter" field:  https://your-worker.workers.dev|your-key

const KEYCHAIN_ID = "ai-usage-widget";

// ---------- 1. Find the settings ----------
function readSettings() {
  const q = args.queryParameters || {};
  if (q.url && q.key) {                                 // opened from the setup QR code
    const s = { url: q.url, key: q.key };
    Keychain.set(KEYCHAIN_ID, JSON.stringify(s));
    return { ...s, justSaved: true };
  }
  const p = (args.widgetParameter || "").trim();        // "URL|KEY" typed into the widget
  if (p.includes("|")) {
    const [url, key] = p.split("|").map((x) => x.trim());
    if (url && key) return { url, key };
  }
  if (Keychain.contains(KEYCHAIN_ID)) {
    try { return JSON.parse(Keychain.get(KEYCHAIN_ID)); } catch (e) { /* fall through */ }
  }
  return null;
}

// ---------- 2. Fetch the numbers (or the last good copy if offline) ----------
async function loadStats(settings) {
  const fm = FileManager.local();
  const cachePath = fm.joinPath(fm.cacheDirectory(), "ai_usage_cache.json");
  let tz = "UTC";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { /* keep UTC */ }
  try {
    const base = settings.url.replace(/\/+$/, "");
    const req = new Request(`${base}/stats?tz=${encodeURIComponent(tz)}&key=${encodeURIComponent(settings.key)}`);
    req.timeoutInterval = 15;
    const data = await req.loadJSON();
    if (data.error) throw new Error(data.error);
    fm.writeString(cachePath, JSON.stringify(data));
    return data;
  } catch (e) {
    if (fm.fileExists(cachePath)) return { ...JSON.parse(fm.readString(cachePath)), stale: true };
    return { error: String(e.message || e) };
  }
}

// ---------- 3. Drawing helpers ----------
const WHITE = Color.white();
const DIM = new Color("#ffffff", 0.55);
const NAMES = { claude: "Claude", codex: "Codex", grok: "Grok", cursor: "Cursor" };
const ICONS = {                                      // Apple SF Symbols, no brand logos
  claude: "sparkle",
  codex: "chevron.left.forwardslash.chevron.right",
  grok: "bolt.fill",
  cursor: "cursorarrow.rays",
};
const ACCENT = { claude: "#ff9f6b", codex: "#7fd1ff", grok: "#c9a7ff", cursor: "#8ef0b4" };

function fmt(n) {                                    // 58420000000 -> "58.4B"
  if (!n) return "0";
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e11 ? 0 : 1) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + "K";
  return String(n);
}

function text(stack, value, font, color = WHITE) {
  const t = stack.addText(value);
  t.font = font;
  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.5;
  return t;
}

function icon(stack, tool, size) {
  const sym = SFSymbol.named(ICONS[tool] || "circle.fill");
  if (!sym) return;
  sym.applyHeavyWeight();
  const img = stack.addImage(sym.image);
  img.imageSize = new Size(size, size);
  img.tintColor = new Color(ACCENT[tool] || "#ffffff");
}

function bar(pct, tool, width) {                     // a rounded progress bar as an image
  const h = 5;
  const ctx = new DrawContext();
  ctx.size = new Size(width, h);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  const track = new Path();
  track.addRoundedRect(new Rect(0, 0, width, h), h / 2, h / 2);
  ctx.addPath(track);
  ctx.setFillColor(new Color("#ffffff", 0.15));
  ctx.fillPath();
  if (pct > 0) {
    const fill = new Path();
    fill.addRoundedRect(new Rect(0, 0, Math.max(h, (width * pct) / 100), h), h / 2, h / 2);
    ctx.addPath(fill);
    ctx.setFillColor(new Color(pct >= 90 ? "#ff6b6b" : ACCENT[tool] || "#ffffff"));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function message(w, title, detail) {
  text(w, title, Font.boldSystemFont(15));
  w.addSpacer(4);
  text(w, detail, Font.systemFont(11), DIM).lineLimit = 4;
}

// ---------- 4. Build the widget ----------
const settings = readSettings();
const w = new ListWidget();
const bg = new LinearGradient();
bg.colors = [new Color("#1d1b2e"), new Color("#0b0b10")];
bg.locations = [0, 1];
w.backgroundGradient = bg;
w.setPadding(12, 14, 12, 14);

if (!settings) {
  message(w, "AI Usage: not set up",
    "On your Mac run install.sh, then scan the QR code it shows. Or long-press → Edit Widget → Parameter: URL|KEY");
} else {
  const data = await loadStats(settings);
  if (data.error && !data.order) {
    message(w, "AI Usage: can't connect", data.error === "unauthorized" ? "Wrong key. Scan the setup QR code again." : data.error);
  } else {
    const order = (data.order || []).slice(0, 4);
    const tools = data.tools || {};
    const limits = data.limits || {};

    // Header row
    const head = w.addStack();
    head.centerAlignContent();
    text(head, "AI USAGE", Font.heavySystemFont(10), DIM);
    head.addSpacer();
    text(head, data.stale ? "offline" : "tokens · peak · streak · week", Font.semiboldSystemFont(9), DIM);
    w.addSpacer(6);

    if (!order.length) text(w, "No usage yet: run the collector on your Mac.", Font.systemFont(11), DIM);

    order.forEach((tool, i) => {
      if (i > 0) w.addSpacer(order.length > 3 ? 5 : 8);
      const s = tools[tool];
      const lim = limits[tool];
      const row = w.addStack();
      row.centerAlignContent();
      row.backgroundColor = new Color("#ffffff", 0.06);
      row.cornerRadius = 10;
      row.setPadding(order.length > 3 ? 3 : 5, 8, order.length > 3 ? 3 : 5, 8);

      // name
      const name = row.addStack();
      name.size = new Size(66, 0);
      name.centerAlignContent();
      icon(name, tool, 12);
      name.addSpacer(4);
      text(name, NAMES[tool] || tool, Font.boldSystemFont(12));
      name.addSpacer();

      // big total, then peak and streak
      const total = row.addStack();
      total.size = new Size(54, 0);
      text(total, s ? fmt(s.total) : "–", Font.heavySystemFont(16));
      total.addSpacer();
      const peak = row.addStack();
      peak.size = new Size(40, 0);
      text(peak, s ? fmt(s.peak) : "–", Font.semiboldSystemFont(11), DIM);
      peak.addSpacer();
      const streak = row.addStack();
      streak.size = new Size(26, 0);
      text(streak, s ? s.streak + "d" : "–", Font.semiboldSystemFont(11), DIM);
      streak.addSpacer();

      // weekly limit bar + %
      row.addSpacer();
      const right = row.addStack();
      right.layoutVertically();
      const top = right.addStack();
      top.centerAlignContent();
      if (lim) {
        const img = top.addImage(bar(lim.percent, tool, 58));
        img.imageSize = new Size(58, 5);
        top.addSpacer(5);
        text(top, lim.percent + "%", Font.heavySystemFont(12));
        const r = lim.resets === "today" ? "resets today" : lim.resets ? "resets in " + lim.resets : " ";
        text(right, r, Font.semiboldSystemFont(8), DIM);
      } else {
        text(top, "no limit data", Font.semiboldSystemFont(8), DIM);
      }
    });
  }
}

w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);   // ask iOS to refresh ~every 30 min

if (config.runsInWidget) {
  Script.setWidget(w);
} else {
  if (settings && settings.justSaved) {
    const a = new Alert();
    a.title = "AI Usage is set up ✓";
    a.message = "Now add a Scriptable widget (medium) to your home screen and pick the AI Usage script.";
    a.addAction("Show preview");
    await a.present();
  }
  await w.presentMedium();
}
Script.complete();
