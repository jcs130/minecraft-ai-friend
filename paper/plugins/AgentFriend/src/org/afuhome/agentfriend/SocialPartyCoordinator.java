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
    private final Map<UUID, String> readyState = new HashMap<>();
    private final Map<UUID, Long> lastGatherAt = new HashMap<>();

    SocialPartyCoordinator(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        readyState.remove(event.getPlayer().getUniqueId());
        lastGatherAt.remove(event.getPlayer().getUniqueId());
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
                err.addProperty("message", "用法：/mycli social party status|create|invite <玩家>|accept [邀请编号]|decline [邀请编号]|leave|ready [on|off]|gather [arena|camp|here] [--json]");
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
        if (plugin.nativeRpg() == null || !plugin.nativeRpg().selected()) {
            unavailable(p, json);
            return;
        }
        String[] guildPartyArgs = new String[forwarded.length + 2];
        guildPartyArgs[0] = "guild";
        guildPartyArgs[1] = "party";
        System.arraycopy(forwarded, 0, guildPartyArgs, 2, forwarded.length);
        plugin.nativeRpg().route(p, guildPartyArgs);
    }

    /** Route is only command consumption. Only the native manager can attest to a transition. */
    void confirmed(Player p, JsonObject proof) {
        if (!proof.has("verified") || !proof.get("verified").getAsBoolean()
                || !p.getUniqueId().toString().equals(proof.get("actorUuid").getAsString())) return;
        String verb = proof.get("action").getAsString();
        String partyId = proof.get("partyId").getAsString();
        JsonObject ev = proof.deepCopy();
        ev.addProperty("schemaVersion", 1);
        switch (verb) {
            case "invite" -> {
                Player to = Bukkit.getPlayer(UUID.fromString(proof.get("targetUuid").getAsString()));
                if (to == null || !to.isOnline() || proof.get("expiresAt").getAsLong() <= System.currentTimeMillis()) return;
                String key = proof.get("inviteId").getAsString();
                ev.addProperty("event", "party_invite");
                ev.addProperty("fromUuid", p.getUniqueId().toString());
                ev.addProperty("fromName", p.getName());
                ev.addProperty("toUuid", to.getUniqueId().toString());
                ev.addProperty("toName", to.getName());
                ev.addProperty("acceptCommand", "/mycli social party accept " + key + " --json");
                ev.addProperty("declineCommand", "/mycli social party decline " + key + " --json");
                to.sendMessage("MC_PARTY_EVENT " + ev);
            }
            case "accept" -> {
                readyState.remove(p.getUniqueId());
                broadcastPartyEvent(p, "party_member_joined", p.getName() + " 加入了队伍。", ev);
            }
            case "decline" -> {
                Player from = Bukkit.getPlayer(UUID.fromString(proof.get("inviterUuid").getAsString()));
                if (from != null && from.isOnline() && partyId.equals(partyId(nativeParty(from)))) {
                    ev.addProperty("event", "party_invite_declined");
                    ev.addProperty("actorName", p.getName());
                    from.sendMessage("MC_PARTY_EVENT " + ev);
                }
            }
            case "leave", "create" -> readyState.remove(p.getUniqueId());
            case "kick" -> readyState.remove(UUID.fromString(proof.get("targetUuid").getAsString()), partyId);
            case "disband" -> readyState.values().removeIf(partyId::equals);
            default -> {return;}
        }
        if (plugin.socialFeed() != null && Set.of("create", "invite", "accept", "leave").contains(verb)) {
            JsonObject detail = new JsonObject();
            detail.addProperty("verb", verb);
            detail.add("eventId", proof.get("eventId"));
            plugin.socialFeed().record("party", verb, p.getUniqueId(), p.getName(), null, null,
                    p.getName() + " 完成了队伍操作：" + verb, detail);
        }
    }

    private static String partyId(JsonObject party) {
        return party.has("partyId") && party.get("partyId").isJsonPrimitive() ? party.get("partyId").getAsString() : "";
    }

    private static void unavailable(Player p, boolean json) {
        JsonObject err = new JsonObject();
        err.addProperty("schemaVersion", 1);
        err.addProperty("success", false);
        err.addProperty("available", false);
        err.addProperty("reason", "service_unavailable");
        err.addProperty("message", "暂不能确认原生队伍，请稍后查询。");
        p.sendMessage(json ? "MC_PARTY_STATE " + err : "§e" + err.get("message").getAsString());
    }

    private static boolean canRead(Player p, JsonObject party, boolean json) {
        if (party.has("available") && party.get("available").getAsBoolean()
                && party.has("inParty") && (!party.get("inParty").getAsBoolean() || !partyId(party).isBlank())) return true;
        unavailable(p, json);
        return false;
    }

    private void handleReady(Player p, String[] args, int subIndex, boolean json) {
        JsonObject party = nativeParty(p);
        if (!canRead(p, party, json)) return;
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
            next = !partyId(party).equals(readyState.get(p.getUniqueId()));
        }
        if (next) readyState.put(p.getUniqueId(), partyId(party)); else readyState.remove(p.getUniqueId());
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
        if (!canRead(p, party, json)) return;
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
        ev.addProperty("partyId", partyId(party));
        ev.addProperty("at", now);
        ev.addProperty("eventId", UUID.randomUUID().toString());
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
            JsonObject detail = new JsonObject();
            detail.add("eventId", ev.get("eventId"));
            plugin.socialFeed().record("party", "gather", p.getUniqueId(), p.getName(), null, null,
                    p.getName() + " 向队伍发起了集结", detail);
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
        JsonObject party = nativeParty(p);
        if (!canRead(p, party, json)) return;
        JsonObject out = enrichedState(p, party);
        out.addProperty("success", true);
        out.addProperty("action", "status");
        if (json) {
            p.sendMessage("MC_PARTY_STATE " + out);
            return;
        }
        if (out.has("pendingInvite") && out.get("pendingInvite").isJsonObject()) {
            JsonObject pending = out.getAsJsonObject("pendingInvite");
            p.sendMessage("§b收到 " + pending.get("inviter").getAsString() + " 的队伍邀请。可在队伍菜单接受或拒绝。");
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
            boolean isReady = member != null && member.isOnline() && partyId(party).equals(readyState.get(uid));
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
        broadcastPartyEvent(actor, eventType, text, new JsonObject());
    }

    private void broadcastPartyEvent(Player actor, String eventType, String text, JsonObject ev) {
        JsonObject party = nativeParty(actor);
        if (!party.has("inParty") || !party.get("inParty").getAsBoolean()) return;
        if (ev.has("partyId") && !partyId(party).equals(partyId(ev))) return;
        ev.addProperty("partyId", partyId(party));
        if (!ev.has("eventId")) ev.addProperty("eventId", UUID.randomUUID().toString());
        ev.addProperty("schemaVersion", 1);
        ev.addProperty("event", eventType);
        ev.addProperty("actorUuid", actor.getUniqueId().toString());
        ev.addProperty("actorName", actor.getName());
        ev.addProperty("message", text);
        if (!ev.has("at")) ev.addProperty("at", System.currentTimeMillis());
        for (Player member : onlinePartyMembers(party)) {
            member.sendMessage("MC_PARTY_EVENT " + ev);
            if (!member.getUniqueId().equals(actor.getUniqueId())) {
                member.sendMessage("§b[队伍] " + text);
            }
        }
    }
}
