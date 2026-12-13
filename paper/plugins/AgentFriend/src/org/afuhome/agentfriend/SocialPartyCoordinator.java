package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;

/** Lightweight ready/gathering coordinator layered cleanly over native VortexRPG expedition parties. */
final class SocialPartyCoordinator implements Listener {
    private final AgentFriendPlugin plugin;
    private final Map<UUID, Boolean> readyState = new HashMap<>();
    private final Map<UUID, Long> lastGatherAt = new HashMap<>();

    SocialPartyCoordinator(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        readyState.remove(event.getPlayer().getUniqueId());
    }

    void command(Player p, String[] raw, int subIndex) {
        boolean json = Arrays.asList(raw).contains("--json");
        String[] args = Arrays.stream(raw).filter(s -> !s.equals("--json")).toArray(String[]::new);
        String action = args.length > subIndex ? args[subIndex].toLowerCase(Locale.ROOT) : "status";
        switch (action) {
            case "status" -> emitStatus(p, json);
            case "ready" -> handleReady(p, args, subIndex, json);
            case "gather", "rally" -> handleGather(p, args, subIndex, json);
            case "create", "invite", "accept", "decline", "leave", "kick", "disband" -> delegateNativeParty(p, args, subIndex, json);
            default -> {
                JsonObject err = new JsonObject();
                err.addProperty("schemaVersion", 1);
                err.addProperty("success", false);
                err.addProperty("reason", "usage");
                err.addProperty("message", "用法：/mycli social party status|create|invite <玩家>|accept [队长]|decline|leave|ready [on|off]|gather [arena|camp|here] [--json]");
                if (json) p.sendMessage("MC_PARTY_STATE " + err);
                else p.sendMessage("§e" + err.get("message").getAsString());
            }
        }
    }

    private void delegateNativeParty(Player p, String[] args, int subIndex, boolean json) {
        String[] forwarded = Arrays.copyOfRange(args, subIndex, args.length);
        if (json) {
            forwarded = Arrays.copyOf(forwarded, forwarded.length + 1);
            forwarded[forwarded.length - 1] = "--json";
        }
        String verb = args[subIndex].toLowerCase(Locale.ROOT);
        if (verb.equals("leave") || verb.equals("disband")) {
            readyState.remove(p.getUniqueId());
        }
        if (plugin.nativeRpg() != null && plugin.nativeRpg().selected()) {
            String[] guildPartyArgs = new String[forwarded.length + 2];
            guildPartyArgs[0] = "guild";
            guildPartyArgs[1] = "party";
            System.arraycopy(forwarded, 0, guildPartyArgs, 2, forwarded.length);
            plugin.nativeRpg().route(p, guildPartyArgs);
        } else {
            p.sendMessage("§e原生组队服务未启用。");
            return;
        }
        // Emit lightweight structured event for invite/accept so both agents can update social state.
        if (verb.equals("invite") && args.length > subIndex + 1) {
            Player invitee = Bukkit.getPlayerExact(args[subIndex + 1]);
            if (invitee != null && invitee.isOnline()) {
                JsonObject ev = new JsonObject();
                ev.addProperty("schemaVersion", 1);
                ev.addProperty("event", "party_invite");
                ev.addProperty("fromUuid", p.getUniqueId().toString());
                ev.addProperty("fromName", p.getName());
                ev.addProperty("toUuid", invitee.getUniqueId().toString());
                ev.addProperty("toName", invitee.getName());
                ev.addProperty("acceptCommand", "/mycli social party accept --json");
                invitee.sendMessage("MC_PARTY_EVENT " + ev);
            }
        } else if (verb.equals("accept")) {
            broadcastPartyEvent(p, "party_member_joined", p.getName() + " 加入了队伍。");
        }
        if (plugin.socialFeed() != null && Set.of("create", "invite", "accept", "leave").contains(verb)) {
            JsonObject detail = new JsonObject();
            detail.addProperty("verb", verb);
            if (args.length > subIndex + 1) detail.addProperty("target", args[subIndex + 1]);
            plugin.socialFeed().record("party", verb, p.getUniqueId(), p.getName(), null, null,
                    p.getName() + " 执行了队伍操作：" + verb, detail);
        }
    }

