package test;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.GameRule;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityPotionEffectEvent;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffect;

/** Disposable, loopback-only test server. Never package in AgentFriend. */
public final class RuinProbe extends JavaPlugin implements Listener {
    private static final List<String> SITES = List.of(
            "corsair_cove", "tide_sanctum", "sunken_dynasty", "frost_keep", "ember_foundry",
            "jungle_covenant", "sky_watch", "void_citadel", "deep_mineworks", "winter_manor");
    private final Map<UUID, String> tags = new LinkedHashMap<>();
    private final Map<String, LivingEntity> subjects = new LinkedHashMap<>();
    private int tick;

    @Override
    public void onEnable() {
        if (Bukkit.getPort() != 29868 || !"127.0.0.1".equals(Bukkit.getIp())
                || !"RUIN-QA-LOOPBACK".equals(Bukkit.getMotd())) {
            throw new IllegalStateException("test-only loopback");
        }
        Bukkit.getPluginManager().registerEvents(this, this);
        Bukkit.getScheduler().runTaskLater(this, this::invoke, 80);
    }

    private void track(String id, LivingEntity body) {
        if (!body.isValid()) throw new IllegalStateException("invalid subject " + id);
        body.setAI(false);
        body.setPersistent(true);
        body.setRemoveWhenFarAway(false);
        tags.put(body.getUniqueId(), id);
        subjects.put(id, body);
    }

    private void invoke() {
        try {
            if (!Bukkit.getOnlinePlayers().isEmpty()) throw new IllegalStateException("players online");
            World world = Bukkit.getWorlds().getFirst();
            world.setTime(18000);
            world.setGameRule(GameRule.DO_MOB_SPAWNING, false);
            world.setGameRule(GameRule.DO_DAYLIGHT_CYCLE, false);
            Location center = world.getSpawnLocation();
            var plugin = Bukkit.getPluginManager().getPlugin("MythicMobs");
            Object api = plugin.getClass().getMethod("getAPIHelper").invoke(plugin);
            var spawn = api.getClass().getMethod("spawnMythicMob", String.class, Location.class);
            for (int i = 0; i < SITES.size(); i++) {
                String id = SITES.get(i);
                int x = center.getBlockX() - 12 + (i % 4) * 8;
                int z = center.getBlockZ() - 8 + (i / 4) * 8;
                Location spot = new Location(world, x + .5, world.getHighestBlockYAt(x, z) + 1, z + .5);
                spot.getChunk().addPluginChunkTicket(this);
                LivingEntity mob = (LivingEntity) spawn.invoke(api, "QD_Ruin_" + id, spot);
                track(id, mob);
                mob.setHealth(mob.getHealth() - 6);
                getLogger().info("QA_SPAWN " + id + " " + mob.getType() + " " + mob.getHealth());
            }
            // A sentinel stands next to the first caster. It must remain alive and unaffected.
            Location witness = subjects.get(SITES.getFirst()).getLocation().add(1, 0, 0);
            track("bystander", world.spawn(witness, Villager.class));
            Bukkit.getScheduler().runTaskTimer(this, this::sample, 1, 1);
        } catch (Exception ex) {
            ex.printStackTrace();
            getLogger().warning("QA_FAILED");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void effect(EntityPotionEffectEvent event) {
        PotionEffect p = event.getNewEffect();
        String who = tags.get(event.getEntity().getUniqueId());
        if (p != null && who != null) {
            getLogger().info("QA_EFFECT " + tick + " " + who + " " + p.getType().getKey().getKey()
                    + " " + p.getDuration() + " " + p.getAmplifier() + " " + event.isCancelled());
        }
    }

    private void sample() {
        if (++tick == 660) {
            subjects.forEach((name, mob) -> getLogger().info("QA_FINAL " + name + " "
                    + mob.getHealth() + " " + mob.isValid()));
            getLogger().info("QA_COMPLETE");
        }
    }
}
