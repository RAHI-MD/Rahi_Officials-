// lib/loginmsg.js — the "bot connected" message (used on first login and by .loginmsg)
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import config from "../config.js";
import { detectPlatformName } from "./handier.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGES = ["menu.jpg", "menu.jpeg", "menu.png", "menu.webp"].map((f) =>
  path.join(__dirname, "..", "plugins", "bin", f)
);

export function buildLoginText(botNumber) {
  const p = config.prefix || ".";
  return [
    `╭━━━━━━━━━━━━━━━━━━━━╮`,
    `┃  ✦ *𝐑ᴀʜɪ 𝐁ᴏᴛ 𝐂ᴏɴɴᴇᴄᴛᴇᴅ* ✦`,
    `╰━━━━━━━━━━━━━━━━━━━━╯`,
    ``,
    `╭─❮ 🤖 *ʙᴏᴛ ɪɴғᴏ* ❯`,
    `│ 📱 *ɴᴜᴍʙᴇʀ*   ➜ ${botNumber}`,
    `│ 🔰 *ᴘʀᴇғɪx*   ➜ [ ${p} ]`,
    `│ 🌐 *ᴍᴏᴅᴇ*     ➜ Public`,
    `│ 🖥️ *ᴘʟᴀᴛғᴏʀᴍ* ➜ ${detectPlatformName({ emoji: true })}`,
    `│ 🏷️ *ᴠᴇʀsɪᴏɴ*  ➜ 2.0.5`,
    `╰───────────────❖`,
    ``,
    `╭─❮ 🛡️ *ᴘʀᴏᴛᴇᴄᴛɪᴏɴ* ❯`,
    `│ ✧ ${p}antibot ✧ ${p}antisticker`,
    `│ ✧ ${p}antimedia ✧ ${p}antiforward`,
    `│ ✧ ${p}antilink ✧ ${p}protection`,
    `│ ✧ ${p}delall @user ➜ sʙ ᴍsɢ ᴅᴇʟᴇᴛᴇ`,
    `╰───────────────❖`,
    ``,
    `╭─❮ 🎭 *ʀᴇᴀᴄᴛ & ᴠɪᴇᴡ* ❯`,
    `│ ✧ ${p}sreact on ➜ sᴛɪᴄᴋᴇʀ ʀᴇᴀᴄᴛ`,
    `│ ✧ ${p}setsreact ➜ ʀᴇᴘʟʏ ᴛᴏ sᴛɪᴄᴋᴇʀ`,
    `│ ✧ ${p}statusreact on ➜ sᴛᴀᴛᴜs ʀᴇᴀᴄᴛ`,
    `│ ✧ ${p}vv ➜ ᴠɪᴇᴡ ᴏɴᴄᴇ`,
    `╰───────────────❖`,
    ``,
    `💡 ᴛʏᴘᴇ *${p}menu* ᴛᴏ ᴠɪᴇᴡ ᴀʟʟ ᴄᴏᴍᴍᴀɴᴅs`,
    ``,
    `╭─❮ 📞 *ᴄᴏɴᴛᴀᴄᴛ* ❯`,
    `│ 👑 *ᴅᴇᴠᴇʟᴏᴘᴇʀ* ➜ +${config.owner || "8801711209381"}`,
    `╰───────────────❖`,
    ``,
    `♡ *Made with love by 𝐑ᴀʜɪ 𝐁ᴏᴛ* ♡`,
  ].join("\n");
}

function loginImage() {
  const cfg = (config.MENU_IMAGE || "").trim();
  if (/^https?:\/\//i.test(cfg)) return { url: cfg };
  if (cfg && fs.existsSync(cfg)) return fs.readFileSync(cfg);
  const local = IMAGES.find((f) => fs.existsSync(f));
  return local ? fs.readFileSync(local) : null;
}

/** Send the login message (image + caption, text-only fallback). */
export async function sendLoginMsg(sock, jid, botNumber, quoted) {
  const text = buildLoginText(botNumber);
  const opts = quoted ? { quoted } : undefined;
  const img = loginImage();
  if (img) {
    try {
      return await sock.sendMessage(jid, { image: img, caption: text }, opts);
    } catch {}
  }
  return sock.sendMessage(jid, { text }, opts);
}
