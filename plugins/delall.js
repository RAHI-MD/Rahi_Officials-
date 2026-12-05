// plugins/delall.js — .delall @user  (delete everything a member sent, incl. group status)
//
//   .delall @user        tag the person
//   .delall              reply to one of their messages
//   .delall 8801XXXXXXXXX  or give the number
//
// Who can use it: group admins or the bot owner. The bot must be admin.
//
// How it works: WhatsApp bots cannot read old chat history, so this plugin keeps a
// small log of message keys it has SEEN (per group, per sender, last MAX_PER_SENDER).
// .delall deletes every logged message of that person. The log is saved to
// tmp/delall-store.json so it survives restarts. Messages sent while the bot was
// offline / before it joined are not in the log and cannot be deleted.

import fs from "fs";
import path from "path";
import { Module } from "../lib/plugins.js";

const MAX_PER_SENDER = 300;
const MAX_GROUPS = 300;
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // WhatsApp only lets you delete for everyone for a limited time
const DELETE_DELAY_MS = 350;
const STORE_FILE = path.join(process.cwd(), "tmp", "delall-store.json");

const userPart = (jid) => String(jid || "").split("@")[0].split(":")[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// groupJid -> Map(senderId -> [{ id, p, t }])   (p = participant jid, t = time)
let store = new Map();

// ── persistence ──────────────────────────────────────────────────────────────
try {
  if (fs.existsSync(STORE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
    for (const [g, senders] of Object.entries(raw)) {
      store.set(g, new Map(Object.entries(senders)));
    }
  }
} catch (e) {
  console.warn("[delall] could not load store:", e?.message);
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
      const out = {};
      for (const [g, senders] of store) out[g] = Object.fromEntries(senders);
      fs.writeFileSync(STORE_FILE, JSON.stringify(out));
    } catch (e) {
      console.warn("[delall] save failed:", e?.message);
    }
  }, 15_000);
  saveTimer.unref?.();
}

function record(message) {
  const g = message.from;
  const id = message.key?.id;
  if (!g || !id || !String(g).endsWith("@g.us")) return;
  if (message.key?.fromMe) return;

  const participant = message.key?.participant || message.sender;
  const ids = new Set(
    [message.sender, message.key?.participant, message.key?.participantAlt]
      .filter(Boolean)
      .map(userPart)
  );
  if (!ids.size) return;

  let senders = store.get(g);
  if (!senders) {
    senders = new Map();
    store.set(g, senders);
    if (store.size > MAX_GROUPS) store.delete(store.keys().next().value);
  }
  const entry = { id, p: participant, t: Date.now() };
  for (const sid of ids) {
    const list = senders.get(sid) || [];
    list.push(entry);
    if (list.length > MAX_PER_SENDER) list.splice(0, list.length - MAX_PER_SENDER);
    senders.set(sid, list);
  }
  scheduleSave();
}

Module({
  on: "message",
  package: "protection",
  description: "Message log for .delall",
})(async (message) => {
  try {
    record(message);
  } catch {}
});

// ── helpers ──────────────────────────────────────────────────────────────────
async function groupRoles(message) {
  try {
    await message.loadGroupInfo?.();
  } catch {}
  const md = message.groupMetadata || {};
  const parts = Array.isArray(md.participants) ? md.participants : [];
  const variants = (p) =>
    [p.id, p.lid, p.jid, p.phoneNumber, p.pn].filter(Boolean).map(userPart);

  const adminIds = new Set();
  for (const p of parts) {
    if (p?.isAdmin === true || p?.admin === "admin" || p?.admin === "superadmin") {
      variants(p).forEach((v) => adminIds.add(v));
    }
  }
  for (const v of [md.owner, md.ownerPn]) if (v) adminIds.add(userPart(v));

  const senderIds = [message.sender, message.key?.participant, message.key?.participantAlt]
    .filter(Boolean)
    .map(userPart);
  const u = message.conn?.user || {};
  const botIds = [u.id, u.lid, u.jid].filter(Boolean).map(userPart);

  return {
    parts,
    variants,
    senderIsAdmin: senderIds.some((i) => adminIds.has(i)) || !!message.isAdmin,
    botIsAdmin: botIds.some((i) => adminIds.has(i)) || !!message.isBotAdmin,
    botIds,
  };
}

/** All id variants (phone + LID) of the target, so the log matches either form. */
function expandTarget(raw, parts, variants) {
  const ids = new Set([userPart(raw)]);
  for (const p of parts) {
    const v = variants(p);
    if (v.includes(userPart(raw))) v.forEach((x) => ids.add(x));
  }
  return ids;
}

Module({
  command: "delall",
  aliases: ["deleteall", "clearuser"],
  package: "protection",
  description: "Delete all messages (and group status) of a tagged member. .delall @user",
})(async (message, match) => {
  try {
    if (!message.isGroup) return message.send("❌ _Groups only_");

    const roles = await groupRoles(message);
    if (!message.isFromMe && !roles.senderIsAdmin)
      return message.send("❌ _Only group admins can use this command_");
    if (!roles.botIsAdmin) return message.send("❌ _Bot must be admin to delete messages_");

    // ── find the target ────────────────────────────────────────────────────
    const digits = String(match || "").replace(/\D/g, "");
    const rawTarget =
      message.mentions?.[0] ||
      message.quoted?.participant ||
      message.quoted?.sender ||
      message.quoted?.key?.participant ||
      (digits.length >= 7 ? `${digits}@s.whatsapp.net` : null);

    if (!rawTarget)
      return message.send(
        "❌ _Tag the person, reply to their message or give a number_\nExample: *.delall @user*"
      );

    const targetIds = expandTarget(rawTarget, roles.parts, roles.variants);
    if ([...targetIds].some((i) => roles.botIds.includes(i)))
      return message.send("❌ _I can't delete my own messages with this command_");

    // ── collect logged messages ────────────────────────────────────────────
    const senders = store.get(message.from) || new Map();
    const byId = new Map();
    for (const tid of targetIds) {
      for (const e of senders.get(tid) || []) byId.set(e.id, e);
    }
    // always include the message that was replied to
    if (message.quoted?.id && !byId.has(message.quoted.id)) {
      byId.set(message.quoted.id, {
        id: message.quoted.id,
        p: message.quoted.participant || rawTarget,
        t: Date.now(),
      });
    }

    const now = Date.now();
    const entries = [...byId.values()]
      .filter((e) => now - e.t <= MAX_AGE_MS)
      .sort((a, b) => b.t - a.t);

    if (!entries.length)
      return message.send(
        "ℹ️ _No messages from that member are in my log._\n_I can only delete messages I saw while online._"
      );

    await message.react("⏳").catch(() => {});

    let ok = 0;
    for (const e of entries) {
      try {
        await message.conn.sendMessage(message.from, {
          delete: {
            remoteJid: message.from,
            fromMe: false,
            id: e.id,
            participant: e.p,
          },
        });
        ok++;
      } catch {}
      await sleep(DELETE_DELAY_MS);
    }

    // forget what we just deleted
    for (const tid of targetIds) senders.delete(tid);
    scheduleSave();

    await message.react("✅").catch(() => {});
    return message.send(
      `🗑️ *Delete All*\n> Target: @${userPart(rawTarget)}\n> Deleted: ${ok}/${entries.length} messages`,
      { mentions: [rawTarget] }
    );
  } catch (err) {
    console.error("[delall] error:", err?.message || err);
    await message.send(`❌ _Failed: ${err?.message || err}_`).catch(() => {});
  }
});
