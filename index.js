import 'dotenv/config';
import express from "express";
import bodyParser from "body-parser";
import path from "path";
import fs from "fs-extra";
import getPort from "get-port";
import { fileURLToPath } from "url";
import { forceLoadPlugins, getPluginInfo } from "./lib/plugins.js";
import { manager, main, db, pluginQueueStats } from "./lib/client.js";
import config from "./config.js";
import initializeTelegramBot from "./bot.js";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── Express setup ──────────────────────────────────────────────────────────────

const app = express();
// real client IP behind a reverse proxy / hosting panel (needed for the rate limiter)
app.set("trust proxy", process.env.TRUST_PROXY || "loopback, linklocal, uniquelocal");
// limit body size to 1mb
app.use(bodyParser.json({ limit: "1mb" }));

// basic security headers (the site is a single self-contained page)
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https: http:; base-uri 'none'; form-action 'self'"
  );
  next();
});

// CORS for the public API — lets the website on one server pair numbers on the other
// servers (public/servers.json). Restrict with CORS_ORIGIN=https://your-site if you want.
app.use("/api", (req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", process.env.CORS_ORIGIN || "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ── Website (public/) ──────────────────────────────────────────────────────────
const PUBLIC_DIR = path.join(__dirname, "public");
const START_TIME = Date.now();

// Ensure sessions directory exists
const SESSIONS_DIR = path.join(process.cwd(), "sessions");
await fs.mkdirp(SESSIONS_DIR);

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Format a pairing code as AAAA-BBBB-CCCC-DDDD */
function fmtCode(raw) {
  if (!raw) return raw;
  const s = String(raw).replace(/\s+/g, "");
  return s.match(/.{1,4}/g)?.join("-") || s;
}

/**
 * sanitize session IDs — only alphanumeric + _ . - @
 */
function sanitizeSid(sid) {
  if (typeof sid !== "string") return null;
  const safe = sid.trim().replace(/[^A-Za-z0-9_.\-@]/g, "");
  return safe.length > 0 ? safe : null;
}

/**
 * wait for a session to reach "open" state via manager events,
 * not by attaching directly to sock.ev (which bypasses SessionManager).
 */
function waitForSessionOpen(sessionId, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    // If already connected, resolve immediately
    if (manager.isRunning(sessionId)) return resolve();

    const timer = setTimeout(() => {
      manager.removeListener("connected", onConnected);
      manager.removeListener("session.deleted", onDeleted);
      reject(new Error(`Timed out waiting for ${sessionId} to connect`));
    }, timeoutMs);

    function onConnected(sid) {
      if (sid !== sessionId) return;
      cleanup();
      resolve();
    }
    function onDeleted(sid) {
      if (sid !== sessionId) return;
      cleanup();
      reject(new Error(`Session ${sessionId} was deleted before connecting`));
    }
    function cleanup() {
      clearTimeout(timer);
      manager.removeListener("connected", onConnected);
      manager.removeListener("session.deleted", onDeleted);
    }

    manager.on("connected", onConnected);
    manager.on("session.deleted", onDeleted);
  });
}

// ── Website pair system ────────────────────────────────────────────────────────

/** Tiny in-memory rate limiter: `max` hits per `windowMs` per IP+bucket. */
const hits = new Map();
function rateLimit(bucket, max, windowMs) {
  return (req, res, next) => {
    const key = `${bucket}:${req.ip}`;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      const retry = Math.ceil((windowMs - (now - arr[0])) / 1000);
      res.setHeader("Retry-After", String(retry));
      return res.status(429).json({
        ok: false,
        error: `Too many requests. Try again in ${retry}s.`,
        retryAfter: retry,
      });
    }
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of hits) {
    if (!arr.length || now - arr[arr.length - 1] > 3_600_000) hits.delete(k);
  }
}, 600_000).unref();

/** Admin endpoints need ADMIN_KEY (env). Without it they are disabled. */
function requireAdmin(req, res, next) {
  const key = process.env.ADMIN_KEY || "";
  if (!key)
    return res.status(403).json({
      ok: false,
      error: "Admin API is disabled. Set ADMIN_KEY in your environment to enable it.",
    });
  const given = req.get("x-api-key") || req.query.key || "";
  if (given !== key) return res.status(401).json({ ok: false, error: "Unauthorized" });
  next();
}

