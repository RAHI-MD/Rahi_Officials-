// plugins/pair.js — pair a new WhatsApp number from WhatsApp itself (group or inbox)
//
//   .pair 8801XXXXXXXXX     → bot replies with an 8-character pairing code
//
// WhatsApp → Settings → Linked devices → Link a device → "Link with phone number
// instead" → enter the code.
//
// Who can use it:
//   • default → everyone (60 s cooldown per sender; owner has no cooldown)
//   • PAIR_PUBLIC=false (env) → owner only (bot's own account, OWNER_NUMBER, SUDO)

import { Module } from "../lib/plugins.js";
import { proto, generateWAMessageFromContent } from "@whiskeysockets/baileys";
import giftedBtns from "gifted-btns";
const { sendButtons } = giftedBtns; // gifted-btns is CommonJS
import { manager, db } from "../lib/client.js";
import config from "../config.js";

const PUBLIC = String(process.env.PAIR_PUBLIC || "true").toLowerCase() === "true";
const COOLDOWN_MS = 60_000;
const lastUse = new Map(); // sender -> timestamp

const digitsOf = (jid) => String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");

const isAllowed = (message) => {
  if (message.isFromMe || message.isfromMe) return true;
  const n = digitsOf(message.sender);
  return !!n && [config.owner, config.sudo].some((o) => digitsOf(o) === n);
};

const fmtCode = (raw) => {
  const s = String(raw || "").replace(/\s+/g, "");
  return s.match(/.{1,4}/g)?.join("-") || s;
};

function waitForSessionOpen(sessionId, timeoutMs = 22_000) {
  return new Promise((resolve, reject) => {
    if (manager.isRunning(sessionId)) return resolve();
    const timer = setTimeout(() => { cleanup(); reject(new Error("Connection timeout")); }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      manager.removeListener("connected", onConn);
      manager.removeListener("session.deleted", onDel);
    }
    function onConn(sid) { if (sid === sessionId) { cleanup(); resolve(); } }
    function onDel(sid) { if (sid === sessionId) { cleanup(); reject(new Error("Session deleted")); } }
    manager.on("connected", onConn);
    manager.on("session.deleted", onDel);
  });
}

// Native-flow "copy" button, relayed with the biz node WhatsApp needs to render it.
async function sendCopyButton(sock, jid, { title, body, footer, label, copy }) {
  const msg = generateWAMessageFromContent(
    jid,
    {
      viewOnceMessage: {
        message: {
          messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
          interactiveMessage: proto.Message.InteractiveMessage.create({
            header: proto.Message.InteractiveMessage.Header.create({ title, hasMediaAttachment: false }),
            body: proto.Message.InteractiveMessage.Body.create({ text: body }),
            footer: proto.Message.InteractiveMessage.Footer.create({ text: footer }),
            nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
              buttons: [
                {
                  name: "cta_copy",
                  buttonParamsJson: JSON.stringify({ display_text: label, copy_code: copy }),
                },
              ],
            }),
          }),
        },
      },
    },
    { userJid: sock.user?.id }
  );
  const additionalNodes = [
    {
      tag: "biz",
      attrs: {},
      content: [
        {
          tag: "interactive",
          attrs: { type: "native_flow", v: "1" },
          content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }],
        },
      ],
    },
  ];
  if (!String(jid).endsWith("@g.us")) additionalNodes.push({ tag: "bot", attrs: { biz_bot: "1" } });
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes });
}

