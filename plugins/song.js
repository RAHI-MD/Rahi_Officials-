import fs from "fs";
import axios from "axios";
import fetch from "node-fetch";
import os from "os";
import path from "path";
import yts from "yt-search";
import { File } from "megajs";
import { songdl } from "./bin/ytmp3.js";
import { Module } from "../lib/plugins.js";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import {
  proto,
  generateWAMessageFromContent,
  prepareWAMessageMedia,
} from "@whiskeysockets/baileys";

ffmpeg.setFfmpegPath(ffmpegPath);

// ─────────────────────────────────────────────────────────────────────────────
//  song.js (fixed)
//
//  .song / .play / .yta / .ytmp3 <name or url>   → downloads the audio directly
//  .songlist <name>                              → carousel of 8 results (tap ▶ PLAY)
//  .ytv / .mp4 / .video <name or url>            → video
//  .kplay <name>                                 → Kirax API audio
//
//  What was broken:
//   • the carousel's ▶ PLAY tap is an interactiveResponseMessage, but the handler only
//     looked for templateButtonReplyMessage (and ran as a "text" plugin) → never fired
//   • isYouTubeUrl() treated ANY 11-letter word as a video id (e.g. "Kesariya12")
//   • songdl() polls up to ~80s but a command is killed after 60s (CMD_TASK_TIMEOUT_MS),
//     so the API fallbacks never got a chance. Now every source has its own short
//     timeout and all sources run in parallel — first good one wins
//   • the Kirax "play" API returns AUDIO but was used as a video source
//   • audio that is not real MP3 (m4a/webm) is converted with ffmpeg before sending
//   • command "ʜplay" (weird character) → "kplay"
// ─────────────────────────────────────────────────────────────────────────────

const API_BASE = process.env.API_BASE || "https://api.nexoracle.com";
const API_KEY = process.env.API_KEY || "free_key@maher_apis";
const KIRAX_BASE = "https://kiraxmd-api.vercel.app";

