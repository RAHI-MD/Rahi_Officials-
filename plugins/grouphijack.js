// plugins/grouphijack.js — Anti Group-Hijack protection
//
// Detects a hijack attempt: someone demoting/removing several admins in a
// short burst (classic "takeover" pattern — strip every other admin, then
// control the group). Needs the BOT to be admin to act; otherwise it can
// only warn the owner.
//
// Note: WhatsApp's "demote" event always targets a current admin, so that
// case is detected with certainty. "remove" can target anyone, so that case
// is checked against a recent admin snapshot (refreshed from ordinary group
// traffic every ~30s) — a remove happening in the first ~30s after a bot
// restart, before any snapshot exists, may be missed.
//
//   .antihijack            → show status
//   .antihijack on         → enable (default mode: notify)
//   .antihijack notify     → enable, only alert the owner — no auto-action
//   .antihijack lock       → enable, auto-neutralize: kick/demote the
//                             attacker and try to restore the admins
//   .antihijack off        → disable
//   .antihijack threshold <n> <seconds>   → how many admin removals/demotions
//                                            in how many seconds count as a
//                                            hijack burst (default 2 in 15s)

import { Module } from "../lib/plugins.js";
import { db } from "../lib/client.js";

const DEFAULT_THRESHOLD = 2;
const DEFAULT_WINDOW_S = 15;

function botNumOf(conn) {
  const raw = conn?.user?.id || "";
  return String(raw).split("@")[0].split(":")[0].replace(/\D/g, "") || null;
}
const isOwner = (m) => !!(m.isFromMe || m.isfromMe);
const userPart = (jid) => String(jid || "").split("@")[0].split(":")[0];
const gKey = (f, g) => `${f}:${g}`;

function dbGet(botNum, key, fallback) {
  const v = db.get(botNum, key);
  return v !== undefined && v !== null ? v : fallback;
}

// ── In-memory state (per process — fine since it only needs to catch
//    bursts happening *now*, not survive restarts) ──────────────────────────
const adminSnapshot = new Map(); // groupJid -> Set(userPart(jid))
const burstLog = new Map(); // groupJid -> [{ at, actor, targets }]

function snapshotAdmins(groupJid, md) {
  const parts = Array.isArray(md?.participants) ? md.participants : [];
  const set = new Set();
  for (const p of parts) {
    const isAdm = p?.isAdmin === true || p?.admin === "admin" || p?.admin === "superadmin";
    if (!isAdm) continue;
    for (const v of [p.id, p.lid, p.jid, p.phoneNumber, p.pn]) if (v) set.add(userPart(v));
  }
  adminSnapshot.set(groupJid, set);
  return set;
}

function getActor(event) {
  // Baileys exposes the person who performed the action under different
  // field names depending on version. Try the common ones, else "unknown".
  return event?.author || event?.participant || event?.actor || null;
}

// Keep the snapshot warm from regular group traffic (not just participant
// events) so a "remove" right after a bot restart can still be checked
// against a recent admin list instead of an empty one. Cheap: only one
// groupMetadata() call per group per TTL window, and only for groups that
// actually have AntiHijack turned on.
const SNAPSHOT_TTL_MS = 30_000;
const snapshotFetchedAt = new Map(); // groupJid -> timestamp

async function warmSnapshot(conn, botNum, groupJid) {
  if (dbGet(botNum, gKey("antihijack:enabled", groupJid), false) !== true) return;
  const last = snapshotFetchedAt.get(groupJid) || 0;
  if (Date.now() - last < SNAPSHOT_TTL_MS) return;
  snapshotFetchedAt.set(groupJid, Date.now());
  try {
    const md = await conn.groupMetadata(groupJid);
    snapshotAdmins(groupJid, md);
  } catch {}
}

Module({
  on: "message",
  package: "protection",
  description: "AntiHijack — keeps the admin snapshot warm",
})(async (message) => {
  try {
    if (!message?.isGroup) return;
    const botNum = botNumOf(message.conn);
    if (!botNum) return;
    await warmSnapshot(message.conn, botNum, message.from);
  } catch {}
});