    private void handleReady(Player p, String[] args, int subIndex, boolean json) {
        JsonObject party = nativeParty(p);
        if (!party.has("inParty") || !party.get("inParty").getAsBoolean()) {
            JsonObject err = new JsonObject();
            err.addProperty("schemaVersion", 1);
            err.addProperty("success", false);
            err.addProperty("reason", "not_in_party");
            err.addProperty("message", "当前不在队伍中；先 /mycli social party create 或 accept 组队。");
            if (json) p.sendMessage("MC_PARTY_STATE " + err);
            else p.sendMessage("§e" + err.get("message").getAsString());
            return;
        }
        boolean next;
        if (args.length > subIndex + 1) {
            String flag = args[subIndex + 1].toLowerCase(Locale.ROOT);
            next = Set.of("on", "true", "1", "yes").contains(flag);
        } else {
            next = !readyState.getOrDefault(p.getUniqueId(), false);
        }
        readyState.put(p.getUniqueId(), next);
        JsonObject enriched = enrichedState(p, party);
        enriched.addProperty("success", true);
        enriched.addProperty("action", "ready");
        enriched.addProperty("selfReady", next);
        broadcastPartyEvent(p, "party_ready_changed", p.getName() + (next ? " 已准备就绪" : " 取消了准备状态")
                + "（全队就绪：" + enriched.get("readyCount").getAsInt() + "/" + enriched.get("memberCount").getAsInt() + "）");
        if (json) p.sendMessage("MC_PARTY_STATE " + enriched);
        else p.sendMessage("§a[队伍准备] " + (next ? "已标记为就绪" : "已取消就绪")
                + "（" + enriched.get("readyCount").getAsInt() + "/" + enriched.get("memberCount").getAsInt() + "）。");
    }

    private void handleGather(Player p, String[] args, int subIndex, boolean json) {
        JsonObject party = nativeParty(p);
        if (!party.has("inParty") || !party.get("inParty").getAsBoolean()) {
            JsonObject err = new JsonObject();
            err.addProperty("schemaVersion", 1);
            err.addProperty("success", false);
            err.addProperty("reason", "not_in_party");
            err.addProperty("message", "当前不在队伍中；先组队后再发起集结。");
            if (json) p.sendMessage("MC_PARTY_STATE " + err);
            else p.sendMessage("§e" + err.get("message").getAsString());
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastGatherAt.getOrDefault(p.getUniqueId(), 0L) < 15_000L) {
            JsonObject err = new JsonObject();
            err.addProperty("schemaVersion", 1);
            err.addProperty("success", false);
            err.addProperty("reason", "rate_limited");
            err.addProperty("message", "集结信号每 15 秒最多发送一次。");
            if (json) p.sendMessage("MC_PARTY_STATE " + err);
            else p.sendMessage("§e集结信号冷却中（15秒）。");
            return;
        }
        lastGatherAt.put(p.getUniqueId(), now);
        String goal = args.length > subIndex + 1 ? args[subIndex + 1].toLowerCase(Locale.ROOT) : "here";
        Location at = p.getLocation();
        String tpCommand = goal.equals("arena") ? "/mycli goto arena" : "/mycli locate tp " + p.getName() + " --json";
        JsonObject ev = new JsonObject();
        ev.addProperty("schemaVersion", 1);
        ev.addProperty("event", "party_gather");
        ev.addProperty("leaderUuid", p.getUniqueId().toString());
        ev.addProperty("leaderName", p.getName());
        ev.addProperty("goal", goal);
        ev.addProperty("world", at.getWorld().getName());
        ev.addProperty("dimension", at.getWorld().getKey().toString());
        ev.addProperty("x", Math.round(at.getX() * 10.0) / 10.0);
        ev.addProperty("y", Math.round(at.getY() * 10.0) / 10.0);
        ev.addProperty("z", Math.round(at.getZ() * 10.0) / 10.0);
        ev.addProperty("joinCommand", tpCommand);
        ev.addProperty("readyCommand", "/mycli social party ready on --json");
        int notified = 0;
        for (Player member : onlinePartyMembers(party)) {
            member.sendMessage("§b[队伍集结] " + p.getName() + " 发起集结（目标：" + goal + "）；传送：" + tpCommand + "，就绪后输入 /mycli social party ready on");
            member.sendMessage("MC_PARTY_EVENT " + ev);
            notified++;
        }
        if (plugin.socialFeed() != null) {
            plugin.socialFeed().record("party", "gather", p.getUniqueId(), p.getName(), null, null,
                    p.getName() + " 向队伍发起了集结（" + goal + "）", ev);
        }
        JsonObject out = enrichedState(p, party);
        out.addProperty("success", true);
        out.addProperty("action", "gather");
        out.addProperty("notifiedMembers", notified);
        out.add("gathering", ev);
        if (json) p.sendMessage("MC_PARTY_STATE " + out);
        else p.sendMessage("§a[队伍集结] 已向 " + notified + " 位在线队员发出集结坐标与传送指令。");
    }

    private void emitStatus(Player p, boolean json) {
        JsonObject out = enrichedState(p, nativeParty(p));
        out.addProperty("success", true);
        out.addProperty("action", "status");
        if (json) {
            p.sendMessage("MC_PARTY_STATE " + out);
            return;
        }
        if (!out.get("inParty").getAsBoolean()) {
            p.sendMessage("§7当前未组队。建队：/mycli social party create；邀请：/mycli social party invite <玩家名>；集结支援：/mycli locate tp <名字>。");
            return;
        }
        p.sendMessage("§6【冒险小队状态】成员 " + out.get("memberCount").getAsInt()
                + " 人（就绪 " + out.get("readyCount").getAsInt() + "/" + out.get("memberCount").getAsInt()
                + "，随行伙伴 " + out.get("companionCount").getAsInt() + " 位）");
        for (JsonElement el : out.getAsJsonArray("roster")) {
            JsonObject m = el.getAsJsonObject();
            String comp = m.has("companion") && m.get("companion").isJsonObject()
                    ? (" + 伙伴[" + m.getAsJsonObject("companion").get("name").getAsString() + "]") : "";
            p.sendMessage("  §f" + m.get("name").getAsString()
                    + (m.get("ready").getAsBoolean() ? " §a[就绪]" : " §7[未就绪]")
                    + " §7" + m.get("dimension").getAsString() + comp);
        }
    }

