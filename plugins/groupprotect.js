// plugins/groupprotect.js — Complete Group Protection Suite (v2)
//
// Features: AntiLink, AntiBot, AntiSticker, AntiImage, AntiVideo, AntiMedia, AntiForward, AntiSpam,
//           AntiBug, AntiGcBan, AntiGroupStatus, AntiWord, AntiGhost (toggle), Warn system
//
// ROOT-CAUSE FIX (v2): the old version never called message.loadGroupInfo(),
// so message.isBotAdmin was ALWAYS false and every enforcer returned early.
// All admin checks now go through loadRoles() below, which also compares
// phone-number AND LID identities so real admins are never punished.
//
// All enforcement runs from ONE "message" plugin (fires for every message
// type incl. sticker/image/video). antilink.js was merged into this file.

import { Module } from "../lib/plugins.js";
import { db } from "../lib/client.js";

// ══════════════════════════════════════════════════════════════════════════════
// ── TUNABLE LIMITS (edit these if you want stricter / looser protection) ────
// ══════════════════════════════════════════════════════════════════════════════
const SPAM_DEFAULT_LIMIT = 7; // messages ...
const SPAM_DEFAULT_WINDOW = 8; // ... within this many seconds
const BUG_LONG_TEXT = 25_000; // text/caption longer than this = bug payload
const BUG_INVISIBLE_CHARS = 12_000; // invisible-char flood (normal "readmore" is ~4k)
const BUG_ZALGO_RUN = 20; // consecutive stacked combining marks
const BUG_MAX_STRING_DATA = 40_000; // total string bytes inside one message
const BUG_MAX_CONTACTS = 25; // contacts in one contact-array message
const GCBAN_MAX_MENTIONS = 25; // @mentions in one message
const GCBAN_MAX_FORWARD_SCORE = 5; // "forwarded many times" threshold

// ══════════════════════════════════════════════════════════════════════════════
// ── Helpers ──────────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

const userPart = (jid) => String(jid || "").split("@")[0].split(":")[0];

function getBotNum(conn) {
  const raw = conn?.user?.id || conn?.user?.jid || "";
  return String(raw).split("@")[0].split(":")[0].replace(/\D/g, "") || null;
}

function gKey(feature, groupJid) {
  return `${feature}:${groupJid}`;
}

function isOwner(message) {
  return !!(message.isFromMe || message.isfromMe);
}

function dbGet(botNum, key, fallback) {
  const val = db.get(botNum, key);
  return val !== undefined && val !== null ? val : fallback;
}

/**
 * Load group metadata and work out who is admin — robust against LID/PN
 * mismatch (new WhatsApp groups can list admins by LID while the sender
 * arrives as a phone JID, or the other way round).
 */
async function loadRoles(message) {
  try {
    await message.loadGroupInfo?.();
  } catch {}

  const md = message.groupMetadata || {};
  const parts = Array.isArray(md.participants) ? md.participants : [];
  const adminIds = new Set();

  for (const p of parts) {
    const isAdm =
      p?.isAdmin === true || p?.admin === "admin" || p?.admin === "superadmin";
    if (!isAdm) continue;
    for (const v of [p.id, p.lid, p.jid, p.phoneNumber, p.pn]) {
      if (v) adminIds.add(userPart(v));
    }
  }
  for (const v of [md.owner, md.ownerPn]) if (v) adminIds.add(userPart(v));

  const senderIds = [
    message.sender,
    message.key?.participant,
    message.key?.participantAlt,
  ]
    .filter(Boolean)
    .map(userPart);

  const u = message.conn?.user || {};
  const botIds = [u.id, u.lid, u.jid].filter(Boolean).map(userPart);

  return {
    senderIsAdmin:
      senderIds.some((id) => adminIds.has(id)) || !!message.isAdmin,
    botIsAdmin: botIds.some((id) => adminIds.has(id)) || !!message.isBotAdmin,
  };
}

