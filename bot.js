import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

export default async function initializeTelegramBot(manager) {
  // ── CONFIG ──────────────────────────────────────────────────────────────────
  const ALLOWED_GROUP_ID = Number(process.env.TG_GROUP_ID) || -1004492213944;
  const GROUP_INVITE_LINK = process.env.TG_GROUP_LINK || "https://t.me/rahiofficial1";
  const WA_CHANNEL_LINK = process.env.WA_CHANNEL_LINK || "https://whatsapp.com/channel/0029Vb9QiA32975HD6Oq4y17";
  const PAIR_COOLDOWN_MS = 30_000;

  const BOT_TOKEN = process.env.BOT_TOKEN_TELEGRAM || process.env.BOT_TOKEN || "8948954517:AAEag_n9YxugdZ7It6hYJrLt4GxsbwFdbNA";

  if (!BOT_TOKEN) {
    console.warn("❌ [bot.js] BOT_TOKEN missing — Skipping Telegram bot.");
    return null;
  }

  const RAILWAY_URL = process.env.RAILWAY_STATIC_URL || process.env.WEBHOOK_BASE_URL || "";
  const USE_WEBHOOK = Boolean(RAILWAY_URL);

  const { default: TelegramBot } = await import("node-telegram-bot-api");

  const tbot = new TelegramBot(
    BOT_TOKEN,
    USE_WEBHOOK ? { polling: false } : { polling: { interval: 3000, timeout: 30 } }
  );

  tbot.on("polling_error", (e) => console.error("❗ Polling error:", e?.message || e));
  tbot.on("webhook_error", (e) => console.error("❗ Webhook error:", e?.message || e));

  let botId = null;
  try {
    const me = await tbot.getMe();
    botId = me.id;
    tbot.botId = me.id;
    tbot.botUsername = me.username;
    console.log(`🤖 @${me.username} (${me.id}) — Mode: ${USE_WEBHOOK ? "Webhook" : "Polling"}`);
  } catch (e) {
    console.warn("⚠️ getMe failed:", e?.message);
  }

  try {
    const chk = spawn("yt-dlp", ["--version"]);
    let v = "";
    chk.stdout.on("data", (c) => (v += c.toString()));
    chk.on("error", () => console.warn("⚠️ yt-dlp not installed — /play & /song will fail."));
    chk.on("close", (code) => { if (code === 0) console.log(`🎬 yt-dlp: ${v.trim()}`); });
  } catch {}

  // ── STYLISH FONT ENGINE ─────────────────────────────────────────────────────
  const SC = {
    a:"ᴀ",b:"ʙ",c:"ᴄ",d:"ᴅ",e:"ᴇ",f:"ғ",g:"ɢ",h:"ʜ",i:"ɪ",j:"ᴊ",k:"ᴋ",l:"ʟ",m:"ᴍ",
    n:"ɴ",o:"ᴏ",p:"ᴘ",q:"ǫ",r:"ʀ",s:"s",t:"ᴛ",u:"ᴜ",v:"ᴠ",w:"ᴡ",x:"x",y:"ʏ",z:"ᴢ",
    A:"ᴀ",B:"ʙ",C:"ᴄ",D:"ᴅ",E:"ᴇ",F:"ғ",G:"ɢ",H:"ʜ",I:"ɪ",J:"ᴊ",K:"ᴋ",L:"ʟ",M:"ᴍ",
    N:"ɴ",O:"ᴏ",P:"ᴘ",Q:"ǫ",R:"ʀ",S:"s",T:"ᴛ",U:"ᴜ",V:"ᴠ",W:"ᴡ",X:"x",Y:"ʏ",Z:"ᴢ",
  };
  const sc = (s) => String(s).replace(/[a-zA-Z]/g, (c) => SC[c] || c);
  function stylish(html) {
    const parts = String(html).split(/(<code[\s\S]*?<\/code>|<pre[\s\S]*?<\/pre>)/g);
    return parts.map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(/(<[^>]+>)|([^<]+)/g, (m, tag, text) => {
        if (tag) return tag;
        return text.replace(/[a-zA-Z]/g, (c) => SC[c] || c);
      });
    }).join("");
  }
  // ────────────────────────────────────────────────────────────────────────────

  const pairCooldown = new Map();

  // ── PERSISTENT GROUP CONFIG ─────────────────────────────────────────────────
  const CONFIG_FILE = path.join(process.cwd(), "rahi-group-config.json");
  function loadGroupConfig() {
    try { if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); }
    catch (e) { console.warn("cfg load:", e.message); }
    return {};
  }
  function saveGroupConfig() {
    try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(groupConfig, null, 2)); }
    catch (e) { console.warn("cfg save:", e.message); }
  }
  let groupConfig = loadGroupConfig();
  function getCfg(chatId) {
    const k = String(chatId);
    if (!groupConfig[k]) groupConfig[k] = {
      antilink: false, antispam: false, antisticker: false,
      welcome: false, goodbye: false, welcomeImg: true, goodbyeImg: true,
    };
    return groupConfig[k];
  }
  function setCfg(chatId, patch) {
    const k = String(chatId);
    groupConfig[k] = { ...getCfg(chatId), ...patch };
    saveGroupConfig();
  }

  // ── HELPERS ─────────────────────────────────────────────────────────────────
  const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function isoToFlag(iso) {
    if (!iso || iso.length !== 2) return "🏳️";
    const A = 0x1f1e6;
    return [...iso.toUpperCase()].map((c) => String.fromCodePoint(A + c.charCodeAt(0) - 65)).join("");
  }
  function fmtCode(raw) {
    const s = String(raw || "").replace(/\s+/g, "");
    return s.match(/.{1,4}/g)?.join("-") || s;
  }
  const isPrivate = (msg) => msg?.chat?.type === "private";
  const isAllowedGroup = (msg) => !!msg?.chat && msg.chat.type !== "private";
  const isAnonymousAdmin = (msg) => !!(msg?.sender_chat && msg?.chat && String(msg.sender_chat.id) === String(msg.chat.id));

  async function isAdmin(msg) {
    try {
      if (!msg?.chat || msg.chat.type === "private") return false;
      if (isAnonymousAdmin(msg)) return true;
      if (!msg.from) return false;
      const member = await tbot.getChatMember(msg.chat.id, msg.from.id);
      return member?.status === "creator" || member?.status === "administrator";
    } catch { return false; }
  }

  function safeReply(chatId, text, opts = {}) {
    const { raw, ...rest } = opts;
    const finalText = raw ? text : stylish(text);
    return tbot.sendMessage(chatId, finalText, { parse_mode: "HTML", ...rest }).catch((e) => {
      console.error("[bot.js] sendMessage failed:", e?.message);
    });
  }
  function safeEdit(chatId, msgId, text, opts = {}) {
    const { raw, ...rest } = opts;
    const finalText = raw ? text : stylish(text);
    return tbot.editMessageText(finalText, { chat_id: chatId, message_id: msgId, parse_mode: "HTML", ...rest }).catch(() => {});
  }

  function waitForSessionOpen(sessionId, timeoutMs = 25_000) {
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

  // ── COUNTRY MAP ─────────────────────────────────────────────────────────────
  const CALLING_CODE_MAP = {
    1:{iso:"US",name:"United States"},7:{iso:"RU",name:"Russia"},20:{iso:"EG",name:"Egypt"},
    27:{iso:"ZA",name:"South Africa"},30:{iso:"GR",name:"Greece"},31:{iso:"NL",name:"Netherlands"},
    32:{iso:"BE",name:"Belgium"},33:{iso:"FR",name:"France"},34:{iso:"ES",name:"Spain"},
    36:{iso:"HU",name:"Hungary"},39:{iso:"IT",name:"Italy"},40:{iso:"RO",name:"Romania"},
    41:{iso:"CH",name:"Switzerland"},43:{iso:"AT",name:"Austria"},44:{iso:"GB",name:"United Kingdom"},
    45:{iso:"DK",name:"Denmark"},46:{iso:"SE",name:"Sweden"},47:{iso:"NO",name:"Norway"},
    48:{iso:"PL",name:"Poland"},49:{iso:"DE",name:"Germany"},51:{iso:"PE",name:"Peru"},
    52:{iso:"MX",name:"Mexico"},53:{iso:"CU",name:"Cuba"},54:{iso:"AR",name:"Argentina"},
    55:{iso:"BR",name:"Brazil"},56:{iso:"CL",name:"Chile"},57:{iso:"CO",name:"Colombia"},
    58:{iso:"VE",name:"Venezuela"},60:{iso:"MY",name:"Malaysia"},61:{iso:"AU",name:"Australia"},
    62:{iso:"ID",name:"Indonesia"},63:{iso:"PH",name:"Philippines"},64:{iso:"NZ",name:"New Zealand"},
    65:{iso:"SG",name:"Singapore"},66:{iso:"TH",name:"Thailand"},81:{iso:"JP",name:"Japan"},
    82:{iso:"KR",name:"South Korea"},84:{iso:"VN",name:"Vietnam"},86:{iso:"CN",name:"China"},
    90:{iso:"TR",name:"Turkey"},91:{iso:"IN",name:"India"},92:{iso:"PK",name:"Pakistan"},
    93:{iso:"AF",name:"Afghanistan"},94:{iso:"LK",name:"Sri Lanka"},95:{iso:"MM",name:"Myanmar"},
    98:{iso:"IR",name:"Iran"},212:{iso:"MA",name:"Morocco"},213:{iso:"DZ",name:"Algeria"},
    216:{iso:"TN",name:"Tunisia"},218:{iso:"LY",name:"Libya"},234:{iso:"NG",name:"Nigeria"},
    254:{iso:"KE",name:"Kenya"},255:{iso:"TZ",name:"Tanzania"},256:{iso:"UG",name:"Uganda"},
    260:{iso:"ZM",name:"Zambia"},263:{iso:"ZW",name:"Zimbabwe"},351:{iso:"PT",name:"Portugal"},
    353:{iso:"IE",name:"Ireland"},358:{iso:"FI",name:"Finland"},380:{iso:"UA",name:"Ukraine"},
    420:{iso:"CZ",name:"Czech Republic"},421:{iso:"SK",name:"Slovakia"},880:{iso:"BD",name:"Bangladesh"},
    886:{iso:"TW",name:"Taiwan"},960:{iso:"MV",name:"Maldives"},961:{iso:"LB",name:"Lebanon"},
    962:{iso:"JO",name:"Jordan"},963:{iso:"SY",name:"Syria"},964:{iso:"IQ",name:"Iraq"},
    965:{iso:"KW",name:"Kuwait"},966:{iso:"SA",name:"Saudi Arabia"},967:{iso:"YE",name:"Yemen"},
    968:{iso:"OM",name:"Oman"},971:{iso:"AE",name:"UAE"},972:{iso:"IL",name:"Israel"},
    973:{iso:"BH",name:"Bahrain"},974:{iso:"QA",name:"Qatar"},975:{iso:"BT",name:"Bhutan"},
    977:{iso:"NP",name:"Nepal"},992:{iso:"TJ",name:"Tajikistan"},993:{iso:"TM",name:"Turkmenistan"},
    994:{iso:"AZ",name:"Azerbaijan"},995:{iso:"GE",name:"Georgia"},996:{iso:"KG",name:"Kyrgyzstan"},
    998:{iso:"UZ",name:"Uzbekistan"},
  };
  const SORTED_CODES = Object.keys(CALLING_CODE_MAP).map(Number).sort((a, b) => String(b).length - String(a).length || b - a);
  function detectCountry(digits) {
    if (!digits) return null;
    let clean = digits.startsWith("00") ? digits.slice(2) : digits;
    for (const code of SORTED_CODES) {
      if (clean.startsWith(String(code))) {
        const info = CALLING_CODE_MAP[code];
        return { callingCode: code, iso: info.iso, name: info.name };
      }
    }
    return null;
  }

  // ── MESSAGE BUILDERS ────────────────────────────────────────────────────────
  function buildPairSuccessMessage(rawArg, rawCode, countryInfo) {
    const code = fmtCode(rawCode);
    const flag = countryInfo ? isoToFlag(countryInfo.iso) : "🌍";
    const country = countryInfo
      ? `${flag} <b>${esc(countryInfo.name)}</b> (+${countryInfo.callingCode})`
      : `🌍 <i>Country unknown</i>`;
    const text = [
      `🔐 <b>ᴘᴀɪʀ ᴄᴏᴅᴇ ʀᴇᴀᴅʏ</b>`, ``,
      `📱 <b>ɴᴜᴍʙᴇʀ:</b> <code>${esc(rawArg)}</code>`,
      `🌐 <b>ᴄᴏᴜɴᴛʀʏ:</b> ${country}`, ``,
      `┌─────────────┐`,
      `│  🔑 <b><code>${esc(code)}</code></b>`,
      `└─────────────┘`, ``,
      `📌 <b>ʜᴏᴡ ᴛᴏ ʟɪɴᴋ:</b>`,
      `• ᴏᴘᴇɴ ᴡʜᴀᴛsᴀᴘᴘ → sᴇᴛᴛɪɴɢs → ʟɪɴᴋᴇᴅ ᴅᴇᴠɪᴄᴇs`,
      `• ᴄʟɪᴄᴋ ʟɪɴᴋ ᴀ ᴅᴇᴠɪᴄᴇ → ᴇɴᴛᴇʀ ᴄᴏᴅᴇ ᴀʙᴏᴠᴇ`, ``,
      `⏰ <i>ᴄᴏᴅᴇ ᴇxᴘɪʀᴇs ɪɴ ~60 sᴇᴄᴏɴᴅs</i>`,
      ``,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `⚡ <b>ᴘᴏᴡᴇʀᴇᴅ ʙʏ</b> <a href="https://t.me/rahi_106">Rᴀʜɪ ᴋɪɴɢ</a>`,
      `━━━━━━━━━━━━━━━━━━━━━`,
    ].join("\n");
    const reply_markup = {
      inline_keyboard: [
        [{ text: code, copy_text: { text: code } }],
        [{ text: "WA Channel", url: WA_CHANNEL_LINK }],
      ],
    };
    return { text, reply_markup };
  }

  function buildHelpMessage() {
    return [
      `👤 <b>ʀᴀʜɪ ʙᴏᴛ ᴄᴏᴍᴍᴀɴᴅs</b>`,
      `──────────────────────────────`,
      `📌 <code>/start</code> — ᴡᴇʟᴄᴏᴍᴇ ᴍᴇssᴀɢᴇ`,
      `📌 <code>/pair +8801711209381</code> — ɢᴇɴᴇʀᴀᴛᴇ ᴘᴀɪʀ ᴄᴏᴅᴇ`,
      `📌 <code>/play &lt;song&gt;</code> — ᴘʟᴀʏ ᴀᴜᴅɪᴏ ғʀᴏᴍ ʏᴏᴜᴛᴜʙᴇ`,
      `📌 <code>/song &lt;song&gt;</code> — ᴅᴏᴡɴʟᴏᴀᴅ ᴀᴜᴅɪᴏ ғɪʟᴇ`,
      `📌 <code>/ping</code> — ᴄʜᴇᴄᴋ ʙᴏᴛ sᴘᴇᴇᴅ`,
      `📌 <code>/help</code> — sʜᴏᴡ ᴛʜɪs ʟɪsᴛ`,
      ``,
      `🛡️ <b>ɢʀᴏᴜᴘ ᴍᴏᴅᴇʀᴀᴛɪᴏɴ (ᴀᴅᴍɪɴs):</b>`,
      `📌 <code>/antilink on|off</code>`,
      `📌 <code>/antispam on|off</code>`,
      `📌 <code>/antisticker on|off</code>`,
      `📌 <code>/welcome on|off</code>`,
      `📌 <code>/goodbye on|off</code>`,
      ``,
      `💡 <b>ᴇxᴀᴍᴘʟᴇ:</b>`,
      `<code>/pair +8801711209381</code>`,
      ``,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `⚡ <b>ᴘᴏᴡᴇʀᴇᴅ ʙʏ</b> <a href="https://t.me/rahi_106">Rᴀʜɪ ᴋɪɴɢ</a>`,
      `━━━━━━━━━━━━━━━━━━━━━`,
    ].join("\n");
  }

  // ── MODERATION ──────────────────────────────────────────────────────────────
  const LINK_RX = /(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/|wa\.me\/|chat\.whatsapp\.com\/|bit\.ly\/)/i;
  const SPAM_WINDOW = 6000;
  const SPAM_LIMIT = 6;
  const spamTracker = new Map();
  const exemptCache = new Map();

  async function isGroupAdminCached(chatId, userId) {
    const key = `${chatId}:${userId}`;
    const now = Date.now();
    const c = exemptCache.get(key);
    if (c && now - c.ts < 60_000) return c.v;
    let v = false;
    try {
      const m = await tbot.getChatMember(chatId, userId);
      v = m?.status === "creator" || m?.status === "administrator";
    } catch {}
    exemptCache.set(key, { v, ts: now });
    return v;
  }

  async function moderateMessage(msg) {
    if (!msg?.chat || msg.chat.type === "private") return false;
    if (!msg.from || msg.from.is_bot) return false;
    const cfg = getCfg(msg.chat.id);
    if (!cfg.antilink && !cfg.antispam && !cfg.antisticker) return false;
    if (await isGroupAdminCached(msg.chat.id, msg.from.id)) return false;

    let violation = null;
    const text = msg.text || msg.caption || "";
    const isCmd = text.startsWith("/");

    if (cfg.antisticker && msg.sticker) {
      violation = "sᴛɪᴄᴋᴇʀs ᴀʀᴇ ɴᴏᴛ ᴀʟʟᴏᴡᴇᴅ ʜᴇʀᴇ";
    } else if (cfg.antilink && !isCmd && text && LINK_RX.test(text)) {
      violation = "ʟɪɴᴋs ᴀʀᴇ ɴᴏᴛ ᴀʟʟᴏᴡᴇᴅ ʜᴇʀᴇ";
    } else if (cfg.antispam && !isCmd && msg.text) {
      const key = `${msg.chat.id}:${msg.from.id}`;
      const now = Date.now();
      const entry = spamTracker.get(key) || { count: 0, first: now };
      if (now - entry.first > SPAM_WINDOW) { entry.count = 0; entry.first = now; }
      entry.count++;
      spamTracker.set(key, entry);
      if (entry.count >= SPAM_LIMIT) {
        violation = "sᴘᴀᴍ ᴅᴇᴛᴇᴄᴛᴇᴅ — sʟᴏᴡ ᴅᴏᴡɴ";
        spamTracker.delete(key);
      }
    }

    if (violation) {
      try { await tbot.deleteMessage(msg.chat.id, msg.message_id); } catch {}
      const warn = await tbot.sendMessage(msg.chat.id,
        `⚠️ <b>${esc(msg.from.first_name || "ᴜsᴇʀ")}</b>, ${violation}.`,
        { parse_mode: "HTML" }).catch(() => null);
      if (warn?.message_id) {
        setTimeout(() => tbot.deleteMessage(msg.chat.id, warn.message_id).catch(() => {}), 8000);
      }
      return true;
    }
    return false;
  }

  // ── WELCOME / GOODBYE ───────────────────────────────────────────────────────
  async function getUserPhotoUrl(userId) {
    try {
      const photos = await tbot.getUserProfilePhotos(userId, { limit: 1 });
      if (photos.total_count > 0) {
        const sizes = photos.photos[0];
        const fileId = sizes[sizes.length - 1].file_id;
        return await tbot.getFileLink(fileId);
      }
    } catch {}
    return null;
  }

  function getGreeting() {
    const h = new Date().getHours();
    if (h < 5)  return { emoji: "🌌", text: "ʟᴀᴛᴇ ɴɪɢʜᴛ" };
    if (h < 12) return { emoji: "🌤", text: "ɢᴏᴏᴅ ᴍᴏʀɴɪɴɢ" };
    if (h < 17) return { emoji: "☀️", text: "ɢᴏᴏᴅ ᴀғᴛᴇʀɴᴏᴏɴ" };
    if (h < 21) return { emoji: "🌇", text: "ɢᴏᴏᴅ ᴇᴠᴇɴɪɴɢ" };
    return { emoji: "🌙", text: "ɢᴏᴏᴅ ɴɪɢʜᴛ" };
  }
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  async function sendJoinLeave(msg, user, isJoin) {
    const cfg = getCfg(msg.chat.id);
    if (isJoin && !cfg.welcome) return;
    if (!isJoin && !cfg.goodbye) return;
    if (!user || user.is_bot) return;

    const name     = esc(user.first_name || user.username || "ᴜsᴇʀ");
    const mention  = `<a href="tg://user?id=${user.id}">${name}</a>`;
    const chatName = esc(msg.chat.title || "ᴛʜᴇ ɢʀᴏᴜᴘ");
    const greet    = getGreeting();
    const userLink = `tg://user?id=${user.id}`;
    const footer = [
      ``,
      `━━━━━━━━━━━━━━━━━━━━━`,
      `⚡ <b>ᴘᴏᴡᴇʀᴇᴅ ʙʏ</b> <a href="https://t.me/rahi_106">Rᴀʜɪ ᴋɪɴɢ</a>`,
      `━━━━━━━━━━━━━━━━━━━━━`,
    ];

    if (isJoin) {
      let count = null;
      try { count = await tbot.getChatMemberCount(msg.chat.id); } catch {}

      let rank = "🎯 <b>ɴᴇᴡ ᴍᴇᴍʙᴇʀ</b>";
      if (count === 1)        rank = "👑 <b>ғᴏᴜɴᴅᴇʀ ᴍᴇᴍʙᴇʀ</b>";
      else if (count <= 5)    rank = "💎 <b>ᴠɪᴘ ᴇᴀʀʟʏ ʙɪʀᴅ</b>";
      else if (count <= 20)   rank = "🌟 <b>sᴛᴀʀ ᴍᴇᴍʙᴇʀ</b>";
      else if (count <= 100)  rank = "🚀 <b>ʀɪsɪɴɢ sᴛᴀʀ</b>";
      else if (count <= 500)  rank = "🔥 <b>ᴀᴄᴛɪᴠᴇ ᴍᴇᴍʙᴇʀ</b>";

      const sparkles = pick(["✨", "💫", "🌟", "⭐", "🌠"]);
      const welcomeLine = pick([
        "ᴀ ɴᴇᴡ ʟᴇɢᴇɴᴅ ʜᴀs ᴀʀʀɪᴠᴇᴅ!",
        "ᴛʜᴇ ғᴀᴍɪʟʏ ᴊᴜsᴛ ɢᴏᴛ ʙɪɢɢᴇʀ!",
        "ғʀᴇsʜ ᴇɴᴇʀɢʏ ɪɴ ᴛʜᴇ ʀᴏᴏᴍ!",
        "ᴀɴᴏᴛʜᴇʀ sᴛᴀʀ ᴊᴏɪɴs ᴛʜᴇ sᴋʏ!",
        "ᴡᴇʟᴄᴏᴍᴇ ᴛᴏ ᴛʜᴇ sǫᴜᴀᴅ!",
      ]);

      const text = [
        `${sparkles}━━━━━━━━━━━━━━━━━━━━${sparkles}`, ``,
        `      🎊 <b>ᴡ ᴇ ʟ ᴄ ᴏ ᴍ ᴇ</b> 🎊`, ``,
        `${sparkles}━━━━━━━━━━━━━━━━━━━━${sparkles}`, ``,
        `${greet.emoji} <b>${greet.text}</b>, ${mention}`, ``,
        `╭─────────────────────╮`,
        `   🏠 <b>${chatName}</b>`,
        `╰─────────────────────╯`, ``,
        `   ${rank}`,
        count ? `   👥 <b>ᴍᴇᴍʙᴇʀs:</b> <code>${count}</code>` : ``,
        ``,
        `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬`,
        `💬 <i>${welcomeLine}</i>`,
        `📖 <i>ᴘʟᴇᴀsᴇ ʀᴇᴀᴅ ᴛʜᴇ ɢʀᴏᴜᴘ ʀᴜʟᴇs.</i>`,
        `🤝 <i>ʙᴇ ᴋɪɴᴅ ᴀɴᴅ ʀᴇsᴘᴇᴄᴛғᴜʟ ᴛᴏ ᴀʟʟ.</i>`,
        `🎁 <i>ᴇɴᴊᴏʏ ʏᴏᴜʀ sᴛᴀʏ ʜᴇʀᴇ!</i>`,
        `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬`, ``,
        `👋 <a href="${userLink}">sᴀʏ ʜɪ ᴛᴏ ${name}</a> ${sparkles}`,
        ...footer,
      ].filter(Boolean).join("\n");

      let photoUrl = null;
      if (cfg.welcomeImg) photoUrl = await getUserPhotoUrl(user.id);

      try {
        if (photoUrl) await tbot.sendPhoto(msg.chat.id, photoUrl, { caption: text, parse_mode: "HTML" });
        else await tbot.sendMessage(msg.chat.id, text, { parse_mode: "HTML", disable_web_page_preview: true });
      } catch {
        await tbot.sendMessage(msg.chat.id, text, { parse_mode: "HTML", disable_web_page_preview: true }).catch(() => {});
      }
      return;
    }

    const sadEmoji = pick(["💔", "🥺", "😢", "😭", "🌧"]);
    const goodbyeLine = pick([
      "ᴛʜᴇ ᴅᴏᴏʀ ɪs ᴀʟᴡᴀʏs ᴏᴘᴇɴ ғᴏʀ ʏᴏᴜ.",
      "ʏᴏᴜʀ ᴘʀᴇsᴇɴᴄᴇ ᴡɪʟʟ ʙᴇ ᴍɪssᴇᴅ.",
      "sᴀғᴇ ᴛʀᴀᴠᴇʟs, ғʀɪᴇɴᴅ!",
      "ᴡᴇ ʜᴏᴘᴇ ᴛᴏ sᴇᴇ ʏᴏᴜ ᴀɢᴀɪɴ sᴏᴏɴ.",
      "ᴘᴀʀᴛɪɴɢ ɪs sᴜᴄʜ sᴡᴇᴇᴛ sᴏʀʀᴏᴡ.",
    ]);

    const text = [
      `${sadEmoji}━━━━━━━━━━━━━━━━━━━━${sadEmoji}`, ``,
      `    👋 <b>ɢ ᴏ ᴏ ᴅ ʙ ʏ ᴇ</b> 👋`, ``,
      `${sadEmoji}━━━━━━━━━━━━━━━━━━━━${sadEmoji}`, ``,
      `😢 ${mention} <b>ʜᴀs ʟᴇғᴛ ᴛʜᴇ ɢʀᴏᴜᴘ</b>`, ``,
      `╭─────────────────────╮`,
      `   🏠 <b>${chatName}</b>`,
      `╰─────────────────────╯`, ``,
      `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬`,
      `🌙 <i>${goodbyeLine}</i>`,
      `💐 <i>ʏᴏᴜ'ʟʟ ᴀʟᴡᴀʏs ʙᴇ ʀᴇᴍᴇᴍʙᴇʀᴇᴅ ʜᴇʀᴇ.</i>`,
      `🕊 <i>ʙᴇsᴛ ᴡɪsʜᴇs ᴏɴ ʏᴏᴜʀ ɴᴇᴡ ᴊᴏᴜʀɴᴇʏ.</i>`,
      `👋 <i>ғᴀʀᴇᴡᴇʟʟ, ${name}!</i>`,
      `▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬`, ``,
      `${sadEmoji} <a href="${userLink}">${name}</a> ${sadEmoji}`,
      ...footer,
    ].filter(Boolean).join("\n");

    let photoUrl = null;
    if (cfg.goodbyeImg) photoUrl = await getUserPhotoUrl(user.id);

    try {
      if (photoUrl) await tbot.sendPhoto(msg.chat.id, photoUrl, { caption: text, parse_mode: "HTML" });
      else await tbot.sendMessage(msg.chat.id, text, { parse_mode: "HTML", disable_web_page_preview: true });
    } catch {
      await tbot.sendMessage(msg.chat.id, text, { parse_mode: "HTML", disable_web_page_preview: true }).catch(() => {});
    }
  }

  // ── YOUTUBE (PLAY / SONG) ───────────────────────────────────────────────────
  const PLAY_API_BASE = "https://kiraxmd-api.vercel.app/api/play";

  function ytMeta(query) {
    return new Promise((resolve, reject) => {
      const child = spawn("yt-dlp", [
        `ytsearch1:${query}`, "--skip-download",
        "--print", "%(title)s\u0001%(duration_string)s\u0001%(webpage_url)s\u0001%(thumbnail)s\u0001%(uploader)s",
        "--no-warnings", "--no-playlist",
      ]);
      let out = "", err = "";
      const killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 30_000);
      child.stdout.on("data", (c) => (out += c.toString()));
      child.stderr.on("data", (c) => (err += c.toString()));
      child.on("error", () => { clearTimeout(killTimer); reject(new Error("yt-dlp not installed")); });
      child.on("close", (code) => {
        clearTimeout(killTimer);
        if (code !== 0 || !out.trim()) return reject(new Error("No results found"));
        const [title, duration, url, thumbnail, uploader] = out.trim().split("\u0001");
        resolve({ title, duration, url, thumbnail, uploader });
      });
    });
  }

  function ytAudioBuffer(query) {
    return new Promise((resolve, reject) => {
      const child = spawn("yt-dlp", [
        `ytsearch1:${query}`, "-x", "--audio-format", "mp3", "--audio-quality", "5",
        "-o", "-", "--no-warnings", "--no-playlist",
      ]);
      const chunks = [];
      let total = 0, err = "";
      const killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 120_000);
      child.stdout.on("data", (c) => {
        chunks.push(c); total += c.length;
        if (total > 45 * 1024 * 1024) { try { child.kill("SIGKILL"); } catch {} }
      });
      child.stderr.on("data", (c) => (err += c.toString()));
      child.on("error", () => { clearTimeout(killTimer); reject(new Error("yt-dlp not installed")); });
      child.on("close", (code) => {
        clearTimeout(killTimer);
        if (chunks.length && code !== null) resolve(Buffer.concat(chunks));
        else reject(new Error("Download failed"));
      });
    });
  }

  async function playApiFetch(query) {
    const url = `${PLAY_API_BASE}?query=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (RAHI-Bot)" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`API HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.status === false || data.success === false) throw new Error(data?.message || "API error");
    return data;
  }

  async function downloadAudioBuffer(query) {
    const data = await playApiFetch(query);
    const downloadUrl = data.download_url || data.url || data.audio || data.link || data.stream_url;
    if (downloadUrl && /^https?:\/\//i.test(downloadUrl)) {
      const bin = await fetch(downloadUrl, { signal: AbortSignal.timeout(120_000) });
      if (!bin.ok) throw new Error(`Audio download failed: HTTP ${bin.status}`);
      const buf = Buffer.from(await bin.arrayBuffer());
      if (buf.length > 45 * 1024 * 1024) throw new Error("Audio exceeds 45 MB");
      return { buffer: buf, meta: data };
    }
    if (data.base64 || data.audio_base64) {
      const b64 = data.base64 || data.audio_base64;
      const buf = Buffer.from(b64, "base64");
      if (buf.length > 45 * 1024 * 1024) throw new Error("Audio exceeds 45 MB");
      return { buffer: buf, meta: data };
    }
    throw new Error("API did not return a usable audio source");
  }

  async function doPlay(chatId, query, replyId, asDocument = false) {
    const status = await safeReply(chatId,
      `🔎 <b>sᴇᴀʀᴄʜɪɴɢ:</b> <code>${esc(query)}</code>...`,
      { reply_to_message_id: replyId });

    try {
      const result = await downloadAudioBuffer(query);
      const buffer = result.buffer;
      const meta = result.meta;

      const title    = meta.title || meta.name || query;
      const duration = meta.duration || meta.duration_string || "?";
      const uploader = meta.uploader || meta.channel || meta.author || "RAHI";

      if (status?.message_id) {
        await safeEdit(chatId, status.message_id, [
          `🎵 <b>ғᴏᴜɴᴅ!</b>`,
          `📌 <b>ᴛɪᴛʟᴇ:</b> ${esc(title)}`,
          `⏱ <b>ᴅᴜʀᴀᴛɪᴏɴ:</b> ${esc(duration)}`,
          `👤 <b>ᴄʜᴀɴɴᴇʟ:</b> ${esc(uploader)}`, ``,
          `⬇️ <i>ᴅᴏᴡɴʟᴏᴀᴅɪɴɢ ᴀᴜᴅɪᴏ ᴠɪᴀ ᴀᴘɪ...</i>`,
        ].join("\n"));
      }

      const caption = `🎵 <b>${esc(title)}</b>\n⏱ ${esc(duration)}\n👤 ${esc(uploader)}`;
      const fname = `${(title || "song").replace(/[^a-z0-9]/gi, "_").slice(0, 40)}.mp3`;

      if (status?.message_id) await tbot.deleteMessage(chatId, status.message_id).catch(() => {});

      if (asDocument) {
        await tbot.sendDocument(chatId, buffer,
          { caption, parse_mode: "HTML", reply_to_message_id: replyId },
          { filename: fname, contentType: "audio/mpeg" });
      } else {
        await tbot.sendAudio(chatId, buffer,
          { title, performer: uploader, caption, parse_mode: "HTML", reply_to_message_id: replyId },
          { filename: fname, contentType: "audio/mpeg" });
      }
      return;
    } catch (apiErr) {
      console.warn(`[bot.js] API failed: ${apiErr.message} — fallback yt-dlp`);
    }

    try {
      const meta = await ytMeta(query);
      if (status?.message_id) {
        await safeEdit(chatId, status.message_id, [
          `🎵 <b>ғᴏᴜɴᴅ! (ʏᴛ-ᴅʟᴘ ғᴀʟʟʙᴀᴄᴋ)</b>`,
          `📌 <b>ᴛɪᴛʟᴇ:</b> ${esc(meta.title)}`,
          `⏱ <b>ᴅᴜʀᴀᴛɪᴏɴ:</b> ${esc(meta.duration || "?")}`,
          `👤 <b>ᴄʜᴀɴɴᴇʟ:</b> ${esc(meta.uploader || "?")}`, ``,
          `⬇️ <i>ᴅᴏᴡɴʟᴏᴀᴅɪɴɢ ᴀᴜᴅɪᴏ...</i>`,
        ].join("\n"));
      }
      const buf = await ytAudioBuffer(query);
      if (status?.message_id) await tbot.deleteMessage(chatId, status.message_id).catch(() => {});

      const caption = `🎵 <b>${esc(meta.title)}</b>\n⏱ ${esc(meta.duration || "?")}\n👤 ${esc(meta.uploader || "?")}`;
      const fname = `${(meta.title || "song").replace(/[^a-z0-9]/gi, "_").slice(0, 40)}.mp3`;

      if (asDocument) {
        await tbot.sendDocument(chatId, buf,
          { caption, parse_mode: "HTML", reply_to_message_id: replyId },
          { filename: fname, contentType: "audio/mpeg" });
      } else {
        await tbot.sendAudio(chatId, buf,
          { title: meta.title, performer: meta.uploader || "RAHI", caption, parse_mode: "HTML", reply_to_message_id: replyId },
          { filename: fname, contentType: "audio/mpeg" });
      }
    } catch (err) {
      if (status?.message_id) await tbot.deleteMessage(chatId, status.message_id).catch(() => {});
      return safeReply(chatId,
        `❌ <b>ғᴀɪʟᴇᴅ:</b> <i>${esc(err.message || String(err))}</i>`,
        { reply_to_message_id: replyId });
    }
  }

  // ── PAIRING ─────────────────────────────────────────────────────────────────
  async function doPair(chatId, rawArg, replyToId) {
    const digits = rawArg.replace(/\D/g, "");
    const countryInfo = detectCountry(digits);
    const flag = countryInfo ? isoToFlag(countryInfo.iso) : "☁️";
    const countryName = countryInfo?.name || "ᴜɴᴋɴᴏᴡɴ";

    const loadingMsg = await safeReply(chatId, [
      `⏳ <b>ɢᴇɴᴇʀᴀᴛɪɴɢ ᴘᴀɪʀ ᴄᴏᴅᴇ...</b>`, ``,
      `📱 <b>ɴᴜᴍʙᴇʀ:</b> <code>${esc(rawArg)}</code>`,
      countryInfo ? `${flag} ${esc(countryName)} (+${countryInfo.callingCode})` : `🌍 <i>ᴄᴏᴜɴᴛʀʏ ɴᴏᴛ ᴅᴇᴛᴇᴄᴛᴇᴅ — ᴛʀʏɪɴɢ ᴀɴʏᴡᴀʏ</i>`,
      ``, `🔄 <i>ᴘʟᴇᴀsᴇ ᴡᴀɪᴛ ᴀ ᴍᴏᴍᴇɴᴛ...</i>`,
    ].join("\n"), { reply_to_message_id: replyToId });

    let rawCode = null;
    try {
      const sock = await manager.start(digits);
      if (!sock) throw new Error("Socket creation failed");
      try { await waitForSessionOpen(digits, 22_000); } catch (e) { console.warn(`waitForSessionOpen: ${e.message}`); }
      if (typeof sock.requestPairingCode !== "function") throw new Error("Pairing not supported");
      rawCode = await sock.requestPairingCode(digits);
    } catch (err) {
      if (loadingMsg?.message_id) await tbot.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});
      return safeReply(chatId, [
        `❌ <b>ᴘᴀɪʀɪɴɢ ғᴀɪʟᴇᴅ</b>`, ``,
        `📱 <b>ɴᴜᴍʙᴇʀ:</b> <code>${esc(rawArg)}</code>`,
        `💬 <b>ʀᴇᴀsᴏɴ:</b> <i>${esc(String(err?.message || err))}</i>`, ``,
        `🔁 <i>ᴛʀʏ ᴀɢᴀɪɴ ᴡɪᴛʜ /pair +${esc(digits)}</i>`,
      ].join("\n"), { reply_to_message_id: replyToId });
    }

    if (loadingMsg?.message_id) await tbot.deleteMessage(chatId, loadingMsg.message_id).catch(() => {});
    if (!rawCode) return safeReply(chatId, `❌ <b>ɴᴏ ᴘᴀɪʀ ᴄᴏᴅᴇ ʀᴇᴛᴜʀɴᴇᴅ.</b>`, { reply_to_message_id: replyToId });

    const { text, reply_markup } = buildPairSuccessMessage(rawArg, rawCode, countryInfo);
    const pairMsg = await safeReply(chatId, text, { reply_to_message_id: replyToId, reply_markup, disable_web_page_preview: true });

    if (pairMsg?.message_id) {
      const WATCH_TIMEOUT_MS = 5 * 60 * 1000;
      const msgId = pairMsg.message_id;
      const displayNum = `+${digits}`;
      const connectedText = [
        `❤️‍🩹 <b>ʀᴀʜɪ ʙᴏᴛ ᴄᴏɴɴᴇᴄᴛᴇᴅ!</b>`, ``,
        `✅ <b>sᴜᴄᴄᴇssғᴜʟʟʏ ʟɪɴᴋᴇᴅ!</b>`, ``,
        `📱 <b>ɴᴜᴍʙᴇʀ:</b> <code>${esc(displayNum)}</code>`,
        countryInfo ? `${flag} <b>${esc(countryInfo.name)}</b> (+${countryInfo.callingCode})` : `🌍 <i>ᴄᴏᴜɴᴛʀʏ ᴜɴᴋɴᴏᴡɴ</i>`,
        ``,
        `━━━━━━━━━━━━━━━━━━━━━`,
        `⚡ <b>ᴘᴏᴡᴇʀᴇᴅ ʙʏ</b> <a href="https://t.me/rahi_106">Rᴀʜɪ ᴋɪɴɢ</a>`,
        `━━━━━━━━━━━━━━━━━━━━━`,
      ].join("\n");
      const failedText = [
        `😴 <b>ᴘᴀɪʀɪɴɢ ᴜɴsᴜᴄᴄᴇssғᴜʟ</b>`, ``,
        `⏰ <b>ᴛɪᴍᴇᴅ ᴏᴜᴛ — ᴄᴏᴅᴇ ᴡᴀs ɴᴏᴛ ᴜsᴇᴅ.</b>`, ``,
        `📱 <b>ɴᴜᴍʙᴇʀ:</b> <code>${esc(displayNum)}</code>`, ``,
        `🔁 <b>ᴘʟᴇᴀsᴇ ᴛʀʏ ᴀɢᴀɪɴ:</b>`, `<code>/pair ${esc(displayNum)}</code>`,
      ].join("\n");
      const connectedKeyboard = { inline_keyboard: [[{ text: "WA Channel", url: WA_CHANNEL_LINK }]] };

      (async () => {
        try {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => { cleanup(); reject(new Error("timeout")); }, WATCH_TIMEOUT_MS);
            function cleanup() {
              clearTimeout(timer);
              manager.removeListener("connected", onConn);
              manager.removeListener("session.deleted", onDel);
            }
            function onConn(sid) { if (sid === digits) { cleanup(); resolve("connected"); } }
            function onDel(sid) { if (sid === digits) { cleanup(); reject(new Error("deleted")); } }
            manager.on("connected", onConn);
            manager.on("session.deleted", onDel);
          });
          await safeEdit(chatId, msgId, connectedText, { reply_markup: connectedKeyboard, disable_web_page_preview: true });
        } catch {
          await safeEdit(chatId, msgId, failedText, { reply_markup: connectedKeyboard, disable_web_page_preview: true });
        }
      })();
    }
    return pairMsg;
  }

  // ── JOIN / LEAVE EVENTS ─────────────────────────────────────────────────────
  tbot.on("new_chat_members", async (msg) => {
    try {
      if (!msg?.new_chat_members) return;
      const addedBot = botId && msg.new_chat_members.some((m) => m.id === botId);
      if (addedBot) {
        await safeReply(msg.chat.id, `🎉 <b>ʀᴀʜɪ ʙᴏᴛ ɪs ʀᴇᴀᴅʏ!</b>\n\nᴜsᴇ /help ᴛᴏ sᴇᴇ ᴄᴏᴍᴍᴀɴᴅs.`);
      }
      for (const user of msg.new_chat_members) {
        if (user.id === botId || user.is_bot) continue;
        await sendJoinLeave(msg, user, true);
      }
    } catch (e) { console.error("[bot.js] new_chat_members error:", e); }
  });

  tbot.on("left_chat_member", async (msg) => {
    try {
      const user = msg.left_chat_member;
      if (!user || user.is_bot) return;
      await sendJoinLeave(msg, user, false);
    } catch (e) { console.error("[bot.js] left_chat_member error:", e); }
  });

  async function redirectToGroup(chatId, replyToId) {
    return tbot.sendMessage(chatId, stylish([
      `🌸 <b>ɢʀᴏᴜᴘ ᴏɴʟʏ ғᴇᴀᴛᴜʀᴇ</b>`, ``,
      `👉 <b>ᴛʜɪs ᴄᴏᴍᴍᴀɴᴅ ᴡᴏʀᴋs ᴏɴʟʏ ɪɴ ɢʀᴏᴜᴘs.</b>`,
      `ᴄʟɪᴄᴋ ʙᴇʟᴏᴡ ᴛᴏ ᴊᴏɪɴ ᴀɴᴅ ᴜsᴇ <code>/pair</code> ᴛʜᴇʀᴇ.`,
    ].join("\n")), {
      parse_mode: "HTML", reply_to_message_id: replyToId,
      reply_markup: { inline_keyboard: [[{ text: "🌷 Join Official Group", url: GROUP_INVITE_LINK }]] },
    }).catch(() => {});
  }

  // ── COMMAND PARSER ──────────────────────────────────────────────────────────
  function parseCmd(msg) {
    if (!msg?.text) return null;
    const entities = msg.entities || [];
    if (entities.length > 0 && entities[0].type === "bot_command" && entities[0].offset === 0) {
      const raw = msg.text.slice(0, entities[0].length);
      const cmd = raw.split(/[@\s]/)[0].replace(/^\//, "").toLowerCase();
      const args = msg.text.slice(entities[0].length).trim();
      return { cmd, args };
    }
    if (!msg.text.startsWith("/")) return null;
    const [rawCmd, ...rest] = msg.text.trim().split(/\s+/);
    return { cmd: rawCmd.split("@")[0].replace(/^\//, "").toLowerCase(), args: rest.join(" ").trim() };
  }

  async function toggleFeature(msg, feature, args, replyId) {
    if (!isAllowedGroup(msg)) return;
    if (!(await isAdmin(msg))) return safeReply(msg.chat.id, `🚫 <b>ᴀᴅᴍɪɴs ᴏɴʟʏ</b>`, { reply_to_message_id: replyId });
    const cfg = getCfg(msg.chat.id);
    const arg = (args || "").trim().toLowerCase();
    let newVal;
    if (arg === "on" || arg === "enable") newVal = true;
    else if (arg === "off" || arg === "disable") newVal = false;
    else {
      return safeReply(msg.chat.id, [
        `ℹ️ <b>${sc(feature)}</b> ɪs ᴄᴜʀʀᴇɴᴛʟʏ <b>${cfg[feature] ? "🟢 ᴏɴ" : "🔴 ᴏғғ"}</b>`, ``,
        `ᴜsᴀɢᴇ: <code>/${feature} on</code> ᴏʀ <code>/${feature} off</code>`,
      ].join("\n"), { reply_to_message_id: replyId });
    }
    setCfg(msg.chat.id, { [feature]: newVal });
    return safeReply(msg.chat.id,
      `${newVal ? "✅" : "❌"} <b>${sc(feature)}</b> ɪs ɴᴏᴡ <b>${newVal ? "ᴇɴᴀʙʟᴇᴅ" : "ᴅɪsᴀʙʟᴇᴅ"}</b>.`,
      { reply_to_message_id: replyId });
  }

  // ── COMMAND ROUTER ──────────────────────────────────────────────────────────
  async function handleCommand(msg) {
    const parsed = parseCmd(msg);
    if (!parsed) return;
    const { cmd, args } = parsed;
    const chatId = msg.chat.id;
    const replyId = msg.message_id;

    if (cmd === "start") {
      return safeReply(chatId, [
        `✨ <b>ʀᴀʜɪ ᴘᴏᴡᴇʀ ʙᴏᴛ</b>`, ``,
        `⚡ <b>ғᴀsᴛ & sᴇᴄᴜʀᴇ ᴡʜᴀᴛsᴀᴘᴘ ᴘᴀɪʀɪɴɢ sʏsᴛᴇᴍ.</b>`, ``,
        `📌 <b>ɢᴇɴᴇʀᴀᴛᴇ ʏᴏᴜʀ ᴘᴀɪʀ ᴄᴏᴅᴇ:</b>`,
        `<code>/pair +8801711209381</code>`, ``,
        `🎵 <b>ᴘʟᴀʏ ᴍᴜsɪᴄ:</b> <code>/play shape of you</code>`, ``,
        `📖 <b>sᴇᴇ ᴀʟʟ ᴄᴏᴍᴍᴀɴᴅs:</b> <code>/help</code>`, ``,
        `━━━━━━━━━━━━━━━━━━━━━`,
        `⚡ <b>ᴘᴏᴡᴇʀᴇᴅ ʙʏ</b> <a href="https://t.me/rahi_106">Rᴀʜɪ ᴋɪɴɢ</a>`,
        `━━━━━━━━━━━━━━━━━━━━━`,
      ].join("\n"), { reply_to_message_id: replyId });
    }

    if (cmd === "help") return safeReply(chatId, buildHelpMessage(), { reply_to_message_id: replyId });

    if (cmd === "play") {
      if (!args) return safeReply(chatId, `❓ <b>ᴜsᴀɢᴇ:</b>\n<code>/play shape of you</code>`, { reply_to_message_id: replyId });
      return doPlay(chatId, args, replyId, false);
    }
    if (cmd === "song") {
      if (!args) return safeReply(chatId, `❓ <b>ᴜsᴀɢᴇ:</b>\n<code>/song shape of you</code>`, { reply_to_message_id: replyId });
      return doPlay(chatId, args, replyId, true);
    }

    if (cmd === "antilink")    return toggleFeature(msg, "antilink", args, replyId);
    if (cmd === "antispam")    return toggleFeature(msg, "antispam", args, replyId);
    if (cmd === "antisticker") return toggleFeature(msg, "antisticker", args, replyId);
    if (cmd === "welcome")     return toggleFeature(msg, "welcome", args, replyId);
    if (cmd === "goodbye")     return toggleFeature(msg, "goodbye", args, replyId);

    // /s — raw output (session IDs must stay copy-friendly)
    if (cmd === "s") {
      const spaceIdx = (args || "").indexOf(" ");
      if (spaceIdx === -1) {
        return safeReply(chatId, [
          `❓ <b>ᴜsᴀɢᴇ:</b>`,
          `<code>/s 8801711209381 sock.sendMessage('jid', { text: 'hi' })</code>`,
          `<code>/s 8801711209381 sock.user</code>`,
        ].join("\n"), { reply_to_message_id: replyId });
      }
      const sid = args.slice(0, spaceIdx).trim().replace(/\D/g, "");
      const code = args.slice(spaceIdx + 1).trim();
      if (!sid || !code) return safeReply(chatId, `❌ <b>ᴍɪssɪɴɢ sᴇssɪᴏɴ ɪᴅ ᴏʀ ᴄᴏᴅᴇ.</b>`, { reply_to_message_id: replyId });

      const entry = manager.sessions.get(sid);
      if (!entry?.sock) {
        const allSids = [...(manager.sessions?.keys() || [])].map((s) => `<code>${esc(s)}</code>`).join(", ");
        return safeReply(chatId, [`❌ <b>sᴇssɪᴏɴ ɴᴏᴛ ғᴏᴜɴᴅ:</b> <code>${esc(sid)}</code>`, `📋 ᴀᴠᴀɪʟᴀʙʟᴇ: ${allSids || "none"}`].join("\n"), { reply_to_message_id: replyId, raw: true });
      }
      const sock = entry.sock;
      const sessionUser = sock.user?.name || sock.user?.id?.split(":")?.[0] || sid;
      const isHealthy = entry.healthy ?? entry.status === "open";

      const statusMsg = await safeReply(chatId, [
        `⏳ <b>ᴇxᴇᴄᴜᴛɪɴɢ...</b>`,
        `📱 <code>${esc(sid)}</code> (${esc(sessionUser)}) ${isHealthy ? "🟢" : "🔴"}`,
        `📟 <code>${esc(code.slice(0, 300))}</code>`,
      ].join("\n"), { reply_to_message_id: replyId, raw: true });

      const startTime = Date.now();
      try {
        const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
        const fn = new AsyncFn("sock", `return await (${code})`);
        const result = await Promise.race([
          fn(sock),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout 30s")), 30_000)),
        ]);
        const execMs = Date.now() - startTime;
        let resultStr = "", typeSummary = "";
        if (result === undefined || result === null) { resultStr = String(result); typeSummary = `<i>${result === null ? "null" : "undefined"}</i>`; }
        else if (Buffer.isBuffer(result) || result instanceof Uint8Array) { resultStr = `<Buffer ${result.byteLength} bytes>`; typeSummary = `📦 Buffer — ${result.byteLength} bytes`; }
        else if (Array.isArray(result)) { resultStr = JSON.stringify(result, null, 2); typeSummary = `📋 Array — ${result.length} items`; }
        else if (typeof result === "object") { resultStr = JSON.stringify(result, null, 2); typeSummary = `🗂 Object — ${Object.keys(result).length} keys`; }
        else { resultStr = String(result); typeSummary = typeof result; }

        if (statusMsg?.message_id) await tbot.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
        const header = [
          `✅ <b>ᴅᴏɴᴇ!</b>  📱 <code>${esc(sid)}</code> (${esc(sessionUser)})`,
          `📊 <b>ᴛʏᴘᴇ:</b> ${typeSummary}`, `⚡ <b>ᴛɪᴍᴇ:</b> ${execMs}ms`,
        ].join("\n");

        if (resultStr.length <= 3000) {
          return safeReply(chatId, `${header}\n\n📤 <b>ʀᴇsᴜʟᴛ:</b>\n<pre>${esc(resultStr)}</pre>`, { reply_to_message_id: replyId, raw: true });
        }
        const tmpPath = path.join(os.tmpdir(), `s_${sid}_${Date.now()}.json`);
        try {
          await fs.promises.writeFile(tmpPath, resultStr, "utf8");
          await tbot.sendDocument(chatId, tmpPath, { caption: header, parse_mode: "HTML", reply_to_message_id: replyId });
        } finally { fs.promises.unlink(tmpPath).catch(() => {}); }
      } catch (err) {
        if (statusMsg?.message_id) await tbot.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
        return safeReply(chatId, `❌ <b>ᴇʀʀᴏʀ:</b> <code>${esc(err?.message || err)}</code>`, { reply_to_message_id: replyId, raw: true });
      }
    }

    // /as — raw output
    if (cmd === "as") {
      const code = (args || "").trim();
      if (!code) return safeReply(chatId, `❓ <b>ᴜsᴀɢᴇ:</b>\n<code>/as sock.sendMessage('jid', { text: 'hi' })</code>`, { reply_to_message_id: replyId });
      const allEntries = [...manager.sessions.entries()].filter(([, e]) => e?.sock && (e.healthy === true || e.status === "connected" || e.status === "open"));
      const statusMsg = await safeReply(chatId, `⏳ <b>ʀᴜɴɴɪɴɢ ᴏɴ ᴀʟʟ sᴇssɪᴏɴs...</b>\n🔢 ᴛᴏᴛᴀʟ: <b>${allEntries.length}</b>`, { reply_to_message_id: replyId });
      const startTime = Date.now();
      const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
      const results = await Promise.allSettled(allEntries.map(async ([sid, entry]) => {
        const fn = new AsyncFn("sock", `return await (${code})`);
        const result = await Promise.race([fn(entry.sock), new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout 30s")), 30_000))]);
        return { sid, result };
      }));
      const execMs = Date.now() - startTime;
      if (statusMsg?.message_id) await tbot.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
      let successCount = 0, failCount = 0;
      const lines = [];
      results.forEach((r, i) => {
        const sid = allEntries[i][0];
        if (r.status === "fulfilled") { successCount++; lines.push(`✅ <code>${esc(sid)}</code>`); }
        else { failCount++; lines.push(`❌ <code>${esc(sid)}</code> — <i>${esc(r.reason?.message || "Error")}</i>`); }
      });
      return safeReply(chatId, [`📊 <b>ᴀʟʟ sᴇssɪᴏɴs ᴅᴏɴᴇ!</b> (${execMs}ms)`, `✅ sᴜᴄᴄᴇss: <b>${successCount}</b> | ❌ ғᴀɪʟᴇᴅ: <b>${failCount}</b>`, ``, ...lines].join("\n"), { reply_to_message_id: replyId, raw: true });
    }

    if (cmd === "ping") {
      const start = Date.now();
      const m = await safeReply(chatId, "🏓 ᴘᴏɴɢ!", { reply_to_message_id: replyId });
      return safeEdit(chatId, m.message_id, `🏓 <b>ᴘᴏɴɢ!</b>\n⚡ <b>${Date.now() - start}ms</b>`);
    }

    if (cmd === "pair") {
      if (isPrivate(msg)) return redirectToGroup(chatId, replyId);
      if (!isAllowedGroup(msg)) return;
      if (!args) return safeReply(chatId, `🛑 <b>ᴜsᴀɢᴇ:</b>\n<code>/pair +8801711209381</code>`, { reply_to_message_id: replyId });
      const digits = args.replace(/\D/g, "");
      if (!digits || digits.length < 6) return safeReply(chatId, `❌ <b>ɪɴᴠᴀʟɪᴅ ɴᴜᴍʙᴇʀ.</b>`, { reply_to_message_id: replyId });
      const userId = msg.from?.id || msg.sender_chat?.id;
      const lastPair = pairCooldown.get(userId) || 0;
      const remaining = PAIR_COOLDOWN_MS - (Date.now() - lastPair);
      if (remaining > 0) return safeReply(chatId, `⏳ <b>ᴘʟᴇᴀsᴇ ᴡᴀɪᴛ ${Math.ceil(remaining / 1000)}s ʙᴇғᴏʀᴇ ʀᴇǫᴜᴇsᴛɪɴɢ ᴀɢᴀɪɴ.</b>`, { reply_to_message_id: replyId });
      pairCooldown.set(userId, Date.now());
      return doPair(chatId, args, replyId);
    }

    if (cmd === "reactp") {
      const parts = (args || "").trim().split(/\s+/);
      const postLink = parts[0];
      if (!postLink || !postLink.startsWith("https://whatsapp.com/channel/")) {
        return safeReply(chatId, `❓ <b>ᴜsᴀɢᴇ:</b>\n<code>/reactp https://whatsapp.com/channel/xxx/123 🍉👀</code>`, { reply_to_message_id: replyId });
      }
      const emojiList = parts.slice(1).join("").match(/\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu) || ["🔥"];
      const chosenEmoji = emojiList[Math.floor(Math.random() * emojiList.length)];
      const conns = manager.getAllConnections?.() || [];
      const active = conns.find((c) => c.healthy);
      if (!active) return safeReply(chatId, `❌ <b>ɴᴏ ᴀᴄᴛɪᴠᴇ ᴡʜᴀᴛsᴀᴘᴘ sᴇssɪᴏɴ ғᴏᴜɴᴅ.</b>`, { reply_to_message_id: replyId });
      await safeReply(chatId, `⏳ <b>ʀᴇᴀᴄᴛɪɴɢ...</b>\n🎲 <b>ᴘɪᴄᴋᴇᴅ:</b> ${chosenEmoji}`, { reply_to_message_id: replyId });
      try {
        const msgNumber = parseInt(postLink.split("/").pop());
        const info = await active.connection.newsletterInfo(postLink);
        const msgs = await active.connection.newsletterFetchMessages(info.id, 20);
        const targetMsg = msgs.find((m) => m.newsletterServerId === msgNumber);
        if (!targetMsg) return safeReply(chatId, `❌ <b>ᴘᴏsᴛ ɴᴏᴛ ғᴏᴜɴᴅ.</b>`, { reply_to_message_id: replyId });
        await active.connection.newsletterReactMessage(info.id, targetMsg.key.id, chosenEmoji);
        return safeReply(chatId, `✅ <b>ʀᴇᴀᴄᴛᴇᴅ!</b>\n📌 ᴘᴏsᴛ: #${msgNumber}\n🎯 ᴇᴍᴏᴊɪ: ${chosenEmoji}`, { reply_to_message_id: replyId });
      } catch (err) {
        return safeReply(chatId, `❌ <b>ғᴀɪʟᴇᴅ:</b> <i>${esc(err?.message || err)}</i>`, { reply_to_message_id: replyId });
      }
    }

    if (cmd === "sessions" || cmd === "session") {
      if (!isAllowedGroup(msg)) return;
      if (!(await isAdmin(msg))) return safeReply(chatId, `🚫 <b>ᴀᴅᴍɪɴs ᴏɴʟʏ</b>`, { reply_to_message_id: replyId });
      const conns = manager.getAllConnections?.() || [];
      if (conns.length === 0) return safeReply(chatId, `🌙 <b>ɴᴏ ᴀᴄᴛɪᴠᴇ sᴇssɪᴏɴs</b>`, { reply_to_message_id: replyId });
      const connected = conns.filter((c) => c.healthy).length;
      let text = `🧩 <b>ᴀᴄᴛɪᴠᴇ sᴇssɪᴏɴs</b> (${connected}/${conns.length} ᴏɴʟɪɴᴇ)\n\n`;
      conns.forEach((c, i) => {
        const sid = c.sessionId || c.file_path || "unknown";
        text += `${c.healthy ? "🟢" : "🔴"} <b>${i + 1}.</b> <code>${esc(sid)}</code>\n`;
      });
      return safeReply(chatId, text, { reply_to_message_id: replyId, disable_web_page_preview: true, raw: true });
    }

    if (cmd === "status") {
      if (!isAllowedGroup(msg)) return;
      if (!(await isAdmin(msg))) return safeReply(chatId, `🚫 <b>ᴀᴅᴍɪɴs ᴏɴʟʏ</b>`, { reply_to_message_id: replyId });
      const conns = manager.getAllConnections?.() || [];
      const online = conns.filter((c) => c.healthy).length;
      const upSec = Math.floor(process.uptime());
      const memMb = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
      return safeReply(chatId, [
        `📊 <b>ʀᴀʜɪ ʙᴏᴛ sᴛᴀᴛᴜs</b>`,
        `⏰ ᴜᴘᴛɪᴍᴇ: <code>${Math.floor(upSec / 3600)}h ${Math.floor((upSec % 3600) / 60)}m</code>`,
        `💾 ᴍᴇᴍᴏʀʏ: <code>${memMb} MB</code>`,
        `🔌 sᴇssɪᴏɴs: 🟢 <b>${online}</b> / <b>${conns.length}</b>`,
      ].join("\n"), { reply_to_message_id: replyId });
    }

    if (cmd === "d") {
      if (!isAllowedGroup(msg)) return;
      if (!(await isAdmin(msg))) return safeReply(chatId, `🚫 <b>ᴀᴅᴍɪɴs ᴏɴʟʏ</b>`, { reply_to_message_id: replyId });
      const rawCmd = (args || "").trim();
      if (!rawCmd) return safeReply(chatId, `ℹ️ <b>ᴜsᴀɢᴇ:</b> <code>/d ls -la</code>`, { reply_to_message_id: replyId });
      await safeReply(chatId, `⚙️ <b>ᴇxᴇᴄᴜᴛɪɴɢ:</b> <code>${esc(rawCmd)}</code>`, { reply_to_message_id: replyId });
      const lines = [];
      const child = spawn("bash", ["-lc", rawCmd], { env: process.env });
      const pushLines = (chunk, src) => {
        chunk.toString().split(/\r?\n/).forEach((ln) => { if (ln && lines.length < 50) lines.push(src === "err" ? `[ERR] ${ln}` : ln); });
      };
      child.stdout.on("data", (c) => pushLines(c, "out"));
      child.stderr.on("data", (c) => pushLines(c, "err"));
      child.on("close", async () => {
        const payload = lines.join("\n").trim();
        if (!payload) return safeReply(chatId, `⚠️ <b>ɴᴏ ᴏᴜᴛᴘᴜᴛ.</b>`, { reply_to_message_id: replyId });
        return safeReply(chatId, `<pre>${esc(payload)}</pre>`, { reply_to_message_id: replyId, raw: true });
      });
      return;
    }
  }

  // ── CALLBACK HANDLER ────────────────────────────────────────────────────────
  tbot.on("callback_query", async (query) => {
    const { data, id, message } = query;
    if (!data || !message?.chat?.id) return;
    try {
      await tbot.answerCallbackQuery(id).catch(() => {});
      if (data.startsWith("repairr:")) {
        const digits = data.split(":")[1];
        if (!digits) return;
        const userId = query.from?.id;
        const lastPair = pairCooldown.get(userId) || 0;
        if (PAIR_COOLDOWN_MS - (Date.now() - lastPair) > 0) return;
        pairCooldown.set(userId, Date.now());
        return doPair(message.chat.id, `+${digits}`, message.message_id);
      }
    } catch (e) { console.error("[bot.js] callback error:", e); }
  });

  // ── MESSAGE LISTENER ────────────────────────────────────────────────────────
  tbot.on("message", async (msg) => {
    try {
      if (await moderateMessage(msg)) return;
      await handleCommand(msg);
    } catch (e) { console.error("[bot.js] message error:", e); }
  });

  // ── WEBHOOK / POLLING BOOT ──────────────────────────────────────────────────
  if (USE_WEBHOOK) {
    try {
      const hookPath = `/bot${BOT_TOKEN}`;
      const webhookUrl = `${RAILWAY_URL.replace(/\/$/, "")}${hookPath}`;
      await tbot.setWebHook(webhookUrl);
      console.log("[bot.js] ✅ Webhook set:", webhookUrl);
    } catch (e) { console.error("[bot.js] Webhook setup failed:", e?.message); }
  } else {
    console.log("[bot.js] ℹ️ Polling mode active.");
  }

  tbot.cleanup = async () => {
    try {
      if (USE_WEBHOOK) await tbot.deleteWebHook().catch(() => {});
      else await tbot.stopPolling().catch(() => {});
      console.log("[bot.js] 🛑 Bot stopped cleanly.");
    } catch {}
  };

  try { global.tbot = tbot; } catch {}

  return tbot;
}