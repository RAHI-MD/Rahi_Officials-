import os from "os";
import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { db } from "../lib/client.js";
import { Module, getCommands } from "../lib/plugins.js";
import config from "../config.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const imagePath = path.join(__dirname, "bin", "menu.jpg");
const name = "𝐑ᴀʜɪ 𝐁ᴏᴛ";

const runtime = (secs) => {
  const pad = (s) => s.toString().padStart(2, "0");
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  return `${pad(h)}h ${pad(m)}m ${pad(s)}s`;
};

const readMore = String.fromCharCode(8206).repeat(4001);

// ── Category icons ──
const categoryIcons = {
  general: "🌼", owner: "👑", admin: "🛡️", group: "👥",
  download: "📥", upload: "📤", tools: "🛠️", fun: "🎉",
  media: "🎬", ai: "🤖", sticker: "🎨", text: "✍️",
  search: "🔍", religion: "🕌", games: "🎮", nsfw: "🔞",
  uncategorized: "📦",
};

// ── Fancy bold small-caps converter ──
const smallMap = {
  a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ғ", g: "ɢ",
  h: "ʜ", i: "ɪ", j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ", n: "ɴ",
  o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ", s: "s", t: "ᴛ", u: "ᴜ",
  v: "ᴠ", w: "ᴡ", x: "x", y: "ʏ", z: "ᴢ",
};

const stylish = (str) => {
  if (!str) return "";
  return str
    .split(" ")
    .map((word) =>
      word
        .split("")
        .map((ch, i) => {
          const lower = ch.toLowerCase();
          if (i === 0 && /[a-z]/i.test(ch)) return ch.toUpperCase();
          return smallMap[lower] || ch;
        })
        .join("")
    )
    .join(" ");
};

function buildGroupedCommands() {
  const cmds = getCommands();
  return cmds
    .filter((cmd) => cmd && cmd.command && cmd.command !== "undefined")
    .reduce((acc, cmd) => {
      const pkg = (cmd.package || "uncategorized").toString().toLowerCase();
      if (!acc[pkg]) acc[pkg] = [];
      acc[pkg].push(cmd.command);
      return acc;
    }, {});
}

Module({
  command: "menu",
  package: "general",
  description: "Show all commands or a specific package",
})(async (message, match) => {
  try {
    await message.react("📜");

    const time = new Date().toLocaleTimeString("en-ZA", {
      timeZone: "Africa/Johannesburg",
    });
    const isPublic = db.get(message.botnum, "mode", true) === true;
    const userName = message.pushName || "User";
    const usedGB = ((os.totalmem() - os.freemem()) / 1073741824).toFixed(2);
    const totGB = (os.totalmem() / 1073741824).toFixed(2);
    const ram = `${usedGB} / ${totGB} GB`;
    const totalCmds = getCommands().filter(c => c && c.command).length;

    const grouped = buildGroupedCommands();
    const categories = Object.keys(grouped).sort();
    let _cmd_st = "";

    // ═══════ SINGLE PACKAGE VIEW ═══════
    if (match && grouped[match.toLowerCase()]) {
      const pack = match.toLowerCase();
      const icon = categoryIcons[pack] || "📦";
      const cmds = grouped[pack].sort((a, b) => a.localeCompare(b));

      _cmd_st += `\n╭───「 ${icon} *${stylish(pack)}* ${icon} 」───\n`;
      _cmd_st += `│ 📌 ᴛᴏᴛᴀʟ : ${cmds.length} ᴄᴍᴅs\n`;
      _cmd_st += `╰────────────────────\n\n`;
      cmds.forEach((cmdName) => {
        _cmd_st += `  ╰➤ ${stylish(cmdName)}\n`;
      });
      _cmd_st += `\n╭────────────────────\n│ 💖 ᴘᴏᴡᴇʀᴇᴅ ʙʏ ${name}\n╰────────────────────`;
    }

    // ═══════ FULL MENU VIEW ═══════
    else {
      _cmd_st += `
╭━━━〔 *${name}* 〕━━━⬣
┃ 🌸 ʀᴜɴ     : ${runtime(process.uptime())}
┃ 🫀 ᴍᴏᴅᴇ    : ${isPublic ? "PUBLIC ❤️‍🩹" : "PRIVATE 🫣"}
┃ 👀 ᴘʀᴇғɪx  : ${config.prefix}
┃ 🔖 ʀᴀᴍ     : ${ram}
┃ 🌨️ ᴛɪᴍᴇ    : ${time}
┃ 🫂 ᴜsᴇʀ    : ${userName}
┃ 📊 ᴄᴍᴅs    : ${totalCmds}
┃ 🕊️ ᴘᴀɪʀ   : https://t.me/rahiofficial1
┃ 🎀 ᴏᴡɴᴇʀ   : 𝐑ᴀʜɪ
┃ 🎐 ᴅᴇᴠ     : 𝐑ᴀʜɪ 𝐁ᴏᴛ
╰━━━━━━━━━━━━━━━━⬣
${readMore}
`;

      if (match && !grouped[match.toLowerCase()]) {
        _cmd_st += `\n🍌 *Package not found: ${match}*\n\n`;
        _cmd_st += `╭───「 📦 ᴀᴠᴀɪʟᴀʙʟᴇ 」───\n`;
        categories.forEach((cat) => {
          const icon = categoryIcons[cat] || "📦";
          _cmd_st += `│ ${icon} ${stylish(cat)}\n`;
        });
        _cmd_st += `╰────────────────────`;
      } else {
        for (const cat of categories) {
          const icon = categoryIcons[cat] || "📦";
          const cmds = grouped[cat].sort((a, b) => a.localeCompare(b));
          _cmd_st += `\n╭───「 ${icon} *${stylish(cat)}* 」───\n`;
          cmds.forEach((cmdName, idx) => {
            const branch = idx === cmds.length - 1 ? "╰➤" : "├➤";
            _cmd_st += `  ${branch} ${stylish(cmdName)}\n`;
          });
          _cmd_st += `╰────────────────────\n`;
        }
      }
      _cmd_st += `\n*~_Made with ♡ by 𝐑ᴀʜɪ ♡🫶_~*`;
    }

    const channelJid = "120363430948099711@newsletter";
    const channelName = "𝐑ᴀʜɪ 𝐁ᴏᴛ";
    const serverMessageId = 6;

    // ── Image only (menu.jpg) ──
    const opts = {
      image: fs.readFileSync(imagePath),
      caption: _cmd_st,
      mimetype: "image/jpeg",
      contextInfo: {
        forwardingScore: 2,
        isForwarded: true,
        forwardedNewsletterMessageInfo: {
          newsletterJid: channelJid,
          newsletterName: channelName,
          serverMessageId: serverMessageId,
        },
      },
    };

    await message.conn.sendMessage(message.from, opts, {
      quoted: message.gift,
    });
  } catch (err) {
    console.error("❌ Menu command error:", err);
    await message.conn.sendMessage(message.from, {
      text: `❌ Error: ${err?.message || err}`,
    });
  }
});