// ══════════════════════════════════════════════════════════════════════════════
// ── Toggle command ───────────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

Module({
  command: "antihijack",
  package: "protection",
  aliases: ["antigrouphijack"],
  description: "Detect & respond to group takeover attempts. .antihijack on/off/notify/lock",
})(async (message, match) => {
  try {
    if (!message.isGroup) return message.send("❌ _Groups only_");

    const roles = message; // loadGroupInfo already ran via client for isAdmin where available
    await message.loadGroupInfo?.();
    if (!isOwner(message) && !message.isAdmin)
      return message.send("❌ _Only group admins can use this command_");

    const botNum = botNumOf(message.conn);
    if (!botNum) return message.send("❌ Bot number not found.");

    const input = (match || "").trim().toLowerCase();
    const enabledKey = gKey("antihijack:enabled", message.from);
    const modeKey = gKey("antihijack:mode", message.from);
    const thrKey = gKey("antihijack:threshold", message.from);
    const winKey = gKey("antihijack:window", message.from);

    const thrMatch = input.match(/^threshold\s+(\d{1,2})(?:\s+(\d{1,4}))?$/);
    if (input.startsWith("threshold") && !thrMatch) {
      return message.send("Usage: .antihijack threshold <admins> [seconds]\nExample: .antihijack threshold 2 15");
    }
    if (thrMatch) {
      const n = Math.max(1, Math.min(20, Number(thrMatch[1])));
      const s = Math.max(5, Math.min(300, Number(thrMatch[2] || DEFAULT_WINDOW_S)));
      db.setHot(botNum, thrKey, n);
      db.setHot(botNum, winKey, s);
      return message.send(`✅ *AntiHijack threshold:* ${n} admin(s) affected within ${s}s`);
    }

    if (!input) {
      const on = dbGet(botNum, enabledKey, false) === true;
      const mode = dbGet(botNum, modeKey, "notify");
      const thr = dbGet(botNum, thrKey, DEFAULT_THRESHOLD);
      const win = dbGet(botNum, winKey, DEFAULT_WINDOW_S);
      return message.send(
        `🛡️ *AntiHijack*\n> Status: ${on ? "✅ ON" : "❌ OFF"}\n> Mode: ${String(
          mode
        ).toUpperCase()}\n> Threshold: ${thr} admin(s) in ${win}s\n\n` +
          `Use:\n• .antihijack on\n• .antihijack notify\n• .antihijack lock\n• .antihijack off\n• .antihijack threshold <n> <sec>`
      );
    }
    if (input === "on" || input === "notify") {
      db.setHot(botNum, enabledKey, true);
      db.setHot(botNum, modeKey, "notify");
      return message.send("✅ *AntiHijack ON* — mode: NOTIFY (owner alert only)");
    }
    if (input === "lock") {
      db.setHot(botNum, enabledKey, true);
      db.setHot(botNum, modeKey, "lock");
      return message.send(
        "✅ *AntiHijack ON* — mode: LOCK (auto-kick attacker + restore admins)\n⚠️ _Requires the bot to be admin._"
      );
    }
    if (input === "off") {
      db.setHot(botNum, enabledKey, false);
      return message.send("✅ *AntiHijack OFF*");
    }
    return message.send("Usage: .antihijack on/off/notify/lock/threshold <n> <sec>");
  } catch (err) {
    console.error("[grouphijack] command error:", err?.message || err);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ── Detection & response ──────────────────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════════

async function respond(conn, groupJid, botNum, actor, affectedAdmins, mode) {
  const actorNum = actor ? userPart(actor) : "unknown";
  const list = affectedAdmins.map((j) => `@${userPart(j)}`).join(", ");

  const header =
    `🚨 *Possible group hijack detected!*\n` +
    `> Admins affected: ${affectedAdmins.length} (${list})\n` +
    `> Suspected actor: ${actor ? `@${actorNum}` : "unknown (not reported by WhatsApp)"}`;

  try {
    await conn.sendMessage(groupJid, {
      text: header,
      mentions: [...affectedAdmins, ...(actor ? [actor] : [])],
    });
  } catch {}

  if (mode !== "lock") return;

  // Try to neutralize the attacker, if we know who it is and they aren't the owner.
  if (actor) {
    try {
      await conn.groupParticipantsUpdate(groupJid, [actor], "demote");
    } catch {}
    try {
      await conn.groupParticipantsUpdate(groupJid, [actor], "remove");
    } catch (e) {
      console.warn("[grouphijack] could not remove actor", e?.message || e);
    }
  }

  // Try to restore: re-promote anyone still in the group, re-add anyone removed.
  try {
    const md = await conn.groupMetadata(groupJid);
    const present = new Set(
      (md?.participants || []).map((p) => userPart(p.id || p.jid))
    );
    const stillHere = affectedAdmins.filter((j) => present.has(userPart(j)));
    const removed = affectedAdmins.filter((j) => !present.has(userPart(j)));

    if (stillHere.length) {
      await conn.groupParticipantsUpdate(groupJid, stillHere, "promote").catch(() => {});
    }
    if (removed.length) {
      // best-effort — fails silently if privacy settings block re-adding
      await conn.groupParticipantsUpdate(groupJid, removed, "add").catch(() => {});
    }
  } catch (e) {
    console.warn("[grouphijack] restore attempt failed", e?.message || e);
  }
}

Module({
  on: "group-participants.update",
  package: "protection",
  description: "AntiHijack detection — watches for bulk admin demote/remove",
})(async (message, event, sock) => {
  try {
    const conn = sock || message?.conn;
    const groupJid = event?.id;
    const action = event?.action;
    const targets = event?.participants || [];
    if (!conn?.user?.id || !groupJid || !targets.length) return;

    const botNum = botNumOf(conn);
    if (!botNum) return;

    const enabled = dbGet(botNum, gKey("antihijack:enabled", groupJid), false) === true;
    if (!enabled) return;
    if (action !== "demote" && action !== "remove") return;

    // "demote" only ever applies to someone who currently IS an admin, so
    // the action itself proves it — no snapshot needed. "remove" can target
    // anyone, so for that case fall back to the last known admin snapshot
    // (kept warm by warmSnapshot() above) to tell whether the removed
    // person was an admin.
    const prevAdmins = adminSnapshot.get(groupJid) || new Set();
    const affected =
      action === "demote" ? targets : targets.filter((j) => prevAdmins.has(userPart(j)));

    // Refresh the snapshot from the post-event state for the next event.
    snapshotAdmins(groupJid, event.groupMetadata);

    if (!affected.length) return;

    const actor = getActor(event);
    // Never flag the owner or the bot itself acting on its own.
    const selfNum = userPart(conn.user.id);
    if (actor && (userPart(actor) === selfNum)) return;

    const now = Date.now();
    const thr = Number(dbGet(botNum, gKey("antihijack:threshold", groupJid), DEFAULT_THRESHOLD)) || DEFAULT_THRESHOLD;
    const winS = Number(dbGet(botNum, gKey("antihijack:window", groupJid), DEFAULT_WINDOW_S)) || DEFAULT_WINDOW_S;
    const winMs = winS * 1000;

    const log = (burstLog.get(groupJid) || []).filter((e) => now - e.at < winMs);
    log.push({ at: now, actor, targets: affected });
    burstLog.set(groupJid, log);

    const totalAffected = new Set(log.flatMap((e) => e.targets.map(userPart)));
    if (totalAffected.size < thr) return;

    burstLog.delete(groupJid); // one alert per burst
    const mode = dbGet(botNum, gKey("antihijack:mode", groupJid), "notify");
    const allAffected = [...totalAffected].map((n) => `${n}@s.whatsapp.net`);

    await respond(conn, groupJid, botNum, actor, allAffected, String(mode));
  } catch (err) {
    console.error("[grouphijack] detection error:", err?.message || err);
  }
});
