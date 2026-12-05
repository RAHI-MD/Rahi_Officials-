# Update notes

## Fixed
- **Root cause of all anti-* features not working:** groupprotect.js never called
  `loadGroupInfo()`, so `isBotAdmin` was always false and every enforcer exited early.
  Admin/bot-admin detection is now done in `loadRoles()` (matches phone-number AND LID ids).
- AntiSticker, AntiBot, AntiLink, AntiWord now actually enforce. Admin commands work for group admins (not only the owner).
- AntiLink: `antilink.js` duplicated the command and used a different bot-number key
  (device suffix `:5`), so it never matched. Merged into groupprotect.js (old file kept as `antilink.js.bak`). Old saved settings still work.
- AntiBot: old version looked for `:N@` device suffixes on join events, which never appear. Now detects Baileys-style message IDs.

## Added
- `.antigroupstatus` (aliases `.antigstatus`, `.antigs`): deletes group-status posts from non-admins
- `.antiimage`, `.antivideo`, `.antispam` (`.antispam limit 6 10`), `.antibug` (`.antibug dm on/off`), `.antigcban`
- `.autojoin on|owner|off` (plugins/autojoin.js)
- `.allgroupstatus <text>` / reply to media (aliases `.allgs`, `.gstatusall`), `.allgroupstatus stop` (plugins/allgroupstatus.js)
- `.protection` shows all features. Tunable limits are at the top of groupprotect.js.
- All protection commands (anti-*, warn, warnreset, warncount, protection) now live in their own **protection** menu category: `.menu protection`

## Added (round 2)
- `plugins/gcban.js` — owner-only group blacklist:
  `.gcban [groupJid] [reason]`, `.gcunban <groupJid>`, `.gclist`.
  Bot leaves a banned group immediately and auto-leaves again if anyone
  (via .join, autojoin, or a manual re-add) ever puts it back in.
- `plugins/grouphijack.js` — AntiHijack (`protection` menu):
  `.antihijack on/notify/lock/off`, `.antihijack threshold <n> <sec>`.
  Detects a burst of admin demotions/removals (default: 2 within 15s),
  alerts the group + tags the actor. In `lock` mode (needs bot admin) it
  demotes/removes the attacker and tries to re-promote/re-add the affected
  admins. Actor identification depends on Baileys reporting it — if it's
  not available, the alert still fires but is reported as "unknown".

## Added (round 3)
- `plugins/adminreminder.js` (`protection` menu) — WhatsApp has no way for a
  bot to make itself admin, only an existing admin can promote someone, so
  this is the real alternative: `.adminreminder on/off/interval <mins>/now`.
  While the bot is not admin in the group, it periodically @mentions the
  group's admins asking them to promote it (default every 30 min).

## Added (round 4)
- `plugins/autoadmin.js` (`protection` menu) — global, owner-managed list of
  trusted numbers: `.autoadmin add/remove/list/on/off <number|reply|tag>`.
  Whenever a listed number joins ANY group where the bot is already admin,
  the bot auto-promotes them. Bot still can't admin itself — this only works
  once the bot is admin (pair with `.adminreminder` to get there).

## Added (round 5)
- `.antimedia` (`.antimed`): deletes/warns/kicks image, video, audio, document and sticker messages from non-admins
- `.antiforward` (`.antifwd`): blocks forwarded messages
- `.autostatusreact on|off` (`.sreact`): auto react to statuses; default can be set with env `STATUS_REACT=true`
- New stylish `.menu` sent as an IMAGE. Set `MENU_IMAGE=<url or path>` or drop a file at `plugins/bin/menu.jpg`; otherwise a random photo is used. (Old menu needed a missing `menu.mp4`, which made it error.)
- New stylish login/connected message

## Added (round 6)
- Your image is now the menu image: `plugins/bin/menu.jpg` (used automatically; `MENU_IMAGE` env still overrides it).
- View-once fixed — new `plugins/viewonce.js` replaces the old vv/vv2/😂/😀 code in test.js:
  `.vv` (same chat), `.vv2` (bot DM), reply with 👍 😀 🙂 😂 (silent, bot DM).
  Fixes: wrong media-type detection, missing V2Extension/ephemeral wrappers, and a cache of
  incoming view-once messages used when WhatsApp strips the media from the quoted copy.
  Limit: the cache is in memory — a view-once received while the bot was offline/restarted can't be recovered if the quoted copy has no media.

## Added (round 7)
- `.sreact on|off|emoji` (`plugins/stickerreact.js`): bot reacts to every sticker with a random emoji.
  Custom list: `.sreact emoji ❤️ 😂 🔥` (`.sreact emoji reset` for default).
