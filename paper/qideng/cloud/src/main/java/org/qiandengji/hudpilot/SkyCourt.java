package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.logging.Level;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.Vector;

/** Private sparring on the east court. Neither health pool is a Minecraft health attribute. */
final class SkyCourt implements Listener {
    private static final int HEALTH = 50, LIMIT = 90;
    private static final double CX = 50.5, CZ = 4.5;
    private static final String TRAINING = "m1_arena_dummy";

    private enum Guardian {
        HEAVY("heavy_greatsword", "重剑猛攻傀儡", "AGGRESSIVE_CHASE", Zombie.class,
            Material.NETHERITE_SWORD, Material.IRON_CHESTPLATE, Material.IRON_SWORD,
            58, 14, "重击前会停步蓄力，潜行格挡或退出红圈"),
        IRON("iron_counter", "盾反铁壁傀儡", "GUARD_COUNTER", WitherSkeleton.class,
            Material.SHIELD, Material.DIAMOND_CHESTPLATE, Material.TRIDENT,
            68, 16, "举盾时会反击，潜行命中可破盾两秒"),
        STAR("star_kite", "星法风筝傀儡", "KITE_RANGED", Skeleton.class,
            Material.BLAZE_ROD, Material.GOLDEN_CHESTPLATE, Material.BOW,
            48, 14, "星印锁定脚下，离开蓝圈后近身追击"),
        SHADOW("shadow_flank", "暗影背刺傀儡", "FLANK_BURST", Zombie.class,
            Material.CROSSBOW, Material.LEATHER_CHESTPLATE, Material.DIAMOND_SWORD,
            52, 18, "绕侧突袭，同一片紫圈内会有两次冲击");

        final String id, name, strategy, hint;
        final Class<? extends Mob> type;
        final Material icon, armor, hand;
        final int hp, elo;

        Guardian(String id, String name, String strategy, Class<? extends Mob> type, Material icon,
                 Material armor, Material hand, int hp, int elo, String hint) {
            this.id = id;
            this.name = name;
            this.strategy = strategy;
            this.type = type;
            this.icon = icon;
            this.armor = armor;
            this.hand = hand;
            this.hp = hp;
            this.elo = elo;
            this.hint = hint;
        }
    }

    private static final class Match {
        final Player player;
        final Mob body;
        final Guardian opponent;
        final BossBar bar = BossBar.bossBar(Component.empty(), 1, BossBar.Color.GREEN, BossBar.Overlay.PROGRESS);
        final long started = System.nanoTime();
        int hp = HEALTH, enemyHp, hits, age, nextHit, nextAttack = 30, impact, brokenUntil;
        boolean second;
        double markX, markZ, radius;

        Match(Player player, Mob body, Guardian opponent) {
            this.player = player;
            this.body = body;
            this.opponent = opponent;
            enemyHp = opponent.hp;
        }

        int seconds() { return (int) ((System.nanoTime() - started) / 1_000_000_000L); }
        boolean blocking() { return opponent == Guardian.IRON && age >= brokenUntil; }
    }

    private static final class Menu implements InventoryHolder {
        final Player owner;
        final Inventory inventory;
        boolean selected;

        Menu(Player owner) {
            this.owner = owner;
            inventory = Bukkit.createInventory(this, 27, Component.text("东斗技场 · 四守卫挑战", NamedTextColor.DARK_RED));
        }

        @Override public Inventory getInventory() { return inventory; }
    }

    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final Map<UUID, Match> players = new HashMap<>(), guardians = new HashMap<>();
    private final BukkitTask timer;
    private boolean closed;

