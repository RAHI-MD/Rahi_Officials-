// plugins/delgstatus.js — delete group status
//
//   .delgs                    reply to a status → delete it   |  no reply → delete my latest status in this group
//   .delgs all                delete every status I posted in this group
//   .gstatus delete [all]     same as above (handled in group.js)
//   .delallgs [all]           OWNER: delete my latest status in EVERY group  (all = every logged status)
//   .allgroupstatus delete    same as .delallgs (handled in allgroupstatus.js)
//
// Who can use it: .delgs → group admins / bot owner · .delallgs → bot owner only.
// Statuses posted by the bot are remembered in tmp/gstatus-store.json (lib/gstatusStore.js).
// To delete SOMEONE ELSE'S status, reply to it with .delgs — the bot must be admin.

import { Module } from "../lib/plugins.js";
import { deleteGroupStatusCommand, deleteAllGroupStatuses } from "../lib/gstatusStore.js";

Module({
  command: "delgs",
  package: "group",
  aliases: ["delgstatus", "gstatusdel", "delgroupstatus", "deletegs"],
  description: "Delete a group status (reply to it, or delete my latest)",
  usage: ".delgs | reply + .delgs | .delgs all",
})(async (message, match) => {
  try {
    await deleteGroupStatusCommand(message, match);
  } catch (err) {
    console.error("[delgs] error:", err?.message || err);
    await message.react("❌").catch(() => {});
    await message.send(`❌ _Failed: ${err?.message || err}_`).catch(() => {});
  }
});

Module({
  command: "delallgs",
  package: "owner",
  aliases: ["delallgstatus", "allgsdel", "gstatusalldel"],
  description: "Delete my group status in ALL groups",
  usage: ".delallgs | .delallgs all",
})(async (message, match) => {
  try {
    if (!(message.isFromMe || message.isfromMe))
      return message.send("❌ _Only the bot owner can use this command_");
    await deleteAllGroupStatuses(message, /^all$/i.test((match || "").trim()));
  } catch (err) {
    console.error("[delallgs] error:", err?.message || err);
    await message.react("❌").catch(() => {});
    await message.send(`❌ _Failed: ${err?.message || err}_`).catch(() => {});
  }
});