/** Command guard: group only + (group admin | bot owner). Returns roles or null. */
async function checkAdmin(message, { needBotAdmin = false } = {}) {
  if (!message.isGroup) {
    await message.send("❌ _Groups only_");
    return null;
  }
  const roles = await loadRoles(message);
  if (!isOwner(message) && !roles.senderIsAdmin) {
    await message.send("❌ _Only group admins can use this command_");
    return null;
  }
  if (needBotAdmin && !roles.botIsAdmin) {
    await message.send("❌ _Bot must be admin to do this_");
    return null;
  }
  return roles;
}

async function deleteMsg(message) {
  try {
    await message.conn.sendMessage(message.from, { delete: message.key });
  } catch {
    try {
      await message.send({ delete: message.key });
    } catch {}
  }
}

function getSender(message) {
  return (
    message.sender ||
    message.key?.participant ||
    message.quoted?.sender ||
    message.key?.remoteJid ||
    null
  );
}

async function kickUser(conn, groupJid, jid) {
  try {
    await conn.groupParticipantsUpdate(groupJid, [jid], "remove");
  } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Apply delete / warn / kick to an offender. `silent` = delete only
 * (used for follow-up spam messages so the group is not flooded with notices).
 */
async function applyAction(message, senderJid, reason, action, botNum, silent) {
  const senderNum = (senderJid || "").split("@")[0];
  const warnKey = gKey(`warn:${senderJid}`, message.from);

  await deleteMsg(message);
  if (silent) return;

  if (action === "delete") {
    await message
      .send(`⚠️ @${senderNum} — ${reason}`, { mentions: [senderJid] })
      .catch(() => {});
    return;
  }

  if (action === "warn") {
    const prev = dbGet(botNum, warnKey, 0);
    const warns = (Number(prev) || 0) + 1;
    db.setHot(botNum, warnKey, warns);

    if (warns >= 3) {
      db.delHot(botNum, warnKey);
      await message
        .send(
          `🚫 @${senderNum} — ${reason}\n*3/3 Warnings reached — Removing!*`,
          { mentions: [senderJid] }
        )
        .catch(() => {});
      await sleep(500);
      await kickUser(message.conn, message.from, senderJid);
    } else {
      await message
        .send(`⚠️ *Warning ${warns}/3* — @${senderNum}: ${reason}`, {
          mentions: [senderJid],
        })
        .catch(() => {});
    }
    return;
  }

  // kick (default)
  await message
    .send(`🚫 @${senderNum} — ${reason}. *Removing...*`, {
      mentions: [senderJid],
    })
    .catch(() => {});
  await sleep(500);
  await kickUser(message.conn, message.from, senderJid);
}

// ══════════════════════════════════════════════════════════════════════════════
// ── Detectors ────────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

// Non-global (a /g regex + .test() keeps lastIndex state and misses matches)
const LINK_REGEX =
  /(?:https?:\/\/[^\s]+)|(?:www\.[^\s]+)|(?:chat\.whatsapp\.com\/[A-Za-z0-9_-]+)|(?:wa\.me\/[0-9]+)|(?:t\.me\/[A-Za-z0-9_\-]+)|(?:telegram\.me\/[A-Za-z0-9_\-]+)|(?:discord\.gg\/[A-Za-z0-9_\-]+)|(?:bit\.ly\/[A-Za-z0-9_\-]+)|(?:tinyurl\.com\/[A-Za-z0-9_\-]+)|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|gg|xyz|me|app|online|site|link)\b/i;

// Zero-width / bidi / filler chars. ZWNJ+ZWJ (\u200C \u200D) are deliberately
// excluded: they are legitimate in Bengali, Hindi and Persian text.
const INVISIBLE_RE =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u180E\u115F\u1160\u3164\uFFA0]/g;
const ZALGO_RE = new RegExp(
  `[\\u0300-\\u036F\\u1AB0-\\u1AFF\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\uFE20-\\uFE2F]{${BUG_ZALGO_RUN},}`
);

/** Full (untruncated) text of a message — message.body is cut at 2000 chars. */
function rawText(message) {
  const c = message.content;
  if (typeof c === "string") return c;
  return String(c?.text || c?.caption || c?.conversation || message.body || "");
}