    SkyCourt(SkyCity plugin, World sky, HubStore store) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        timer = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 2L, 2L);
    }

    private boolean ready(Player p) {
        return !closed && p.getWorld() == sky && p.isOnline() && !p.isDead() && p.isValid() && Session.ready(p);
    }

    private boolean eligible(Player p) {
        return ready(p) && (p.getGameMode() == GameMode.SURVIVAL || p.getGameMode() == GameMode.ADVENTURE)
            && !p.isInsideVehicle() && !p.isFlying() && !p.isGliding();
    }

    private boolean inside(Location loc) {
        return loc.getWorld() == sky && loc.getX() >= 40 && loc.getX() < 61
            && loc.getZ() >= -6 && loc.getZ() < 15 && loc.getY() >= 95 && loc.getY() < 116;
    }

    private static ItemStack icon(Material material, String name, String... lines) {
        ItemStack item = ItemStack.of(material);
        item.editMeta(meta -> {
            meta.displayName(Component.text(name, NamedTextColor.GOLD));
            meta.lore(java.util.Arrays.stream(lines)
                .map(line -> (Component) Component.text(line, NamedTextColor.GRAY)).toList());
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
        });
        return item;
    }

    void open(Player p) {
        if (!ready(p)) return;
        var menu = new Menu(p);
        int slot = 10;
        for (var g : Guardian.values()) {
            menu.inventory.setItem(slot++, icon(g.icon, g.name + " · " + g.hp + " 体力",
                g.hint, "每日首次战胜该守卫奖励 35 灯币、5 星徽", "积分 +" + g.elo + "，同日再胜仅作练习"));
        }
        var companion = store.getCompanion(p.getUniqueId());
        menu.inventory.setItem(15, icon(Material.NETHER_STAR, "擂台积分 " + (companion == null ? 1000 : companion.elo()),
            "限时 90 秒，虚拟体力 50，败北积分 −8", "空手也能近战，每半秒可命中一次", "走出擂台即可退出，不领取奖励"));
        menu.inventory.setItem(22, icon(Material.BARRIER, players.containsKey(p.getUniqueId()) ? "退出切磋" : "关闭"));
        p.openInventory(menu.inventory);
    }

    @EventHandler(ignoreCancelled = true)
    public void click(InventoryClickEvent e) {
        if (!(e.getView().getTopInventory().getHolder() instanceof Menu menu)) return;
        e.setCancelled(true);
        int slot = e.getRawSlot();
        if (menu.selected || menu.owner != e.getWhoClicked() || !ready(menu.owner)
                || !e.isLeftClick() || e.isShiftClick() || (slot != 22 && (slot < 10 || slot > 13))) return;
        menu.selected = true;
        Bukkit.getScheduler().runTask(plugin, () -> {
            Player p = menu.owner;
            if (!ready(p) || p.getOpenInventory().getTopInventory().getHolder() != menu) return;
            p.closeInventory();
            Match current = players.get(p.getUniqueId());
            if (slot == 22) {
                if (current != null) stop(current, "已退出切磋。");
            } else if (current != null) p.sendMessage("请先结束当前切磋。");
            else start(p, Guardian.values()[slot - 10]);
        });
    }

    @EventHandler public void drag(InventoryDragEvent e) {
        if (e.getView().getTopInventory().getHolder() instanceof Menu) e.setCancelled(true);
    }

    private boolean clear(int x, int y, int z) {
        return sky.isChunkLoaded(x >> 4, z >> 4) && sky.getBlockAt(x, y - 1, z).getType().isSolid()
            && sky.getBlockAt(x, y, z).isEmpty() && sky.getBlockAt(x, y + 1, z).isEmpty()
            && sky.getBlockAt(x, y + 2, z).isEmpty();
    }

    private void start(Player p, Guardian g) {
        if (!eligible(p) || sky.getDifficulty() == Difficulty.PEACEFUL || store.getProfile(p.getUniqueId()) == null) {
            p.sendMessage("请以生存或冒险模式步行入场，和平难度暂停切磋。");
            return;
        }
        // The v3 schematic's central gold block is at (50,95,4).
        if (!clear(50, 96, 4) || !clear(43, 96, 4)) {
            p.sendMessage("东斗技场尚未就绪，请靠近裁判艾伦后重试。");
            return;
        }
        Location entrance = new Location(sky, 43.5, 96, CZ, -90, 0);
        if (!p.teleport(entrance) || !eligible(p) || !inside(p.getLocation())) return;
        Mob body = sky.spawn(new Location(sky, CX, 96, CZ, 90, 0), g.type,
            CreatureSpawnEvent.SpawnReason.CUSTOM, false, mob -> {
                mob.setVisibleByDefault(false);
                mob.setPersistent(false);
                mob.setCanPickupItems(false);
                mob.setSilent(true);
                mob.setCollidable(false);
                mob.setAware(false);
                mob.addScoreboardTag("qd_sky_guardian");
                if (mob instanceof Zombie z) { z.setAdult(); z.setShouldBurnInDay(false); }
                if (mob instanceof AbstractSkeleton sk) sk.setShouldBurnInDay(false);
                mob.setCustomNameVisible(true);
                var gear = mob.getEquipment();
                gear.clear();
                gear.setHelmet(ItemStack.of(Material.DIAMOND_HELMET));
                gear.setChestplate(ItemStack.of(g.armor));
                gear.setLeggings(ItemStack.of(Material.IRON_LEGGINGS));
                gear.setBoots(ItemStack.of(Material.IRON_BOOTS));
                gear.setItemInMainHand(ItemStack.of(g.hand));
                if (g == Guardian.IRON) gear.setItemInOffHand(ItemStack.of(Material.SHIELD));
                for (var slot : List.of(EquipmentSlot.HAND, EquipmentSlot.OFF_HAND, EquipmentSlot.HEAD,
                        EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET)) gear.setDropChance(slot, 0);
            });
        if (!body.isValid() || !eligible(p)) {
            body.remove();
            p.sendMessage("守卫未能入场，本次挑战已取消。");
            return;
        }
        var m = new Match(p, body, g);
        players.put(p.getUniqueId(), m);
        guardians.put(body.getUniqueId(), m);
        label(m);
        p.showEntity(plugin, body);
        p.showBossBar(m.bar);
        p.sendMessage(Component.text("艾伦 · " + g.name + "入场！" + g.hint + "。", NamedTextColor.GOLD));
        p.sendMessage("空手左键近战，走出擂台退出。只消耗擂台体力。");
    }

    private static void label(Match m) {
        m.body.customName(Component.text(m.opponent.name + "  " + m.enemyHp + "/" + m.opponent.hp,
            NamedTextColor.RED));
    }

    private boolean valid(Match m) {
        return eligible(m.player) && m.body.isValid() && !m.body.isDead() && m.seconds() < LIMIT
            && inside(m.player.getLocation()) && inside(m.body.getLocation());
    }

    // Only a direct, uncancelled melee interaction with this exact body can score. Ignore real damage.
    @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
    public void hit(EntityDamageByEntityEvent e) {
        Match m = guardians.get(e.getEntity().getUniqueId());
        if (m == null) return;
        e.setCancelled(true);
        Player p = m.player;
        if (e.getDamager() != p || e.getCause() != EntityDamageEvent.DamageCause.ENTITY_ATTACK
                || m.age < m.nextHit || !valid(m) || !p.canSee(m.body)
                || p.getLocation().distanceSquared(m.body.getLocation()) > 3.5 * 3.5
                || !p.hasLineOfSight(m.body)) return;
        m.nextHit = m.age + 10;
        m.hits++;
        if (m.blocking() && p.isSneaking()) m.brokenUntil = m.age + 40;
        int strike = m.blocking() ? 2 : m.hits % 3 == 0 ? 10 : 7;
        int dealt = Math.min(m.enemyHp, strike + Math.clamp(SkyMenus.bonus(p), 0, 5));
        m.enemyHp -= dealt;
        if (m.blocking()) m.hp = Math.max(0, m.hp - 4);
        label(m);
        p.spawnParticle(Particle.CRIT, m.body.getLocation().add(0, 1.3, 0), 8, .25, .25, .25, .05);
        plugin.pack.flash(p,m.body.getLocation().add(0,1.2,0),m.hits%3==0?"sr_hit":"fx_hit");
        p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_CRIT, .55f, m.blocking() ? .55f : 1.1f);
        var profile = store.getProfile(p.getUniqueId());
        if (profile != null && profile.ftueStep() == 1 && m.hits == 3) {
            store.setFtueStep(p.getUniqueId(), 2);
            p.sendMessage("艾伦 · 三次命中！已完成擂台入门训练。");
        }
        progress(p, dealt);
        if (m.hp == 0 || m.enemyHp == 0) finish(m, m.hp > 0);
    }

    private void progress(Player p, int damage) {
        if (store.recordCommissionProgress(p.getUniqueId(), TRAINING, damage))
            p.sendMessage("每日试刀校验已达成，可向米娅交单。");
    }

    private void tick() {
        for (Match m : List.copyOf(players.values())) {
            if (!valid(m)) {
                stop(m, m.seconds() >= LIMIT ? "90 秒已到，切磋结束。" : "已离开东斗技场，切磋结束。");
                continue;
            }
            m.age += 2;
            if (m.impact == 0) approach(m);
            if (m.impact != 0) resolve(m);
            if (m.hp == 0) { finish(m, false); continue; }
            String cue = m.impact != 0 ? "离开光圈" : m.blocking() ? "潜行命中破盾" : "近战试招";
            m.bar.name(Component.text("东斗技场  ·  " + (LIMIT - m.seconds()) + " 秒  ·  体力 "
                + m.hp + "/" + HEALTH + "  ·  " + cue));
            m.bar.progress((float) m.hp / HEALTH);
            m.bar.color(m.impact != 0 ? BossBar.Color.RED : BossBar.Color.GREEN);
        }
    }

    private void approach(Match m) {
        var g = m.opponent;
        Location a = m.body.getLocation(), b = m.player.getLocation();
        double dx = b.getX() - a.getX(), dz = b.getZ() - a.getZ();
        double distance = Math.hypot(dx, dz);
        m.body.setRotation((float) Math.toDegrees(Math.atan2(-dx, dz)), 0);
        if (m.age >= m.nextAttack && (g == Guardian.STAR || distance <= 3.2) && m.body.hasLineOfSight(m.player)) {
            boolean follow = g == Guardian.STAR || g == Guardian.SHADOW;
            m.markX = follow ? b.getX() : a.getX();
            m.markZ = follow ? b.getZ() : a.getZ();
            m.radius = follow ? 2.25 : 3.5;
            m.impact = m.age + (g == Guardian.HEAVY ? 22 : 16);
            m.body.setVelocity(new Vector());
            m.player.playSound(m.player, Sound.BLOCK_NOTE_BLOCK_CHIME, .7f, 1.5f);
            return;
        }
        if (distance < .05 || !m.body.isOnGround()) return;
        // Horizontal movement only. The ranged guardian retreats, the flanker circles in alternately.
        double forward = distance > 1.65 ? .16 : 0;
        double side = 0;
        int sign = (m.age / 48) % 2 == 0 ? 1 : -1;
        if (g == Guardian.STAR) {
            forward = distance < 5 ? -.1 : distance > 8 ? .1 : 0;
            side = sign * .06;
        } else if (g == Guardian.SHADOW) {
            side = sign * .17;
        }
        double vx = (dx * forward - dz * side) / distance;
        double vz = (dz * forward + dx * side) / distance;
        if (Math.abs(a.getX() + vx * 2.5 - CX) > 9) vx = (CX - a.getX()) * .01;
        if (Math.abs(a.getZ() + vz * 2.5 - CZ) > 9) vz = (CZ - a.getZ()) * .01;
        m.body.setVelocity(new Vector(vx, 0, vz));
    }

    private void resolve(Match m) {
        Player p = m.player;
        if (m.age < m.impact) {
            if (m.age % 4 == 0) {
                var dust = new Particle.DustOptions(switch (m.opponent) {
                    case STAR -> Color.AQUA;
                    case SHADOW -> Color.FUCHSIA;
                    default -> Color.RED;
                }, 1.3f);
                for (int i = 0; i < 24; i++) {
                    double angle = i * Math.PI / 12;
                    p.spawnParticle(Particle.DUST, m.markX + Math.cos(angle) * m.radius, 96.15,
                        m.markZ + Math.sin(angle) * m.radius, 1, 0, 0, 0, 0, dust);
                }
            }
            return;
        }
        var loc = p.getLocation();
        boolean block = p.isSneaking() && m.opponent == Guardian.HEAVY;
        if (!block && Math.hypot(loc.getX() - m.markX, loc.getZ() - m.markZ) <= m.radius) {
            int cost = switch (m.opponent) {
                case HEAVY -> 20;
                case IRON -> 13;
                case STAR -> 12;
                case SHADOW -> 10;
            };
            m.hp = Math.max(0, m.hp - cost);
            p.sendActionBar(Component.text("擂台体力 −" + cost, NamedTextColor.RED));
            p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_STRONG, .65f, .8f);
        } else p.sendActionBar(Component.text(block ? "成功格挡" : "成功闪避", NamedTextColor.AQUA));
        if (m.opponent == Guardian.SHADOW && !m.second) {
            m.second = true;
            m.impact = m.age + 8;
        } else {
            m.impact = 0;
            m.second = false;
            m.nextAttack = m.age + 24;
        }
    }

    private void finish(Match m, boolean won) {
        if (!valid(m) || players.get(m.player.getUniqueId()) != m) { stop(m, "切磋已结束。"); return; }
        stop(m, null);
        Player p = m.player;
        UUID id = p.getUniqueId();
        Guardian g = m.opponent;
        UUID rival = UUID.nameUUIDFromBytes(("guardian:" + g.id).getBytes(StandardCharsets.UTF_8));
        int delta = -8;
        try {
            if (won) {
                String key = "arena:first:" + store.getProfile(id).lastEnergyDay() + ":" + id + ":" + g.id;
                var payment = store.applyCurrencyDeltaAtomic(id, 35, 5, "arena_win:" + g.id, key);
                if (payment == HubStore.CurrencyTxStatus.INSUFFICIENT_FUNDS)
                    throw new IllegalStateException("arena payment unavailable");
                delta = payment == HubStore.CurrencyTxStatus.SUCCESS ? g.elo : 0;
                progress(p, 60);
            }
            if (delta != 0) store.applyArenaOutcome(id, delta, won ? 10 : 0);
            String result = won ? "WIN" : "SAFE_STOP";
            String replay = "{\"guardian\":\"" + g.id + "\",\"strategy\":\"" + g.strategy
                + "\",\"durationSec\":" + m.seconds() + ",\"hits\":" + m.hits + ",\"result\":\"" + result + "\"}";
            store.recordArenaMatch(id, rival, "GUARDIAN_1V1", won ? "ATTACKER" : "DEFENDER", delta, replay);
            String message = !won ? "体力耗尽，安全退场。积分 −8。" : delta == 0 ? "再次胜出。今日已领取该守卫首胜奖励。"
                : "首胜！灯币 +35，星徽 +5，积分 +" + delta + "。";
            p.sendMessage(Component.text("艾伦 · " + g.name + " · " + message, NamedTextColor.GOLD));
        } catch (RuntimeException ex) {
            plugin.getLogger().log(Level.SEVERE, "Arena settlement needs review", ex);
            p.sendMessage("擂台结算未能确认，请联系管理员核对。");
        }
    }

    private void stop(Match m, String message) {
        if (m == null || !players.remove(m.player.getUniqueId(), m)) return;
        guardians.remove(m.body.getUniqueId(), m);
        m.player.hideBossBar(m.bar);
        if (m.body.isValid() && !m.body.isDead()) m.body.remove();
        if (message != null && ready(m.player)) m.player.sendMessage(message);
    }

    @EventHandler public void quit(PlayerQuitEvent e) { stop(players.get(e.getPlayer().getUniqueId()), null); }
    @EventHandler public void world(PlayerChangedWorldEvent e) { stop(players.get(e.getPlayer().getUniqueId()), null); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void travel(PlayerTeleportEvent e) {
        Match m = players.get(e.getPlayer().getUniqueId());
        if (m != null && !inside(e.getTo())) stop(m, "离开擂台，已结束切磋。");
    }
    @EventHandler(ignoreCancelled = true)
    public void damage(EntityDamageEvent e) {
        if (guardians.containsKey(e.getEntity().getUniqueId()) && !(e instanceof EntityDamageByEntityEvent))
            e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true)
    public void durability(PlayerItemDamageEvent e) {
        if (e.getPlayer().getWorld() == sky && players.containsKey(e.getPlayer().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true)
    public void projectile(ProjectileLaunchEvent e) {
        if (e.getEntity().getWorld() == sky && e.getEntity().getShooter() instanceof Entity from
                && (players.containsKey(from.getUniqueId()) || guardians.containsKey(from.getUniqueId())))
            e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void mount(EntityMountEvent e) {
        if (guardians.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void transform(EntityTransformEvent e) {
        if (guardians.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void target(EntityTargetLivingEntityEvent e) {
        if (guardians.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(priority = EventPriority.HIGHEST)
    public void death(EntityDeathEvent e) {
        Match m = guardians.get(e.getEntity().getUniqueId());
        if (m == null) return;
        e.getDrops().clear();
        e.setDroppedExp(0);
        stop(m, "守卫意外离场，切磋已取消。");
    }

    void close() {
        closed = true;
        timer.cancel();
        for (var m : List.copyOf(players.values())) stop(m, null);
    }
}