    private JsonObject nativeParty(Player p) {
        return plugin.nativeRpg() != null ? plugin.nativeRpg().party(p) : new JsonObject();
    }

    private List<Player> onlinePartyMembers(JsonObject party) {
        List<Player> list = new ArrayList<>();
        if (party == null || !party.has("members") || !party.get("members").isJsonArray()) return list;
        for (JsonElement el : party.getAsJsonArray("members")) {
            try {
                Player member = Bukkit.getPlayer(UUID.fromString(el.getAsString()));
                if (member != null && member.isOnline()) list.add(member);
            } catch (RuntimeException ignored) {}
        }
        return list;
    }

    private JsonObject enrichedState(Player p, JsonObject party) {
        JsonObject out = party == null ? new JsonObject() : party.deepCopy();
        out.addProperty("schemaVersion", 1);
        boolean inParty = out.has("inParty") && out.get("inParty").getAsBoolean();
        out.addProperty("inParty", inParty);
        JsonArray roster = new JsonArray();
        int readyCount = 0;
        int companionCount = 0;
        Set<UUID> memberIds = new HashSet<>();
        if (inParty && out.has("members") && out.get("members").isJsonArray()) {
            for (JsonElement el : out.getAsJsonArray("members")) {
                try { memberIds.add(UUID.fromString(el.getAsString())); } catch (RuntimeException ignored) {}
            }
        }
        for (UUID uid : memberIds) {
            Player member = Bukkit.getPlayer(uid);
            JsonObject row = new JsonObject();
            row.addProperty("uuid", uid.toString());
            row.addProperty("online", member != null && member.isOnline());
            row.addProperty("name", member != null ? member.getName() : uid.toString());
            boolean isReady = Boolean.TRUE.equals(readyState.get(uid));
            if (isReady) readyCount++;
            row.addProperty("ready", isReady);
            if (member != null && member.isOnline()) {
                row.addProperty("dimension", member.getWorld().getKey().toString());
                Location loc = member.getLocation();
                JsonArray pos = new JsonArray();
                pos.add(Math.round(loc.getX() * 10.0) / 10.0);
                pos.add(Math.round(loc.getY() * 10.0) / 10.0);
                pos.add(Math.round(loc.getZ() * 10.0) / 10.0);
                row.add("position", pos);
                row.addProperty("health", Math.round(member.getHealth() * 10.0) / 10.0);
                row.addProperty("maxHealth", Math.round(member.getMaxHealth() * 10.0) / 10.0);
                String compJson = CompanionTravelAccess.viewerCompanionSummary(member);
                if (compJson != null && !compJson.isBlank()) {
                    try {
                        JsonObject comp = JsonParser.parseString(compJson).getAsJsonObject();
                        row.add("companion", comp);
                        if (comp.has("loaded") && comp.get("loaded").getAsBoolean()) companionCount++;
                    } catch (RuntimeException ignored) {}
                }
            } else {
                row.addProperty("dimension", "offline");
            }
            roster.add(row);
        }
        out.add("roster", roster);
        out.addProperty("memberCount", memberIds.size());
        out.addProperty("readyCount", readyCount);
        out.addProperty("allReady", inParty && !memberIds.isEmpty() && readyCount == memberIds.size());
        out.addProperty("companionCount", companionCount);
        out.addProperty("nextReadyCommand", "/mycli social party ready on --json");
        out.addProperty("nextGatherCommand", "/mycli social party gather here --json");
        return out;
    }

    private void broadcastPartyEvent(Player actor, String eventType, String text) {
        JsonObject party = nativeParty(actor);
        if (!party.has("inParty") || !party.get("inParty").getAsBoolean()) return;
        JsonObject ev = new JsonObject();
        ev.addProperty("schemaVersion", 1);
        ev.addProperty("event", eventType);
        ev.addProperty("actorUuid", actor.getUniqueId().toString());
        ev.addProperty("actorName", actor.getName());
        ev.addProperty("message", text);
        ev.addProperty("at", System.currentTimeMillis());
        for (Player member : onlinePartyMembers(party)) {
            member.sendMessage("MC_PARTY_EVENT " + ev);
            if (!member.getUniqueId().equals(actor.getUniqueId())) {
                member.sendMessage("§b[队伍] " + text);
            }
        }
    }
}
