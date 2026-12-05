// lib/gstatusStore.js — remembers the group statuses THIS bot posted so they can be deleted later
//
// WhatsApp has no "list group statuses" call, so every time the bot posts one
// (.gstatus / .allgroupstatus) its message id is saved here. The delete commands
// (.delgs, .gstatus delete, .delallgs, .allgroupstatus delete) use this log.
//
// Layout:  botNum → groupJid → [{ id, t }]   (oldest → newest)
// Saved to tmp/gstatus-store.json so it survives restarts.

import fs from "fs";
import path from "path";

const STORE_FILE = path.join(process.cwd(), "tmp", "gstatus-store.json");
const MAX_PER_GROUP = 30;
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // WhatsApp only allows delete-for-everyone for a limited time

const userPart = (jid) => String(jid || "").split("@")[0].split(":")[0];
export const botNumOf = (conn) =>
  userPart(conn?.user?.id || conn?.user?.jid || "").replace(/\D/g, "") || "bot";

// botNum → Map(groupJid → [{id, t}])
const store = new Map();

try {
  if (fs.existsSync(STORE_FILE)) {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
    for (const [bot, groups] of Object.entries(raw)) {
      store.set(bot, new Map(Object.entries(groups)));
    }
  }
} catch (e) {
  console.warn("[gstatus] could not load store:", e?.message);
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(flush, 3000);
  saveTimer.unref?.();
}
function flush() {
  saveTimer = null;
  try {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
    const out = {};
    for (const [bot, groups] of store) out[bot] = Object.fromEntries(groups);
    fs.writeFileSync(STORE_FILE, JSON.stringify(out));
  } catch (e) {
    console.warn("[gstatus] save failed:", e?.message);
  }
}

/** Remember a status the bot just posted. */
export function recordStatus(conn, groupJid, id) {
  if (!groupJid || !id) return;
  const bot = botNumOf(conn);
  let groups = store.get(bot);
  if (!groups) store.set(bot, (groups = new Map()));
  const list = groups.get(groupJid) || [];
  list.push({ id, t: Date.now() });
  if (list.length > MAX_PER_GROUP) list.splice(0, list.length - MAX_PER_GROUP);
  groups.set(groupJid, list);
  scheduleSave();
}

/** Entries still deletable for one group (newest last). */
export function listStatuses(conn, groupJid) {
  const now = Date.now();
  return (store.get(botNumOf(conn))?.get(groupJid) || []).filter(
    (e) => now - e.t <= MAX_AGE_MS
  );
}

/** Every group that has deletable statuses → Map(groupJid → entries). */
export function listAllStatuses(conn) {
  const out = new Map();
  for (const g of store.get(botNumOf(conn))?.keys() || []) {
    const l = listStatuses(conn, g);
    if (l.length) out.set(g, l);
  }
  return out;
}

export function forgetStatus(conn, groupJid, id) {
  const groups = store.get(botNumOf(conn));
  const list = groups?.get(groupJid);
  if (!list) return;
  const left = list.filter((e) => e.id !== id);
  if (left.length) groups.set(groupJid, left);
  else groups.delete(groupJid);
  scheduleSave();
}

/** Delete one status the bot posted (fromMe → no admin rights needed). */
export async function deleteOwnStatus(conn, groupJid, id) {
  await conn.sendMessage(groupJid, {
    delete: { remoteJid: groupJid, fromMe: true, id },
  });
  forgetStatus(conn, groupJid, id);
}