/** Sum of string lengths inside an object (bounded, skips binary + quoted msg). */
function stringDataSize(obj, limit, depth = 0) {
  if (obj == null || depth > 6) return 0;
  if (typeof obj === "string") return obj.length;
  if (typeof obj !== "object" || obj instanceof Uint8Array) return 0;
  let total = 0;
  const values = Array.isArray(obj) ? obj : Object.entries(obj);
  for (const v of values) {
    if (Array.isArray(obj)) {
      total += stringDataSize(v, limit, depth + 1);
    } else {
      const [k, val] = v;
      if (k === "quotedMessage") continue;
      total += stringDataSize(val, limit, depth + 1);
    }
    if (total > limit) return total;
  }
  return total;
}

/** Returns a reason string if the message looks like a crash/bug payload. */
function detectBugPayload(message) {
  try {
    const text = rawText(message);
    if (text.length >= BUG_LONG_TEXT) return "Oversized message (bug payload)";

    if (ZALGO_RE.test(text)) return "Stacked-diacritics flood (bug payload)";
    if (text.length > 200) {
      const invisible = (text.match(INVISIBLE_RE) || []).length;
      if (invisible >= BUG_INVISIBLE_CHARS)
        return "Invisible-character flood (bug payload)";
    }

    const type = message.type || "";
    const c = message.content;

    if (type === "contactsArrayMessage" && Array.isArray(c?.contacts)) {
      if (c.contacts.length > BUG_MAX_CONTACTS)
        return "Contact-card flood (bug payload)";
    }

    if (c && typeof c === "object") {
      if (stringDataSize(c, BUG_MAX_STRING_DATA) > BUG_MAX_STRING_DATA)
        return "Oversized message data (bug payload)";
    }
  } catch {}
  return null;
}

function getContextInfo(message) {
  const c = message.content;
  return (c && typeof c === "object" && c.contextInfo) || null;
}

/** Baileys-style bot message IDs. Heuristic — see README notes. */
function looksLikeBotMsgId(id) {
  const s = String(id || "");
  if (/^BAE5[0-9A-F]{12}$/i.test(s)) return true; // Baileys default (16 chars)
  if (/^3EB0[0-9A-F]{32,}$/i.test(s)) return true; // Baileys v6/v7 (40 chars)
  return false;
}

// ── AntiSpam sliding window (in-memory) ──────────────────────────────────────
const spamHits = new Map(); // "bot:group:user" → number[] (timestamps)
const spamMuted = new Map(); // same key → timestamp until which we only delete

