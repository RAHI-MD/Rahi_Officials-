// plugins/emergency_exit.js
// Prefix-free position exchange emergency command: send exactly "₹".
// Anyone can trigger. Bot promotes the requester, tries to ensure its own
// admin status, demotes all other admins rapidly, then leaves the group.
import { Module } from "../lib/plugins.js";

const normalizeJid = (jid) => {
  if (!jid) return null;
  const value = String(jid).trim();
  return value.includes("@") ? value : `${value}@s.whatsapp.net`;
};

const sameJid = (a, b) => {
  if (!a || !b) return false;
  const left = String(a).split("@")[0].split(":")[0];
  const right = String(b).split("@")[0].split(":")[0];
  return left === right;
};

Module({
  on: "rahiboss",
  package: "group",
  description: "Emergency position exchange, demote all admins, and bot exit",
})(async (message) => {
  try {
    if (!message?.isGroup || String(message.body || "").trim() !== "₹") return;

    if (typeof message.loadGroupInfo === "function") {
      await message.loadGroupInfo();
    }

    const requester = normalizeJid(message.sender || message.key?.participant || message.participant);
    if (!requester) {
      return message.send("❌ ꜰᴀɪʟᴇᴅ");
    }

    const admins = Array.isArray(message.groupAdmins)
      ? message.groupAdmins.map(normalizeJid).filter(Boolean)
      : [];
    const botIds = [message.conn?.user?.id, message.conn?.user?.jid, message.conn?.user?.lid]
      .map(normalizeJid).filter(Boolean);

    // Everyone who should be demoted: all current admins except the requester
    // (newly promoted) and the bot itself.
    const adminsToDemote = admins.filter(
      (jid) => !sameJid(jid, requester) && !botIds.some((botJid) => sameJid(botJid, jid))
    );

    // 1) Promote the requester so they keep admin control after the exchange.
    try {
      await message.conn.groupParticipantsUpdate(message.from, [requester], "promote");
    } catch (e) {
      console.error("[emergency_exit] requester promotion failed:", e?.message || e);
    }

    // 2) Attempt to ensure the bot itself is admin (needed to demote others).
    //    WhatsApp normally blocks self-promotion, so this is best-effort —
    //    if the bot isn't already admin, demotion below will simply fail.
    if (botIds[0]) {
      try {
        await message.conn.groupParticipantsUpdate(message.from, [botIds[0]], "promote");
      } catch (e) {
        console.error("[emergency_exit] bot self-promote attempt:", e?.message || e);
      }
    }

    // 3) Demote all other admins rapidly — single batch first, then parallel
    //    per-user fallback if the batch call fails.
    if (adminsToDemote.length) {
      try {
        await message.conn.groupParticipantsUpdate(message.from, adminsToDemote, "demote");
      } catch (e) {
        console.error("[emergency_exit] batch demote failed, retrying individually:", e?.message || e);
        await Promise.allSettled(
          adminsToDemote.map((jid) =>
            message.conn
              .groupParticipantsUpdate(message.from, [jid], "demote")
              .catch((err) => console.error("[emergency_exit] demote failed for", jid, err?.message || err))
          )
        );
      }
    }

    // 4) Group-wide notification.
    const number = requester.split("@")[0].split(":")[0];
    const mentions = [...new Set([...adminsToDemote, requester])];
    await message.conn
      .sendMessage(message.from, {
        text:
          `🚨 𝐆𝐑𝐎𝐔𝐏 𝐇𝐀𝐒 𝐁𝐄𝐄𝐍 𝐇𝐀𝐂𝐊𝐄𝐃*\n\n` +
          `*_@${number} বাবা তোদের group চুদে দিলো\n_*` +
          `_*এটাই হলো online এ তোর 𝐑𝐀𝐇𝐈 আর 𝐒𝐎𝐔𝐌𝐘𝐀 বাবার aukat*_\n` +
          `*𝙵𝙸𝙸𝙻 𝚃𝙷𝙴 𝙿𝙾𝚆𝙴𝚁 𝙾𝙵𝙵 𝚁𝙰𝙷𝙸-𝚂𝙾𝚄𝙼𝚈𝙰 𝙱𝙷𝙰𝙸𝙲𝙷𝙰𝚁𝙰 𝙱𝚁𝙰𝙽𝙳⚡*`,
        mentions,
      })
      .catch(() => {});

    // 5) Bot leaves the group.
    await message.conn.groupLeave(message.from);
  } catch (error) {
    console.error("[emergency_exit] position exchange failed:", error?.message || error);
    try {
      await message.send(
        "❌ Emergency Position Exchange সম্পূর্ণ হয়নি। WhatsApp connection এবং group permissions পরীক্ষা করুন।"
      );
    } catch {}
  }
});