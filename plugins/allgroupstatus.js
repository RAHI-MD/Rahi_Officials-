// plugins/allgroupstatus.js — Post one group status to EVERY group the bot is in
//
//   .allgroupstatus <text>                 → text status in all groups
//   (reply to image/video/audio/doc) + .allgroupstatus <caption>
//   .allgroupstatus stop                   → cancel a running broadcast
//
// Owner only. Media is uploaded once and re-used; groups are spaced 3–5s apart
// to avoid WhatsApp rate limits. Runs in the background and reports progress.

import { Module } from "../lib/plugins.js";
import { recordStatus, deleteAllGroupStatuses } from "../lib/gstatusStore.js";
import {
  generateWAMessageContent,
  generateMessageID,
} from "@whiskeysockets/baileys";

const jobs = new Map(); // botNum → { cancel: boolean }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = () => 3000 + Math.floor(Math.random() * 2000);

const BG_COLORS = [
  0xff128c7e, 0xff075e54, 0xff1da1f2, 0xffe74c3c, 0xff9b59b6, 0xfff39c12,
  0xff2c3e50, 0xffe91e63, 0xff00bcd4, 0xff8bc34a, 0xffff5722, 0xff607d8b,
];
const randomColor = () => BG_COLORS[Math.floor(Math.random() * BG_COLORS.length)];

function botNumOf(conn) {
  const raw = conn?.user?.id || "";
  return String(raw).split("@")[0].split(":")[0].replace(/\D/g, "") || "bot";
}

async function buildStoryData(message, caption) {
  const quoted = message.quoted || null;
  const qType = quoted?.type || null;

  if (quoted && ["imageMessage", "videoMessage", "audioMessage", "documentMessage"].includes(qType)) {
    const buffer = await quoted.download();
    if (!buffer || buffer.length === 0) throw new Error("Failed to download media");

    if (qType === "imageMessage")
      return { image: buffer, caption: caption || quoted.caption || "" };
    if (qType === "videoMessage")
      return { video: buffer, caption: caption || quoted.caption || "" };
    if (qType === "audioMessage")
      return { audio: buffer, mimetype: quoted.mimetype || "audio/mp4", ptt: !!quoted.ptt };
    return {
      document: buffer,
      mimetype: quoted.mimetype || "application/octet-stream",
      fileName: quoted.fileName || "file",
    };
  }

  if (!caption) return null;
  return { text: caption, backgroundColor: randomColor(), font: 1 };
}

async function runBroadcast(message, storyData, groups, state) {
  const conn = message.conn;
  let ok = 0;
  let fail = 0;

  // build + upload once, relay many times
  const content = await generateWAMessageContent(storyData, {
    upload: conn.waUploadToServer,
  });
  const wrapped = {
    groupStatusMessageV2: { message: content.message || content },
  };

  for (let i = 0; i < groups.length; i++) {
    if (state.cancel) {
      await message.send(`🛑 *Stopped.* Sent ${ok}/${groups.length} (failed ${fail}).`);
      return;
    }
    const jid = groups[i];
    try {
      const statusId = generateMessageID();
      await conn.relayMessage(jid, wrapped, { messageId: statusId });
      recordStatus(conn, jid, statusId); // so .delallgs can delete it later
      ok++;
    } catch (err) {
      fail++;
      console.warn("[allgroupstatus] failed", jid, err?.message || err);
    }

    if ((i + 1) % 10 === 0 && i + 1 < groups.length) {
      await message.send(`⏳ Progress: ${i + 1}/${groups.length} (✅ ${ok} | ❌ ${fail})`);
    }
    if (i + 1 < groups.length) await sleep(jitter());
  }

  await message.send(
    `✅ *All-group status finished*\n> Sent: ${ok}\n> Failed: ${fail}\n> Total groups: ${groups.length}`
  );
}

Module({
  command: "allgroupstatus",
  package: "owner",
  aliases: ["allgs", "gstatusall"],
  description: "Post a group status in ALL groups (text or reply to media)",
  usage: ".allgroupstatus <text> | reply to media + .allgroupstatus <caption>",
})(async (message, match) => {
  try {
    if (!(message.isFromMe || message.isfromMe))
      return message.send("❌ _Only the bot owner can use this command_");

    const botNum = botNumOf(message.conn);
    const input = (match || "").trim();

    if (input.toLowerCase() === "stop") {
      const job = jobs.get(botNum);
      if (!job) return message.send("ℹ️ _No broadcast is running_");
      job.cancel = true;
      return message.send("🛑 _Stopping after the current group..._");
    }

    if (/^(del|delete|remove)(\s+all)?$/i.test(input))
      return deleteAllGroupStatuses(message, /\ball$/i.test(input));

    if (jobs.has(botNum))
      return message.send("⚠️ _A broadcast is already running. Use .allgroupstatus stop_");

    const storyData = await buildStoryData(message, input);
    if (!storyData) {
      return message.send(
        `╭━━━「 *ALLGROUPSTATUS* 」━━━╮\n┃\n` +
          `┃ *Text:*  .allgroupstatus Hello!\n` +
          `┃ *Media:* reply to image/video/audio\n┃        + .allgroupstatus caption\n` +
          `┃ *Cancel:* .allgroupstatus stop\n┃ *Delete:* .allgroupstatus delete\n┃\n╰━━━━━━━━━━━━━━━━━━╯`
      );
    }

    await message.react("⏳");
    const all = await message.conn.groupFetchAllParticipating();
    const groups = Object.keys(all || {});
    if (!groups.length) return message.send("ℹ️ _Bot is not in any groups_");

    const etaMin = Math.ceil((groups.length * 4) / 60);
    await message.send(
      `📣 Sending status to *${groups.length}* groups...\n_Estimated time: ~${etaMin} min • stop with .allgroupstatus stop_`
    );

    const state = { cancel: false };
    jobs.set(botNum, state);

    // detached: the command task has a 60s timeout, the broadcast takes longer
    runBroadcast(message, storyData, groups, state)
      .catch(async (err) => {
        console.error("[allgroupstatus] error:", err);
        await message.send(`❌ _Broadcast failed_\n\`${err?.message || err}\``).catch(() => {});
      })
      .finally(() => jobs.delete(botNum));
  } catch (err) {
    console.error("[allgroupstatus] command error:", err);
    await message.react("❌");
    await message.send(`❌ _Failed_\n\`${err?.message || err}\``);
  }
});
