// plugins/loginmsg.js — .loginmsg : preview / resend the "bot connected" message to your DM
import { Module } from "../lib/plugins.js";
import { sendLoginMsg } from "../lib/loginmsg.js";
import { jidNormalizedUser } from "@whiskeysockets/baileys";

Module({
  command: "loginmsg",
  aliases: ["welcomemsg"],
  package: "owner",
  description: "Send the bot-connected (login) message to your DM",
})(async (message) => {
  if (!message.isFromMe) return;
  const jid = jidNormalizedUser(message.conn.user.id);
  const num = jid.split("@")[0];
  await sendLoginMsg(message.conn, jid, num);
  if (message.from !== jid) await message.send("✅ _Login message sent to your DM_");
});