- Status react moved to `.statusreact on|off` (alias of `.autostatusreact`).

## Added (round 8)
- `.setsreact` (reply to a sticker): saves that sticker as the sticker-react sticker; `.setsreact off` removes it.
  With a sticker saved, `.sreact` replies (quoted) with it instead of an emoji reaction
  (WhatsApp reactions are emoji-only). 5s cooldown per chat.

## Added (round 9)
- `plugins/delall.js` — `.delall @user` (or reply / number; aliases `.deleteall`, `.clearuser`):
  deletes every logged message of that member in the group, including group-status posts.
  Admin/owner only, bot must be admin. The bot logs message keys it sees (last 300 per member, saved to
  `tmp/delall-store.json`), because WhatsApp bots cannot read old chat history.

## Added (round 10)
- Login message moved to `lib/loginmsg.js`: new stylish text listing the new commands, sent WITH the menu image.
  It is only sent automatically on the first login of a session (`login` flag). Use `.loginmsg` any time to
  send it to your own DM (alias `.welcomemsg`).

## Added (round 11)
- New menu design: boxed header, greeting by time of day, info panel (date/time in Asia/Dhaka, override with `TIMEZONE`),
  category index with command counts, then each category in its own box.
  Sent as image + short caption, followed by the command list as a text message (avoids long-caption limits).

## Added (round 12)
- Menu restyled again: ▰▱ banner, clean left-border boxes (no ragged right edge), `❯` command bullets.

## Added (group status delete + website)
- **Group status delete** (`lib/gstatusStore.js`, `plugins/delgstatus.js`)
  - The bot now remembers every status it posts (`.gstatus`, `.allgroupstatus`) in `tmp/gstatus-store.json`.
  - `.delgs` → delete the bot's latest status in this group · reply to a status + `.delgs` → delete that one
    (bot must be admin if it is not the bot's own) · `.delgs all` → every status the bot posted here
  - `.gstatus delete [all]` → same thing
  - `.delallgs [all]` / `.allgroupstatus delete [all]` → owner only, deletes the bot's status in ALL groups
  - Group admins and the owner can use `.delgs`. WhatsApp only allows delete-for-everyone for ~3 days.
- **Website pair system** (`public/index.html` + routes in `index.js`)
  - Open `http://<host>:<PORT>/` → enter number → 8-character code → live "connected" status.
  - API: `POST /api/pair {number}`, `GET /api/status/:num`, `GET /api/stats`, `GET /health` (old JSON health check).
  - Old `GET /pair/:num` still works. Pair requests are rate-limited (5 per 10 min per IP, 20 s per number).
  - **Security:** `/sessions /start /stop /logout /session /plugins` were open to anyone. They now need `ADMIN_KEY`
    (`x-api-key` header or `?key=`); without `ADMIN_KEY` they are disabled.
  - Optional env: `ADMIN_KEY`, `SITE_NAME`, `SITE_TELEGRAM`, `SITE_CHANNEL` (https links shown in the header), `TRUST_PROXY`.
- Website restyled to the RAHI BOT logo (black + neon green + crown gold). Files: `public/index.html`, `public/logo.jpg`,
  `public/logo-small.jpg`, `public/favicon.png`. Swap `logo.jpg` to change the logo (keep it square).
- Website now has **15 server buttons with live status** (green = online, red = offline, grey = not set up).
  Edit `public/servers.json` — one entry per server: `{"name":"Server 2","url":"https://your-other-bot-host:PORT"}`.
  `"url":"/"` = this server, `""` = not set up yet (button disabled). Pairing and the "connected" check run on the
  server the visitor picks. Each server needs this same bot version (API has CORS on; limit with `CORS_ORIGIN`).
- Website shows how many numbers are connected: total in the top line + a small count under every server button (counts only, numbers are never shown publicly). The owner can see the actual numbers with `GET /sessions?key=ADMIN_KEY`.
- Website redesigned: keycap-style server buttons with LED status, 3D tilting card, logo in a turning neon ring. The previous design is kept as `public/classic.html`.
- Website round 2: moving neon grid floor, rising green embers, a light that runs around the card border, shining headline, floating logo, button shine. All motion switches off for people who set "reduce motion".
- Website: "Developer by MOHAMMAD RAHI" card with WhatsApp buttons (01711209381, 01733727775) and Telegram @Rahi_106; the header Telegram button also points to @Rahi_106 (env SITE_TELEGRAM overrides it).
- Website: developer photo (`public/developer.jpg`, square crop) shown in the developer card. Replace the file to change it.
- Website: music player (bottom-left). Put .mp3 files in `public/music/` and list them in `public/music.json` (see `public/music/README.txt`). Empty list = no player.
