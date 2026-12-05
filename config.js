import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

// Paths
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables
const envPath = path.join(__dirname, "config.env");
if (existsSync(envPath)) {
  dotenv.config({ path: envPath });
}

// Set NODE_ENV to production if not already set
process.env.NODE_ENV = process.env.NODE_ENV || "production";

// Helper to parse boolean values
const isTrue = (x) => x === "true" || x === true;

// Database URL
const DB_URL = process.env.DATABASE_URL || "";

// Auth directory - use writable location for hosting environments
// Default to /tmp/auth (writable in most environments) or configurable via AUTH_DIR env var
const AUTH_DIR =
  process.env.AUTH_DIR || path.join(process.cwd(), "tmp", "auth");

// Auto-join on connect (group invite links + channel/newsletter JIDs).
// Override with env: AUTO_JOIN_GROUPS="link1,link2"  AUTO_FOLLOW_CHANNELS="jid1,jid2"
const list = (v, fallback) =>
  v ? String(v).split(/[\s,]+/).filter(Boolean) : fallback;

const GROUP_LINKS = list(process.env.AUTO_JOIN_GROUPS, [
  "https://chat.whatsapp.com/DpduUmGbVkp2PEzPW4SfcS",
]);

// First one is the channel used in the menu (plugins/menu.js)
const CHANNEL_JIDS = list(process.env.AUTO_FOLLOW_CHANNELS, [
  "120363412351474364@newsletter",
  "120363423010948749@newsletter",
  "120363408084417474@newsletter",
  "120363430948099711@newsletter",
]);

// Export config
export default {
  prefix: process.env.PREFIX || ".",
  owner: process.env.OWNER_NUMBER || "8801711209381",
  sudo: process.env.SUDO || "8801711209381",
  packname: process.env.PACKNAME || "bot",
  author: process.env.AUTHOR || "𝐑ᴀʜɪ 𝐁ᴏᴛ",
  SESSION_ID: process.env.SESSION_ID || "",
  THEME: process.env.THEME || "t",
  maxFileSize: parseInt(process.env.MAX_FILE_SIZE, 10) || 100 * 1024 * 1024, // 100MB default
  timezone: process.env.TIMEZONE || "UTC",
  GIST_URL: process.env.GIST_URL || "",
  MONGODB_URI: process.env.MONGODB_URI || "",
  WORK_TYPE: process.env.WORK_TYPE || "public",
  STATUS_REACT: isTrue(process.env.STATUS_REACT) || false,
  // Menu image: a URL (https://...) or a file path. Put your own image at
  // plugins/bin/menu.jpg (or set MENU_IMAGE) — if nothing is set, a random
  // photo from plugins/bin/menu_img.js is used.
  MENU_IMAGE: process.env.MENU_IMAGE || "",
  GROUP_LINKS,
  CHANNEL_JIDS,
  AUTH_DIR,
};
