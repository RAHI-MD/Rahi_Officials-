// plugins/autoadmin.js — Auto-promote trusted numbers on join
//
// WhatsApp still won't let the BOT promote itself (see adminreminder.js),
// but once the bot IS admin in a group, it CAN promote other people. This
// keeps one global list of trusted numbers (managed by the owner) — any of
// them automatically becomes admin the moment they join ANY group the bot
// is already admin in. Useful for the owner's own alt accounts / trusted
// moderators who should always have control wherever the bot runs.
//
//   .autoadmin add <number|reply|tag>      → add to the trusted list
//   .autoadmin remove <number|reply|tag>   → remove from the list
//   .autoadmin list                        → show the list
//   .autoadmin on / .autoadmin off         → pause/resume (default: on)

import { Module } from "../lib/plugins.js";
import { db } from "../lib/client.js";

const LIST_KEY = "autoadmin:list"; // botNum -> array of userPart numbers
const ENABLED_KEY = "autoadmin:enabled"; // botNum -> boolean (default true)

function botNumOf(conn) {
  const raw = conn?.user?.id || "";
  return String(raw).split("@")[0].split(":")[0].replace(/\D/g, "") || null;
}
const isOwner = (m) => !!(m.isFromMe || m.isfromMe);
const userPart = (jid) => String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");

function dbGet(botNum, key, fallback) {
  const v = db.get(botNum, key);
  return v !== undefined && v !== null ? v : fallback;
}
function getList(botNum) {
  return dbGet(botNum, LIST_KEY, []);
}
function isEnabled(botNum) {
  return dbGet(botNum, ENABLED_KEY, true) === true;
}

/** Pull target numbers from mentions, a quoted message, or raw text. */
function extractTargets(message, match) {
  const out = new Set();
  for (const j of message.mentions || []) out.add(userPart(j));
  const q = message.quoted?.sender || message.quoted?.participant;
  if (q) out.add(userPart(q));
  const text = (match || "").replace(/@/g, " ");
  for (const n of text.split(/[\s,]+/)) {
    const digits = n.replace(/\D/g, "");
    if (digits.length >= 6) out.add(digits);
  }
  return [...out].filter(Boolean);
}

Module({
  command: "autoadmin",
  package: "protection",
  aliases: ["autopromote"],
  description:
    "Auto-promote trusted numbers whenever they join a group the bot already admins. .autoadmin add/remove/list/on/off",
})(async (message, match) => {
  try {
    if (!isOwner(message)) return message.send("❌ _Only the bot owner can manage this list_");

    const botNum = botNumOf(message.conn);
    if (!botNum) return message.send("❌ Bot number not found.");

    const raw = (match || "").trim();
    const input = raw.toLowerCase();
    const spaceIdx = input.indexOf(" ");
    const sub = spaceIdx === -1 ? input : input.slice(0, spaceIdx);
    const rest = spaceIdx === -1 ? "" : raw.slice(spaceIdx + 1).trim();

    if (sub === "on") {
      db.setHot(botNum, ENABLED_KEY, true);
      return message.send("✅ *AutoAdmin ON*");
    }
    if (sub === "off") {
      db.setHot(botNum, ENABLED_KEY, false);
      return message.send("✅ *AutoAdmin OFF*");
    }
    if (sub === "list") {
      const list = getList(botNum);
      if (!list.length) return message.send("ℹ️ _No trusted numbers added yet._");
      return message.send(
        `👑 *AutoAdmin List (${list.length}):*\n` + list.map((n, i) => `${i + 1}. ${n}`).join("\n")
      );
    }
    if (sub === "add") {
      const targets = extractTargets(message, rest);
      if (!targets.length)
        return message.send("❌ _Provide a number, tag, or reply._\nExample: .autoadmin add 8801xxxxxxxxx");
      const list = getList(botNum);
      const added = [];
      for (const n of targets) {
        if (!list.includes(n)) {
          list.push(n);
          added.push(n);
        }
      }
      db.setHot(botNum, LIST_KEY, list);
      if (!db.get(botNum, ENABLED_KEY)) db.setHot(botNum, ENABLED_KEY, true);
      return message.send(
        added.length
          ? `✅ *Added to AutoAdmin:* ${added.join(", ")}`
          : "ℹ️ _Already on the list._"
      );
    }
    if (sub === "remove" || sub === "del") {
      const targets = extractTargets(message, rest);
      if (!targets.length) return message.send("❌ _Provide a number, tag, or reply._");
      let list = getList(botNum);
      const before = list.length;
      list = list.filter((n) => !targets.includes(n));
      db.setHot(botNum, LIST_KEY, list);
      return message.send(
        list.length !== before ? "✅ *Removed from AutoAdmin list*" : "ℹ️ _Not found on the list._"
      );
    }

    const list = getList(botNum);
    return message.send(
      `👑 *AutoAdmin*\n> Status: ${isEnabled(botNum) ? "✅ ON" : "❌ OFF"}\n> Trusted numbers: ${
        list.length
      }\n\nUse:\n• .autoadmin add <number|reply|tag>\n• .autoadmin remove <number|reply|tag>\n• .autoadmin list\n• .autoadmin on/off\n\n` +
        `_Promotes automatically whenever a trusted number joins a group the bot is already admin in._`
    );
  } catch (err) {
    console.error("[autoadmin] command error:", err?.message || err);
  }
});

// ── Enforcement: promote trusted numbers the moment they join ───────────────
Module({
  on: "group-participants.update",
  package: "protection",
  description: "AutoAdmin enforcement on join",
})(async (message, event, sock) => {
  try {
    const conn = sock || message?.conn;
    const groupJid = event?.id;
    const action = event?.action;
    const parts = event?.participants || [];
    if (!conn?.user?.id || !groupJid || action !== "add" || !parts.length) return;

    const botNum = botNumOf(conn);
    if (!botNum || !isEnabled(botNum)) return;

    const list = getList(botNum);
    if (!list.length) return;

    const targets = parts.filter((j) => list.includes(userPart(j)));
    if (!targets.length) return;

    // Confirm the bot is actually admin in this group — otherwise the
    // promote call will just fail.
    const md = event.groupMetadata;
    const adminIds = new Set();
    for (const p of md?.participants || []) {
      const isAdm = p?.isAdmin === true || p?.admin === "admin" || p?.admin === "superadmin";
      if (!isAdm) continue;
      for (const v of [p.id, p.lid, p.jid, p.phoneNumber, p.pn]) if (v) adminIds.add(userPart(v));
    }
    const botIds = [conn.user.id, conn.user.lid].filter(Boolean).map(userPart);
    const botIsAdmin = botIds.some((id) => adminIds.has(id));
    if (!botIsAdmin) return;

    // Don't try to re-promote someone who's already admin.
    const toPromote = targets.filter((j) => !adminIds.has(userPart(j)));
    if (!toPromote.length) return;

    await conn.groupParticipantsUpdate(groupJid, toPromote, "promote").catch((e) => {
      console.warn("[autoadmin] promote failed", e?.message || e);
    });

    const names = toPromote.map((j) => `@${userPart(j)}`).join(", ");
    await conn
      .sendMessage(groupJid, {
        text: `👑 Auto-promoted to admin: ${names}`,
        mentions: toPromote,
      })
      .catch(() => {});
  } catch (err) {
    console.error("[autoadmin] enforcement error:", err?.message || err);
  }
});
