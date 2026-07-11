const express = require("express");
const cors = require("cors");
const db = require("./db");

const PORT = process.env.PORT || 4000;
const CHECK_INTERVAL_MS = Number(process.env.CHECK_INTERVAL_MS || 60_000);
const CHECK_TIMEOUT_MS = Number(process.env.CHECK_TIMEOUT_MS || 8_000);
const HISTORY_RETENTION_PER_URL = 500; // simple cap so the db.data never grows unbounded

const app = express();
app.use(cors());
app.use(express.json());

// ---------- prepared statements ----------
const stmts = {
  insertUrl: db.prepare(
    "INSERT INTO urls (name, url, interval_seconds) VALUES (@name, @url, @interval_seconds)"
  ),
  listUrls: db.prepare("SELECT * FROM urls ORDER BY created_at ASC"),
  getUrl: db.prepare("SELECT * FROM urls WHERE id = ?"),
  deleteUrl: db.prepare("DELETE FROM urls WHERE id = ?"),
  insertCheck: db.prepare(
    `INSERT INTO checks (url_id, status_code, response_time_ms, is_up, error)
     VALUES (@url_id, @status_code, @response_time_ms, @is_up, @error)`
  ),
  latestCheckForUrl: db.prepare(
    `SELECT * FROM checks WHERE url_id = ? ORDER BY checked_at DESC LIMIT 1`
  ),
  checksForUrl: db.prepare(
    `SELECT * FROM checks WHERE url_id = ? ORDER BY checked_at DESC LIMIT ?`
  ),
  countChecksForUrl: db.prepare(`SELECT COUNT(*) AS n FROM checks WHERE url_id = ?`),
  trimChecksForUrl: db.prepare(
    `DELETE FROM checks WHERE url_id = ? AND id NOT IN (
       SELECT id FROM checks WHERE url_id = ? ORDER BY checked_at DESC LIMIT ?
     )`
  ),
};

function serializeUrl(urlRow) {
  const latest = stmts.latestCheckForUrl.get(urlRow.id) || null;
  return {
    id: urlRow.id,
    name: urlRow.name,
    url: urlRow.url,
    interval_seconds: urlRow.interval_seconds,
    created_at: urlRow.created_at,
    latest_check: latest
      ? {
          status_code: latest.status_code,
          response_time_ms: latest.response_time_ms,
          is_up: !!latest.is_up,
          error: latest.error,
          checked_at: latest.checked_at,
        }
      : null,
  };
}

// ---------- the actual health check ----------
async function pingUrl(urlRow) {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);

  let statusCode = null;
  let isUp = 0;
  let error = null;

  try {
    const res = await fetch(urlRow.url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "uptime-monitor/1.0" },
    });
    statusCode = res.status;
    isUp = res.status >= 200 && res.status < 400 ? 1 : 0;
    if (!isUp) error = `Unexpected status code ${res.status}`;
  } catch (err) {
    isUp = 0;
    error = err.name === "AbortError" ? `Timed out after ${CHECK_TIMEOUT_MS}ms` : err.message;
  } finally {
    clearTimeout(timeout);
  }

  const responseTimeMs = Date.now() - start;

  stmts.insertCheck.run({
    url_id: urlRow.id,
    status_code: statusCode,
    response_time_ms: responseTimeMs,
    is_up: isUp,
    error,
  });

  stmts.trimChecksForUrl.run(urlRow.id, urlRow.id, HISTORY_RETENTION_PER_URL);
}

async function runCheckCycle() {
  const urls = stmts.listUrls.all();
  // Fire checks concurrently, but don't let one slow/hanging URL block the rest.
  await Promise.allSettled(urls.map((u) => pingUrl(u)));
}

// ---------- routes ----------
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, uptime_seconds: process.uptime() });
});

app.get("/api/urls", (_req, res) => {
  const urls = stmts.listUrls.all().map(serializeUrl);
  res.json(urls);
});

app.post("/api/urls", (req, res) => {
  const { name, url, interval_seconds } = req.body || {};

  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "A 'url' string is required." });
  }

  let parsed;
  try {
    parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("Only http:// and https:// URLs are supported.");
    }
  } catch (err) {
    return res.status(400).json({ error: `Invalid URL: ${err.message}` });
  }

  try {
    const info = stmts.insertUrl.run({
      name: name && name.trim() ? name.trim() : parsed.hostname,
      url: parsed.toString(),
      interval_seconds: Number(interval_seconds) > 0 ? Number(interval_seconds) : 60,
    });
    const created = stmts.getUrl.get(info.lastInsertRowid);

    // Run an immediate check so the UI doesn't sit empty for a full interval.
    pingUrl(created).finally(() => {});

    res.status(201).json(serializeUrl(created));
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) {
      return res.status(409).json({ error: "That URL is already being monitored." });
    }
    res.status(500).json({ error: "Failed to register URL." });
  }
});

app.delete("/api/urls/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = stmts.getUrl.get(id);
  if (!existing) return res.status(404).json({ error: "URL not found." });
  stmts.deleteUrl.run(id);
  res.status(204).end();
});

app.get("/api/urls/:id/checks", (req, res) => {
  const id = Number(req.params.id);
  const existing = stmts.getUrl.get(id);
  if (!existing) return res.status(404).json({ error: "URL not found." });

  const limit = Math.min(Number(req.query.limit) || 50, HISTORY_RETENTION_PER_URL);
  const checks = stmts.checksForUrl.all(id, limit);
  res.json(
    checks.map((c) => ({
      status_code: c.status_code,
      response_time_ms: c.response_time_ms,
      is_up: !!c.is_up,
      error: c.error,
      checked_at: c.checked_at,
    }))
  );
});

// Manual trigger, handy for demos/tests without waiting for the scheduler tick.
app.post("/api/urls/:id/check-now", async (req, res) => {
  const id = Number(req.params.id);
  const existing = stmts.getUrl.get(id);
  if (!existing) return res.status(404).json({ error: "URL not found." });
  await pingUrl(existing);
  res.json(serializeUrl(stmts.getUrl.get(id)));
});

app.listen(PORT, () => {
  console.log(`uptime-monitor backend listening on port ${PORT}`);
  // Kick off an initial cycle right away, then run on a fixed interval.
  runCheckCycle();
  setInterval(runCheckCycle, CHECK_INTERVAL_MS);
});
