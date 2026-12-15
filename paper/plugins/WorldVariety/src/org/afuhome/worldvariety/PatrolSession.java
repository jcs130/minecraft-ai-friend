package org.afuhome.worldvariety;

import com.google.gson.JsonObject;
import com.olencounters.encounter.EncounterDefinition;
import io.lumine.mythic.bukkit.MythicBukkit;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.inventory.ItemStack;

/** One scheduled field patrol. No structures, forced chunks, teleports or rollback. */
final class PatrolSession {
    final String id = UUID.randomUUID().toString();
    final Location center;
    final EncounterLead lead;
    private final EncounterDefinition definition;
    private final Set<UUID> members = new HashSet<>(), fought = new HashSet<>();
    private final Map<UUID, LivingEntity> enemies = new HashMap<>();
    private final long deadline;
    private final PatrolRoute publicStop;
    private long nextWave, unattended;
    private int wave;
    private boolean done;

    PatrolSession(EncounterDefinition definition, Location center, long now) {
        this.definition = definition;
        this.center = center.clone();
        publicStop = PatrolRoute.closest(this.center);
        var options = EncounterLead.options(definition.id());
        if (options.size()!=1) throw new IllegalArgumentException("unknown patrol");
        lead = options.getFirst();
        deadline = now + 15*60_000L;
    }

    private boolean near(Player p, int radius) {
        return p != null && p.isOnline() && p.getWorld() == center.getWorld()
                && p.getLocation().distanceSquared(center) <= (double)radius*radius;
    }

    int joinRadius() { return definition.joinRadius(); }

    boolean member(Player p) { return members.contains(p.getUniqueId()); }

    String joinIssue(Player p) {
        if (done || System.currentTimeMillis()>=deadline) return "expired";
        if (member(p)) return "already_joined";
        if (p.isDead() || p.getGameMode()!=GameMode.SURVIVAL || p.hasMetadata("NPC")) return "requires_live_player";
        if (p.getWorld()!=center.getWorld()) return "other_world";
        if (!near(p,definition.joinRadius())) return "outside_join_radius";
        return null;
    }

    boolean join(Player p) {
        return joinIssue(p)==null && members.add(p.getUniqueId());
    }

    boolean leave(Player p) { return members.remove(p.getUniqueId()); }

    private boolean present(Player p) {
        return near(p,64) && !p.isDead() && p.getGameMode()==GameMode.SURVIVAL && member(p);
    }

    private List<Player> audience() {
        return members.stream().map(Bukkit::getPlayer).filter(Objects::nonNull).toList();
    }

    void announce() {
        String line = "野外遭遇 · "+definition.name()+"  "+where()+"。";
        for (var player : center.getWorld().getPlayers()) {
            if (player.getGameMode()!=GameMode.SURVIVAL || player.hasMetadata("NPC")) continue;
            var nav=PatrolRoute.navigation(player,center,publicStop,false,joinIssue(player)==null,false);
            player.sendMessage(Component.text(line+PatrolRoute.hint(nav)+"。"+definition.joinRadius()+" 格内报名，64 格内迎战。", NamedTextColor.YELLOW)
                    .append(Component.text(" [查看]",NamedTextColor.AQUA)
                            .clickEvent(ClickEvent.runCommand("/mycli world events status"))));
        }
    }

    private String where() {
        return center.getWorld().getName()+" ("+center.getBlockX()+", "+center.getBlockY()+", "+center.getBlockZ()+")";
    }

    JsonObject describe(Player p) {
        JsonObject row = new JsonObject();
        row.addProperty("id",id);
        row.addProperty("profile",definition.id());
        row.addProperty("name",definition.name());
        row.addProperty("world",center.getWorld().getName());
        row.addProperty("worldKey",center.getWorld().getKey().toString());
        row.addProperty("x",center.getBlockX()); row.addProperty("y",center.getBlockY()); row.addProperty("z",center.getBlockZ());
        row.addProperty("phase",wave==0?"GATHERING":"ACTIVE");
        row.addProperty("wave",wave); row.addProperty("waves",definition.waves().size());
        row.addProperty("remainingEnemies",enemies.size());
        row.addProperty("expiresAt",deadline); row.addProperty("joinRadius",definition.joinRadius());
        row.addProperty("combatRadius",64); row.addProperty("joined",member(p));
        String issue=joinIssue(p);
        row.addProperty("canJoin",issue==null);
        if (issue!=null) row.addProperty("joinReason",issue);
        var nav=PatrolRoute.navigation(p,center,publicStop,member(p),issue==null,present(p));
        if ("requires_live_player".equals(issue) || "expired".equals(issue)) nav.addProperty("step","unavailable");
        row.add("navigation",nav);
        row.addProperty("remainingSeconds",Math.max(0L,(deadline-System.currentTimeMillis())/1000L));
        row.addProperty("contributed",fought.contains(p.getUniqueId()));
        row.addProperty("eligibleIfClearedNow",present(p) && fought.contains(p.getUniqueId()) && System.currentTimeMillis()<deadline && !done);
        row.addProperty("rewardRule","报名并实际造成伤害，清场时仍在 64 格内。每人面包×4、铁锭×2、绿宝石×1。");
        p.sendMessage("§6"+definition.name()+" §f"+where()+" §7"+(wave==0?"等待开战":"第 "+wave+"/2 波，余敌 "+enemies.size()));
        p.sendMessage("§7"+PatrolRoute.hint(nav)+"。剩余 "+row.get("remainingSeconds").getAsLong()+" 秒。");
        p.sendMessage("§7"+row.get("rewardRule").getAsString());
        if (issue!=null && !member(p)) {
            p.sendMessage("§e在 "+definition.joinRadius()+" 格内报名，靠近至 64 格开战。");
            return row;
        }
        String action=member(p)?"leave":"join";
        String label=member(p)?"[退出巡逻]":"[参加巡逻]";
        p.sendMessage(Component.text("步行到 96 格内报名，靠近至 64 格开战。",NamedTextColor.YELLOW)
                .append(Component.text(label,NamedTextColor.AQUA)
                        .clickEvent(ClickEvent.runCommand("/mycli world events "+action+" "+id))));
        return row;
    }

