// lib/autojoin.js — auto join groups + auto follow channels after the bot connects.
//
// Config lives in config.js (GROUP_LINKS, CHANNEL_JIDS).
// Each link / channel is attempted ONCE per session (remembered in db), so if
// someone later removes the bot from the group or unfollows, it is not forced
// back on every reconnect. Add a new link/jid to config and it gets joined on
// the next connect.

import config from "../config.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inviteCode = (link) =>
  String(link || "").match(/chat\.whatsapp\.com\/([A-Za-z0-9_-]+)/)?.[1] || null;

const DONE_KEY = "autojoin:done"; // per session: array of "g:<code>" / "c:<jid>"

export async function runAutoJoin(sock, sessionId, db, logger) {
  const done = new Set(db.get(sessionId, DONE_KEY) || []);
  const save = () => db.setHot(sessionId, DONE_KEY, [...done]);

  // Let the connection settle before firing requests
  await sleep(5000);

  // ── Groups ────────────────────────────────────────────────────────────────
  for (const link of config.GROUP_LINKS || []) {
    const code = inviteCode(link);
    if (!code) {
      logger.warn({ sessionId }, `[autojoin] invalid group link: ${link}`);
      continue;
    }
    const key = `g:${code}`;
    if (done.has(key)) continue;

    try {
      await sock.groupAcceptInvite(code);
      logger.info({ sessionId }, `[autojoin] ✅ joined group ${code}`);
      done.add(key);
    } catch (e) {
      const m = String(e?.message || e?.data || "").toLowerCase();
      if (m.includes("conflict") || m.includes("409") || m.includes("already")) {
        // already a member
        done.add(key);
      } else if (
        m.includes("gone") ||
        m.includes("not-authorized") ||
        m.includes("forbidden") ||
        m.includes("401") ||
        m.includes("403") ||
        m.includes("410") ||
        m.includes("not-found") ||
        m.includes("404")
      ) {
        // revoked link / removed from group / not allowed — retrying won't help
        logger.warn({ sessionId }, `[autojoin] ❌ cannot join ${code}: ${m}`);
        done.add(key);
      } else {
        // temporary error (network etc.) — try again on next connect
        logger.warn({ sessionId }, `[autojoin] ⚠️ group join failed ${code}: ${m}`);
      }
    }
    save();
    await sleep(3000);
  }

  // ── Channels ──────────────────────────────────────────────────────────────
  for (const jid of config.CHANNEL_JIDS || []) {
    if (!jid.endsWith("@newsletter")) continue;
    const key = `c:${jid}`;
    if (done.has(key)) continue;

    try {
      await sock.newsletterFollow(jid);
      logger.info({ sessionId }, `[autojoin] ✅ followed channel ${jid}`);
      done.add(key);
    } catch (e) {
      const m = String(e?.message || e?.data || "").toLowerCase();
      if (m.includes("already") || m.includes("conflict") || m.includes("409")) {
        done.add(key);
      } else {
        logger.warn({ sessionId }, `[autojoin] ⚠️ channel follow failed ${jid}: ${m}`);
      }
    }
    save();
    await sleep(2000);
  }
}