const inflightPair = new Map(); // phone → Promise (one pairing request per number at a time)
const lastPairAt = new Map(); // phone → timestamp (per-number cooldown)
const PAIR_NUMBER_COOLDOWN_MS = 20_000;

/** Same flow as the .pair command: start the session, ask WhatsApp for a code. */
async function createPairCode(phone) {
  if (manager.isRunning(phone)) return { already: true };

  try {
    db.setHot(phone, "login", false); // let the "BOT CONNECTED" welcome go out again
  } catch {}

  const sock = await manager.start(phone);
  if (!sock) throw new Error("Failed to create socket");
  try {
    await waitForSessionOpen(phone, 22_000);
  } catch (waitErr) {
    // new sessions never reach "open" before pairing — that's expected
    console.warn(`⚠️  [${phone}] waitForSessionOpen: ${waitErr.message}`);
  }
  if (typeof sock.requestPairingCode !== "function")
    throw new Error("Pairing code not supported by this socket version");

  const code = fmtCode(await sock.requestPairingCode(phone));
  if (!code) throw new Error("WhatsApp did not return a code");
  return { code };
}

async function pairHandler(req, res, rawNumber) {
  const phone = String(rawNumber || "").replace(/\D/g, "");
  if (!/^[0-9]{7,15}$/.test(phone)) {
    return res.status(400).json({
      ok: false,
      error: "Enter your number with country code, digits only (e.g. 8801XXXXXXXXX)",
    });
  }

  const wait = (lastPairAt.get(phone) || 0) + PAIR_NUMBER_COOLDOWN_MS - Date.now();
  if (wait > 0 && !inflightPair.has(phone)) {
    return res.status(429).json({
      ok: false,
      error: `Please wait ${Math.ceil(wait / 1000)}s before requesting a new code for this number.`,
      retryAfter: Math.ceil(wait / 1000),
    });
  }

  try {
    let job = inflightPair.get(phone);
    if (!job) {
      lastPairAt.set(phone, Date.now());
      job = createPairCode(phone).finally(() => inflightPair.delete(phone));
      inflightPair.set(phone, job);
    }
    const r = await job;
    if (r.already)
      return res.json({ ok: true, already: true, phone, message: "This number is already connected to the bot." });
    return res.json({ ok: true, sessionId: phone, phone, code: r.code, expiresIn: 120 });
  } catch (e) {
    console.error(`[web-pair] ${phone} failed:`, e?.message || e);
    return res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
}

/** Website: request a pairing code. POST { number } */
app.post("/api/pair", rateLimit("pair", 5, 10 * 60_000), (req, res) =>
  pairHandler(req, res, req.body?.number)
);

/** Website: poll until the number is linked. */
app.get("/api/status/:num", rateLimit("status", 120, 60_000), (req, res) => {
  const phone = String(req.params.num || "").replace(/\D/g, "");
  if (!/^[0-9]{7,15}$/.test(phone))
    return res.status(400).json({ ok: false, error: "Invalid number" });
  res.json({ ok: true, phone, connected: manager.isRunning(phone) });
});

/** Website: public stats + branding. */
app.get("/api/stats", rateLimit("stats", 60, 60_000), (_req, res) => {
  const all = manager.list();
  res.json({
    ok: true,
    name: process.env.SITE_NAME || "RAHI BOT",
    prefix: config.prefix,
    sessions: all.length,
    online: all.filter((x) => manager.isRunning(x.sessionId)).length,
    uptime: Math.floor((Date.now() - START_TIME) / 1000),
    telegram: process.env.SITE_TELEGRAM || "",
    channel: process.env.SITE_CHANNEL || "",
    owner: process.env.SITE_OWNER || config.owner || "",
  });
});

/** Health check (the website lives on "/") */
app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    status: "Baileys Multi-Session Bot",
    sessions: manager.list().length,
    plugins: getPluginInfo().total,
    queue: pluginQueueStats(),
  });
});