    boolean owns(Entity entity) {
        return entity != null && enemies.containsKey(entity.getUniqueId());
    }

    boolean mayFight(Entity entity) { return entity instanceof Player p && present(p); }

    void hit(Entity target, Entity source) {
        if (owns(target) && mayFight(source)) fought.add(source.getUniqueId());
    }

    void died(LivingEntity entity) {
        if (enemies.remove(entity.getUniqueId()) != null) {
            if (mayFight(entity.getKiller())) fought.add(entity.getKiller().getUniqueId());
            if (enemies.isEmpty() && wave == definition.waves().size()) close(System.currentTimeMillis()<deadline?"cleared":"expired");
        }
    }

    private List<Location> positions(List<Player> players, int needed) {
        var places = new ArrayList<Location>();
        World world = center.getWorld();
        int y = center.getBlockY();
        for (int[] offset : new int[][]{{-4,-3},{4,3},{0,4},{-4,4},{4,-4},{-1,-4}}) {
            int x=center.getBlockX()+offset[0], z=center.getBlockZ()+offset[1];
            if (!world.isChunkLoaded(x>>4,z>>4)) continue;
            for (int feet=y-1; feet<=y+1; feet++) {
                if (!world.getBlockAt(x,feet-1,z).getType().isSolid()
                        || !world.getBlockAt(x,feet,z).isPassable() || !world.getBlockAt(x,feet+1,z).isPassable()) continue;
                Location point = new Location(world,x+.5,feet,z+.5);
                if (players.stream().noneMatch(player -> player.getLocation().distanceSquared(point)<9)) places.add(point);
                break;
            }
            if (places.size()==needed) break;
        }
        return places;
    }

    boolean tick(long now) throws Exception {
        if (done) return false;
        if (now>=deadline) { close("expired"); return false; }
        for (var mob : enemies.values()) {
            if (!mob.isValid() || mob.getWorld()!=center.getWorld() || mob.getLocation().distanceSquared(center)>80*80) {
                close("mob_unavailable"); return false;
            }
        }
        var players = audience().stream().filter(this::present).toList();
        if (players.isEmpty()) {
            if (wave>0 && unattended==0) unattended=now;
            if (unattended!=0 && now-unattended>=20_000) { close("abandoned"); return false; }
            return true;
        }
        unattended = 0;
        if (!enemies.isEmpty()) return true;
        var step = definition.waves().get(wave);
        if (nextWave==0) {
            nextWave = now+step.delayTicks()*50;
            for (var player : players) player.sendMessage("§e即将出现第 "+(wave+1)+"/2 波 · "+step.name()+"。");
            return true;
        }
        if (now<nextWave) return true;
        String denier=EncounterSite.check(center,false);
        if (!EncounterSite.CLEAR.equals(denier)) { close("unsafe_site"); return false; }
        var spots = positions(center.getWorld().getPlayers(),step.mobCount());
        if (spots.size()!=step.mobCount()) { close("no_safe_spawn"); return false; }
        for (var point : spots) {
            Entity spawned=MythicBukkit.inst().getAPIHelper().spawnMythicMob(lead.enemy(wave),point);
            if (!(spawned instanceof Mob mob) || !mob.isValid()) throw new IllegalStateException("spawn_failed");
            mob.setPersistent(false);
            mob.setRemoveWhenFarAway(false);
            mob.setCanPickupItems(false);
            enemies.put(mob.getUniqueId(),mob);
            mob.setTarget(players.get((enemies.size()-1)%players.size()));
        }
        nextWave=0;
        wave++;
        return true;
    }

    void close(String reason) {
        if (done) return;
        done=true;
        for (var mob : List.copyOf(enemies.values())) if (mob.isValid()) mob.remove();
        enemies.clear();
        boolean cleared = "cleared".equals(reason);
        for (Player p : audience()) {
            boolean eligible = cleared && present(p) && fought.contains(p.getUniqueId());
            if (eligible) {
                // Preserve the server's SMALL personal bundle. No broadcast drops.
                var leftovers = p.getInventory().addItem(new ItemStack(Material.BREAD,4),
                        new ItemStack(Material.IRON_INGOT,2),new ItemStack(Material.EMERALD,1));
                for (var item : leftovers.values()) {
                    Item drop = p.getWorld().dropItem(p.getLocation(),item);
                    drop.setOwner(p.getUniqueId());
                }
                p.sendMessage("§a巡逻已清场，获得面包×4、铁锭×2、绿宝石×1。"
                        +(leftovers.isEmpty()?"":"背包已满，剩余物资在脚边，请及时拾取。"));
            } else p.sendMessage(cleared?"§e巡逻已清场。仅奖励在场且实际造成伤害的参战者。":"§7本次巡逻已中止，未结算。");
            JsonObject out = new JsonObject();
            out.addProperty("type","encounter_end"); out.addProperty("id",id); out.addProperty("profile",definition.id());
            out.addProperty("status",reason); out.addProperty("rewarded",eligible);
            EncounterLead.append(p,out,definition.id());
            if (p.getName().toLowerCase(Locale.ROOT).startsWith("ag_")) p.sendMessage("MC_WORLD "+out);
        }
        members.clear();
    }
}
