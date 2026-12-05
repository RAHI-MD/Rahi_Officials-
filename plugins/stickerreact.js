// plugins/stickerreact.js — Sticker React (.sreact)
// When ON, the bot reacts with a random emoji to every sticker it sees.
//   .sreact on | off | status
//   .sreact emoji ❤️ 😂 🔥   → use your own emoji list (".sreact emoji reset" = default)
//   .setsreact               → reply to a sticker: that sticker becomes the bot's reaction sticker
//   .setsreact off           → remove it (back to emoji reactions)
//
// WhatsApp reactions only support emoji, so a saved sticker is sent as a quoted
// reply to the sticker that triggered it (5s cooldown per chat to avoid bot loops).

import { Module } from "../lib/plugins.js";
import { db } from "../lib/client.js";

const DEFAULT_EMOJIS = ["❤️", "😂", "🔥", "😍", "👀", "💯", "🥰", "😎", "✨", "🫶"];

const botNumOf = (conn) =>
  String(conn?.user?.id || conn?.user?.jid || "")
    .split("@")[0]
    .split(":")[0]
    .replace(/\D/g, "");

const isSticker = (m) =>
  m?.type === "stickerMessage" ||
  !!m?.raw?.message?.stickerMessage ||
  !!m?.raw?.message?.ephemeralMessage?.message?.stickerMessage;

Module({
  command: "sreact",
  aliases: ["stickerreact"],
  package: "owner",
  description: "Auto react to stickers. .sreact on/off/emoji",
})(async (message, match) => {
  if (!message.isFromMe) return;
  const botNum = botNumOf(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");

  const input = (match || "").trim();
  const low = input.toLowerCase();

  if (low === "on" || low === "off") {
    db.setHot(botNum, "stickerreact", low === "on");
    return message.send(`✅ *Sticker react is now ${low.toUpperCase()}*`);
  }

  if (low.startsWith("emoji")) {
    const rest = input.slice(5).trim();
    if (rest.toLowerCase() === "reset") {
      db.setHot(botNum, "stickerreact:emojis", null);
      return message.send("✅ Emoji list reset to default");
    }
    const list = rest.split(/\s+/).filter(Boolean).slice(0, 20);
    if (!list.length) return message.send("Usage: .sreact emoji ❤️ 😂 🔥");
    db.setHot(botNum, "stickerreact:emojis", list);
    return message.send(`✅ Sticker react emojis: ${list.join(" ")}`);
  }

  const on = db.get(botNum, "stickerreact", false) === true;
  const list = db.get(botNum, "stickerreact:emojis") || DEFAULT_EMOJIS;
  return message.send(
    `🎭 *Sticker React*\n> Status: ${on ? "✅ ON" : "❌ OFF"}\n> Emojis: ${list.join(" ")}\n> Reaction sticker: ${db.get(botNum, "stickerreact:sticker") ? "✅ SET" : "❌ NOT SET"}\n\n` +
      `Use:\n• .sreact on\n• .sreact off\n• .sreact emoji ❤️ 😂 🔥\n• .sreact emoji reset\n• .setsreact (reply to a sticker)`
  );
});

// ── .setsreact — choose the reaction sticker ────────────────────────────────
Module({
  command: "setsreact",
  aliases: ["setstickerreact"],
  package: "owner",
  description: "Reply to a sticker to set it as the sticker-react sticker",
})(async (message, match) => {
  if (!message.isFromMe) return;
  const botNum = botNumOf(message.conn);
  if (!botNum) return message.send("❌ Bot number not found.");

  const input = (match || "").trim().toLowerCase();
  if (["off", "reset", "remove", "delete"].includes(input)) {
    db.setHot(botNum, "stickerreact:sticker", null);
    return message.send("✅ Reaction sticker removed — emoji reactions will be used");
  }

  const q = message.quoted;
  if (!q) {
    const has = !!db.get(botNum, "stickerreact:sticker");
    return message.send(
      `🎭 *Set Sticker React*\n> Saved sticker: ${has ? "✅ YES" : "❌ NO"}\n\n` +
        `Reply to a sticker with *.setsreact* to save it.\n*.setsreact off* to remove it.`
    );
  }
  if (q.type !== "stickerMessage") {
    return message.send("❌ _Reply to a sticker_");
  }

  await message.react("⏳").catch(() => {});
  const buf = await q.download();
  if (!buf || !buf.length) {
    await message.react("❌").catch(() => {});
    return message.send("❌ _Could not download that sticker_");
  }
  if (buf.length > 400 * 1024) {
    await message.react("❌").catch(() => {});
    return message.send("❌ _Sticker is too big (max 400 KB)_");
  }

  db.setHot(botNum, "stickerreact:sticker", buf.toString("base64"));
  db.setHot(botNum, "stickerreact", true);
  await message.react("✅").catch(() => {});
  return message.send("✅ *Reaction sticker saved* — Sticker React is now ON");
});

const lastSent = new Map(); // chat -> timestamp (cooldown)

Module({
  on: "message",
  package: "general",
  description: "Sticker react",
})(async (message) => {
  try {
    if (!message || message.from === "status@broadcast") return;
    if (message.isFromMe) return;
    if (!isSticker(message)) return;

    const botNum = botNumOf(message.conn);
    if (!botNum || db.get(botNum, "stickerreact", false) !== true) return;

    // A saved sticker wins: send it as a quoted reply (reactions are emoji-only)
    const saved = db.get(botNum, "stickerreact:sticker");
    if (saved) {
      const now = Date.now();
      if (now - (lastSent.get(message.from) || 0) < 5000) return;
      lastSent.set(message.from, now);
      if (lastSent.size > 500) lastSent.delete(lastSent.keys().next().value);
      await message.conn.sendMessage(
        message.from,
        { sticker: Buffer.from(saved, "base64") },
        { quoted: message.raw }
      );
      return;
    }

    const list = db.get(botNum, "stickerreact:emojis");
    const emojis = Array.isArray(list) && list.length ? list : DEFAULT_EMOJIS;
    const emoji = emojis[Math.floor(Math.random() * emojis.length)];

    await message.conn.sendMessage(message.from, {
      react: { text: emoji, key: message.key },
    });
  } catch (e) {
    console.error("[stickerreact] error:", e?.message || e);
  }
});