Module({
  command: "pair",
  aliases: ["getpair", "paircode"],
  package: "owner",
  description: "Get a WhatsApp pairing code for a number",
})(async (message, match) => {
  // capture now — the message object is cleaned up after the command finishes
  const chat = message.from;
  const ownerSid = message._sessionId;
  const ownerSock = message.client;
  const liveSock = () => manager.sessions?.get(ownerSid)?.sock || ownerSock;

  if (!PUBLIC && !isAllowed(message))
    return message.send("_❌ Only the owner can use .pair_");

  const digits = String(match || "").replace(/\D/g, "");
  if (!/^[0-9]{6,15}$/.test(digits))
    return message.send(
      [
        `*╭━━〔 🔗 𝐏𝐀𝐈𝐑 𝐁𝐎𝐓 〕━━╮*`,
        `*┃* ◈ \`.pair 8801XXXXXXXXX\``,
        `*┃*    ↳ ᴡɪᴛʜ ᴄᴏᴜɴᴛʀʏ ᴄᴏᴅᴇ, ɴᴏ + ᴏʀ ꜱᴘᴀᴄᴇ`,
        `*╰━━━━━━━━━━━━━━╯*`,
      ].join("\n")
    );

  if (PUBLIC && !isAllowed(message)) {
    const who = digitsOf(message.sender) || "x";
    const wait = (lastUse.get(who) || 0) + COOLDOWN_MS - Date.now();
    if (wait > 0)
      return message.send(`_⏳ Wait ${Math.ceil(wait / 1000)}s before pairing again._`);
    lastUse.set(who, Date.now());
  }

  if (manager.isRunning(digits))
    return message.send(`_✅ +${digits} is already connected to the bot._`);

  await message.react("⏳").catch(() => {});
  try {
    // fresh pairing → let the "BOT CONNECTED" welcome message go out again
    try { db.setHot(digits, "login", false); } catch {}
    const sock = await manager.start(digits);
    if (!sock) throw new Error("Socket creation failed");
    try { await waitForSessionOpen(digits); } catch {} // new sessions never "open" before pairing
    if (typeof sock.requestPairingCode !== "function")
      throw new Error("Pairing not supported by this socket version");

    const code = fmtCode(await sock.requestPairingCode(digits));
    if (!code) throw new Error("No pair code returned");

    await message.react("✅").catch(() => {});

    // 1) Plain text message — ALWAYS delivered, code visible on every WhatsApp version
    const text = [
      `*╭━━━〔 🔗 𝐏𝐀𝐈𝐑 𝐂𝐎𝐃𝐄 〕━━━╮*`,
      `*┃* 📱 ɴᴜᴍʙᴇʀ  ➜  *+${digits}*`,
      `*┃* 🔑 ᴄᴏᴅᴇ  ➜  \`${code}\``,
      `*╰━━━━━━━━━━━━━━━━━━╯*`,
      ``,
      `*╭━━〔 📖 ꜱᴛᴇᴘꜱ 〕━━╮*`,
      `*┃* 1️⃣ ᴡʜᴀᴛꜱᴀᴘᴘ ➜ ʟɪɴᴋᴇᴅ ᴅᴇᴠɪᴄᴇꜱ`,
      `*┃* 2️⃣ ʟɪɴᴋ ᴀ ᴅᴇᴠɪᴄᴇ`,
      `*┃* 3️⃣ "ʟɪɴᴋ ᴡɪᴛʜ ᴘʜᴏɴᴇ ɴᴜᴍʙᴇʀ ɪɴꜱᴛᴇᴀᴅ"`,
      `*┃* 4️⃣ ᴇɴᴛᴇʀ ᴛʜᴇ ᴄᴏᴅᴇ ᴀʙᴏᴠᴇ`,
      `*╰━━━━━━━━━━━━━━╯*`,
      ``,
      `_⏰ Code expires in ~2 minutes._`,
    ].join("\n");
    await message.send(text);

    // 2) Copy button as a separate message (if buttons aren't supported only this one is lost)
    const rawCode = String(code).replace(/-/g, "");
    try {
      await sendCopyButton(ownerSock, chat, {
        title: "📋 Copy Pair Code",
        body: `🔑 *${code}*\n\n_Tap the button to copy the code_`,
        footer: "Powered by 𝐑ᴀʜɪ 𝐁ᴏᴛ",
        label: "📋 Copy Code",
        copy: rawCode,
      });
    } catch (btnErr) {
      console.error("[PAIR] own button send failed, trying gifted-btns:", btnErr?.message || btnErr);
      try {
        await sendButtons(ownerSock, chat, {
          title: "📋 Copy Pair Code",
          text: `🔑 *${code}*\n_Tap the button to copy the code_`,
          footer: "Powered by 𝐑ᴀʜɪ 𝐁ᴏᴛ",
          buttons: [
            {
              name: "cta_copy",
              buttonParamsJson: JSON.stringify({ display_text: "📋 Copy Code", copy_code: rawCode }),
            },
          ],
        });
      } catch (e2) {
        console.error("[PAIR] gifted-btns failed too:", e2?.message || e2);
        await message.send(rawCode); // bare code message: long-press to copy
      }
    }

    // 3) Tell the chat when the number actually gets linked (event + polling, whichever first)
    let notified = false;
    let pollTimer, watchTimer;
    const stopWatching = () => {
      clearTimeout(watchTimer);
      clearInterval(pollTimer);
      manager.removeListener("connected", onConnected);
    };
    const notify = async () => {
      if (notified) return;
      notified = true;
      stopWatching();
      console.log(`[PAIR] ${digits} connected — notifying chat`);
      try {
        await liveSock().sendMessage(chat, {
          text: [
            `*╭━━━〔 ✅ 𝐂𝐎𝐍𝐍𝐄𝐂𝐓𝐄𝐃 〕━━━╮*`,
            `*┃* 📱 ɴᴜᴍʙᴇʀ  ➜  *+${digits}*`,
            `*┃* 🤖 ʀᴀʜɪ ʙᴏᴛ ɪꜱ ɴᴏᴡ ᴀᴄᴛɪᴠᴇ`,
            `*┃* 💡 ᴛʏᴘᴇ *.menu* ᴛᴏ ꜱᴇᴇ ᴄᴏᴍᴍᴀɴᴅꜱ`,
            `*╰━━━━━━━━━━━━━━━━━╯*`,
          ].join("\n"),
        });
      } catch (e) {
        console.error("[PAIR] connected notice failed:", e?.message || e);
      }
    };
    function onConnected(sid) {
      if (String(sid) === digits) notify();
    }
    manager.on("connected", onConnected);
    pollTimer = setInterval(() => { if (manager.isRunning(digits)) notify(); }, 3000);
    watchTimer = setTimeout(async () => {
      const wasWatching = !notified;
      stopWatching();
      if (wasWatching) {
        console.log(`[PAIR] ${digits} not linked within 5 min`);
        await liveSock()
          .sendMessage(chat, { text: `_⏰ +${digits} was not linked within 5 minutes. Send .pair ${digits} to get a new code._` })
          .catch(() => {});
      }
    }, 5 * 60 * 1000);
    console.log(`[PAIR] waiting for ${digits} to link (5 min)`);
  } catch (e) {
    console.error("[PAIR] failed:", e?.stack || e);
    await message.react("❌").catch(() => {});
    await message.send(`_❌ Pairing failed: ${e?.message || e}_\n_Try again: .pair ${digits}_`);
  }
});