/** Legacy JSON pairing endpoint (kept for old links): GET /pair/8801XXXXXXXXX */
app.get("/pair/:num", rateLimit("pair", 5, 10 * 60_000), (req, res) =>
  pairHandler(req, res, req.params.num)
);

// ── Admin API (needs ADMIN_KEY) ────────────────────────────────────────────────

/** List all known sessions */
app.get("/sessions", requireAdmin, (_req, res) => {
  res.json({ ok: true, sessions: manager.list() });
});

/** Start / wake a session (non-blocking — socket may still be connecting) */
app.get("/start/:sessionId", requireAdmin, async (req, res) => {
  const sid = sanitizeSid(req.params.sessionId);
  if (!sid)
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });

  try {
    await manager.start(sid);
    res.json({ ok: true, sessionId: sid, running: manager.isRunning(sid) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

/** Stop a session (graceful — keeps credentials) */
app.post("/stop/:sessionId", requireAdmin, async (req, res) => {
  const sid = sanitizeSid(req.params.sessionId);
  if (!sid)
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });

  try {
    const ok = await manager.stop(sid);
    res.json({ ok, sessionId: sid });
  } catch (e) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

/** Logout (permanent — deletes credentials) */
app.post("/logout/:sessionId", requireAdmin, async (req, res) => {
  const sid = sanitizeSid(req.params.sessionId);
  if (!sid)
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });

  try {
    const ok = await manager.logout(sid);
    res.json({ ok, sessionId: sid });
  } catch (e) {
    res.status(500).json({ ok: false, error: e?.message || String(e) });
  }
});

/** Session detail */
app.get("/session/:sessionId", requireAdmin, (req, res) => {
  const sid = sanitizeSid(req.params.sessionId);
  if (!sid)
    return res.status(400).json({ ok: false, error: "Invalid sessionId" });

  const entry = manager.sessions.get(sid);
  if (!entry)
    return res.status(404).json({ ok: false, error: "Session not found" });

  res.json({
    ok: true,
    sessionId: sid,
    status: entry.status,
    running: manager.isRunning(sid),
    reconnectAttempts: entry.reconnectAttempts || 0,
  });
});

/** Plugin info endpoint */
app.get("/plugins", requireAdmin, (_req, res) => {
  res.json({ ok: true, ...getPluginInfo() });
});

// Static website — registered last so the API routes above always win
app.use(express.static(PUBLIC_DIR, { index: "index.html", maxAge: "5m" }));

// ── Graceful shutdown ──────────────────────────────────────────────────────────

// sequential shutdown with timeout guard
async function gracefulShutdown(signal) {
  console.log(`\n[app] Received ${signal} — shutting down...`);
  const timeout = setTimeout(() => {
    console.error("[app] Shutdown timed out — forcing exit");
    process.exit(1);
  }, 15_000);

  try {
    await manager.stopAll();
    await db.flush();
    await db.close();
    console.log("[app] Clean shutdown complete");
  } catch (e) {
    console.error("[app] Shutdown error:", e?.message || e);
  } finally {
    clearTimeout(timeout);
    process.exit(0);
  }
}

process.once("SIGINT", () => gracefulShutdown("SIGINT"));
process.once("SIGTERM", () => gracefulShutdown("SIGTERM"));

// ── Startup ────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || (await getPort({ port: 3000 }));

(async function init() {
  try {
    console.log("[app] Initializing...");

    await main({ autoStartAll: true });

    console.log("[app] DB ready, plugins loaded, sessions started");

    const server = app.listen(PORT, () => {
      console.log(`[app] 🚀 Server listening on port ${PORT}`);
    });

    try {
      if (!process.env.OFFTELEBOT || process.env.OFFTELEBOT === "false") {
        await initializeTelegramBot(manager);
      }
    } catch (error) {
      console.error(error);
    }

    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        console.error(`[app] ❌ Port ${PORT} is already in use`);
      } else {
        console.error("[app] Server error:", err.message);
      }
      process.exit(1);
    });
  } catch (err) {
    console.error("[app] Fatal initialization error:", err?.message || err);
    process.exit(1);
  }
})();