// ── permission helper (phone-number AND LID aware) ───────────────────────────
export async function groupRoles(message) {
  try {
    await message.loadGroupInfo?.();
  } catch {}
  const md = message.groupMetadata || {};
  const parts = Array.isArray(md.participants) ? md.participants : [];
  const adminIds = new Set();
  for (const p of parts) {
    if (p?.isAdmin === true || p?.admin === "admin" || p?.admin === "superadmin") {
      for (const v of [p.id, p.lid, p.jid, p.phoneNumber, p.pn])
        if (v) adminIds.add(userPart(v));
    }
  }
  for (const v of [md.owner, md.ownerPn]) if (v) adminIds.add(userPart(v));

  const senderIds = [message.sender, message.key?.participant, message.key?.participantAlt]
    .filter(Boolean)
    .map(userPart);
  const u = message.conn?.user || {};
  const botIds = [u.id, u.lid, u.jid].filter(Boolean).map(userPart);

  return {
    senderIsAdmin: senderIds.some((i) => adminIds.has(i)) || !!message.isAdmin,
    botIsAdmin: botIds.some((i) => adminIds.has(i)) || !!message.isBotAdmin,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Delete group status(es) in the CURRENT group. Used by .delgs and .gstatus delete.
 *   • reply to a status/message → delete that one (bot needs admin unless it's the bot's own)
 *   • no reply                  → delete the bot's latest status here
 *   • arg "all"                 → delete every status the bot posted here
 */
export async function deleteGroupStatusCommand(message, arg = "") {
  if (!message.isGroup) return message.send("❌ _This command is only for groups_");

  const roles = await groupRoles(message);
  if (!(message.isFromMe || message.isfromMe) && !roles.senderIsAdmin)
    return message.send("❌ _Only group admins can delete group status_");

  const conn = message.conn;
  const group = message.from;
  const mode = String(arg || "").trim().toLowerCase();

  // 1) reply → delete the replied-to message
  const q = message.quoted;
  if (q?.id && mode !== "all") {
    const own =
      q.fromMe || listStatuses(conn, group).some((e) => e.id === q.id);
    if (!own && !roles.botIsAdmin)
      return message.send("❌ _Bot must be admin to delete someone else's status_");
    await message.react("⏳").catch(() => {});
    await conn.sendMessage(group, {
      delete: {
        remoteJid: group,
        fromMe: !!own,
        id: q.id,
        ...(own ? {} : { participant: q.participant || q.key?.participant }),
      },
    });
    forgetStatus(conn, group, q.id);
    await message.react("✅").catch(() => {});
    return message.send("🗑️ *Group status deleted*");
  }

  // 2) no reply → bot's own statuses in this group
  const list = listStatuses(conn, group);
  if (!list.length)
    return message.send(
      "ℹ️ _No group status posted by me is in my log for this group._\n" +
        "_Reply to a status with *.delgs* to delete a specific one (bot must be admin)._"
    );

  const targets = mode === "all" ? [...list].reverse() : [list[list.length - 1]];
  await message.react("⏳").catch(() => {});
  let ok = 0;
  for (const e of targets) {
    try {
      await deleteOwnStatus(conn, group, e.id);
      ok++;
    } catch (err) {
      console.warn("[gstatus] delete failed:", err?.message || err);
    }
    if (targets.length > 1) await sleep(400);
  }
  await message.react(ok ? "✅" : "❌").catch(() => {});
  return message.send(
    ok
      ? `🗑️ *Group status deleted* (${ok}/${targets.length})`
      : "❌ _Could not delete (too old, or already removed)_"
  );
}

/**
 * Delete the statuses the bot posted in ALL groups (owner only — caller checks).
 * Default: only the latest status per group. `everything` = every logged status.
 * Runs in the background and reports progress, groups spaced ~1s apart.
 */
const running = new Set();
export async function deleteAllGroupStatuses(message, everything = false) {
  const conn = message.conn;
  const bot = botNumOf(conn);
  if (running.has(bot)) return message.send("⚠️ _A status delete is already running_");

  const all = listAllStatuses(conn);
  if (!all.size)
    return message.send("ℹ️ _No group status posted by me is in my log (or all are older than 3 days)._");

  const total = [...all.values()].reduce((n, l) => n + (everything ? l.length : 1), 0);
  await message.send(`🗑️ Deleting *${total}* group status in *${all.size}* groups...`);

  running.add(bot);
  (async () => {
    let ok = 0;
    let fail = 0;
    try {
      for (const [group, list] of all) {
        const targets = everything ? [...list].reverse() : [list[list.length - 1]];
        for (const e of targets) {
          try {
            await deleteOwnStatus(conn, group, e.id);
            ok++;
          } catch (err) {
            fail++;
            console.warn("[gstatus] delete failed", group, err?.message || err);
          }
          await sleep(700 + Math.floor(Math.random() * 600));
        }
      }
    } finally {
      running.delete(bot);
      await message
        .send(`✅ *Group status delete finished*\n> Deleted: ${ok}\n> Failed: ${fail}`)
        .catch(() => {});
    }
  })();
}