function spamCheck(botNum, groupJid, senderJid) {
  const now = Date.now();
  const limit = Number(dbGet(botNum, gKey("antispam:limit", groupJid), SPAM_DEFAULT_LIMIT)) || SPAM_DEFAULT_LIMIT;
  const windowS = Number(dbGet(botNum, gKey("antispam:window", groupJid), SPAM_DEFAULT_WINDOW)) || SPAM_DEFAULT_WINDOW;
  const windowMs = windowS * 1000;
  const key = `${botNum}:${groupJid}:${userPart(senderJid)}`;

  // Already flagged recently → silently delete follow-ups
  const mutedUntil = spamMuted.get(key) || 0;
  if (mutedUntil > now) {
    return { hit: true, silent: true, limit, windowS };
  }

  const arr = (spamHits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  spamHits.set(key, arr);

  if (spamHits.size > 5000) {
    for (const [k, v] of spamHits) {
      if (!v.length || now - v[v.length - 1] > 60_000) spamHits.delete(k);
    }
    for (const [k, t] of spamMuted) if (t < now) spamMuted.delete(k);
  }

  if (arr.length > limit) {
    spamHits.delete(key);
    spamMuted.set(key, now + windowMs);
    return { hit: true, silent: false, limit, windowS };
  }
  return { hit: false };
}

// ══════════════════════════════════════════════════════════════════════════════
// ── Feature registry ─────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════
// Each check(message, ctx) → null | { reason, silent? }
// ctx = { botNum, groupJid, senderJid }

const FEATURES = {
  antibug: {
    label: "AntiBug",
    emoji: "🪲",
    defaultMode: "kick",
    keys: (g) => ({ enabled: gKey("antibug:enabled", g), mode: gKey("antibug:mode", g) }),
    check: (m) => {
      const r = detectBugPayload(m);
      return r ? { reason: r } : null;
    },
  },

  antigroupstatus: {
    label: "AntiGroupStatus",
    emoji: "📵",
    defaultMode: "delete",
    keys: (g) => ({
      enabled: gKey("antigroupstatus:enabled", g),
      mode: gKey("antigroupstatus:mode", g),
    }),
    check: (m) => {
      const t = String(m.type || "");
      const keys = Object.keys(m.raw?.message || {});
      const is =
        /^groupStatusMessage/i.test(t) ||
        keys.some((k) => /^groupStatusMessage/i.test(k));
      return is ? { reason: "Group status is not allowed here" } : null;
    },
  },

  antigcban: {
    label: "AntiGcBan",
    emoji: "🛑",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antigcban:enabled", g), mode: gKey("antigcban:mode", g) }),
    check: (m) => {
      const ci = getContextInfo(m);
      if (m.type === "groupInviteMessage")
        return { reason: "Group invite cards are not allowed" };
      const mentions = m.mentions?.length || ci?.mentionedJid?.length || 0;
      if (mentions > GCBAN_MAX_MENTIONS)
        return { reason: `Mass mention (${mentions} tags) is not allowed` };
      if (Array.isArray(ci?.groupMentions) && ci.groupMentions.length > 3)
        return { reason: "Mass group-tag is not allowed" };
      if ((ci?.forwardingScore || 0) >= GCBAN_MAX_FORWARD_SCORE)
        return { reason: "Heavily-forwarded messages are not allowed" };
      return null;
    },
  },

  antibot: {
    label: "AntiBot",
    emoji: "🤖",
    defaultMode: "kick",
    keys: (g) => ({ enabled: gKey("antibot:enabled", g), mode: gKey("antibot:mode", g) }),
    check: (m) =>
      looksLikeBotMsgId(m.key?.id) ? { reason: "Bots are not allowed here" } : null,
  },

  antispam: {
    label: "AntiSpam",
    emoji: "📨",
    defaultMode: "warn",
    keys: (g) => ({ enabled: gKey("antispam:enabled", g), mode: gKey("antispam:mode", g) }),
    check: (m, ctx) => {
      const r = spamCheck(ctx.botNum, ctx.groupJid, ctx.senderJid);
      return r.hit
        ? { reason: `Spam detected (${r.limit}+ msgs in ${r.windowS}s)`, silent: r.silent }
        : null;
    },
  },

  antilink: {
    label: "AntiLink",
    emoji: "🔗",
    defaultMode: "delete",
    // legacy key layout kept so existing settings survive the update
    keys: (g) => ({ enabled: `antilink:${g}:enabled`, mode: `antilink:${g}:mode` }),
    check: (m) => {
      const body = m.body || m.text || "";
      return body && LINK_REGEX.test(body)
        ? { reason: "Links are not allowed here" }
        : null;
    },
  },

  antiword: {
    label: "AntiWord",
    emoji: "🔤",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antiword:enabled", g), mode: gKey("antiword:mode", g) }),
    check: (m, ctx) => {
      const body = m.body || m.text || "";
      if (!body) return null;
      const words = dbGet(ctx.botNum, gKey("antiword:words", ctx.groupJid), []);
      if (!words.length) return null;
      const lbody = body.toLowerCase();
      const matched = words.find((w) => lbody.includes(String(w).toLowerCase()));
      return matched ? { reason: `Blocked word: "${matched}"` } : null;
    },
  },

  antisticker: {
    label: "AntiSticker",
    emoji: "🎭",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antisticker:enabled", g), mode: gKey("antisticker:mode", g) }),
    check: (m) => {
      const t = m.type || "";
      const is =
        t === "stickerMessage" ||
        !!m.raw?.message?.stickerMessage ||
        !!m.message?.stickerMessage;
      return is ? { reason: "Stickers are not allowed here" } : null;
    },
  },

  antiimage: {
    label: "AntiImage",
    emoji: "🖼️",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antiimage:enabled", g), mode: gKey("antiimage:mode", g) }),
    check: (m) => {
      const is = (m.type || "") === "imageMessage" || !!m.raw?.message?.imageMessage;
      return is ? { reason: "Images are not allowed here" } : null;
    },
  },

  antivideo: {
    label: "AntiVideo",
    emoji: "🎬",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antivideo:enabled", g), mode: gKey("antivideo:mode", g) }),
    check: (m) => {
      const t = m.type || "";
      const is =
        t === "videoMessage" ||
        t === "ptvMessage" ||
        !!m.raw?.message?.videoMessage ||
        !!m.raw?.message?.ptvMessage;
      return is ? { reason: "Videos are not allowed here" } : null;
    },
  },

  antiforward: {
    label: "AntiForward",
    emoji: "⏩",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antiforward:enabled", g), mode: gKey("antiforward:mode", g) }),
    check: (m) => {
      const ci = getContextInfo(m);
      const is = ci?.isForwarded === true || (ci?.forwardingScore || 0) > 0;
      return is ? { reason: "Forwarded messages are not allowed here" } : null;
    },
  },

  antimedia: {
    label: "AntiMedia",
    emoji: "📵",
    defaultMode: "delete",
    keys: (g) => ({ enabled: gKey("antimedia:enabled", g), mode: gKey("antimedia:mode", g) }),
    check: (m) => {
      const raw = m.raw?.message || m.message || {};
      const t = String(m.type || "");
      const MEDIA = [
        "imageMessage", "videoMessage", "ptvMessage", "audioMessage",
        "documentMessage", "documentWithCaptionMessage", "stickerMessage",
      ];
      const is = MEDIA.includes(t) || MEDIA.some((k) => !!raw[k]);
      return is ? { reason: "Media is not allowed here" } : null;
    },
  },
};

// Order matters: first violation wins, later checks are skipped.
const CHECK_ORDER = [
  "antigroupstatus",
  "antibug",
  "antigcban",
  "antibot",
  "antispam",
  "antilink",
  "antiword",
  "antisticker",
  "antiimage",
  "antivideo",
  "antimedia",
  "antiforward",
];

// ══════════════════════════════════════════════════════════════════════════════
// ── Command factory (.antilink .antibot .antisticker ...) ────────────────────
// ══════════════════════════════════════════════════════════════════════════════

function registerToggle(name, { description, extra, aliases } = {}) {
  const f = FEATURES[name];
  const modeList = "on/off/kick/warn/delete";

  Module({
    command: name,
    package: "protection",
    ...(aliases ? { aliases } : {}),
    description: description || `${f.label}. .${name} ${modeList}`,
  })(async (message, match) => {
    try {
      if (!(await checkAdmin(message))) return;

      const botNum = getBotNum(message.conn);
      if (!botNum) return message.send("❌ Bot number not found.");

      const input = (match || "").trim().toLowerCase();
      const { enabled: enabledKey, mode: modeKey } = f.keys(message.from);

      if (extra && (await extra(message, input, { botNum, match }))) return;

      if (!input) {
        const on = dbGet(botNum, enabledKey, false) === true;
        const mode = dbGet(botNum, modeKey, f.defaultMode);
        return message.send(
          `${f.emoji} *${f.label}*\n> Status: ${on ? "✅ ON" : "❌ OFF"}\n> Mode: ${String(
            mode
          ).toUpperCase()}\n\n` +
            `Use:\n• .${name} on\n• .${name} off\n• .${name} kick\n• .${name} warn\n• .${name} delete`
        );
      }
      if (input === "on") {
        db.setHot(botNum, enabledKey, true);
        if (!db.get(botNum, modeKey)) db.setHot(botNum, modeKey, f.defaultMode);
        return message.send(`✅ *${f.label} ON*`);
      }
      if (input === "off") {
        db.setHot(botNum, enabledKey, false);
        return message.send(`✅ *${f.label} OFF*`);
      }
      if (["kick", "warn", "delete"].includes(input)) {
        db.setHot(botNum, modeKey, input);
        db.setHot(botNum, enabledKey, true);
        return message.send(`✅ *${f.label} mode: ${input.toUpperCase()}*`);
      }
      return message.send(`Usage: .${name} ${modeList}`);
    } catch (err) {
      console.error(`[groupprotect] .${name} error:`, err?.message || err);
    }
  });
}

// AntiSpam has extra sub-commands: .antispam limit <msgs> <seconds>
registerToggle("antispam", {
  extra: async (message, input, { botNum }) => {
    const m = input.match(/^limit\s+(\d{1,3})(?:\s+(\d{1,3}))?$/);
    if (input.startsWith("limit") && !m) {
      await message.send("Usage: .antispam limit <messages> [seconds]\nExample: .antispam limit 6 10");
      return true;
    }
    if (!m) return false;
    const limit = Math.max(2, Math.min(100, Number(m[1])));
    const windowS = Math.max(2, Math.min(120, Number(m[2] || SPAM_DEFAULT_WINDOW)));
    db.setHot(botNum, gKey("antispam:limit", message.from), limit);
    db.setHot(botNum, gKey("antispam:window", message.from), windowS);
    await message.send(`✅ *AntiSpam limit:* more than ${limit} messages in ${windowS}s`);
    return true;
  },
});

// AntiBug has an owner-only global DM switch: .antibug dm on/off
registerToggle("antibug", {
  extra: async (message, input, { botNum }) => {
    if (!input.startsWith("dm")) return false;
    if (!isOwner(message)) {
      await message.send("❌ _Only the bot owner can change DM protection_");
      return true;
    }
    const v = input.split(/\s+/)[1];
    if (v === "on" || v === "off") {
      db.setHot(botNum, "antibug:dm", v === "on");
      await message.send(`✅ *AntiBug DM protection ${v.toUpperCase()}*\n_Bug senders in private chat get blocked_`);
    } else {
      const on = dbGet(botNum, "antibug:dm", false) === true;
      await message.send(`🪲 DM protection: ${on ? "✅ ON" : "❌ OFF"}\nUse: .antibug dm on/off`);
    }
    return true;
  },
});

registerToggle("antilink");
registerToggle("antibot");
registerToggle("antisticker");
registerToggle("antiimage");
registerToggle("antivideo");
registerToggle("antimedia", { aliases: ["antimed"] });
registerToggle("antiforward", { aliases: ["antifwd"] });
registerToggle("antigcban");
registerToggle("antigroupstatus", { aliases: ["antigstatus", "antigs"] });

// ══════════════════════════════════════════════════════════════════════════════
// ── ANTIWORD command (needs add/remove/list sub-commands) ────────────────────
// ══════════════════════════════════════════════════════════════════════════════

Module({
  command: "antiword",
  package: "protection",
  description:
    "Block words in group. .antiword add/remove/list/on/off/kick/warn/delete",
})(async (message, match) => {
  if (!(await checkAdmin(message))) return;

  const botNum = getBotNum(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");

  const input = (match || "").trim().toLowerCase();
  const enabledKey = gKey("antiword:enabled", message.from);
  const modeKey = gKey("antiword:mode", message.from);
  const wordsKey = gKey("antiword:words", message.from);

  if (!input) {
    const on = dbGet(botNum, enabledKey, false) === true;
    const mode = dbGet(botNum, modeKey, "delete");
    const words = dbGet(botNum, wordsKey, []);
    return message.send(
      `🔤 *AntiWord*\n> Status: ${on ? "✅ ON" : "❌ OFF"}\n> Mode: ${String(
        mode
      ).toUpperCase()}\n` +
        `> Words (${words.length}): ${words.length ? words.join(", ") : "none"}\n\n` +
        `Use:\n• .antiword add <word>\n• .antiword remove <word>\n• .antiword list\n• .antiword on/off/kick/warn/delete`
    );
  }

  if (input === "on") {
    db.setHot(botNum, enabledKey, true);
    return message.send("✅ *AntiWord ON*");
  }
  if (input === "off") {
    db.setHot(botNum, enabledKey, false);
    return message.send("✅ *AntiWord OFF*");
  }
  if (["kick", "warn", "delete"].includes(input)) {
    db.setHot(botNum, modeKey, input);
    db.setHot(botNum, enabledKey, true);
    return message.send(`✅ *AntiWord mode: ${input.toUpperCase()}*`);
  }
  if (input === "list") {
    const words = dbGet(botNum, wordsKey, []);
    return message.send(
      `📋 *Blocked Words (${words.length}):*\n` +
        (words.length ? words.map((w, i) => `${i + 1}. ${w}`).join("\n") : "None")
    );
  }

  const spaceIdx = input.indexOf(" ");
  const sub = spaceIdx !== -1 ? input.slice(0, spaceIdx) : input;
  const word =
    spaceIdx !== -1 ? (match || "").trim().slice(spaceIdx + 1).trim().toLowerCase() : "";

  if (sub === "add") {
    if (!word)
      return message.send("❌ _Provide a word to block. Example: .antiword add badword_");
    const words = dbGet(botNum, wordsKey, []);
    if (words.includes(word)) return message.send(`ℹ️ _"${word}" already blocked_`);
    words.push(word);
    db.setHot(botNum, wordsKey, words);
    db.setHot(botNum, enabledKey, true);
    return message.send(`✅ Word blocked: \`${word}\``);
  }
  if (sub === "remove") {
    if (!word)
      return message.send("❌ _Provide a word to remove. Example: .antiword remove badword_");
    let words = dbGet(botNum, wordsKey, []);
    if (!words.includes(word)) return message.send(`ℹ️ _"${word}" not in list_`);
    words = words.filter((w) => w !== word);
    db.setHot(botNum, wordsKey, words);
    return message.send(`✅ Word removed: \`${word}\``);
  }

  return message.send(
    "Usage: .antiword add <word> | remove <word> | list | on/off/kick/warn/delete"
  );
});

// ══════════════════════════════════════════════════════════════════════════════
// ── ENFORCEMENT — one handler for every message type ─────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

Module({
  on: "message",
  package: "protection",
  description: "Group protection enforcement (anti-*)",
})(async (message) => {
  try {
    if (!message) return;
    if (isOwner(message)) return; // never touch the bot owner / the bot itself

    const botNum = getBotNum(message.conn);
    if (!botNum) return;

    // ── Private chat: optional AntiBug DM shield (owner switch) ──────────────
    if (!message.isGroup) {
      if (dbGet(botNum, "antibug:dm", false) !== true) return;
      const reason = detectBugPayload(message);
      if (!reason) return;
      try {
        await message.conn.updateBlockStatus(message.from, "block");
        console.warn(`[antibug] blocked ${message.from} in DM — ${reason}`);
      } catch {}
      return;
    }

    // ── Group: cheap DB read first, metadata only if something is enabled ────
    const groupJid = message.from;
    const active = CHECK_ORDER.filter(
      (n) => dbGet(botNum, FEATURES[n].keys(groupJid).enabled, false) === true
    );
    if (!active.length) return;

    const { senderIsAdmin, botIsAdmin } = await loadRoles(message);
    if (senderIsAdmin || !botIsAdmin) return;

    const senderJid = getSender(message);
    if (!senderJid || senderJid === groupJid) return;

    const ctx = { botNum, groupJid, senderJid };

    for (const name of active) {
      const f = FEATURES[name];
      const hit = await f.check(message, ctx);
      if (!hit) continue;

      const mode = String(dbGet(botNum, f.keys(groupJid).mode, f.defaultMode));
      await applyAction(message, senderJid, hit.reason, mode, botNum, !!hit.silent);
      return; // one punishment per message
    }
  } catch (err) {
    console.error("[groupprotect] enforcement error:", err?.message || err);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── WARN SYSTEM ──────────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

const targetOf = (message) =>
  message.mentions?.[0] ||
  message.quoted?.sender ||
  message.quoted?.participant ||
  message.quoted?.key?.participant;

Module({
  command: "warn",
  package: "protection",
  description: "Warn a user (3 warns = kick). .warn @user [reason]",
})(async (message, match) => {
  try {
    if (!(await checkAdmin(message, { needBotAdmin: true }))) return;

    const senderJid = targetOf(message);
    if (!senderJid) return message.send("❌ _Tag or reply to a user to warn_");
    if (userPart(senderJid) === userPart(message.conn?.user?.id)) {
      return message.send("❌ _Cannot warn the bot_");
    }

    const botNum = getBotNum(message.conn);
    if (!botNum) return message.send("❌ Bot number not found.");

    const reason = (match || "").replace(/@\d+/g, "").trim() || "Rule violation";
    const warnKey = gKey(`warn:${senderJid}`, message.from);
    const warns = (Number(dbGet(botNum, warnKey, 0)) || 0) + 1;
    db.setHot(botNum, warnKey, warns);

    const num = senderJid.split("@")[0];

    if (warns >= 3) {
      db.delHot(botNum, warnKey);
      await message.send(
        `🚫 @${num} — *3/3 Warnings reached!*\nReason: ${reason}\n\n_Removing from group..._`,
        { mentions: [senderJid] }
      );
      await sleep(600);
      await kickUser(message.conn, message.from, senderJid);
    } else {
      await message.send(`⚠️ *Warning ${warns}/3* for @${num}\n📝 Reason: ${reason}`, {
        mentions: [senderJid],
      });
    }
    await message.react("✅");
  } catch {
    await message.react("❌");
    await message.send("❌ _Failed to warn user_");
  }
});

Module({
  command: "warnreset",
  package: "protection",
  aliases: ["resetwarn", "clearwarn"],
  description: "Reset warns for a user. .warnreset @user",
})(async (message) => {
  if (!(await checkAdmin(message))) return;

  const senderJid = targetOf(message);
  if (!senderJid) return message.send("❌ _Tag or reply to a user_");

  const botNum = getBotNum(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");

  db.delHot(botNum, gKey(`warn:${senderJid}`, message.from));
  await message.react("✅");
  return message.send(`✅ Warnings cleared for @${senderJid.split("@")[0]}`, {
    mentions: [senderJid],
  });
});

Module({
  command: "warncount",
  package: "protection",
  aliases: ["warns", "checkwarn"],
  description: "Check warns for a user. .warncount @user",
})(async (message) => {
  if (!message.isGroup) return message.send("❌ _Groups only_");

  const senderJid = targetOf(message);
  if (!senderJid) return message.send("❌ _Tag or reply to a user_");

  const botNum = getBotNum(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");

  const warns = Number(dbGet(botNum, gKey(`warn:${senderJid}`, message.from), 0)) || 0;
  return message.send(`⚠️ *Warn Count for @${senderJid.split("@")[0]}:* ${warns}/3`, {
    mentions: [senderJid],
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// ── ANTIGHOST (toggle only — unchanged) ──────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

Module({
  command: "antighost",
  package: "protection",
  aliases: ["antifake"],
  description: "Enable/disable antighost. .antighost on/off",
})(async (message, match) => {
  if (!(await checkAdmin(message))) return;

  const botNum = getBotNum(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");

  const input = (match || "").trim().toLowerCase();
  const key = gKey("antighost:enabled", message.from);

  if (input === "on") {
    db.setHot(botNum, key, true);
    return message.send("✅ *AntiGhost ON*\n_Members who ghost will be warned_");
  }
  if (input === "off") {
    db.setHot(botNum, key, false);
    return message.send("✅ *AntiGhost OFF*");
  }

  const on = dbGet(botNum, key, false) === true;
  return message.send(
    `👻 *AntiGhost*\n> Status: ${on ? "✅ ON" : "❌ OFF"}\n\nUse: .antighost on/off`
  );
});

// ══════════════════════════════════════════════════════════════════════════════
// ── PROTECTION STATUS ────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

Module({
  command: "protection",
  package: "protection",
  aliases: ["gpstatus", "groupprotect"],
  description: "Show all group protection settings",
})(async (message) => {
  if (!message.isGroup) return message.send("❌ _Groups only_");

  const botNum = getBotNum(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");
  const g = message.from;

  const lines = CHECK_ORDER.map((name) => {
    const f = FEATURES[name];
    const k = f.keys(g);
    const on = dbGet(botNum, k.enabled, false) === true ? "✅" : "❌";
    const mode = String(dbGet(botNum, k.mode, f.defaultMode)).toUpperCase();
    return `${f.emoji} ${f.label.padEnd(15)} ${on} │ ${mode}`;
  });
  const ghost = dbGet(botNum, gKey("antighost:enabled", g), false) === true ? "✅" : "❌";

  return message.send(
    `🛡️ *Group Protection Status*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      lines.join("\n") +
      `\n👻 AntiGhost   ${ghost}\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `*Commands:*\n` +
      CHECK_ORDER.map((n) => `.${n}`).join(" | ") +
      ` | .antighost | .warn | .protection`
  );
});