const SRC_TIMEOUT = 25_000; // per API
const DL_TIMEOUT = 45_000; // per file download
const MAX_AUDIO_BYTES = 60 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, label = "timeout") {
  let t;
  const timeout = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(`${label} ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

async function apiGet(base, params = {}, timeout = SRC_TIMEOUT) {
  const res = await axios.get(base, {
    params: { apikey: API_KEY, ...params },
    timeout,
  });
  return res.data;
}

// ─────────────────────────────────────────────────────────────────────────────
//  URL / id helpers
// ─────────────────────────────────────────────────────────────────────────────

const YT_URL_RE =
  /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/|music\.youtube\.com\/watch\?(?:.*&)?v=)([a-zA-Z0-9_-]{11})/;

function isYouTubeUrl(str) {
  return YT_URL_RE.test(String(str || ""));
}

function extractVideoId(str) {
  return String(str || "").match(YT_URL_RE)?.[1] ?? null;
}

const toYtUrl = (id) => `https://youtu.be/${id}`;
const thumbOf = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

async function searchYT(query, limit = 8) {
  const { videos } = await yts(query);
  if (!videos?.length) throw new Error("No results found for: " + query);
  return videos.slice(0, limit);
}

// ─────────────────────────────────────────────────────────────────────────────
//  Kirax play API
// ─────────────────────────────────────────────────────────────────────────────

async function kiraxPlay(query) {
  const { data } = await axios.get(`${KIRAX_BASE}/api/play`, {
    params: { query },
    timeout: SRC_TIMEOUT,
  });
  const r = data?.result || data?.data || data;
  if (!r) throw new Error("Kirax: empty response");

  const downloadUrl =
    r.audio || r.mp3 || r.download || r.dl || r.download_url || r.url || r.link;
  if (!downloadUrl || !/^https?:\/\//i.test(downloadUrl))
    throw new Error("Kirax: no download url");

  return {
    title: r.title || query,
    downloadUrl,
    duration: r.duration || r.timestamp || "N/A",
    author: r.author || r.channel || r.uploader || "Unknown",
    thumbnail: r.thumbnail || r.image || r.thumb || null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Source lists. Every source resolves to { title, downloadUrl, duration, ... }
// ─────────────────────────────────────────────────────────────────────────────

function audioSources(url) {
  return [
    {
      name: "songdl",
      fn: async () => {
        const r = await songdl(url, "128kbps");
        if (!r?.downloadUrl) throw new Error("songdl empty");
        return r;
      },
    },
    { name: "kirax", fn: () => kiraxPlay(url) },
    {
      name: "nexoracle",
      fn: async () => {
        const d = await apiGet(`${API_BASE}/downloader/ytmp3`, { url });
        if (d?.status === 200 && d.result)
          return {
            title: d.result.title,
            downloadUrl: d.result.audio || d.result.url,
            duration: d.result.duration,
            author: d.result.author,
          };
        throw new Error("nexoracle empty");
      },
    },
    {
      name: "siputzx",
      fn: async () => {
        const { data } = await axios.get(
          `https://api.siputzx.my.id/api/d/ytmp3?url=${encodeURIComponent(url)}`,
          { timeout: SRC_TIMEOUT }
        );
        if (data?.status && data.data?.dl)
          return { title: data.data.title, downloadUrl: data.data.dl, duration: data.data.duration };
        throw new Error("siputzx empty");
      },
    },
    {
      name: "vreden",
      fn: async () => {
        const { data } = await axios.get(
          `https://api.vreden.web.id/api/ytmp3?url=${encodeURIComponent(url)}`,
          { timeout: SRC_TIMEOUT }
        );
        if (data?.result?.download?.url)
          return { title: data.result.title, downloadUrl: data.result.download.url, duration: data.result.duration };
        throw new Error("vreden empty");
      },
    },
    {
      name: "akuari",
      fn: async () => {
        const { data } = await axios.get(
          `https://api.akuari.my.id/downloader/youtubeaudio?link=${encodeURIComponent(url)}`,
          { timeout: SRC_TIMEOUT }
        );
        if (data?.result?.mp3 || data?.result?.audio)
          return {
            title: data.result.title || "audio",
            downloadUrl: data.result.mp3 || data.result.audio,
            duration: data.result.duration || "N/A",
          };
        throw new Error("akuari empty");
      },
    },
  ];
}

function videoSources(url) {
  return [
    {
      name: "nexoracle",
      fn: async () => {
        const d = await apiGet(`${API_BASE}/downloader/ytmp4`, { url });
        if (d?.status === 200 && d.result)
          return {
            title: d.result.title,
            downloadUrl: d.result.video || d.result.url,
            duration: d.result.duration,
            quality: d.result.quality || "360p",
          };
        throw new Error("nexoracle empty");
      },
    },
    {
      name: "siputzx",
      fn: async () => {
        const { data } = await axios.get(
          `https://api.siputzx.my.id/api/d/ytmp4?url=${encodeURIComponent(url)}`,
          { timeout: SRC_TIMEOUT }
        );
        if (data?.status && data.data?.dl)
          return {
            title: data.data.title,
            downloadUrl: data.data.dl,
            duration: data.data.duration,
            quality: data.data.quality || "360p",
          };
        throw new Error("siputzx empty");
      },
    },
    {
      name: "vreden",
      fn: async () => {
        const { data } = await axios.get(
          `https://api.vreden.web.id/api/ytmp4?url=${encodeURIComponent(url)}`,
          { timeout: SRC_TIMEOUT }
        );
        if (data?.result?.download?.url)
          return {
            title: data.result.title,
            downloadUrl: data.result.download.url,
            duration: data.result.duration,
            quality: data.result.quality || "360p",
          };
        throw new Error("vreden empty");
      },
    },
  ];
}

/**
 * Run all sources in parallel; yield results as they arrive (fastest first).
 * The caller tries each in turn until one actually downloads/sends.
 */
async function* candidates(sources) {
  const pend = new Map(
    sources.map((s, i) => [
      i,
      withTimeout(s.fn(), SRC_TIMEOUT, s.name)
        .then((v) => ({ i, v: v?.downloadUrl ? { ...v, _via: s.name } : null }))
        .catch((e) => {
          console.log(`[song:${s.name}]`, e?.message || e);
          return { i, v: null };
        }),
    ])
  );
  while (pend.size) {
    const { i, v } = await Promise.race(pend.values());
    pend.delete(i);
    if (v) yield v;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Download + make sure it is a real MP3
// ─────────────────────────────────────────────────────────────────────────────

const looksLikeMp3 = (b) =>
  b.length > 4 &&
  ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || // "ID3"
    (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)); // frame sync

function convertToMp3(inFile, outFile) {
  return new Promise((resolve, reject) => {
    ffmpeg(inFile)
      .noVideo()
      .audioCodec("libmp3lame")
      .audioBitrate("128k")
      .format("mp3")
      .on("end", resolve)
      .on("error", reject)
      .save(outFile);
  });
}

async function fetchAudioBuffer(downloadUrl) {
  const res = await axios.get(downloadUrl, {
    responseType: "arraybuffer",
    timeout: DL_TIMEOUT,
    maxContentLength: MAX_AUDIO_BYTES,
    maxBodyLength: MAX_AUDIO_BYTES,
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  let buf = Buffer.from(res.data);
  if (buf.length < 10_000) throw new Error("downloaded file too small");

  if (!looksLikeMp3(buf)) {
    const tmpIn = path.join(os.tmpdir(), `song_in_${Date.now()}_${Math.random().toString(36).slice(2)}`);
    const tmpOut = `${tmpIn}.mp3`;
    try {
      fs.writeFileSync(tmpIn, buf);
      await withTimeout(convertToMp3(tmpIn, tmpOut), 40_000, "ffmpeg");
      buf = fs.readFileSync(tmpOut);
    } finally {
      fs.unlink(tmpIn, () => {});
      fs.unlink(tmpOut, () => {});
    }
  }
  return buf;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Audio send
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {string} videoUrl  youtube url
 * @param {object} meta      { title, duration, author, thumbnail } (from yt-search, optional)
 */
async function sendSong(videoUrl, meta, message) {
  const sock = message.conn;
  const from = message.from;
  const id = extractVideoId(videoUrl);

  let sentInfo = false;
  const sendInfo = async (title, author, duration) => {
    if (sentInfo) return;
    sentInfo = true;
    const caption = `🎵 *${title}*\n👤 ${author}\n⏱ ${duration}\n\n_⏬ Downloading..._`;
    const thumb = meta?.thumbnail || (id ? thumbOf(id) : null);
    try {
      if (thumb) await sock.sendMessage(from, { image: { url: thumb }, caption }, { quoted: message.raw });
      else await sock.sendMessage(from, { text: caption }, { quoted: message.raw });
    } catch {
      await sock.sendMessage(from, { text: caption }).catch(() => {});
    }
  };

  // If we already know the title (from search), show the card immediately
  if (meta?.title) await sendInfo(meta.title, meta.author || "Unknown", meta.duration || "N/A");

  let lastErr;
  for await (const c of candidates(audioSources(videoUrl))) {
    try {
      const title = meta?.title || c.title || "audio";
      await sendInfo(title, meta?.author || c.author || "Unknown", meta?.duration || c.duration || "N/A");

      const buf = await fetchAudioBuffer(c.downloadUrl);
      await sock.sendMessage(
        from,
        {
          audio: buf,
          mimetype: "audio/mpeg",
          ptt: false,
          fileName: `${title.replace(/[\\/:*?"<>|]/g, "")}.mp3`,
        },
        { quoted: message.raw }
      );
      return true;
    } catch (e) {
      lastErr = e;
      console.log(`[song] ${c._via} download/send failed:`, e?.message || e);
    }
  }
  throw new Error(lastErr?.message ? `All sources failed (${lastErr.message})` : "All sources failed");
}

// ─────────────────────────────────────────────────────────────────────────────
//  Video send
// ─────────────────────────────────────────────────────────────────────────────

async function sendVideo(input, message) {
  const sock = message.conn;
  const from = message.from;
  const id = extractVideoId(input);
  if (!id) throw new Error("Invalid YouTube link");
  const url = toYtUrl(id);

  await message.react("⏳").catch(() => {});

  let lastErr;
  for await (const c of candidates(videoSources(url))) {
    try {
      const caption = `🎬 *${c.title || "Video"}*\n⏱ ${c.duration || "N/A"}\n📺 ${c.quality || "360p"}`;
      try {
        await sock.sendMessage(
          from,
          { video: { url: c.downloadUrl }, mimetype: "video/mp4", caption },
          { quoted: message.raw }
        );
      } catch {
        // direct URL failed → download ourselves and send the buffer
        const res = await axios.get(c.downloadUrl, {
          responseType: "arraybuffer",
          timeout: 90_000,
          maxContentLength: 100 * 1024 * 1024,
        });
        await sock.sendMessage(
          from,
          { video: Buffer.from(res.data), mimetype: "video/mp4", caption },
          { quoted: message.raw }
        );
      }
      await message.react("✅").catch(() => {});
      return true;
    } catch (e) {
      lastErr = e;
      console.log(`[video] ${c._via} failed:`, e?.message || e);
    }
  }
  throw new Error(lastErr?.message || "All video sources failed");
}

// ─────────────────────────────────────────────────────────────────────────────
//  Carousel (.songlist)
// ─────────────────────────────────────────────────────────────────────────────

const PLAY_PREFIX = "miku:song:";

async function sendSongCarousel(videos, message) {
  const sock = message.conn;
  const from = message.from;
  const cards = [];

  for (const v of videos) {
    let imageMessage;
    const thumb = v.thumbnail || v.image || (v.videoId ? thumbOf(v.videoId) : null);
    if (thumb) {
      try {
        const media = await prepareWAMessageMedia(
          { image: { url: thumb } },
          { upload: sock.waUploadToServer }
        );
        imageMessage = media.imageMessage;
      } catch {}
    }

    const views = typeof v.views === "number" ? v.views.toLocaleString() : v.views || "N/A";

    cards.push({
      body: proto.Message.InteractiveMessage.Body.create({
        text: `🎵 *${v.title}*\n⏱ ${v.duration?.timestamp || "N/A"}  👁 ${views}\n👤 ${v.author?.name || "Unknown"}`,
      }),
      footer: proto.Message.InteractiveMessage.Footer.create({ text: "─【 MIKU 】─" }),
      header: proto.Message.InteractiveMessage.Header.create({
        hasMediaAttachment: !!imageMessage,
        ...(imageMessage ? { imageMessage } : {}),
      }),
      nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
        buttons: [
          {
            name: "quick_reply",
            buttonParamsJson: JSON.stringify({
              display_text: "▶ PLAY",
              id: `${PLAY_PREFIX}${v.videoId}`,
            }),
          },
        ],
      }),
    });
  }

  const carouselMsg = generateWAMessageFromContent(
    from,
    {
      viewOnceMessage: {
        message: {
          messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
          interactiveMessage: proto.Message.InteractiveMessage.create({
            body: proto.Message.InteractiveMessage.Body.create({
              text: `🔎 Found *${videos.length}* results — tap ▶ PLAY to download`,
            }),
            footer: proto.Message.InteractiveMessage.Footer.create({ text: "Swipe ➡️ to browse" }),
            carouselMessage: proto.Message.InteractiveMessage.CarouselMessage.create({ cards }),
          }),
        },
      },
    },
    {}
  );

  await sock.relayMessage(from, carouselMsg.message, { messageId: carouselMsg.key.id });
}

/** Plain-text fallback list (carousels do not render on every account) */
function textList(videos, p = ".") {
  let t = `🔎 *Results*\n\n`;
  videos.forEach((v, i) => {
    t += `*${i + 1}.* ${v.title}\n   ⏱ ${v.duration?.timestamp || "N/A"}  👤 ${v.author?.name || "Unknown"}\n   ${p}song ${v.url}\n\n`;
  });
  return t.trim();
}

// ─────────────────────────────────────────────────────────────────────────────
//  Commands
// ─────────────────────────────────────────────────────────────────────────────

for (const [cmd, desc] of [
  ["song", "Download audio from YouTube (name or URL)"],
  ["play", "Search & play audio from YouTube"],
  ["yta", "YouTube audio downloader"],
  ["ytmp3", "YouTube MP3 downloader"],
]) {
  Module({ command: cmd, package: "downloader", description: desc })(
    async (message, match) => {
      const input = (match || "").trim();
      if (!input) return message.send(`_Usage: .${cmd} <song name or YouTube URL>_`);

      try {
        await message.react("🔍").catch(() => {});
        let url;
        let meta = null;

        if (isYouTubeUrl(input)) {
          url = toYtUrl(extractVideoId(input));
        } else {
          const [top] = await searchYT(input, 1);
          url = top.url;
          meta = {
            title: top.title,
            author: top.author?.name,
            duration: top.duration?.timestamp,
            thumbnail: top.thumbnail || top.image,
          };
        }

        await sendSong(url, meta, message);
        await message.react("✅").catch(() => {});
      } catch (err) {
        console.error(`[${cmd.toUpperCase()}]`, err?.message || err);
        await message.react("❌").catch(() => {});
        await message.send(`⚠️ Error: ${err?.message || "Unknown error"}`);
      }
    }
  );
}

Module({
  command: "songlist",
  aliases: ["songs", "playlist"],
  package: "downloader",
  description: "Search YouTube and pick from a carousel",
})(async (message, match) => {
  const input = (match || "").trim();
  if (!input) return message.send("_Usage: .songlist <song name>_");
  try {
    const videos = await searchYT(input, 8);
    try {
      await sendSongCarousel(videos, message);
    } catch (e) {
      console.log("[songlist] carousel failed:", e?.message);
    }
    // Always add the text list too — if the carousel does not render, the user still has a way
    await message.send(textList(videos));
  } catch (err) {
    console.error("[SONGLIST]", err?.message || err);
    await message.send(`⚠️ Error: ${err?.message || "Unknown error"}`);
  }
});

// ── ▶ PLAY button tap (works for nativeFlow quick_reply + old template/buttons) ──

function getTappedId(raw) {
  const m = raw?.message || {};
  const flow = m.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (flow) {
    try {
      const id = JSON.parse(flow)?.id;
      if (id) return id;
    } catch {}
  }
  return (
    m.templateButtonReplyMessage?.selectedId ||
    m.buttonsResponseMessage?.selectedButtonId ||
    m.listResponseMessage?.singleSelectReply?.selectedRowId ||
    null
  );
}

Module({
  on: "message",
  package: "downloader",
  description: "Song carousel — handle PLAY button tap",
})(async (message) => {
  try {
    const id = getTappedId(message.raw);
    if (!id || !id.startsWith(PLAY_PREFIX)) return;

    const videoId = id.slice(PLAY_PREFIX.length);
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return;

    await message.react("▶").catch(() => {});
    await sendSong(toYtUrl(videoId), null, message);
    await message.react("✅").catch(() => {});
  } catch (err) {
    console.error("[SONG:INTERACTIVE]", err?.message || err);
    await message.send(`⚠️ Error: ${err?.message || "Unknown error"}`);
  }
});

// ── Video ──

for (const [cmd, desc] of [
  ["ytv", "Download YouTube Video"],
  ["mp4", "Download YouTube MP4"],
  ["video", "Download YouTube Video"],
]) {
  Module({ command: cmd, package: "downloader", description: desc })(
    async (message, match) => {
      const input = (match || "").trim();
      if (!input) return message.send("_need a yt url or video name_");

      try {
        let target = input;
        if (!isYouTubeUrl(input)) {
          const [top] = await searchYT(input, 1);
          target = top.url;
        }
        await sendVideo(target, message);
      } catch (err) {
        console.error(`[${cmd.toUpperCase()}]`, err?.message || err);
        await message.react("❌").catch(() => {});
        await message.send("⚠️ Video download failed. Please try again later.");
      }
    }
  );
}

// ── Kirax play (audio) ──

Module({
  command: "kplay",
  aliases: ["kiraplay"],
  package: "downloader",
  description: "Download audio via Kirax API",
})(async (message, match) => {
  const query = (match || "").trim();
  if (!query) return message.send("_Usage: .kplay <song name>_");

  try {
    await message.react("⏳").catch(() => {});
    const r = await kiraxPlay(query);

    if (r.thumbnail) {
      await message.conn
        .sendMessage(
          message.from,
          { image: { url: r.thumbnail }, caption: `🎵 *${r.title}*\n⏱ ${r.duration}\n👤 ${r.author}\n\n_⏬ Downloading audio..._` },
          { quoted: message.raw }
        )
        .catch(() => {});
    }

    const buf = await fetchAudioBuffer(r.downloadUrl);
    await message.conn.sendMessage(
      message.from,
      { audio: buf, mimetype: "audio/mpeg", fileName: `${r.title}.mp3` },
      { quoted: message.raw }
    );
    await message.react("✅").catch(() => {});
  } catch (err) {
    console.error("[KPLAY]", err?.message || err);
    await message.react("❌").catch(() => {});
    await message.send(`⚠️ Error: ${err?.message || "Unknown error"}`);
  }
});

// ─── YouTube Search ──────────────────────────────────────────────────────────

Module({
  command: "yts",
  package: "search",
  description: "Search YouTube videos",
})(async (message, match) => {
  if (!match) return await message.send("Please provide a search query");
  const query = match.trim();
  const results = await (async (q) => {
    try {
      const res = await yts(q, { pages: 1 });
      return res && res.videos
        ? res.videos.map((v) => ({
            id: v.videoId,
            title: v.title,
            url: v.url,
            thumbnail: v.thumbnail,
            channel: v.author && v.author.name,
            publishedAt: v.ago,
          }))
        : [];
    } catch (e) {
      return [];
    }
  })(query);
  if (!results.length) return await message.send("❌ No results found");
  let reply = `*YouTube results for "${query}":*\n\n`;
  results.forEach((v, i) => {
    const date = v.publishedAt || "";
    reply += `⬢ ${i + 1}. ${v.title}\n   Channel: ${
      v.channel || ""
    }\n   Published: ${date}\n   Link: ${v.url}\n\n`;
  });
  await message.send({ image: { url: results[0].thumbnail }, caption: reply });
});

/* ----------------- GitClone ----------------- */
Module({
  command: "gitclone",
  package: "downloader",
  description: "Download GitHub repository as zip",
})(async (message, match) => {
  const arg = (match || "").trim();
  if (!arg)
    return message.send(
      "❌ Provide a GitHub link.\n\nExample:\n.gitclone https://github.com/username/repository"
    );
  try {
    const link = arg.split(/\s+/)[0];
    const regex = /github\.com\/([^\/]+)\/([^\/]+)(?:\.git)?/i;
    const m = link.match(regex);
    if (!m) return message.send("⚠️ Invalid GitHub repository format.");
    const [, username, repo] = m;
    const zipUrl = `https://api.github.com/repos/${username}/${repo}/zipball`;
    const head = await fetch(zipUrl, { method: "HEAD" });
    if (!head.ok) return message.send("Repository not found or private.");
    const filename = `${repo}.zip`;
    await message.conn.sendMessage(
      message.from,
      {
        document: { url: zipUrl },
        fileName: filename,
        mimetype: "application/zip",
        caption: `GitHub: ${username}/${repo}`,
      },
      { quoted: message.raw }
    );
    await message.react("✅");
  } catch (err) {
    console.error("GitClone Error:", err);
    await message.react("❌");
    return message.send(
      "❌ Failed to download repository. Please try again later."
    );
  }
});

/* ----------------- APK Downloader ----------------- */
Module({
  command: "apk",
  package: "downloader",
  description: "Download APK files using NexOracle API",
})(async (message, match) => {
  const appName = (match || "").trim();
  if (!appName) return message.send("*🏷️ Please provide an app name.*");
  try {
    await message.react("⏳");
    const apiUrl = `${API_BASE}/downloader/apk`;
    const res = await axios.get(apiUrl, { params: { apikey: API_KEY, q: appName } }).catch(() => null);
    if (!res || !res.data || res.data.status !== 200 || !res.data.result) {
      await message.react("❌");
      return message.send("❌ Unable to find the APK. Please try again later.");
    }
    const { name, lastup, package: pkg, size, icon, dllink } = res.data.result;
    await message.conn.sendMessage(
      message.from,
      {
        image: { url: icon },
        caption: `\`「 APK DOWNLOADED 」\`\nName: ${name}\nUpdated: ${lastup}\nPackage: ${pkg}\nSize: ${size}\nSending APK...`,
      },
      { quoted: message.raw }
    );
    const apkRes = await axios
      .get(dllink, { responseType: "arraybuffer" })
      .catch(() => null);
    if (!apkRes || !apkRes.data) {
      await message.react("❌");
      return message.send("❌ Failed to download the APK.");
    }
    await message.conn.sendMessage(
      message.from,
      {
        document: Buffer.from(apkRes.data),
        mimetype: "application/vnd.android.package-archive",
        fileName: `${name}.apk`,
        caption: "APK file",
      },
      { quoted: message.raw }
    );
    await message.react("✅");
  } catch (err) {
    console.error("APK Error:", err);
    await message.react("❌");
    return message.send("❌ Unable to fetch APK details.");
  }
});

/* ----------------- Mega.nz Downloader ----------------- */
Module({
  command: "mega",
  package: "downloader",
  description: "Download files from Mega.nz",
})(async (message, match) => {
  const q = (match || "").trim();
  if (!q) return message.send("❌ Please provide a Mega.nz link!");
  try {
    await message.react("⏳");
    const file = File.fromURL(q);
    const data = await new Promise((resolve, reject) =>
      file.download((err, data) => (err ? reject(err) : resolve(data)))
    );
    const fileName = file.name || `mega_file_${Date.now()}`;
    const savePath = path.join(os.tmpdir(), fileName);
    fs.writeFileSync(savePath, data);
    await message.conn.sendMessage(
      message.from,
      {
        document: fs.readFileSync(savePath),
        fileName,
        mimetype: "application/octet-stream",
        caption: `Downloaded from Mega.nz: ${fileName}`,
      },
      { quoted: message.raw }
    );
    fs.unlinkSync(savePath);
    await message.react("✅");
  } catch (err) {
    console.error("MegaDL Error:", err);
    await message.react("❌");
    return message.send("❌ Failed to download from Mega.nz.");
  }
});