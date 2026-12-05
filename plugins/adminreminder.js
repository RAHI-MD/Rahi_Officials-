// plugins/adminreminder.js — Reminds group admins to promote the bot
//
// WhatsApp does not allow a bot (or anyone) to grant itself admin rights —
// only an existing admin can promote someone, and that must come from
// WhatsApp itself. There is no API call that lets the bot "auto-admin"
// itself. This plugin is the closest real alternative: while the bot is
// NOT admin in a group, it periodically @mentions the group's admins and
// asks them to promote it, so protection features (antilink, antisticker,
// warn/kick, etc.) can start working.
//
//   .adminreminder on               → enable (default interval: 30 min)
//   .adminreminder off              → disable
//   .adminreminder interval <mins>  → change how often it reminds (5–1440)
//   .adminreminder now              → send a reminder immediately

import { Module } from "../lib/plugins.js";
import { db } from "../lib/client.js";

const DEFAULT_INTERVAL_MIN = 30;
const MIN_INTERVAL_MIN = 5;
const MAX_INTERVAL_MIN = 1440;

function botNumOf(conn) {
  const raw = conn?.user?.id || "";
  return String(raw).split("@")[0].split(":")[0].replace(/\D/g, "") || null;
}
const isOwner = (m) => !!(m.isFromMe || m.isfromMe);
const gKey = (f, g) => `${f}:${g}`;

function dbGet(botNum, key, fallback) {
  const v = db.get(botNum, key);
  return v !== undefined && v !== null ? v : fallback;
}

async function checkAdmin(message) {
  await message.loadGroupInfo?.();
  if (!isOwner(message) && !message.isAdmin) {
    await message.send("❌ _Only group admins can use this command_");
    return false;
  }
  return true;
}

// Per-group cooldown so the "message" handler doesn't spam on every message.
const lastRemindedAt = new Map(); // groupJid -> timestamp

async function sendReminder(message, reason) {
  const admins = (message.groupAdmins || []).filter(Boolean);
  if (!admins.length) {
    // no admin info available (shouldn't normally happen) — generic ping
    await message
      .send("🔔 _This bot is not admin here. Please promote it from Group Settings._")
      .catch(() => {});
    return;
  }
  const tags = admins.map((j) => `@${String(j).split("@")[0]}`).join(" ");
  await message
    .send(
      `🔔 *Admin needed*\n${tags}\n\n` +
        `This bot is not an admin in this group, so ${reason} can't work.\n` +
        `Please make it admin: *Group Settings → Members → (bot) → Make Group Admin*`,
      { mentions: admins }
    )
    .catch(() => {});
}

Module({
  command: "adminreminder",
  package: "protection",
  aliases: ["rahibara", "promptadmin"],
  description: "Remind group admins to promote the bot while it isn't admin. .adminreminder on/off/interval/now",
})(async (message, match) => {
  try {
    if (!message.isGroup) return message.send("❌ _Groups only_");
    if (!(await checkAdmin(message))) return;

    const botNum = botNumOf(message.conn);
    if (!botNum) return message.send("❌ Bot number not found.");

    const input = (match || "").trim().toLowerCase();
    const enabledKey = gKey("adminreminder:enabled", message.from);
    const intervalKey = gKey("adminreminder:interval", message.from);

    const ivMatch = input.match(/^interval\s+(\d{1,4})$/);
    if (input.startsWith("interval") && !ivMatch) {
      return message.send(`Usage: .adminreminder interval <minutes> (${MIN_INTERVAL_MIN}-${MAX_INTERVAL_MIN})`);
    }
    if (ivMatch) {
      const mins = Math.max(MIN_INTERVAL_MIN, Math.min(MAX_INTERVAL_MIN, Number(ivMatch[1])));
      db.setHot(botNum, intervalKey, mins);
      return message.send(`✅ *AdminReminder interval:* every ${mins} min`);
    }

    if (input === "now") {
      if (message.isBotAdmin) return message.send("ℹ️ _The bot is already admin here._");
      await sendReminder(message, "protection features");
      lastRemindedAt.set(message.from, Date.now());
      return;
    }

    if (!input) {
      const on = dbGet(botNum, enabledKey, false) === true;
      const mins = dbGet(botNum, intervalKey, DEFAULT_INTERVAL_MIN);
      return message.send(
        `🔔 *AdminReminder*\n> Status: ${on ? "✅ ON" : "❌ OFF"}\n> Interval: every ${mins} min\n> Bot is admin: ${
          message.isBotAdmin ? "✅ YES" : "❌ NO"
        }\n\nUse:\n• .adminreminder on\n• .adminreminder off\n• .adminreminder interval <mins>\n• .adminreminder now`
      );
    }
    if (input === "on") {
      db.setHot(botNum, enabledKey, true);
      if (!db.get(botNum, intervalKey)) db.setHot(botNum, intervalKey, DEFAULT_INTERVAL_MIN);
      return message.send(
        `✅ *AdminReminder ON* — will ping admins every ${dbGet(
          botNum,
          intervalKey,
          DEFAULT_INTERVAL_MIN
        )} min while the bot isn't admin`
      );
    }
    if (input === "off") {
      db.setHot(botNum, enabledKey, false);
      return message.send("✅ *AdminReminder OFF*");
    }
    return message.send("Usage: .adminreminder on/off/interval <mins>/now");
  } catch (err) {
    console.error("[adminreminder] command error:", err?.message || err);
  }
});

// ── Passive trigger: piggybacks on normal group traffic ─────────────────────
Module({
  on: "message",
  package: "protection",
  description: "AdminReminder — pings admins on a cooldown while bot isn't admin",
})(async (message) => {
  try {
    if (!message?.isGroup) return;
    if (isOwner(message)) return;

    const botNum = botNumOf(message.conn);
    if (!botNum) return;

    const groupJid = message.from;
    const enabled = dbGet(botNum, gKey("adminreminder:enabled", groupJid), false) === true;
    if (!enabled) return;

    const intervalMin = Number(dbGet(botNum, gKey("adminreminder:interval", groupJid), DEFAULT_INTERVAL_MIN)) || DEFAULT_INTERVAL_MIN;
    const intervalMs = intervalMin * 60_000;

    const last = lastRemindedAt.get(groupJid) || 0;
    if (Date.now() - last < intervalMs) return;

    await message.loadGroupInfo?.();
    if (message.isBotAdmin) return; // already admin — nothing to remind

    lastRemindedAt.set(groupJid, Date.now()); // set before sending to avoid double-fire on burst traffic
    await sendReminder(message, "protection features (antilink, antisticker, warn/kick, etc.)");
  } catch (err) {
    console.error("[adminreminder] enforcement error:", err?.message || err);
  }
});
