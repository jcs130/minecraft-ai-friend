package org.qiandengji.hudpilot;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Difficulty;
import org.bukkit.GameMode;
import org.bukkit.GameRules;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Interaction;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.Transformation;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/**
 * Pure Paper controller for Cloud City P1/P2 zero-command landmarks,
 * config-driven coordinates, multi-world isolated Sky-Dive, Cloud Compass,
 * and native 27-slot Chest GUIs.
 */
public final class HubWorldController implements Listener, CommandExecutor, TabCompleter {
    private static final long BLESSING_DURATION_MS = 30L * 60L * 1000L;
    private static final long SKYDIVE_COOLDOWN_MS = 2500L;
    private static final long INTERACT_DEBOUNCE_MS = 350L;

    private record CommissionHolder(UUID owner) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record StargazeHolder(UUID owner) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private final QiandengHudPlugin plugin;
    private final HubConfig config;
    private final ContentRegistry contentRegistry;
    private final HubStore store;
    private final SafeDeliveryService safeDelivery;
    private final CombatEngine combatEngine;
    private HubGameplayMenus gameplayMenus;
    private final NamespacedKey keySpecialItem;

    private final List<Entity> landmarkEntities = new ArrayList<>();
    private final Map<UUID, String> interactActions = new HashMap<>();
    private final List<ItemDisplay> spinningDisplays = new ArrayList<>();
    private final Map<UUID, Long> lastSkydiveMs = new HashMap<>();
    private final Map<UUID, Long> lastInteractMs = new HashMap<>();
    private BukkitTask landmarkAnimTask;

    public HubWorldController(QiandengHudPlugin plugin, HubConfig config, ContentRegistry contentRegistry,
                              HubStore store, SafeDeliveryService safeDelivery, CombatEngine combatEngine) {
        this.plugin = plugin;
        this.config = config;
        this.contentRegistry = contentRegistry;
        this.store = store;
        this.safeDelivery = safeDelivery;
        this.combatEngine = combatEngine;
        this.keySpecialItem = new NamespacedKey(plugin, "special_item");
    }

    public void setGameplayMenus(HubGameplayMenus gameplayMenus) {
        this.gameplayMenus = gameplayMenus;
    }

    public void initializeWorld() {
        World world = config.resolveHubWorld();
        if (world == null) return;
        if (config.manageGamerules()) {
            if (world.getDifficulty() == Difficulty.PEACEFUL) {
                world.setDifficulty(Difficulty.NORMAL);
            }
            world.setGameRule(GameRules.FALL_DAMAGE, false);
            world.setGameRule(GameRules.FIRE_SPREAD_RADIUS_AROUND_PLAYER, 0); // formerly doFireTick=false
            world.setGameRule(GameRules.KEEP_INVENTORY, true);
            world.setGameRule(GameRules.SPAWN_MOBS, false);
        }
        Bukkit.getScheduler().runTaskLater(plugin, this::spawnHubLandmarks, 20L);
    }

    public Location getSouthBridgeSpawn(World world) {
        World target = world != null ? world : config.resolveHubWorld();
        return config.southBridgeSpawn().toLocation(target);
    }

    public Location getPlazaSpawn(World world) {
        World target = world != null ? world : config.resolveHubWorld();
        return config.plazaSpawn().toLocation(target);
    }

