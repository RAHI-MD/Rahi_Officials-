// plugins/viewonce.js — View-once saver (fixed)
//
//  .vv          reply to a view-once → sends the media back in the same chat
//  .vv2         reply to a view-once → sends the media to the bot's own DM (silent)
//  👍 😀 🙂 😂   reply with one of these emojis → saves to the bot's own DM (silent)
//
// What was broken before:
//  • inner message type was taken as Object.keys(inner)[0], which is often
//    "messageContextInfo", not the media  → "unsupported / not view once"
//  • viewOnceMessageV2Extension and ephemeral wrappers were not handled
//  • WhatsApp often strips the media keys from the *quoted* copy of a view-once,
//    so the download failed. Now every incoming view-once is cached by message id
//    (in memory) and used as a fallback when the quoted copy can't be downloaded.

import { Module } from "../lib/plugins.js";
import { downloadContentFromMessage, jidNormalizedUser } from "@whiskeysockets/baileys";

const MEDIA_TYPES = ["imageMessage", "videoMessage", "audioMessage"];
const WRAPPERS = [
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "ephemeralMessage",
  "documentWithCaptionMessage",
];
const TRIGGER_EMOJIS = ["👍", "😀", "🙂", "😂"];

const CACHE_MAX = 500;
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours
const cache = new Map(); // messageId -> { type, content, ts }

/** Dig through wrappers and return { type, content, viewOnce } or null. */
function findMedia(msg, depth = 0) {
  if (!msg || typeof msg !== "object" || depth > 6) return null;

  for (const t of MEDIA_TYPES) {
    if (msg[t]) return { type: t, content: msg[t], viewOnce: msg[t].viewOnce === true };
  }
  for (const w of WRAPPERS) {
    const inner = msg[w]?.message;
    if (!inner) continue;
    const r = findMedia(inner, depth + 1);
    if (r) {
      if (w.startsWith("viewOnce")) r.viewOnce = true;
      return r;
    }
  }
  return null;
}

function remember(id, media) {
  if (!id || !media) return;
  cache.set(id, { type: media.type, content: media.content, ts: Date.now() });
  if (cache.size > CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.ts > CACHE_TTL) cache.delete(k);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }
}

async function download(media) {
  const stream = await downloadContentFromMessage(
    media.content,
    media.type.replace("Message", "")
  );
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw new Error("empty download");
  return buf;
}

/** Fetch the view-once media the user replied to. Returns { media, buffer } or null. */
async function fetchQuotedViewOnce(message) {
  const q = message.quoted;
  if (!q) return { error: "reply" };

  const candidates = [];

  // 1) The quoted copy itself
  const fromQuote =
    findMedia({ [q.type]: q.msg }) ||
    findMedia(
      message.raw?.message?.extendedTextMessage?.contextInfo?.quotedMessage
    );
  if (fromQuote) candidates.push(fromQuote);

  // 2) The cached original (has full media keys)
  const cached = cache.get(q.id);
  if (cached) candidates.push({ type: cached.type, content: cached.content, viewOnce: true });

  if (!candidates.length) return { error: "notviewonce" };
  if (!candidates.some((c) => c.viewOnce)) return { error: "notviewonce" };

  let lastErr;
  for (const media of candidates) {
    try {
      const buffer = await download(media);
      return { media, buffer };
    } catch (e) {
      lastErr = e;
    }
  }
  return { error: "download", detail: lastErr?.message };
}

async function deliver(conn, jid, media, buffer, opts = {}) {
  const c = media.content;
  const quoted = opts.quoted ? { quoted: opts.quoted } : undefined;
  if (media.type === "imageMessage") {
    return conn.sendMessage(jid, { image: buffer, caption: c.caption || "*📸 View Once Image*" }, quoted);
  }
  if (media.type === "videoMessage") {
    return conn.sendMessage(
      jid,
      { video: buffer, caption: c.caption || "*🎥 View Once Video*", mimetype: c.mimetype || "video/mp4" },
      quoted
    );
  }
  return conn.sendMessage(
    jid,
    { audio: buffer, mimetype: c.mimetype || "audio/mpeg", ptt: c.ptt || false },
    quoted
  );
}

const ERR_TEXT = {
  reply: "_Reply to a view once message_",
  notviewonce: "❌ _This is not a view once message_",
  download:
    "❌ _Could not download it. WhatsApp removed the media, or the bot was offline when it was sent._",
};

async function run(message, { toDm, silent }) {
  try {
    if (!message.isFromMe) return;
    const botJid = jidNormalizedUser(message.conn.user.id);
    const target = toDm ? botJid : message.from;

    if (!silent) await message.react("⏳").catch(() => {});
    const res = await fetchQuotedViewOnce(message);

    if (res.error) {
      if (!silent) {
        await message.react("❌").catch(() => {});
        await message.conn.sendMessage(target, { text: ERR_TEXT[res.error] });
      }
      return;
    }
    await deliver(message.conn, target, res.media, res.buffer, {
      quoted: toDm ? undefined : message.raw,
    });
    if (!silent) await message.react("✅").catch(() => {});
  } catch (e) {
    console.error("[viewonce] error:", e?.message || e);
    if (!silent) {
      await message.react("❌").catch(() => {});
      await message.send(`❌ _Failed: ${e?.message || e}_`).catch(() => {});
    }
  }
}

// ── Cache every incoming view-once so it can be recovered later ──────────────
Module({
  on: "message",
  package: "view-once",
  description: "View-once cache",
})(async (message) => {
  try {
    const media = findMedia(message?.raw?.message);
    if (media?.viewOnce) remember(message.key?.id || message.raw?.key?.id, media);
  } catch {}
});

Module({
  command: "vv",
  package: "view-once",
  description: "View once media — reply to it (sends in this chat)",
})(async (message) => run(message, { toDm: false, silent: false }));

Module({
  command: "vv2",
  package: "view-once",
  description: "View once media — reply to it (sends to your own DM)",
})(async (message) => run(message, { toDm: true, silent: false }));

// Reply with 👍 😀 🙂 😂 → silently saved to the bot's own DM
Module({ on: "text" })(async (message) => {
  const text = (message.body || "").trim();
  if (!TRIGGER_EMOJIS.includes(text)) return;
  if (!message.quoted) return;
  return run(message, { toDm: true, silent: true });
});