    public ItemStack createCloudCompass() {
        ItemStack compass = new ItemStack(Material.RECOVERY_COMPASS);
        ItemMeta meta = compass.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§6✦ 云城罗盘 §7(右键打开)").decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(
                    Component.text("§7打开 3 标签星光罗盘界面（角色 / 女仆 / 日常与设置）").decoration(TextDecoration.ITALIC, false),
                    Component.text("§7持有罗盘或空手时底部切换日常探索状态条").decoration(TextDecoration.ITALIC, false)
            ));
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_ENCHANTS);
            meta.getPersistentDataContainer().set(keySpecialItem, PersistentDataType.STRING, "cloud_compass");
            compass.setItemMeta(meta);
        }
        return compass;
    }

    public boolean isCloudCompass(ItemStack stack) {
        if (stack == null || !stack.hasItemMeta()) return false;
        Material type = stack.getType();
        if (type != Material.RECOVERY_COMPASS && type != Material.COMPASS) return false;
        String val = stack.getItemMeta().getPersistentDataContainer().get(keySpecialItem, PersistentDataType.STRING);
        return "cloud_compass".equals(val);
    }

    public void ensureCloudCompass(Player player) {
        PlayerInventory inv = player.getInventory();
        for (int i = 0; i < 36; i++) {
            ItemStack cur = inv.getItem(i);
            if (isCloudCompass(cur)) {
                if (cur.getType() != Material.RECOVERY_COMPASS) {
                    inv.setItem(i, createCloudCompass());
                }
                return;
            }
        }
        ItemStack existing8 = inv.getItem(8);
        if (existing8 != null && !existing8.getType().isAir()) {
            int freeSlot = -1;
            for (int i = 0; i < 36; i++) {
                if (i == 8) continue;
                ItemStack cur = inv.getItem(i);
                if (cur == null || cur.getType().isAir()) {
                    freeSlot = i;
                    break;
                }
            }
            if (freeSlot >= 0) {
                inv.setItem(freeSlot, existing8);
            } else {
                inv.addItem(existing8);
            }
        }
        inv.setItem(8, createCloudCompass());
    }

    public void onPlayerEnterHub(Player player, HubStore.PlayerProfile profile) {
        ensureCloudCompass(player);
        World hubWorld = config.resolveHubWorld();
        if (hubWorld == null) return;
        if (profile.ftueStep() == 0 && config.isHubWorld(player.getWorld())) {
            Location bridgeLoc = getSouthBridgeSpawn(hubWorld);
            if (player.getLocation().distanceSquared(bridgeLoc) > 64.0 * 64.0) {
                player.setFallDistance(0f);
                player.teleport(bridgeLoc);
            }
            player.sendMessage(Component.text(
                    "✦ 欢迎来到栖灯云城！前方南引桥接引官「林汐」正等候着你（或随时右键第 9 格云城罗盘）。",
                    NamedTextColor.AQUA));
        }
        String currentVersion = config.serverVersion();
        if (currentVersion != null && !currentVersion.equals(profile.lastSeenVersion())) {
            player.sendMessage(Component.text(
                    "✦ 云城已更新至 v" + currentVersion + "！输入 /mycli changelog 查看本次居民更新日志。",
                    NamedTextColor.GOLD));
            store.markVersionSeen(player.getUniqueId(), currentVersion);
        }
        int inboxCount = store.countUnclaimedInbox(player.getUniqueId());
        if (inboxCount > 0) {
            player.sendMessage(Component.text(
                    "✦ 你的 /inbox 待领邮箱共有 " + inboxCount + " 件暂存物品可领取。",
                    NamedTextColor.YELLOW));
        }
    }

    public synchronized void spawnHubLandmarks() {
        cleanupLandmarks();
        World world = config.resolveHubWorld();
        if (world == null) return;

        for (HubConfig.LandmarkSpec lm : config.landmarks().values()) {
            if (!lm.enabled()) continue;
            Location pointLoc = lm.point().toLocation(world);
            if ("NPC".equals(lm.kind())) {
                spawnNpc(world, pointLoc, parseProfession(lm.appearance()), lm.title(), lm.subtitle(), lm.id());
            } else {
                Material iconMat = Material.matchMaterial(lm.appearance());
                if (iconMat == null) iconMat = Material.AMETHYST_CLUSTER;
                spawnBeaconPedestal(world, pointLoc, iconMat, lm.title(), lm.subtitle(), lm.id(), lm.scale());
            }
        }

        if (combatEngine != null) {
            combatEngine.spawnArenaDummies(
                    world,
                    config.dummyArm0().toLocation(world),
                    config.dummyArm100().toLocation(world)
            );
        }

        final int[] tick = {0};
        landmarkAnimTask = Bukkit.getScheduler().runTaskTimer(plugin, () -> {
            tick[0]++;
            float yaw = (tick[0] * 0.08f) % (float) (Math.PI * 2.0);
            float bob = (float) Math.sin(tick[0] * 0.14) * 0.05f;
            for (ItemDisplay id : spinningDisplays) {
                if (!id.isValid()) continue;
                Transformation cur = id.getTransformation();
                id.setInterpolationDelay(0);
                id.setInterpolationDuration(4);
                id.setTransformation(new Transformation(
                        new Vector3f(0f, bob, 0f),
                        new AxisAngle4f(yaw, 0f, 1f, 0f),
                        new Vector3f(cur.getScale()),
                        new AxisAngle4f(0f, 0f, 1f, 0f)
                ));
            }
        }, 4L, 4L);

        plugin.getLogger().info("Hub landmarks spawned (entities=" + landmarkEntities.size()
                + ", interactiveHooks=" + interactActions.size() + ")");
    }

    public synchronized void cleanupLandmarks() {
        if (landmarkAnimTask != null) {
            landmarkAnimTask.cancel();
            landmarkAnimTask = null;
        }
        interactActions.clear();
        spinningDisplays.clear();
        for (Entity e : landmarkEntities) {
            if (e != null && e.isValid()) {
                e.remove();
            }
        }
        landmarkEntities.clear();
    }

    private void spawnNpc(World world, Location approxLoc, Villager.Profession prof,
                          String title, String subtitle, String actionId) {
        Location spot = snapSurface(approxLoc);
        Villager npc = world.spawn(spot, Villager.class, v -> {
            v.setProfession(prof);
            v.setVillagerType(Villager.Type.PLAINS);
            v.setVillagerLevel(5);
            v.setAI(false);
            v.setAware(false);
            v.setInvulnerable(true);
            v.setSilent(true);
            v.setCustomNameVisible(false);
            v.setPersistent(false);
            v.setRotation(spot.getYaw(), 0f);
        });
        landmarkEntities.add(npc);
        interactActions.put(npc.getUniqueId(), actionId);

        TextDisplay label = spawnLabel(world, spot.clone().add(0.0, 2.30, 0.0), title + "\n" + subtitle);
        landmarkEntities.add(label);

        Interaction box = spawnHitbox(world, spot, 1.35f, 2.15f, actionId);
        landmarkEntities.add(box);
    }

    private void spawnBeaconPedestal(World world, Location approxLoc, Material iconMat,
                                     String title, String subtitle, String actionId, float scale) {
        Location spot = snapSurface(approxLoc);
        ItemDisplay disp = world.spawn(spot.clone().add(0.0, 1.32, 0.0), ItemDisplay.class, id -> {
            id.setItemStack(new ItemStack(iconMat));
            id.setBillboard(Display.Billboard.FIXED);
            id.setBrightness(new Display.Brightness(15, 15));
            id.setPersistent(false);
            id.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 1f, 0f),
                    new Vector3f(scale, scale, scale),
                    new AxisAngle4f(0f, 0f, 1f, 0f)
            ));
        });
        landmarkEntities.add(disp);
        spinningDisplays.add(disp);

        TextDisplay label = spawnLabel(world, spot.clone().add(0.0, 2.28, 0.0), title + "\n" + subtitle);
        landmarkEntities.add(label);

        Interaction box = spawnHitbox(world, spot, 1.45f, 2.20f, actionId);
        landmarkEntities.add(box);
    }

    private static TextDisplay spawnLabel(World world, Location loc, String text) {
        return world.spawn(loc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.CENTER);
            td.setBackgroundColor(Color.fromARGB(165, 10, 18, 34));
            td.setShadowed(true);
            td.setLineWidth(220);
            td.setBrightness(new Display.Brightness(15, 15));
            td.setPersistent(false);
            td.text(Component.text(text));
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 1f, 0f),
                    new Vector3f(0.55f, 0.55f, 0.55f),
                    new AxisAngle4f(0f, 0f, 1f, 0f)
            ));
        });
    }

    private Interaction spawnHitbox(World world, Location loc, float width, float height, String actionId) {
        Interaction box = world.spawn(loc, Interaction.class, in -> {
            in.setInteractionWidth(width);
            in.setInteractionHeight(height);
            in.setResponsive(true);
            in.setPersistent(false);
        });
        interactActions.put(box.getUniqueId(), actionId);
        return box;
    }

    private static Villager.Profession parseProfession(String name) {
        if (name == null) return Villager.Profession.LIBRARIAN;
        return switch (name.toUpperCase(Locale.ROOT)) {
            case "BUTCHER" -> Villager.Profession.BUTCHER;
            case "CARTOGRAPHER" -> Villager.Profession.CARTOGRAPHER;
            case "CLERIC" -> Villager.Profession.CLERIC;
            case "WEAPONSMITH" -> Villager.Profession.WEAPONSMITH;
            case "ARMORER" -> Villager.Profession.ARMORER;
            case "FISHERMAN" -> Villager.Profession.FISHERMAN;
            case "FARMER" -> Villager.Profession.FARMER;
            default -> Villager.Profession.LIBRARIAN;
        };
    }

    private static Location snapSurface(Location base) {
        World w = base.getWorld();
        int bx = base.getBlockX();
        int bz = base.getBlockZ();
        int cy = base.getBlockY();
        for (int dy = 2; dy >= -2; dy--) {
            int y = cy + dy;
            Block below = w.getBlockAt(bx, y - 1, bz);
            Block feet = w.getBlockAt(bx, y, bz);
            Block head = w.getBlockAt(bx, y + 1, bz);
            if (!below.isPassable() && feet.isPassable() && head.isPassable()) {
                return new Location(w, base.getX(), y, base.getZ(), base.getYaw(), base.getPitch());
            }
        }
        return base.clone();
    }

    // ==================== Event Listeners ====================

    @EventHandler(priority = EventPriority.HIGH)
    public void onPlayerInteractEntity(PlayerInteractEntityEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        String actionId = interactActions.get(event.getRightClicked().getUniqueId());
        if (actionId == null) return;
        event.setCancelled(true);
        Player player = event.getPlayer();
        long now = System.currentTimeMillis();
        Long prev = lastInteractMs.get(player.getUniqueId());
        if (prev != null && (now - prev) < INTERACT_DEBOUNCE_MS) return;
        lastInteractMs.put(player.getUniqueId(), now);

        handleLandmarkInteraction(player, actionId);
    }

    private void handleLandmarkInteraction(Player player, String actionId) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        switch (actionId) {
            case "npc_linxi" -> {
                if (profile.ftueStep() == 0) {
                    PlayerInventory inv = player.getInventory();
                    if (WeaponArchetype.identify(plugin, inv.getItem(0)) == null) {
                        inv.setItem(0, WeaponArchetype.createWeaponItem(plugin, WeaponArchetype.GREATSWORD));
                    }
                    if (inv.getItemInOffHand().getType().isAir()) {
                        inv.setItemInOffHand(WeaponArchetype.createShieldItem(plugin));
                    }
                    inv.setItem(4, WeaponArchetype.createDodgeFeather(plugin));
                    ensureCloudCompass(player);
                    inv.setHeldItemSlot(0);
                    store.grantCurrency(player.getUniqueId(), 50, 0, "ftue_step0_welcome");
                    store.setFtueStep(player.getUniqueId(), 1);
                    plugin.refreshPlayerFromStore(player);
                    player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.35f);
                    player.sendMessage(Component.text(
                            "§6[林汐] §f欢迎登上栖灯云城！已为你登记伙伴「纱织」并配发新手重剑与 +50 灯币。",
                            NamedTextColor.WHITE));
                    player.sendMessage(Component.text(
                            "§e下一步：顺正街前往东斗技场寻找裁判官「艾伦」并试砍测伤木桩！",
                            NamedTextColor.YELLOW));
                } else {
                    player.playSound(player.getLocation(), Sound.ENTITY_VILLAGER_AMBIENT, 0.7f, 1.15f);
                    player.sendMessage(Component.text("§6[林汐] §f" + ftueHintText(profile.ftueStep()), NamedTextColor.WHITE));
                }
            }
            case "npc_allen" -> {
                if (gameplayMenus != null) {
                    player.playSound(player.getLocation(), Sound.ITEM_ARMOR_EQUIP_IRON, 0.8f, 1.15f);
                    gameplayMenus.openArenaMenu(player);
                } else {
                    if (combatEngine != null) {
                        combatEngine.spawnArenaDummies(
                                player.getWorld(),
                                config.dummyArm0().toLocation(player.getWorld()),
                                config.dummyArm100().toLocation(player.getWorld())
                        );
                    }
                    player.playSound(player.getLocation(), Sound.ITEM_ARMOR_EQUIP_IRON, 0.8f, 1.15f);
                    player.sendMessage(Component.text(
                            "§c[艾伦] §f左键三段连击、右键主动战技、按 F 闪避翻滚、潜行举盾格挡！先打几下木桩试试手感。",
                            NamedTextColor.WHITE));
                }
            }
            case "arena_weapon_rack" -> {
                WeaponArchetype.equipShowcaseKit(plugin, player);
                ensureCloudCompass(player);
                plugin.setLiveMode(player, true);
                plugin.refreshPlayerFromStore(player);
                player.playSound(player.getLocation(), Sound.ITEM_ARMOR_EQUIP_DIAMOND, 0.8f, 1.25f);
                player.sendMessage(Component.text(
                        "✦ 已从免费试挥架领取全套四系 T3 武器、星辉圣盾铠与轻风羽符！",
                        NamedTextColor.GOLD));
            }
            case "arena_spar_pedestal" -> {
                if (gameplayMenus != null) {
                    player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.7f, 1.3f);
                    gameplayMenus.openArenaMenu(player);
                } else {
                    if (combatEngine != null) {
                        combatEngine.spawnArenaSparringMob(player);
                    }
                    player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.7f, 1.3f);
                }
            }
            case "stargaze_altar" -> openStargazeMenu(player);
            case "nw_spire_seal" -> {
                player.playSound(player.getLocation(), Sound.BLOCK_END_PORTAL_FRAME_FILL, 0.8f, 0.85f);
                player.sendMessage(Component.text(
                        "§d[西北星环圣塔] §f此门为后续「星塔攀登」肉鸽副本正式入口（P3 阶段解冻）。当前可往西南观瀑亭祈愿，或输入 /spawn 回中心广场。",
                        NamedTextColor.LIGHT_PURPLE));
            }
            case "npc_suli" -> {
                if (gameplayMenus != null) {
                    player.playSound(player.getLocation(), Sound.ENTITY_VILLAGER_AMBIENT, 0.7f, 1.25f);
                    gameplayMenus.openTeahouseMenu(player);
                } else {
                    handleSuliTea(player, profile);
                }
            }
            case "npc_mia" -> {
                if (profile.ftueStep() == 3 || profile.ftueStep() == 4) {
                    store.grantCurrency(player.getUniqueId(), 150, 25, "ftue_graduation");
                    store.setFtueStep(player.getUniqueId(), 5);
                    plugin.refreshPlayerFromStore(player);
                    player.playSound(player.getLocation(), Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.15f);
                    player.sendMessage(Component.text(
                            "§e[米娅] §f第一轮冒险毕业啦！发放新手公会赏金 +150 灯币与 +25 星徽，日常每日 3 选 2 委托已向你开放！",
                            NamedTextColor.GOLD));
                }
                openCommissionBoard(player);
            }
            case "npc_barton" -> {
                if (gameplayMenus != null) {
                    player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_LAND, 0.65f, 1.35f);
                    gameplayMenus.openBlacksmithMenu(player);
                } else {
                    WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
                    int mit = (int) Math.round(stats.armor() / (stats.armor() + 100.0) * 100.0);
                    player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_LAND, 0.55f, 1.4f);
                    player.sendMessage(Component.text(
                            String.format(Locale.ROOT,
                                    "§6[巴顿] §f当前战备面板：HP %d | ATK %d | SP %d | ARM %d (减伤 %d%%) · 所有试挥武器均带 Unbreakable 软耐久保护。",
                                    stats.maxHp(), stats.attack(), stats.spellPower(), stats.armor(), mit),
                            NamedTextColor.WHITE));
                }
            }
            case "npc_vera" -> plugin.openProfileMenu(player);
            default -> {}
        }
    }

    void handleSuliTea(Player player) {
        handleSuliTea(player, store.loadOrCreate(player.getUniqueId(), player.getName()));
    }

    void handleSuliTea(Player player, HubStore.PlayerProfile profile) {
        boolean isFtue = profile.ftueStep() < 5;
        if (!isFtue && !store.consumeEnergy(player.getUniqueId(), 15)) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§a[苏璃] §f高产精力不足 15 点，明日凌晨自动补充 120 点（上限 360）。", NamedTextColor.GRAY));
            return;
        }
        HubStore.FeedBondResult feedResult = store.recordFeedBond(player.getUniqueId(), 15);
        HubStore.CompanionRecord comp = store.getCompanion(player.getUniqueId());
        int bondLv = comp != null ? comp.bondLevel() : 1;
        store.addProfessionExp(player.getUniqueId(), "tea_bakery", 12);
        boolean completed = store.recordCommissionProgress(player.getUniqueId(), "m1_tea_bond", 1);
        if (profile.ftueStep() == 2 || profile.ftueStep() == 3) {
            store.setFtueStep(player.getUniqueId(), 4);
        }
        plugin.refreshPlayerFromStore(player);
        player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_DRINK, 0.8f, 1.25f);
        if (feedResult == HubStore.FeedBondResult.SUCCESS) {
            spawnCompanionBubble(player, "§d[纱织] §f谢谢主人，云雾红茶好香！(好感 Lv." + bondLv + ")");
            player.sendMessage(Component.text(
                    "§a[苏璃] §f已冲泡云雾红茶并喂食女仆「纱织」，羁绊 +15 XP（当前 Lv." + bondLv + "）！快去东商铺找「米娅」交单吧。",
                    NamedTextColor.GREEN));
        } else {
            player.sendMessage(Component.text(
                    "§a[苏璃] §f云雾红茶已冲泡（今日喂食/好感已达每日防刷上限，茶饮经验已入账）。",
                    NamedTextColor.YELLOW));
        }
        if (completed) {
            player.sendMessage(Component.text("✦ 今日委托「云雾红茶慰伴」已达成，可找米娅或从罗盘提交领奖！", NamedTextColor.GOLD));
        }
    }

    void spawnCompanionBubble(Player player, String msg) {
        Location bubbleLoc = player.getEyeLocation().clone().add(player.getLocation().getDirection().multiply(1.4)).add(0, 0.45, 0);
        TextDisplay bubble = player.getWorld().spawn(bubbleLoc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.CENTER);
            td.setBackgroundColor(Color.fromARGB(170, 14, 24, 42));
            td.setShadowed(true);
            td.setBrightness(new Display.Brightness(15, 15));
            td.setPersistent(false);
            td.text(Component.text(msg));
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 1f, 0f),
                    new Vector3f(0.65f, 0.65f, 0.65f),
                    new AxisAngle4f(0f, 0f, 1f, 0f)
            ));
        });
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (bubble.isValid()) bubble.remove();
        }, 60L);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onCompassUse(PlayerInteractEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        if (!isCloudCompass(event.getItem())) return;
        // Intercept BEFORE FAWE / WorldEdit compass navigation even at HIGH/LOW priorities
        event.setCancelled(true);
        Action action = event.getAction();
        if (action == Action.RIGHT_CLICK_AIR || action == Action.RIGHT_CLICK_BLOCK) {
            plugin.openCompassMenu(event.getPlayer());
        }
    }

    @EventHandler
    public void onCompassDrop(PlayerDropItemEvent event) {
        if (isCloudCompass(event.getItemDrop().getItemStack())) {
            event.setCancelled(true);
            event.getPlayer().sendMessage(Component.text("§7云城罗盘已绑定快捷栏，不可丢弃。", NamedTextColor.GRAY));
        }
    }

    // ==================== Sky-Dive & Multi-World Isolated Hub Protection ====================

    @EventHandler(ignoreCancelled = true)
    public void onPlayerMove(PlayerMoveEvent event) {
        Location from = event.getFrom();
        Location to = event.getTo();
        if (to == null || from.getY() == to.getY() || to.getY() >= config.skydiveTriggerY()) return;

        Player player = event.getPlayer();
        if (!config.isHubWorld(player.getWorld())) return;
        if (player.getGameMode() == GameMode.SPECTATOR) return;
        HubStore.PlayerProfile profile = store.getProfile(player.getUniqueId());
        if (profile != null && profile.noSkydive()) return;

        long now = System.currentTimeMillis();
        Long last = lastSkydiveMs.get(player.getUniqueId());
        if (last != null && (now - last) < SKYDIVE_COOLDOWN_MS) return;
        lastSkydiveMs.put(player.getUniqueId(), now);

        player.setFallDistance(0f);
        World wildWorld = "WILD_TELEPORT".equals(config.skydiveMode()) ? config.resolveWildWorld() : null;
        Location targetLoc = (wildWorld != null)
                ? config.wildDropPoint().toLocation(wildWorld)
                : getPlazaSpawn(player.getWorld());
        player.teleport(targetLoc);
        player.setFallDistance(0f);
        player.addPotionEffect(new PotionEffect(PotionEffectType.SLOW_FALLING, 120, 0, true, false, false));
        player.addPotionEffect(new PotionEffect(PotionEffectType.RESISTANCE, 40, 4, true, false, false));
        player.playSound(targetLoc, Sound.ITEM_ELYTRA_FLYING, 0.9f, 1.1f);
        player.getWorld().spawnParticle(Particle.CLOUD, targetLoc.clone().add(0, 0.5, 0), 20, 0.6, 0.3, 0.6, 0.04);
        String subtitleMsg = wildWorld != null ? "✦ 穿破云海，降临采集原野 ✦" : "✦ 星风托举 · 已安返中心星泉广场 ✦";
        player.showTitle(Title.title(
                Component.empty(),
                Component.text(subtitleMsg, NamedTextColor.AQUA),
                Title.Times.times(java.time.Duration.ofMillis(100), java.time.Duration.ofMillis(1200), java.time.Duration.ofMillis(300))
        ));

        boolean completed = store.recordCommissionProgress(player.getUniqueId(), "m1_skydive", 1);
        if (profile != null && profile.ftueStep() == 2) {
            store.setFtueStep(player.getUniqueId(), 3);
            player.sendMessage(Component.text("✦ 云海信仰之跃完成！可前往西商铺找「苏璃」泡茶或东商铺找「米娅」交付委托。", NamedTextColor.YELLOW));
        }
        if (completed) {
            player.sendMessage(Component.text("✦ 今日委托「云海跃空演练」已达成，可找米娅或从罗盘领取奖励！", NamedTextColor.GOLD));
        }
        plugin.refreshPlayerFromStore(player);
    }

    @EventHandler(ignoreCancelled = true)
    public void onFallOrVoidDamage(EntityDamageEvent event) {
        if (!(event.getEntity() instanceof Player player)) return;
        if (!config.isHubWorld(player.getWorld())) return;
        if (event.getCause() == EntityDamageEvent.DamageCause.FALL || event.getCause() == EntityDamageEvent.DamageCause.VOID) {
            event.setCancelled(true);
            player.setFallDistance(0f);
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onHubBlockBreak(BlockBreakEvent event) {
        if (!config.isHubWorld(event.getBlock().getWorld())) return;
        if (event.getPlayer().getGameMode() != GameMode.CREATIVE) {
            event.setCancelled(true);
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onHubBlockPlace(BlockPlaceEvent event) {
        if (!config.isHubWorld(event.getBlock().getWorld())) return;
        if (event.getPlayer().getGameMode() != GameMode.CREATIVE) {
            event.setCancelled(true);
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onHubExplode(EntityExplodeEvent event) {
        if (!config.isHubWorld(event.getLocation().getWorld())) return;
        event.blockList().clear();
    }

    @EventHandler(ignoreCancelled = true)
    public void onHubBurn(BlockBurnEvent event) {
        if (!config.isHubWorld(event.getBlock().getWorld())) return;
        event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onHubIgnite(BlockIgniteEvent event) {
        if (!config.isHubWorld(event.getBlock().getWorld())) return;
        if (event.getPlayer() == null || event.getPlayer().getGameMode() != GameMode.CREATIVE) {
            event.setCancelled(true);
        }
    }

    // ==================== Interactive 27-Slot Native Chest GUIs ====================

    public void openCommissionBoard(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        List<HubStore.CommissionEntry> list = store.getCommissions(player.getUniqueId());
        int claimedCount = store.getClaimedCount(player.getUniqueId());

        Inventory inv = Bukkit.createInventory(new CommissionHolder(player.getUniqueId()), 27,
                Component.text("冒险者公会 · 每日 3 选 2 委托板", NamedTextColor.DARK_AQUA));
        ItemStack pane = guiItem(Material.GRAY_STAINED_GLASS_PANE, " ", List.of());
        for (int i = 0; i < 27; i++) inv.setItem(i, pane);

        if (profile.ftueStep() == 4) {
            inv.setItem(4, guiItem(Material.GOLD_INGOT, "§6✦ 新手引导毕业赏金 (点击领取) ✦",
                    List.of("§7奖励: §e+150 灯币  §b+25 星徽", "§a» 点击完成新手体验闭环")));
        }

        int[] slots = {11, 13, 15};
        for (int i = 0; i < Math.min(list.size(), slots.length); i++) {
            HubStore.CommissionEntry e = list.get(i);
            Material mat;
            String stateLine;
            if (e.claimed()) {
                mat = Material.EMERALD_BLOCK;
                stateLine = "§a✔ 今日已领奖";
            } else if (e.isCompleted() && claimedCount >= HubStore.MAX_DAILY_CLAIMS) {
                mat = Material.LIGHT_GRAY_DYE;
                stateLine = "§7今日 2/2 领奖额度已满";
            } else if (e.isCompleted()) {
                mat = Material.EMERALD;
                stateLine = "§e★ 已达成！点击立即领奖";
            } else {
                mat = Material.PAPER;
                stateLine = "§7进行中: §f" + e.progress() + " / " + e.targetCount();
            }
            inv.setItem(slots[i], guiItem(mat, "§b[" + e.category() + "] " + e.title(), List.of(
                    stateLine,
                    "§7奖励: §6" + e.rewardCoins() + " 灯币 §7+ §d" + e.rewardTokens() + " 星徽"
            )));
        }

        inv.setItem(22, guiItem(Material.AMETHYST_CLUSTER, "§b档案总览 · 精力与货币", List.of(
                "§7今日已领委托: §f" + claimedCount + " / " + HubStore.MAX_DAILY_CLAIMS + " §7(3 选 2)",
                "§7高产精力: §b" + profile.dailyEnergy() + " / " + HubStore.MAX_DAILY_ENERGY,
                "§7持有货币: §6" + profile.coins() + " 灯币  §d" + profile.tokens() + " 星徽"
        )));
        inv.setItem(24, guiItem(Material.RECOVERY_COMPASS, "§b主城快捷传送", List.of("§7一键直达委托对应 NPC / 区域")));
        inv.setItem(26, guiItem(Material.BARRIER, "§c关闭", List.of("§7返回主城")));
        player.openInventory(inv);
    }

    public void openStargazeMenu(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        Inventory inv = Bukkit.createInventory(new StargazeHolder(player.getUniqueId()), 27,
                Component.text("每日观星祈愿台 · 30 分钟星运", NamedTextColor.DARK_AQUA));
        ItemStack pane = guiItem(Material.BLUE_STAINED_GLASS_PANE, " ", List.of());
        for (int i = 0; i < 27; i++) inv.setItem(i, pane);

        inv.setItem(10, blessingIcon(Material.DIAMOND_PICKAXE, "MINE", "星矿赐福",
                "采矿双倍暴击 +15%", profile.blessing()));
        inv.setItem(12, blessingIcon(Material.FISHING_ROD, "FISH", "溪风赐福",
                "钓鱼稀有与大尺寸 +15%", profile.blessing()));
        inv.setItem(14, blessingIcon(Material.FEATHER, "FEATHER", "轻羽赐福",
                "野外移速 +8% · 跃云就绪", profile.blessing()));
        inv.setItem(16, blessingIcon(Material.IRON_SWORD, "BLADE", "锋芒赐福",
                "巡逻怪与微事件掉率 +15%", profile.blessing()));
        inv.setItem(26, guiItem(Material.BARRIER, "§c关闭", List.of("§7返回观瀑亭")));
        player.openInventory(inv);
    }

    private static ItemStack blessingIcon(Material mat, String code, String title, String bonus, String activeCode) {
        boolean active = code.equalsIgnoreCase(activeCode);
        return guiItem(mat, (active ? "§e★ " : "§b") + title + (active ? " §a[当前]" : ""), List.of(
                "§7效果: §f" + bonus,
                "§7持续: §b30 分钟",
                "§e» 点击祈愿激活该赐福"
        ));
    }

    private static ItemStack guiItem(Material mat, String name, List<String> loreLines) {
        ItemStack is = new ItemStack(mat);
        ItemMeta meta = is.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text(name).decoration(TextDecoration.ITALIC, false));
            List<Component> lore = new ArrayList<>();
            for (String ln : loreLines) {
                lore.add(Component.text(ln).decoration(TextDecoration.ITALIC, false));
            }
            meta.lore(lore);
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_ENCHANTS);
            is.setItemMeta(meta);
        }
        return is;
    }

    @EventHandler
    public void onHubGuiClick(InventoryClickEvent event) {
        InventoryHolder holder = event.getView().getTopInventory().getHolder();
        if (!(holder instanceof CommissionHolder) && !(holder instanceof StargazeHolder)) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player)) return;

        int slot = event.getRawSlot();
        if (holder instanceof CommissionHolder) {
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (slot == 24) {
                    if (gameplayMenus != null) {
                        gameplayMenus.openWarpMenu(player);
                    }
                    return;
                }
                if (slot == 26) {
                    player.closeInventory();
                    return;
                }
                if (slot == 4) {
                    HubStore.PlayerProfile p = store.getProfile(player.getUniqueId());
                    if (p != null && p.ftueStep() == 4) {
                        store.grantCurrency(player.getUniqueId(), 150, 25, "ftue_graduation");
                        store.setFtueStep(player.getUniqueId(), 5);
                        plugin.refreshPlayerFromStore(player);
                        player.playSound(player.getLocation(), Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.15f);
                        player.sendMessage(Component.text("✦ 领取新手毕业赏金 +150 灯币 / +25 星徽！", NamedTextColor.GOLD));
                        openCommissionBoard(player);
                    }
                    return;
                }
                int commIdx = switch (slot) {
                    case 11 -> 0;
                    case 13 -> 1;
                    case 15 -> 2;
                    default -> -1;
                };
                if (commIdx < 0) return;
                HubStore.ClaimStatus res = store.claimCommission(player.getUniqueId(), commIdx);
                switch (res) {
                    case CLAIMED -> {
                        player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.4f);
                        plugin.refreshPlayerFromStore(player);
                        player.sendMessage(Component.text("✦ 委托交付成功！奖励已记入账本。", NamedTextColor.GREEN));
                    }
                    case ALREADY_CLAIMED -> player.sendMessage(Component.text("§7该委托今日已领取奖励。", NamedTextColor.GRAY));
                    case DAILY_CAP_REACHED -> {
                        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.85f);
                        player.sendMessage(Component.text("§e今日 3 选 2 委托领奖额度（2/2）已满！", NamedTextColor.YELLOW));
                    }
                    case NOT_READY -> {
                        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.9f);
                        List<HubStore.CommissionEntry> curList = store.getCommissions(player.getUniqueId());
                        String hint = commIdx < curList.size() ? commissionHint(curList.get(commIdx).templateId()) : "";
                        player.sendMessage(Component.text("§c该委托目标尚未达成。" + hint, NamedTextColor.RED));
                    }
                }
                openCommissionBoard(player);
            });
            return;
        }

        Bukkit.getScheduler().runTask(plugin, () -> {
            if (slot == 26) {
                player.closeInventory();
                return;
            }
            String chosen = switch (slot) {
                case 10 -> "MINE";
                case 12 -> "FISH";
                case 14 -> "FEATHER";
                case 16 -> "BLADE";
                default -> null;
            };
            if (chosen == null) return;
            boolean newlyDone = applyBlessingFromMenu(player, chosen);
            player.closeInventory();
            player.playSound(player.getLocation(), Sound.BLOCK_BEACON_POWER_SELECT, 0.85f, 1.35f);
            player.sendMessage(Component.text("✦ 观星祈愿成功！已激活 30 分钟星运赐福 (" + chosen + ")。", NamedTextColor.GOLD));
            if (newlyDone) {
                player.sendMessage(Component.text("✦ 今日委托「观星祈福仪式」已达成，可找米娅或从罗盘领奖！", NamedTextColor.AQUA));
            }
        });
    }

    public boolean applyBlessingFromMenu(Player player, String chosen) {
        store.setBlessing(player.getUniqueId(), chosen, BLESSING_DURATION_MS);
        applyStargazeAmbientEffect(player, chosen);
        boolean newlyDone = store.recordCommissionProgress(player.getUniqueId(), "m1_stargaze", 1);
        HubStore.PlayerProfile p = store.getProfile(player.getUniqueId());
        if (p != null && p.ftueStep() == 2) {
            store.setFtueStep(player.getUniqueId(), 3);
        }
        plugin.refreshPlayerFromStore(player);
        return newlyDone;
    }

    private static String commissionHint(String templateId) {
        return switch (templateId) {
            case "m1_arena_dummy" -> "（指引: 右侧菜单快捷传送至东斗技场打木桩或挑战守卫傀儡）";
            case "m1_tea_bond" -> "（指引: 西商铺找「苏璃」泡云雾红茶或购买茶点喂女仆）";
            case "m1_stargaze" -> "（指引: 西南观瀑亭观星台或星光罗盘切换观星赐福）";
            case "m1_skydive" -> "（指引: 从云城边缘跃入云海触发星风安返广场）";
            default -> "";
        };
    }

    private static void applyStargazeAmbientEffect(Player player, String code) {
        PotionEffectType type = switch (code) {
            case "MINE" -> PotionEffectType.HASTE;
            case "FISH" -> PotionEffectType.LUCK;
            case "FEATHER" -> PotionEffectType.SPEED;
            default -> PotionEffectType.STRENGTH;
        };
        player.addPotionEffect(new PotionEffect(type, 30 * 60 * 20, 0, true, false, false));
    }

    private static String ftueHintText(int step) {
        return switch (step) {
            case 0 -> "前往南引桥 (0.5, 97, 99.5) 与「林汐」对话领取新手装备。";
            case 1 -> "前往东斗技场试挥木桩（累计 >= 3 次命中）体验战斗手感。";
            case 2 -> "前往西南观瀑亭 (-63, 97, 22) 观星祈愿，或跃下云海体验星风回城。";
            case 3 -> "前往西商铺「苏璃」(-9.5, 97, 29.5) 沏茶喂食女仆提升好感。";
            case 4 -> "前往东商铺「米娅」(9.5, 97, 29.5) 领取新手毕业赏金并打开每日 3 选 2 委托板！";
            default -> "新手引导已完成！可在主城自由试剑、祈愿、切磋与交付每日 3 选 2 委托。";
        };
    }

    // ==================== /spawn and /hub Commands ====================

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if ("spawn".equalsIgnoreCase(command.getName())) {
            if (!sender.hasPermission("qiandeng.spawn")) {
                sender.sendMessage(Component.text("§c缺少权限: qiandeng.spawn", NamedTextColor.RED));
                return true;
            }
            Player target = resolveTarget(sender, args, 0, "qiandeng.admin");
            if (target == null) return true;
            Location plaza = getPlazaSpawn(config.resolveHubWorld());
            target.setFallDistance(0f);
            target.teleport(plaza);
            target.setFallDistance(0f);
            ensureCloudCompass(target);
            target.playSound(plaza, Sound.ENTITY_ENDERMAN_TELEPORT, 0.55f, 1.35f);
            target.sendMessage(Component.text("✦ 已返回中心星泉广场。", NamedTextColor.AQUA));
            return true;
        }
        if ("hub".equalsIgnoreCase(command.getName())) {
            String sub = args.length > 0 ? args[0].toLowerCase(Locale.ROOT) : "status";
            switch (sub) {
                case "reload" -> {
                    if (!requirePermission(sender, "qiandeng.admin")) return true;
                    plugin.reloadAllConfigs();
                    sender.sendMessage(Component.text(
                            "✦ 已热重载 config.yml (v" + config.serverVersion() + ") 与 content.yml ("
                                    + contentRegistry.summaryCounts() + ")，并刷新全部主城地标与木桩！",
                            NamedTextColor.GREEN));
                    return true;
                }
                case "mint" -> {
                    if (!requirePermission(sender, "qiandeng.admin")) return true;
                    if (args.length < 3) {
                        sender.sendMessage(Component.text(
                                "用法: /hub mint <weapon|armor|rune|consumable|material> <id> [player]", NamedTextColor.YELLOW));
                        return true;
                    }
                    Player target = resolveTarget(sender, args, 3, "qiandeng.admin");
                    if (target == null) return true;
                    String kind = args[1].toLowerCase(Locale.ROOT);
                    String id = args[2];
                    int delivered = 0;
                    switch (kind) {
                        case "weapon" -> {
                            if (contentRegistry.weapon(id) == null) {
                                sender.sendMessage(Component.text("未知武器 ID: " + id, NamedTextColor.RED));
                                return true;
                            }
                            safeDelivery.giveOrInbox(target, EquipmentEngine.mintWeapon(plugin, contentRegistry, id, 0, 0, 100),
                                    "admin_mint", "工坊发放:" + id);
                            delivered = 1;
                        }
                        case "armor" -> {
                            if (contentRegistry.armor(id) == null) {
                                sender.sendMessage(Component.text("未知防具套装 ID: " + id, NamedTextColor.RED));
                                return true;
                            }
                            for (EquipmentEngine.ArmorSlot slot : EquipmentEngine.ArmorSlot.values()) {
                                safeDelivery.giveOrInbox(target,
                                        EquipmentEngine.mintArmorPiece(plugin, contentRegistry, id, slot, 0, 0, 100),
                                        "admin_mint", "工坊发放:" + id + ":" + slot.name().toLowerCase(Locale.ROOT));
                                delivered++;
                            }
                        }
                        case "rune" -> {
                            if (contentRegistry.rune(id) == null) {
                                sender.sendMessage(Component.text("未知符文 ID: " + id, NamedTextColor.RED));
                                return true;
                            }
                            safeDelivery.giveOrInbox(target, EquipmentEngine.mintRune(plugin, contentRegistry, id),
                                    "admin_mint", "工坊发放:" + id);
                            delivered = 1;
                        }
                        case "consumable" -> {
                            if (contentRegistry.consumable(id) == null) {
                                sender.sendMessage(Component.text("未知消耗品 ID: " + id, NamedTextColor.RED));
                                return true;
                            }
                            safeDelivery.giveOrInbox(target, EquipmentEngine.mintConsumable(plugin, contentRegistry, id, 1),
                                    "admin_mint", "工坊发放:" + id);
                            delivered = 1;
                        }
                        case "material" -> {
                            if (contentRegistry.material(id) == null) {
                                sender.sendMessage(Component.text("未知材料 ID: " + id, NamedTextColor.RED));
                                return true;
                            }
                            safeDelivery.giveOrInbox(target, EquipmentEngine.mintMaterial(plugin, contentRegistry, id, 1),
                                    "admin_mint", "工坊发放:" + id);
                            delivered = 1;
                        }
                        default -> {
                            sender.sendMessage(Component.text(
                                    "未知类型: " + kind + "（可选 weapon|armor|rune|consumable|material）", NamedTextColor.RED));
                            return true;
                        }
                    }
                    sender.sendMessage(Component.text(String.format(Locale.ROOT,
                            "✦ 已发放 %d 件 [%s:%s] 给 %s（背包满时自动进入暂存收件箱）。",
                            delivered, kind, id, target.getName()), NamedTextColor.GREEN));
                    return true;
                }
                case "share-code" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    String mode = args.length >= 2 ? args[1].toLowerCase(Locale.ROOT) : "create";
                    if ("inspect".equals(mode)) {
                        if (args.length < 3) {
                            sender.sendMessage(Component.text("用法: /hub share-code inspect <QD-XXXX-XXXX>", NamedTextColor.YELLOW));
                            return true;
                        }
                        EquipmentEngine.DecodedShareCode decoded = EquipmentEngine.inspectShareCode(store, args[2], true);
                        if (decoded == null) {
                            sender.sendMessage(Component.text("未找到分享码: " + args[2], NamedTextColor.RED));
                            return true;
                        }
                        sender.sendMessage(Component.text(String.format(Locale.ROOT,
                                "✦ 分享码 %s | 武器=%s | 符文=%s | 策略=%s | 治疗=%d%% | 起手=%dt | 引用次数=%d",
                                decoded.shareCode(), decoded.weaponId(), decoded.runeId(), decoded.strategy(),
                                decoded.healThreshold(), decoded.openerDelayTicks(), decoded.uses()), NamedTextColor.AQUA));
                        return true;
                    }
                    Player target = resolveTarget(sender, new String[0], 1, "qiandeng.admin");
                    if (target == null) return true;
                    String weaponId = "t3_greatsword";
                    String runeId = "rune_frost_edge";
                    ItemStack held = target.getInventory().getItemInMainHand();
                    ItemMeta meta = !held.getType().isAir() ? held.getItemMeta() : null;
                    if (meta != null) {
                        String heldId = meta.getPersistentDataContainer().get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
                        if (heldId != null && contentRegistry.weapon(heldId) != null) weaponId = heldId;
                        String heldRune = meta.getPersistentDataContainer().get(WeaponArchetype.key(plugin, "rune_id"), PersistentDataType.STRING);
                        if (heldRune != null && contentRegistry.rune(heldRune) != null) runeId = heldRune;
                    }
                    HubStore.CompanionRecord comp = store.getCompanion(target.getUniqueId());
                    String strat = comp != null ? comp.strategy() : "GUARD_COUNTER";
                    String code = EquipmentEngine.encodeShareCode(store, target.getUniqueId(), weaponId, runeId, strat, 40, 10);
                    sender.sendMessage(Component.text("✦ 已生成策略配置分享码: " + code + "（可用 /hub share-code inspect " + code + " 查看）",
                            NamedTextColor.GREEN));
                    return true;
                }
                case "respawn-npcs" -> {
                    if (!requirePermission(sender, "qiandeng.admin")) return true;
                    spawnHubLandmarks();
                    sender.sendMessage(Component.text("✦ 已刷新主城所有交互地标、NPC 与东斗技场木桩。", NamedTextColor.GREEN));
                    return true;
                }
                case "set-landmark" -> {
                    if (!requirePermission(sender, "qiandeng.admin")) return true;
                    if (!(sender instanceof Player p) || args.length < 2) {
                        sender.sendMessage(Component.text(
                                "用法(玩家端): /hub set-landmark <地标ID|dummy_arm0|dummy_arm100>", NamedTextColor.YELLOW));
                        return true;
                    }
                    if (!config.saveLandmarkPoint(args[1], p.getLocation())) {
                        sender.sendMessage(Component.text(
                                "§c未知地标 ID: " + args[1] + "（可用: " + String.join(", ", config.landmarks().keySet())
                                        + ", dummy_arm0, dummy_arm100）", NamedTextColor.RED));
                        return true;
                    }
                    spawnHubLandmarks();
                    sender.sendMessage(Component.text(String.format(Locale.ROOT,
                            "✦ 已将 [%s] 坐标保存至 config.yml (%.2f, %.2f, %.2f yaw=%.1f) 并实时刷新！",
                            args[1], p.getLocation().getX(), p.getLocation().getY(),
                            p.getLocation().getZ(), p.getLocation().getYaw()), NamedTextColor.GREEN));
                    return true;
                }
                case "set-spawn" -> {
                    if (!requirePermission(sender, "qiandeng.admin")) return true;
                    if (!(sender instanceof Player p) || args.length < 2) {
                        sender.sendMessage(Component.text("用法(玩家端): /hub set-spawn <south-bridge|plaza>", NamedTextColor.YELLOW));
                        return true;
                    }
                    if (!config.saveSpawnPoint(args[1], p.getLocation())) {
                        sender.sendMessage(Component.text("§c无效出生点键，可选: south-bridge | plaza", NamedTextColor.RED));
                        return true;
                    }
                    sender.sendMessage(Component.text(String.format(Locale.ROOT,
                            "✦ 已将出生点 [%s] 保存至 config.yml (%.2f, %.2f, %.2f yaw=%.1f)！",
                            args[1], p.getLocation().getX(), p.getLocation().getY(),
                            p.getLocation().getZ(), p.getLocation().getYaw()), NamedTextColor.GREEN));
                    return true;
                }
                case "landmarks" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    sender.sendMessage(Component.text("✦ 云城配置地标 (" + config.landmarks().size()
                            + ") · hub=" + config.hubWorldName(), NamedTextColor.AQUA));
                    for (HubConfig.LandmarkSpec lm : config.landmarks().values()) {
                        HubConfig.PointSpec pt = lm.point();
                        sender.sendMessage(Component.text(String.format(Locale.ROOT,
                                "  - %s [%s/%s] (%.2f, %.2f, %.2f yaw=%.1f)",
                                lm.id(), lm.kind(), lm.enabled() ? "ON" : "OFF",
                                pt.x(), pt.y(), pt.z(), pt.yaw()), NamedTextColor.WHITE));
                    }
                    return true;
                }
                default -> {}
            }

            Player target = resolveTarget(sender, args, 1, "qiandeng.admin");
            if (target == null) return true;
            switch (sub) {
                case "status" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    HubStore.PlayerProfile p = store.loadOrCreate(target.getUniqueId(), target.getName());
                    HubStore.CompanionRecord c = store.getCompanion(target.getUniqueId());
                    int claimed = store.getClaimedCount(target.getUniqueId());
                    sender.sendMessage(Component.text(String.format(Locale.ROOT,
                            "✦ [%s] FTUE=%d | 精力=%d/360 | 委托=%d/2 | 灯币=%d | 星徽=%d | 赐福=%s | 风格=%s | 特效=%s | 女仆Lv.%d",
                            p.name(), p.ftueStep(), p.dailyEnergy(), claimed, p.coins(), p.tokens(),
                            p.blessing(), p.hudStyle(), p.vfxMode(), c != null ? c.bondLevel() : 1),
                            NamedTextColor.AQUA));
                }
                case "commissions" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    openCommissionBoard(target);
                }
                case "stargaze" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    openStargazeMenu(target);
                }
                case "warp" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    if (gameplayMenus != null) gameplayMenus.openWarpMenu(target);
                }
                case "forge" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    if (gameplayMenus != null) gameplayMenus.openBlacksmithMenu(target);
                }
                case "tea" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    if (gameplayMenus != null) gameplayMenus.openTeahouseMenu(target);
                }
                case "arena" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    if (gameplayMenus != null) gameplayMenus.openArenaMenu(target);
                }
                case "inbox" -> {
                    if (!requirePermission(sender, "qiandeng.inbox")) return true;
                    safeDelivery.openInboxGui(target);
                }
                case "pair" -> {
                    if (!requirePermission(sender, "qiandeng.pair")) return true;
                    safeDelivery.sendPairCodeToPlayer(target);
                }
                case "revoke" -> {
                    if (!requirePermission(sender, "qiandeng.pair")) return true;
                    int revoked = safeDelivery.revokePlayerTokens(target);
                    sender.sendMessage(Component.text(
                            "✦ 已吊销 " + target.getName() + " 名下 " + revoked + " 枚外部 MCP Bearer 令牌。",
                            NamedTextColor.GOLD));
                }
                case "confirm-proposal" -> {
                    if (!requirePermission(sender, "qiandeng.pair")) return true;
                    plugin.confirmMcpProposal(target);
                }
                case "repair" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    EquipmentEngine.repairHeldEquipment(plugin, store, contentRegistry, target);
                    plugin.refreshPlayerFromStore(target);
                }
                case "enhance" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    EquipmentEngine.enhanceHeldEquipment(plugin, store, contentRegistry, target);
                    plugin.refreshPlayerFromStore(target);
                }
                case "ftue" -> {
                    if (!requirePermission(sender, "qiandeng.menu")) return true;
                    HubStore.PlayerProfile p = store.loadOrCreate(target.getUniqueId(), target.getName());
                    target.sendMessage(Component.text("✦ FTUE 阶段 " + p.ftueStep() + "：" + ftueHintText(p.ftueStep()), NamedTextColor.YELLOW));
                }
                case "reset-ftue" -> {
                    if (!requirePermission(sender, "qiandeng.admin")) return true;
                    store.resetPlayerForDemo(target.getUniqueId(), target.getName());
                    ensureCloudCompass(target);
                    plugin.refreshPlayerFromStore(target);
                    sender.sendMessage(Component.text("✦ 已重置 " + target.getName() + " 的 P1 新手引导与日常委托测试状态。", NamedTextColor.GOLD));
                }
                default -> sender.sendMessage(Component.text(
                        "用法: /hub <status|commissions|stargaze|warp|forge|tea|arena|inbox|pair|revoke|confirm-proposal|share-code|repair|enhance|ftue|landmarks|mint|reload|set-landmark|set-spawn|respawn-npcs|reset-ftue>",
                        NamedTextColor.AQUA));
            }
            return true;
        }
        return false;
    }

    private static boolean requirePermission(CommandSender sender, String perm) {
        if (sender.hasPermission(perm)) return true;
        sender.sendMessage(Component.text("§c缺少权限: " + perm, NamedTextColor.RED));
        return false;
    }

    private Player resolveTarget(CommandSender sender, String[] args, int idx, String otherPlayerPerm) {
        if (args.length > idx) {
            if (sender instanceof Player p && !p.getName().equalsIgnoreCase(args[idx]) && !sender.hasPermission(otherPlayerPerm)) {
                sender.sendMessage(Component.text("§c缺少代操作他人权限: " + otherPlayerPerm, NamedTextColor.RED));
                return null;
            }
            Player target = Bukkit.getPlayerExact(args[idx]);
            if (target == null) sender.sendMessage(Component.text("未找到在线玩家: " + args[idx], NamedTextColor.RED));
            return target;
        }
        if (sender instanceof Player p) return p;
        for (Player online : Bukkit.getOnlinePlayers()) return online;
        sender.sendMessage(Component.text("当前无在线玩家。", NamedTextColor.RED));
        return null;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if ("hub".equalsIgnoreCase(command.getName())) {
            if (args.length == 1) {
                List<String> list = new ArrayList<>(List.of(
                        "status", "commissions", "stargaze", "warp", "forge", "tea", "arena",
                        "inbox", "pair", "revoke", "confirm-proposal", "share-code", "repair", "enhance", "ftue", "landmarks"));
                if (sender.hasPermission("qiandeng.admin")) {
                    list.addAll(List.of("mint", "reload", "set-landmark", "set-spawn", "respawn-npcs", "reset-ftue"));
                }
                return list;
            }
            if (args.length == 2) {
                if ("set-landmark".equalsIgnoreCase(args[0])) {
                    List<String> ids = new ArrayList<>(config.landmarks().keySet());
                    ids.add(HubConfig.DUMMY_ARM0_KEY);
                    ids.add(HubConfig.DUMMY_ARM100_KEY);
                    return ids;
                }
                if ("set-spawn".equalsIgnoreCase(args[0])) {
                    return List.of("south-bridge", "plaza");
                }
                if ("share-code".equalsIgnoreCase(args[0])) {
                    return List.of("create", "inspect");
                }
                if ("mint".equalsIgnoreCase(args[0])) {
                    return List.of("weapon", "armor", "rune", "consumable", "material");
                }
                return Bukkit.getOnlinePlayers().stream().map(Player::getName).toList();
            }
            if (args.length == 3 && "mint".equalsIgnoreCase(args[0])) {
                return switch (args[1].toLowerCase(Locale.ROOT)) {
                    case "weapon" -> new ArrayList<>(contentRegistry.weapons().keySet());
                    case "armor" -> new ArrayList<>(contentRegistry.armors().keySet());
                    case "rune" -> new ArrayList<>(contentRegistry.runes().keySet());
                    case "consumable" -> new ArrayList<>(contentRegistry.consumables().keySet());
                    case "material" -> new ArrayList<>(contentRegistry.materials().keySet());
                    default -> List.of();
                };
            }
        } else if ("spawn".equalsIgnoreCase(command.getName()) && args.length == 1) {
            return Bukkit.getOnlinePlayers().stream().map(Player::getName).toList();
        }
        return List.of();
    }
}
